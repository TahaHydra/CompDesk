import { mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { createTestDatabase, testDatabaseUrl } from './helpers/postgres-database';

const storage = mkdtempSync(path.join(os.tmpdir(), 'compdesk-teams-'));
process.env.ATTACHMENT_STORAGE_DIR = storage;

const mockAuth = jest.fn();
const mockHolder: { database?: PrismaClient } = {};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ get prisma() { return mockHolder.database; } }));
jest.mock('@/lib/webhooks', () => ({ fireWebhook: jest.fn() }));
// One requester files more tickets here than the limit per minute.
jest.mock('@/lib/utils', () => ({ ...jest.requireActual('@/lib/utils'), checkRateLimit: () => true }));

import { GET as notifications } from '@/app/api/notifications/route';
import { GET as listQueues } from '@/app/api/queues/route';
import { GET as statistics } from '@/app/api/statistics/route';
import { GET as mine } from '@/app/api/teams/mine/route';
import { GET as people } from '@/app/api/teams/people/route';
import { DELETE as deleteTeam, GET as listTeams, PATCH as patchTeam, POST as createTeam } from '@/app/api/teams/route';
import { DELETE as unclaim, POST as claim } from '@/app/api/tickets/[id]/assignees/claim/route';
import { DELETE as unassign, GET as listAssignees, POST as assign } from '@/app/api/tickets/[id]/assignees/route';
import { DELETE as deleteComment, PATCH as editComment, POST as addComment } from '@/app/api/tickets/[id]/comments/route';
import { POST as escalate } from '@/app/api/tickets/[id]/escalate/route';
import { PUT as follow } from '@/app/api/tickets/[id]/follow/route';
import { POST as presence } from '@/app/api/tickets/[id]/presence/route';
import { POST as remind } from '@/app/api/tickets/[id]/reminders/route';
import { DELETE as withdraw, GET as openTicket, PATCH as patchTicket } from '@/app/api/tickets/[id]/route';
import { PUT as share } from '@/app/api/tickets/[id]/teams/route';
import { GET as listTickets, POST as createTicket } from '@/app/api/tickets/route';
import { GET as resolveForm } from '@/app/api/ticket-form/resolve/route';
import { GET as preview } from '@/app/api/upload/[id]/preview/route';
import { DELETE as deleteFile, GET as download } from '@/app/api/upload/[id]/route';
import { POST as upload } from '@/app/api/upload/route';
import { GET as personCard } from '@/app/api/users/[id]/card/route';
import { PATCH as patchUser } from '@/app/api/users/route';
import { ensureSystemDefaultTemplate } from '@/lib/ticket-form/service';
import { teamReadersWhere, teamTicketsWhere, ticketAccess } from '@/lib/teams';
import { ticketNotificationRecipients } from '@/lib/tickets/notification-recipients';
import { userListWhere } from '@/lib/user-list-filter';

const suite = testDatabaseUrl ? describe : describe.skip;
const ROLES: Record<string, Role> = {
    admin: 'SUPER_ADMIN', agent: 'AGENT',
    // Finance: the owner shares, the others differ in what they may do with it.
    owner: 'USER', reader: 'USER', replier: 'USER', plain: 'USER', disabled: 'USER',
    // Someone in another team that covers the same department, and someone in none.
    stranger: 'USER', loner: 'USER',
};
type Right = 'OWN' | 'READ' | 'REPLY';
const person: Record<string, { id: string; role: Role; name: string; email: string }> = {};
const queue: Record<string, string> = {};
const team: Record<string, string> = {};
let db: PrismaClient;
let drop: () => Promise<void>;

const id = (name: string) => person[name].id;
const as = (name: string) => mockAuth.mockResolvedValue({ user: { ...person[name] } });
const params = (value: string) => ({ params: Promise.resolve({ id: value }) });
const request = (url: string, method = 'GET', body?: unknown) => new NextRequest(new URL(url, 'http://localhost:3000'),
    body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
const setting = (key: string, value: string) => db.appSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
const enable = (on: boolean) => setting('feature_teams_enabled', String(on));

async function file(requester: string, department: string, body: object = {}) {
    as(requester);
    const response = await createTicket(request('/api/tickets', 'POST', { title: `From ${requester}`, description: 'Body', priority: 'NORMAL', queueId: queue[department], ...body }));
    const created = await response.json();
    if (response.status !== 201) throw new Error(`${response.status} ${JSON.stringify(created)}`);
    return db.ticket.findUniqueOrThrow({ where: { id: created.id } });
}

async function attach(ticketId: string, uploader: string, isInternal = false) {
    const { id: fileId } = await db.attachment.create({ data: {
        ticketId, isInternal, uploaderId: id(uploader), filename: 'note.txt', mimetype: 'text/plain', detectedMimetype: 'text/plain', size: 5, path: 'pending', sha256: 'x', scanStatus: 'CLEAN',
    } });
    await mkdir(path.join(storage, ticketId), { recursive: true });
    await writeFile(path.join(storage, ticketId, `${fileId}.txt`), 'hello');
    await db.attachment.update({ where: { id: fileId }, data: { path: `private/${ticketId}/${fileId}.txt` } });
    return fileId;
}

const entry = (ticketId: string, author: string, type: 'COMMENT' | 'INTERNAL_NOTE' = 'COMMENT', content = 'Hello') =>
    db.timelineEvent.create({ data: { ticketId, userId: id(author), type, content } });

const members = (entries: Record<string, Right>) => Object.entries(entries).map(([name, access]) => ({ userId: id(name), access }));
const FINANCE: Record<string, Right> = { owner: 'OWN', reader: 'READ', replier: 'REPLY', plain: 'OWN' };

/** Saves Finance through the API as a Super Admin, keeping whatever is not given. */
async function saveFinance(changes: object = {}) {
    as('admin');
    const current = await db.team.findUniqueOrThrow({ where: { id: team.Finance }, include: { members: true, departments: true } });
    const using = (use: string) => current.departments.filter((department) => department.use === use).map(({ queueId }) => queueId);
    const response = await patchTeam(request('/api/teams', 'PATCH', {
        id: current.id, version: current.version, name: current.name, sharing: current.sharing,
        members: current.members.map(({ userId, access }) => ({ userId, access })),
        sharedDepartmentIds: using('SHARED_TICKETS'), openDepartmentIds: using('OPEN_TICKETS'), ...changes,
    }));
    if (response.status !== 200) throw new Error(`${response.status} ${JSON.stringify(await response.json())}`);
}

suite('teams share tickets between requesters and nothing else', () => {
    beforeAll(async () => {
        ({ database: db, drop } = await createTestDatabase(testDatabaseUrl!));
        mockHolder.database = db;
        await ensureSystemDefaultTemplate();
        for (const [name, role] of Object.entries(ROLES)) {
            const email = `${name}@example.test`;
            person[name] = await db.user.create({ data: { name, email, normalizedEmail: email, role, isActive: name !== 'disabled' }, select: { id: true, role: true, name: true, email: true } });
        }
        for (const [name, isPublic] of [['it', true], ['hr', true], ['payroll', false]] as const) queue[name] = (await db.queue.create({ data: { name, isPublic } })).id;
        await db.queueMember.create({ data: { userId: id('agent'), queueId: queue.it, role: 'agent' } });
        await enable(true);
        as('admin');
        for (const [name, entries] of Object.entries({ Finance: FINANCE, Other: { stranger: 'REPLY' } as Record<string, Right> })) {
            const response = await createTeam(request('/api/teams', 'POST', { name, sharing: 'DEFAULT_ON', members: members(entries), sharedDepartmentIds: [queue.it], openDepartmentIds: [] }));
            expect(response.status).toBe(201);
            team[name] = (await response.json()).id;
        }
    }, 120_000);
    afterAll(async () => { await drop?.(); await rm(storage, { recursive: true, force: true }); }, 30_000);
    beforeEach(() => enable(true));
    afterEach(() => db.ticket.deleteMany({}));

    it('counts only visible activity in personal and shared ticket lists', async () => {
        const ticket = await file('owner', 'it');
        await entry(ticket.id, 'agent');
        await entry(ticket.id, 'agent', 'INTERNAL_NOTE');
        for (const [name, view] of [['owner', 'my'], ['reader', 'team'], ['agent', 'queue']]) {
            as(name);
            const detail = await (await openTicket(request('/x'), params(ticket.id))).json();
            const list = await (await listTickets(request('/api/tickets?view=' + view))).json();
            expect(detail.timeline).toHaveLength(name === 'agent' ? 3 : 2);
            expect(list.tickets[0]._count.timeline).toBe(detail.timeline.length);
        }
    });

    it('gives each person exactly the actions of their right', async () => {
        const ticket = await file('owner', 'it');
        const reply = await entry(ticket.id, 'owner');
        await entry(ticket.id, 'agent', 'INTERNAL_NOTE', 'Secret note');
        const [publicFile, internalFile] = [await attach(ticket.id, 'owner'), await attach(ticket.id, 'agent', true)];
        const t = params(ticket.id);
        const uploadFile = () => {
            const body = new FormData();
            body.set('file', new File(['hello'], 'reply.txt', { type: 'text/plain' }));
            body.set('ticketId', ticket.id);
            return upload(new NextRequest('http://localhost:3000/api/upload', { method: 'POST', body }));
        };
        const actions: Record<string, () => Promise<Response | undefined>> = {
            open: () => openTicket(request('/x'), t),
            download: () => download(request('/x'), params(publicFile)),
            preview: () => preview(request('/x'), params(publicFile)),
            card: () => personCard(request(`/x?ticketId=${ticket.id}`), params(id('owner'))),
            follow: () => follow(request('/x', 'PUT', { following: true }), t),
            reply: () => addComment(request('/x', 'POST', { content: 'An answer' }), t),
            upload: uploadFile,
            // Never through a team, whatever the right.
            internalNote: () => addComment(request('/x', 'POST', { content: 'Psst', isInternal: true }), t),
            internalFile: () => download(request('/x'), params(internalFile)),
            editOther: () => editComment(request('/x', 'PATCH', { eventId: reply.id, content: 'Changed' }), t),
            deleteOther: () => deleteComment(request(`/x?eventId=${reply.id}`, 'DELETE'), t),
            deleteFile: () => deleteFile(request('/x', 'DELETE'), params(publicFile)),
            close: () => patchTicket(request('/x', 'PATCH', { expectedVersion: 1, status: 'CLOSED' }), t),
            priority: () => patchTicket(request('/x', 'PATCH', { expectedVersion: 1, priority: 'URGENT' }), t),
            move: () => patchTicket(request('/x', 'PATCH', { expectedVersion: 1, queueId: queue.hr }), t),
            withdraw: () => withdraw(request('/x?expectedVersion=1', 'DELETE'), t),
            assign: () => assign(request('/x', 'POST', { userId: id('agent'), expectedVersion: 1 }), t),
            unassign: () => unassign(request(`/x?userId=${id('agent')}&expectedVersion=1`, 'DELETE'), t),
            claim: () => claim(request('/x', 'POST', { expectedVersion: 1 }), t),
            unclaim: () => unclaim(request('/x?expectedVersion=1', 'DELETE'), t),
            assignees: () => listAssignees(request('/x'), t),
            escalate: () => escalate(request('/x', 'POST', { expectedVersion: 1 }), t),
            presence: () => presence(request('/x', 'POST', {}), t),
            remind: () => remind(request('/x', 'POST', { scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), note: 'x' }), t),
            changeSharing: () => share(request('/x', 'PUT', { teamId: team.Finance, shared: false }), t),
        };
        const READING = ['open', 'download', 'preview', 'card', 'follow'];
        const rights: Record<string, string[]> = { reader: READING, replier: [...READING, 'reply', 'upload'], plain: [], stranger: [], loner: [] };
        for (const [name, allowed] of Object.entries(rights)) {
            const done: string[] = [];
            for (const [action, run] of Object.entries(actions)) {
                as(name);
                const status = (await run())!.status;
                if (status < 300) done.push(action);
                // Refused on purpose, never by a crash. An unrelated person's card looks like an unknown one.
                else expect([name, action, status]).toEqual([name, action, action === 'card' ? 404 : 403]);
            }
            expect([name, done.sort()]).toEqual([name, [...allowed].sort()]);
        }
        const stored = await db.ticket.findUniqueOrThrow({ where: { id: ticket.id }, include: { assignments: true, timeline: true, teamShares: true } });
        expect(stored).toMatchObject({ version: 1, status: 'NEW', priority: 'NORMAL', queueId: queue.it, assignments: [] });
        // The answer carries the name of the person who wrote it.
        expect(stored.timeline.find((event) => event.content === 'An answer')).toMatchObject({ userId: id('replier'), type: 'COMMENT' });
        expect(stored.teamShares).toEqual([expect.objectContaining({ teamId: team.Finance, shared: true })]);
    });

    it('hides from colleagues what a requester never sees', async () => {
        const ticket = await file('owner', 'it');
        await entry(ticket.id, 'agent', 'INTERNAL_NOTE', 'Secret note');
        await attach(ticket.id, 'agent', true);
        as('reader');
        const seen = await (await openTicket(request('/x'), params(ticket.id))).json();
        const text = JSON.stringify(seen);
        for (const secret of ['Secret note', 'INTERNAL_NOTE', 'note.txt', '@example.test']) expect(text).not.toContain(secret);
        expect(seen).toMatchObject({ watchers: [], following: false, conversationPermissions: { canModerate: false, canReply: false }, teams: [{ id: team.Finance, name: 'Finance', shared: true, canChange: false }] });
        expect(seen.teams[0]).not.toHaveProperty('readers');
    });

    it('agrees on who sees what in the list, on the ticket and for notifications', async () => {
        const tickets = { shared: await file('owner', 'it'), kept: await file('owner', 'it', { sharedTeamIds: [] }), elsewhere: await file('owner', 'hr'), colleague: await file('plain', 'it'), outside: await file('loner', 'it') };
        const expected: Record<string, string[]> = { reader: ['shared', 'colleague'], replier: ['shared', 'colleague'], owner: [], plain: [], stranger: [], loner: [], agent: [], admin: [] };
        for (const [name, keys] of Object.entries(expected)) {
            const where = await teamTicketsWhere(person[name]);
            const listed = where ? (await db.ticket.findMany({ where, select: { id: true } })).map((row) => row.id) : [];
            for (const [key, ticket] of Object.entries(tickets)) {
                const access = await ticketAccess(person[name], ticket);
                const reads = await db.user.count({ where: { AND: [{ id: id(name) }, (await teamReadersWhere(ticket))!] } }) === 1;
                expect({ name, key, opens: access === 'read' || access === 'reply', lists: listed.includes(ticket.id), reads })
                    .toEqual({ name, key, opens: keys.includes(key), lists: keys.includes(key), reads: keys.includes(key) });
            }
        }
        const list = async (name: string, query: string) => {
            as(name);
            return ((await (await listTickets(request(`/api/tickets?limit=50&${query}`))).json()).tickets as Array<{ id: string }>).map((ticket) => ticket.id).sort();
        };
        expect(await list('reader', 'view=team')).toEqual([tickets.shared.id, tickets.colleague.id].sort());
        // Without asking for it, a requester's list stays what it was: their own tickets.
        for (const query of ['', 'view=all', 'view=queue', 'view=my', 'search=owner', `requesterId=${id('owner')}`, `ticketId=${tickets.shared.id}`]) expect(await list('reader', query)).toEqual([]);
        expect(await list('agent', 'view=team')).toEqual(await list('agent', 'view=queue'));
        expect(await list('plain', 'view=team')).toEqual([]);
        // An address that is not shown cannot be guessed through the search either.
        expect(await list('reader', 'view=team&search=owner')).toEqual([tickets.shared.id]);
        expect(await list('reader', `view=team&search=${encodeURIComponent('owner@example')}`)).toEqual([]);
        // Personal figures stay personal.
        await setting('feature_requester_statistics_enabled', 'true');
        as('reader');
        expect((await (await statistics(request('/api/statistics?days=30'))).json()).active.NEW).toBe(0);
    });

    it('lets the team set the default, and the requester see and change it', async () => {
        const options = async (name: string, department: string) => { as(name); return (await mine(request(`/api/teams/mine?queueId=${queue[department]}`))).json(); };
        expect(await options('owner', 'it')).toEqual({ seesTickets: false, teams: [{ id: team.Finance, name: 'Finance', sharing: 'DEFAULT_ON', readers: ['reader', 'replier'] }] });
        expect(await options('reader', 'hr')).toEqual({ seesTickets: true, teams: [] });
        expect(await options('agent', 'it')).toEqual({ seesTickets: false, teams: [] });

        const shared = async (ticket: { id: string }) => await ticketAccess(person.reader, await db.ticket.findUniqueOrThrow({ where: { id: ticket.id } })) === 'read';
        const results: Record<string, boolean[]> = {};
        for (const sharing of ['ALWAYS', 'DEFAULT_ON', 'DEFAULT_OFF'] as const) {
            await saveFinance({ sharing });
            results[sharing] = [];
            // Nothing sent, as by older clients; nothing ticked; and a team that is not theirs added by hand.
            for (const body of [{}, { sharedTeamIds: [] }, { sharedTeamIds: [team.Finance, team.Other] }]) results[sharing].push(await shared(await file('owner', 'it', body)));
        }
        expect(results).toEqual({ ALWAYS: [true, true, true], DEFAULT_ON: [true, false, true], DEFAULT_OFF: [false, false, true] });
        expect(await db.ticketTeamShare.count({ where: { teamId: team.Other } })).toBe(0);

        const ticket = await file('owner', 'it');
        const change = async (name: string, body: object = {}) => { as(name); return (await share(request('/x', 'PUT', { teamId: team.Finance, shared: true, ...body }), params(ticket.id))).status; };
        const teamsOf = async (name: string) => { as(name); return (await (await openTicket(request('/x'), params(ticket.id))).json()).teams; };
        expect(await shared(ticket)).toBe(false);
        for (const name of ['reader', 'replier', 'plain', 'agent', 'admin']) expect(await change(name)).toBe(403);
        expect(await change('owner', { teamId: team.Other })).toBe(403);
        expect(await change('owner')).toBe(200);
        expect(await shared(ticket)).toBe(true);
        expect(await teamsOf('owner')).toEqual([{ id: team.Finance, name: 'Finance', readers: ['reader', 'replier'], shared: true, canChange: true }]);
        expect(await change('owner', { shared: false })).toBe(200);
        expect(await shared(ticket)).toBe(false);
        await change('owner');
        await saveFinance({ sharing: 'ALWAYS' });
        expect(await change('owner', { shared: false })).toBe(409);
        expect(await teamsOf('agent')).toEqual([{ id: team.Finance, name: 'Finance', shared: true, canChange: false }]);
        await saveFinance({ sharing: 'DEFAULT_ON' });
    });

    it('keeps earlier tickets private until they are shared on purpose, and never those kept private', async () => {
        await saveFinance({ members: members({ reader: 'READ' }) });
        const early = await file('owner', 'it');
        const elsewhere = await file('owner', 'hr');
        await saveFinance({ members: members(FINANCE) });
        const kept = await file('owner', 'it', { sharedTeamIds: [] });
        const access = () => Promise.all([early, kept, elsewhere].map((ticket) => ticketAccess(person.reader, ticket)));
        expect(await access()).toEqual([null, null, null]);
        await saveFinance({ shareExisting: true });
        expect(await access()).toEqual(['read', null, null]);
    });

    it('stops at once when anything behind the access goes away', async () => {
        const ticket = await file('owner', 'it');
        await db.ticketWatcher.createMany({ data: ['reader', 'replier'].map((name) => ({ ticketId: ticket.id, userId: id(name) })) });
        const state = async () => {
            const result: unknown[] = [];
            for (const name of ['reader', 'replier']) { as(name); result.push((await openTicket(request('/x'), params(ticket.id))).status); }
            as('replier');
            result.push((await addComment(request('/x', 'POST', { content: 'Still here?' }), params(ticket.id))).status);
            result.push((await db.$transaction((tx) => ticketNotificationRecipients(ticket.id, id('agent'), tx))).includes(id('reader')));
            return result;
        };
        const [OPEN, CLOSED] = [[200, 200, 201, true], [403, 403, 403, false]];
        expect(await state()).toEqual(OPEN);
        await enable(false);
        expect(await state()).toEqual(CLOSED);
        await enable(true);
        // Turning the feature off lost nothing.
        expect(await state()).toEqual(OPEN);
        await saveFinance({ sharedDepartmentIds: [queue.hr] });
        expect(await state()).toEqual(CLOSED);
        await saveFinance({ sharedDepartmentIds: [queue.it] });
        // The requester leaves the team; then the readers lose their right; then everything is back.
        await saveFinance({ members: members({ reader: 'READ', replier: 'REPLY' }) });
        expect(await state()).toEqual(CLOSED);
        await saveFinance({ members: members({ owner: 'OWN', reader: 'OWN', replier: 'OWN' }) });
        expect(await state()).toEqual(CLOSED);
        await saveFinance({ members: members(FINANCE) });
        expect(await state()).toEqual(OPEN);
        // Support moves the ticket to a department the team does not cover.
        await db.ticket.update({ where: { id: ticket.id }, data: { queueId: queue.hr } });
        expect(await state()).toEqual(CLOSED);
        await db.ticket.update({ where: { id: ticket.id }, data: { queueId: queue.it } });
        // Becoming staff ends the membership for good: staff open tickets through their own access.
        as('admin');
        for (const role of ['AGENT', 'USER']) expect((await patchUser(request('/api/users', 'PATCH', { userId: id('reader'), role }))).status).toBe(200);
        as('reader');
        expect((await openTicket(request('/x'), params(ticket.id))).status).toBe(403);
        expect(await db.teamMember.count({ where: { userId: id('reader') } })).toBe(0);
        await saveFinance({ members: members(FINANCE) });
    });

    it('tells only the requester, support and followers, and follows after a reply', async () => {
        const ticket = await file('owner', 'it');
        const told = async (except: string) => (await db.$transaction((tx) => ticketNotificationRecipients(ticket.id, id(except), tx))).map((value) => Object.keys(person).find((name) => id(name) === value)).sort();
        const bell = async (name: string) => { as(name); return ((await (await notifications()).json()).items as Array<{ content: string }>).map((item) => item.content); };
        expect(await told('agent')).toEqual(['owner']);
        expect(await bell('reader')).toEqual([]);
        as('replier');
        await addComment(request('/x', 'POST', { content: 'I can help' }), params(ticket.id));
        expect(await told('agent')).toEqual(['owner', 'replier']);
        // The department's agent is neither assigned nor following, so hears nothing.
        expect(await told('replier')).toEqual(['owner']);
        const following = async (value: boolean) => { as('reader'); await follow(request('/x', 'PUT', { following: value }), params(ticket.id)); return (await (await openTicket(request('/x'), params(ticket.id))).json()).following; };
        expect(await following(true)).toBe(true);
        await entry(ticket.id, 'agent', 'INTERNAL_NOTE', 'Secret note');
        expect(await bell('reader')).toContain('I can help');
        expect(await bell('reader')).not.toContain('Secret note');
        expect(await following(false)).toBe(false);
        expect(await told('agent')).toEqual(['owner', 'replier']);
        as('owner');
        expect((await follow(request('/x', 'PUT', { following: false }), params(ticket.id))).status).toBe(403);
    });

    it('opens private departments to a team without showing their tickets', async () => {
        const reach = async (name: string) => {
            as(name);
            const names = ((await (await listQueues(request('/api/queues?accessible=true'))).json()) as Array<{ name: string }>).map((item) => item.name);
            return [names.includes('payroll'), (await resolveForm(request(`/api/ticket-form/resolve?queueId=${queue.payroll}`))).status];
        };
        const [OPEN, CLOSED] = [[true, 200], [false, 403]];
        expect(await reach('plain')).toEqual(CLOSED);
        await saveFinance({ openDepartmentIds: [queue.payroll] });
        expect([await reach('plain'), await reach('loner')]).toEqual([OPEN, CLOSED]);
        // Super Admins find everyone who can open tickets there with the department filter in Users.
        expect((await db.user.findMany({ where: userListWhere('', 'all', queue.payroll), orderBy: { name: 'asc' } })).map(({ name }) => name)).toEqual(['owner', 'plain', 'reader', 'replier']);
        const ticket = await file('plain', 'payroll');
        expect(await ticketAccess(person.reader, ticket)).toBeNull();
        expect(await db.ticketTeamShare.count({ where: { ticketId: ticket.id } })).toBe(0);
        await enable(false);
        expect(await reach('plain')).toEqual(CLOSED);
        expect(await ticketAccess(person.plain, ticket)).toBe('full');
        await enable(true);
        await saveFinance({ openDepartmentIds: [] });
    });

    it('is managed by Super Admins, holds requesters only and is never overwritten silently', async () => {
        const body = { name: 'New', sharing: 'DEFAULT_ON', members: [], sharedDepartmentIds: [], openDepartmentIds: [] };
        for (const name of ['owner', 'reader', 'agent']) {
            as(name);
            const responses = [await listTeams(), await people(request('/api/teams/people')), await createTeam(request('/api/teams', 'POST', body)), await patchTeam(request('/api/teams', 'PATCH', body)), await deleteTeam(request(`/api/teams?id=${team.Finance}`, 'DELETE'))];
            expect(responses.map((response) => response.status)).toEqual(Array(5).fill(403));
        }
        as('admin');
        const create = async (changes: object) => (await createTeam(request('/api/teams', 'POST', { ...body, ...changes }))).status;
        expect(await create({ members: members({ agent: 'READ' }) })).toBe(400);
        expect(await create({ members: members({ disabled: 'READ' }) })).toBe(400);
        expect(await create({ members: [...members({ owner: 'READ' }), ...members({ owner: 'OWN' })] })).toBe(400);
        expect(await create({ members: [{ userId: id('owner'), access: 'ADMIN' }] })).toBe(400);
        expect(await create({ sharedDepartmentIds: [id('owner')] })).toBe(400);
        expect(await create({ name: 'Finance' })).toBe(409);
        expect(await db.team.count({ where: { name: 'New' } })).toBe(0);
        const found = await (await people(request('/api/teams/people'))).json() as Array<{ name: string }>;
        expect(found.map(({ name }) => name)).toEqual(['loner', 'owner', 'plain', 'reader', 'replier', 'stranger']);
        const { version } = await db.team.findUniqueOrThrow({ where: { id: team.Finance } });
        const save = async () => (await patchTeam(request('/api/teams', 'PATCH', { ...body, id: team.Finance, version, name: 'Finance', members: members(FINANCE), sharedDepartmentIds: [queue.it] }))).status;
        expect((await Promise.all([save(), save()])).sort()).toEqual([200, 409]);
        expect(await db.auditLog.count({ where: { action: 'team.updated', entityId: team.Finance } })).toBeGreaterThan(0);
        // A disabled member stays listed, so the team keeps following the tickets of someone who left.
        await db.user.update({ where: { id: id('plain') }, data: { isActive: false } });
        await saveFinance();
        await db.user.update({ where: { id: id('plain') }, data: { isActive: true } });
        expect((await deleteTeam(request(`/api/teams?id=${team.Other}`, 'DELETE'))).status).toBe(200);
        expect(await db.user.count({ where: { id: id('stranger') } })).toBe(1);
    });

    it('changes nothing while it is off', async () => {
        await enable(false);
        const ticket = await file('owner', 'it');
        expect(await db.ticketTeamShare.count()).toBe(0);
        as('owner');
        expect(await (await openTicket(request('/x'), params(ticket.id))).json()).toMatchObject({ teams: [], following: null });
        expect(await (await mine(request(`/api/teams/mine?queueId=${queue.it}`))).json()).toEqual({ seesTickets: false, teams: [] });
        expect((await share(request('/x', 'PUT', { teamId: team.Finance, shared: true }), params(ticket.id))).status).toBe(403);
        as('admin');
        const late = { name: 'Late', sharing: 'ALWAYS', members: [], sharedDepartmentIds: [], openDepartmentIds: [] };
        expect((await createTeam(request('/api/teams', 'POST', late))).status).toBe(409);
    });
});
