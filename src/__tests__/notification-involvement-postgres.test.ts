import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { createTestDatabase, testDatabaseUrl } from './helpers/postgres-database';

// Ticket notifications follow involvement, end to end: the API routes queue emails and fill the bell,
// and the delivery worker checks every recipient again before sending.
const mockAuth = jest.fn();
const mockSend = jest.fn();
const mockHolder: { database?: PrismaClient } = {};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ get prisma() { return mockHolder.database; } }));
jest.mock('@/lib/webhooks', () => ({ fireWebhook: jest.fn() }));
jest.mock('@/lib/utils', () => ({ ...jest.requireActual('@/lib/utils'), checkRateLimit: () => true }));
jest.mock('@/lib/email', () => ({
    ...jest.requireActual('@/lib/email'),
    prepareEmailSender: async () => ({ provider: 'smtp', send: (...args: unknown[]) => mockSend(...args) }),
}));

import { GET as notifications, PATCH as markRead, POST as markAllRead } from '@/app/api/notifications/route';
import { DELETE as unclaim, POST as claim } from '@/app/api/tickets/[id]/assignees/claim/route';
import { DELETE as unassign, POST as assign } from '@/app/api/tickets/[id]/assignees/route';
import { POST as addComment } from '@/app/api/tickets/[id]/comments/route';
import { PUT as follow } from '@/app/api/tickets/[id]/follow/route';
import { GET as openTicket, PATCH as patchTicket } from '@/app/api/tickets/[id]/route';
import { GET as listTickets, POST as createTicket } from '@/app/api/tickets/route';
import { processEmailDeliveries } from '@/lib/email-delivery-worker';
import { processInactiveTickets } from '@/lib/ticket-inactivity-worker';
import { INACTIVITY_SETTING } from '@/lib/ticket-inactivity';
import { ensureSystemDefaultTemplate } from '@/lib/ticket-form/service';

const suite = testDatabaseUrl ? describe : describe.skip;
const ORIGIN = 'https://support.example.test';
const ROLES: Record<string, Role> = {
    requester: 'USER',
    // All three handle the IT department; only some of them get involved.
    agentA: 'AGENT', agentB: 'AGENT', follower: 'AGENT',
    admin: 'ADMIN', superAdmin: 'SUPER_ADMIN',
};
const person: Record<string, { id: string; role: Role; name: string; email: string }> = {};
let db: PrismaClient;
let drop: () => Promise<void>;
let queueId: string;

const id = (name: string) => person[name].id;
const nameOf = (userId: string | null) => Object.keys(person).find((name) => person[name].id === userId) ?? String(userId);
const as = (name: string) => mockAuth.mockResolvedValue({ user: { ...person[name] } });
const params = (value: string) => ({ params: Promise.resolve({ id: value }) });
const request = (url: string, method = 'GET', body?: unknown) => new NextRequest(new URL(url, 'http://localhost:3000'),
    body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
const version = async (ticketId: string) => (await db.ticket.findUniqueOrThrow({ where: { id: ticketId } })).version;

async function file(title = 'Printer offline') {
    as('requester');
    const response = await createTicket(request('/api/tickets', 'POST', { title, description: 'The printer on floor 2 is offline', priority: 'NORMAL', queueId }));
    const created = await response.json();
    if (response.status !== 201) throw new Error(`${response.status} ${JSON.stringify(created)}`);
    return created.id as string;
}

async function comment(author: string, ticketId: string, content: string, isInternal = false) {
    as(author);
    const response = await addComment(request('/x', 'POST', { content, isInternal }), params(ticketId));
    expect(response.status).toBe(201);
}

async function claimAs(name: string, ticketId: string) {
    as(name);
    expect((await claim(request('/x', 'POST', { expectedVersion: await version(ticketId) }), params(ticketId))).status).toBe(200);
}

/** Emails queued since the last call, as "EVENT → person", sorted. */
let seen = new Set<string>();
async function queued(ticketId: string) {
    const rows = await db.emailDelivery.findMany({ where: { ticketId, state: { not: 'SKIPPED' } }, select: { id: true, event: true, recipientId: true } });
    const fresh = rows.filter((row) => !seen.has(row.id));
    for (const row of fresh) seen.add(row.id);
    return fresh.map((row) => `${row.event} → ${nameOf(row.recipientId)}`).sort();
}

/** What the bell shows a person: the contents of their ticket activity items. */
async function bell(name: string) {
    as(name);
    const body = await (await notifications()).json() as { items: Array<{ content: string; type: string }> };
    return body.items.filter((item) => item.type !== 'REMINDER').map((item) => item.content);
}

/** Runs the delivery worker and returns what was sent, by recipient. */
async function deliver() {
    mockSend.mockClear();
    mockSend.mockResolvedValue(true);
    while (await processEmailDeliveries() > 0) { /* drain */ }
    return mockSend.mock.calls.map(([to, content]) => ({ to: nameOf(Object.values(person).find((p) => p.email === to)?.id ?? null), ...(content as { subject: string; html: string; text: string }) }));
}

suite('ticket notifications follow involvement, not access', () => {
    beforeAll(async () => {
        process.env.AUTH_URL = ORIGIN;
        ({ database: db, drop } = await createTestDatabase(testDatabaseUrl!));
        mockHolder.database = db;
        await ensureSystemDefaultTemplate();
        for (const [name, role] of Object.entries(ROLES)) {
            const email = `${name.toLowerCase()}@example.test`;
            person[name] = await db.user.create({ data: { name, email, normalizedEmail: email, role }, select: { id: true, role: true, name: true, email: true } });
        }
        queueId = (await db.queue.create({ data: { name: 'IT', isPublic: true } })).id;
        await db.queueMember.createMany({ data: [
            ...['agentA', 'agentB', 'follower'].map((name) => ({ userId: id(name), queueId, role: 'agent' })),
            { userId: id('admin'), queueId, role: 'admin' },
        ] });
        for (const key of ['email_on_ticket_created', 'email_on_ticket_assigned', 'email_on_ticket_updated', 'email_on_new_comment']) {
            await db.appSetting.create({ data: { key, value: 'true' } });
        }
        // Standard statuses: claiming a new ticket also starts it.
        await db.appSetting.create({ data: { key: 'ticket_statuses', value: 'standard' } });
    }, 120_000);
    afterAll(async () => { await drop?.(); }, 30_000);
    beforeEach(async () => {
        await db.ticket.deleteMany({});
        await db.emailDelivery.deleteMany({});
        seen = new Set();
    });

    it('marks one visible event or reminder read per recipient, independently of the 20-item page', async () => {
        const ticketId = await file();
        await claimAs('agentA', ticketId);
        const createdAt = new Date(Date.now() - 60_000);
        const event = { ticketId, type: 'COMMENT' as const, userId: id('agentB'), createdAt };
        await db.timelineEvent.createMany({ data: Array.from({ length: 22 }, (_, i) => ({ ...event, content: `Older reply ${i}` })) });
        const reply = await db.timelineEvent.create({ data: { ...event, createdAt: new Date(), content: 'Shared reply' } });
        const privateNote = await db.timelineEvent.create({ data: { ...event, type: 'INTERNAL_NOTE', content: 'Private' } });
        const reminder = await db.ticketReminder.create({ data: { ticketId, userId: id('requester'), scheduledAt: createdAt, deliveredAt: new Date(), status: 'DELIVERED' } });
        const feed = async () => (await notifications()).json() as Promise<{ unreadCount: number; items: { id: string; unread: boolean }[] }>;
        const read = (itemId: string, kind = 'event') => markRead(request('/api/notifications', 'PATCH', { id: itemId, kind }));

        as('requester');
        const before = await feed();
        expect(before.unreadCount).toBeGreaterThan(20);
        expect((await read(privateNote.id)).status).toBe(404);
        expect((await read(reply.id, 'reminder')).status).toBe(404);
        expect((await markRead(request('/api/notifications', 'PATCH', {}))).status).toBe(400);
        const duplicate = await Promise.all([read(reply.id), read(reply.id)]);
        expect(duplicate.map(response => response.status)).toEqual([200, 200]);
        const after = await feed();
        expect(after.unreadCount).toBe(before.unreadCount - 1);
        expect(after.items).toContainEqual(expect.objectContaining({ id: reply.id, unread: false }));
        expect(after.items).toContainEqual(expect.objectContaining({ id: reminder.id, unread: true }));
        expect((await read(reminder.id, 'reminder')).status).toBe(200);
        expect((await feed()).unreadCount).toBe(before.unreadCount - 2);

        as('agentA');
        expect((await read(reminder.id, 'reminder')).status).toBe(404);
        expect((await feed()).items).toContainEqual(expect.objectContaining({ id: reply.id, unread: true }));
        as('requester');
        expect((await markAllRead()).status).toBe(200);
        expect((await feed()).unreadCount).toBe(0);
        expect(await db.notificationRead.count({ where: { userId: id('requester') } })).toBe(0);
        await db.timelineEvent.create({ data: { ...event, createdAt: new Date(Date.now() + 1000), content: 'Later reply' } });
        expect((await feed()).unreadCount).toBe(1);
    });

    it('applies inactivity rules once, respecting recent conversation activity and the full next delay', async () => {
        const ticketId = await file();
        await queued(ticketId);
        const start = Date.now();
        const at = (hours: number) => new Date(start + hours * 3_600_000);
        const read = () => db.ticket.findUniqueOrThrow({ where: { id: ticketId } });
        const rules = [
            { from: 'ALL', to: 'CLOSED', delay: 1, unit: 'days', enabled: true },
            { from: 'NEW', to: 'RESOLVED', delay: 1, unit: 'hours', enabled: true },
        ];
        await db.appSetting.create({ data: { key: INACTIVITY_SETTING, value: JSON.stringify({ actorId: id('superAdmin'), mode: 'standard', rules }) } });
        try {
            const note = await db.timelineEvent.create({ data: { ticketId, userId: id('agentA'), type: 'INTERNAL_NOTE', createdAt: at(1) } });
            await processInactiveTickets(at(1.5));
            expect((await read()).status).toBe('NEW');
            await db.timelineEvent.update({ where: { id: note.id }, data: { metadata: { editedAt: at(2).toISOString() } } });
            await processInactiveTickets(at(2.5));
            expect((await read()).status).toBe('NEW');
            const previous = await version(ticketId);
            await Promise.all([processInactiveTickets(at(3)), processInactiveTickets(at(3))]);
            expect(await read()).toMatchObject({ status: 'RESOLVED', resolvedAt: at(3), version: previous + 1 });
            expect(await queued(ticketId)).toEqual(['TICKET_UPDATED → requester']);
            await processInactiveTickets(at(26));
            expect((await read()).status).toBe('RESOLVED');
            await processInactiveTickets(at(27));
            expect(await read()).toMatchObject({ status: 'CLOSED', closedAt: at(27), resolvedAt: at(3), version: previous + 2 });
            expect(await db.auditLog.count({ where: { action: 'ticket.inactivity', entityId: ticketId } })).toBe(2);
            expect(await db.timelineEvent.count({ where: { type: 'STATUS_CHANGE', ticketId } })).toBe(2);
        } finally {
            await db.appSetting.delete({ where: { key: INACTIVITY_SETTING } });
        }
    });

    it('tells only the requester about a new ticket, and keeps it in the queue for agents', async () => {
        const ticketId = await file();
        expect(await queued(ticketId)).toEqual(['TICKET_CREATED → requester']);
        expect(await db.ticketWatcher.count({ where: { ticketId } })).toBe(0);
        for (const name of ['agentA', 'agentB', 'follower', 'admin', 'superAdmin']) expect(await bell(name)).toEqual([]);

        // Access is unchanged: every agent of the department still finds and opens the new ticket.
        for (const name of ['agentA', 'agentB', 'admin']) {
            as(name);
            const listed = await (await listTickets(request('/api/tickets?view=all&limit=50'))).json();
            expect(listed.tickets.map((ticket: { id: string }) => ticket.id)).toContain(ticketId);
            expect((await openTicket(request('/x'), params(ticketId))).status).toBe(200);
        }

        const [confirmation] = await deliver();
        expect(confirmation.to).toBe('requester');
        expect(confirmation.html).toContain(`href="${ORIGIN}/tickets/${ticketId}"`);
        expect(confirmation.text).toContain(`${ORIGIN}/tickets/${ticketId}`);
    });

    it('tells the agent who claims a ticket, once, and nobody else on staff', async () => {
        const ticketId = await file();
        await queued(ticketId);
        await claimAs('agentA', ticketId);
        // The claim also moves the ticket from NEW to OPEN: the claimer gets one email, the requester the status change.
        expect(await queued(ticketId)).toEqual(['TICKET_ASSIGNED → agentA', 'TICKET_UPDATED → requester']);
        expect((await db.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe('OPEN');

        await comment('requester', ticketId, 'Any news?');
        expect(await queued(ticketId)).toEqual(['PUBLIC_COMMENT → agentA']);
        expect(await bell('agentA')).toContain('Any news?');
        // Same department, not involved: nothing, by email or in the bell.
        for (const name of ['agentB', 'follower', 'admin', 'superAdmin']) expect(await bell(name)).toEqual([]);

        const { key } = await db.ticket.findUniqueOrThrow({ where: { id: ticketId } });
        const sent = await deliver();
        expect(sent.map(({ to, subject }) => `${to}: ${subject}`).sort()).toEqual([
            `agentA: [${key}] New reply: Printer offline`,
            `agentA: [${key}] Ticket Assigned to You: Printer offline`,
            `requester: [${key}] Ticket Created: Printer offline`,
            `requester: [${key}] Ticket Updated: Printer offline`,
        ]);
    });

    it('tells followers until they unfollow, and staff can follow without being assigned', async () => {
        const ticketId = await file();
        as('follower');
        expect((await (await openTicket(request('/x'), params(ticketId))).json()).following).toBe(false);
        expect((await follow(request('/x', 'PUT', { following: true }), params(ticketId))).status).toBe(200);
        expect((await (await openTicket(request('/x'), params(ticketId))).json()).following).toBe(true);
        await queued(ticketId);

        await comment('requester', ticketId, 'Still broken');
        expect(await queued(ticketId)).toEqual(['PUBLIC_COMMENT → follower']);
        // Following opens the ticket's whole activity in the bell, from its creation on.
        expect(await bell('follower')).toEqual(['Still broken', 'Ticket created: Printer offline']);

        as('follower');
        expect((await follow(request('/x', 'PUT', { following: false }), params(ticketId))).status).toBe(200);
        await comment('requester', ticketId, 'Hello?');
        expect(await queued(ticketId)).toEqual([]);
        expect(await bell('follower')).toEqual([]);
        // The requester is always told about their own ticket, so following is not offered to them.
        as('requester');
        expect((await (await openTicket(request('/x'), params(ticketId))).json()).following).toBeNull();
        expect((await follow(request('/x', 'PUT', { following: true }), params(ticketId))).status).toBe(403);
    });

    it('never subscribes staff who open or answer a ticket', async () => {
        const ticketId = await file();
        as('agentB');
        await openTicket(request('/x'), params(ticketId));
        await comment('agentB', ticketId, 'Have you tried turning it off and on?');
        expect(await db.ticketWatcher.count({ where: { ticketId } })).toBe(0);
        await queued(ticketId);
        await comment('requester', ticketId, 'Yes');
        expect(await queued(ticketId)).toEqual([]);
        expect(await bell('agentB')).toEqual([]);
    });

    it('sends internal notes to assigned and following staff only, never to the requester', async () => {
        const ticketId = await file();
        await claimAs('agentA', ticketId);
        as('agentB');
        await assign(request('/x', 'POST', { userId: id('agentB'), expectedVersion: await version(ticketId) }), params(ticketId));
        as('follower');
        await follow(request('/x', 'PUT', { following: true }), params(ticketId));
        await queued(ticketId);

        await comment('agentA', ticketId, 'Toner cartridge on back order', true);
        // The author is not told about their own note; the admin with department access is not involved.
        expect(await queued(ticketId)).toEqual(['INTERNAL_NOTE → agentB', 'INTERNAL_NOTE → follower']);
        expect(await bell('agentB')).toContain('Toner cartridge on back order');
        expect(await bell('follower')).toContain('Toner cartridge on back order');
        for (const name of ['agentA', 'requester', 'admin']) expect(await bell(name)).not.toContain('Toner cartridge on back order');

        // Notes stay readable to every staff member who can open the ticket.
        as('admin');
        const detail = await (await openTicket(request('/x'), params(ticketId))).json();
        expect(detail.timeline.map((event: { content: string }) => event.content)).toContain('Toner cartridge on back order');

        const sent = await deliver();
        const notes = sent.filter(({ subject }) => subject.includes('New internal note'));
        expect(notes.map(({ to }) => to).sort()).toEqual(['agentB', 'follower']);
        for (const note of notes) {
            expect(note.html).toContain('Toner cartridge on back order');
            expect(note.html).toContain(`href="${ORIGIN}/tickets/${ticketId}"`);
        }
        expect(sent.filter(({ to }) => to === 'requester').map(({ html }) => html).join('')).not.toContain('Toner cartridge');
    });

    it('stops telling an assignee who is removed, even about emails already queued', async () => {
        const ticketId = await file();
        await claimAs('agentA', ticketId);
        await claimAs('agentB', ticketId);
        await deliver();
        await queued(ticketId);

        await comment('requester', ticketId, 'Before the change');
        await comment('agentA', ticketId, 'Note before the change', true);
        expect(await queued(ticketId)).toEqual(['INTERNAL_NOTE → agentB', 'PUBLIC_COMMENT → agentA', 'PUBLIC_COMMENT → agentB']);
        // agentB leaves the ticket before the worker runs: the queued emails are dropped, not sent.
        as('agentB');
        expect((await unclaim(request(`/x?expectedVersion=${await version(ticketId)}`, 'DELETE'), params(ticketId))).status).toBe(200);
        const sent = await deliver();
        expect(sent.map(({ to }) => to)).toEqual(['agentA']);
        expect(await db.emailDelivery.count({ where: { ticketId, recipientId: id('agentB'), state: 'SKIPPED', reason: 'RECIPIENT_INELIGIBLE' } })).toBe(2);

        await comment('requester', ticketId, 'After the change');
        expect(await queued(ticketId)).toEqual(['PUBLIC_COMMENT → agentA']);
        expect(await bell('agentB')).toEqual([]);

        // An administrator removing someone has the same effect.
        as('admin');
        expect((await unassign(request(`/x?userId=${id('agentA')}&expectedVersion=${await version(ticketId)}`, 'DELETE'), params(ticketId))).status).toBe(200);
        await comment('requester', ticketId, 'Anyone?');
        expect(await queued(ticketId)).toEqual([]);
    });

    it('drops emails for accounts disabled before delivery', async () => {
        const ticketId = await file();
        await claimAs('agentA', ticketId);
        await deliver();
        await comment('requester', ticketId, 'Ping');
        await db.user.update({ where: { id: id('agentA') }, data: { isActive: false } });
        try {
            expect(await deliver()).toEqual([]);
        } finally {
            await db.user.update({ where: { id: id('agentA') }, data: { isActive: true } });
        }
    });

    it('tells the requester about public replies and changes, never about internal notes', async () => {
        const ticketId = await file();
        await claimAs('agentA', ticketId);
        await queued(ticketId);
        await comment('agentA', ticketId, 'We are on it');
        await comment('agentA', ticketId, 'Requester seems confused', true);
        as('agentA');
        expect((await patchTicket(request('/x', 'PATCH', { priority: 'HIGH', expectedVersion: await version(ticketId) }), params(ticketId))).status).toBe(200);
        expect(await queued(ticketId)).toEqual(['PUBLIC_COMMENT → requester', 'TICKET_UPDATED → requester']);
        const told = await bell('requester');
        expect(told).toContain('We are on it');
        expect(told).not.toContain('Requester seems confused');
    });

    it('removes the followers that earlier versions added automatically, and keeps requesters and teams', async () => {
        const ticketId = await file();
        // GLPI writes its own observer list instead of subscribing the department.
        const importedId = await file('Imported printer ticket');
        await db.glpiImportRecord.create({ data: { source: 'desk', kind: 'ticket', targetId: importedId } });
        await db.ticketWatcher.create({ data: { ticketId: importedId, userId: id('agentB') } });
        // What an earlier version left behind: every department agent and the requester followed each new ticket.
        await db.ticketWatcher.createMany({ data: ['requester', 'agentA', 'agentB', 'admin'].map((name) => ({ ticketId, userId: id(name) })) });
        const migration = readFileSync(path.join(process.cwd(), 'prisma', 'migrations', '20261216150000_involvement_notifications', 'migration.sql'), 'utf8');
        const cleanup = migration.slice(migration.indexOf('DELETE FROM'));
        await db.$executeRawUnsafe(cleanup);
        expect(await db.ticketWatcher.count({ where: { ticketId: importedId, userId: id('agentB') } })).toBe(1);
        expect((await db.ticketWatcher.findMany({ where: { ticketId } })).map(({ userId }) => nameOf(userId))).toEqual(['requester']);
        await queued(ticketId);
        await comment('requester', ticketId, 'After the upgrade');
        expect(await queued(ticketId)).toEqual([]);
    });

    it('gives followers updates through the same rules in the bell and by email', async () => {
        const ticketId = await file();
        await claimAs('agentA', ticketId);
        as('follower');
        await follow(request('/x', 'PUT', { following: true }), params(ticketId));
        await queued(ticketId);
        as('agentA');
        const changed = await patchTicket(request('/x', 'PATCH', { status: 'PENDING_USER', expectedVersion: await version(ticketId) }), params(ticketId));
        expect([changed.status, changed.status === 200 ? null : await changed.json()]).toEqual([200, null]);
        expect(await queued(ticketId)).toEqual(['TICKET_UPDATED → follower', 'TICKET_UPDATED → requester']);
        expect((await bell('follower')).some((content) => content.includes('PENDING_USER'))).toBe(true);
        expect(await bell('agentB')).toEqual([]);
    });
});
