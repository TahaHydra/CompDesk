import { Prisma, type PrismaClient, type Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { createTestDatabase, testDatabaseUrl } from './helpers/postgres-database';

const mockAuth = jest.fn();
const mockHolder: { database?: PrismaClient } = {};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ get prisma() { return mockHolder.database; } }));
jest.mock('@/lib/webhooks', () => ({ fireWebhook: jest.fn() }));

import { GET as listCategories, PATCH as patchCategory } from '@/app/api/categories/route';
import { POST as bulkCategories } from '@/app/api/categories/bulk/route';
import { GET as dashboard } from '@/app/api/dashboard/stats/route';
import { GET as helpSuggestions } from '@/app/api/help/suggestions/route';
import { GET as notifications } from '@/app/api/notifications/route';
import { DELETE as deleteOrganization, GET as listOrganizations, PATCH as patchOrganization, POST as createOrganization } from '@/app/api/organizations/route';
import { GET as listQueues } from '@/app/api/queues/route';
import { GET as listTags } from '@/app/api/tags/route';
import { PATCH as patchSettings } from '@/app/api/settings/route';
import { GET as resolveForm } from '@/app/api/ticket-form/resolve/route';
import { DELETE as withdrawTicket, GET as ticketDetail, PATCH as patchTicket } from '@/app/api/tickets/[id]/route';
import { POST as addComment } from '@/app/api/tickets/[id]/comments/route';
import { POST as escalate } from '@/app/api/tickets/[id]/escalate/route';
import { POST as presence } from '@/app/api/tickets/[id]/presence/route';
import { GET as reminders } from '@/app/api/tickets/[id]/reminders/route';
import { GET as listTickets, POST as createTicket } from '@/app/api/tickets/route';
import { GET as download } from '@/app/api/upload/[id]/route';
import { GET as staffAccess, PUT as putStaffAccess } from '@/app/api/users/[id]/access/route';
import { GET as personCard } from '@/app/api/users/[id]/card/route';
import { GET as directory, PATCH as patchUser } from '@/app/api/users/route';
import { GET as searchUsers } from '@/app/api/users/search/route';
import { performanceReport } from '@/lib/agent-performance';
import { canAccessTicket, canAdministerQueue, canHandleTicketsAt, colleaguesWhere, loadStaffScope, staffAtWhere, ticketScopeSql } from '@/lib/permissions';
import { lockOrganizations } from '@/lib/organizations';
import { departmentStatistics, statisticsOverview } from '@/lib/statistics-server';
import { ensureSystemDefaultTemplate } from '@/lib/ticket-form/service';
import { buildTicketVisibilityWhere, broadestTicketView } from '@/lib/ticket-search';
import { canModerateTicketConversation } from '@/lib/ticket-moderation';
import { addAssignee, listAssignments, replaceAssignmentSet } from '@/lib/tickets/assignment-service';
import { lockCategories } from '@/lib/tickets/category-routing';
import { holdAccounts } from '@/lib/tickets/current-access';
import { ticketNotificationRecipients } from '@/lib/tickets/notification-recipients';

const suite = testDatabaseUrl ? describe : describe.skip;
const ORIGIN = 'http://localhost:3000';

type Person = { id: string; role: Role; name: string };
const people: Record<string, Person> = {};
const queue: Record<string, string> = {};
const category: Record<string, string> = {};
const ticket: Record<string, string> = {};
const organization: Record<string, string> = {};
let drop: () => Promise<void>;
let db: PrismaClient;

const LOCATIONS: Record<string, [string, string | null]> = {
    auth: ['itA', 'auth'], m365: ['itA', 'm365'], hardware: ['itA', 'hardware'], retired: ['itA', 'retired'], itA: ['itA', null],
    payroll: ['hrA', 'payroll'], hrA: ['hrA', null], network: ['itB', 'network'], itB: ['itB', null], general: ['front', 'general'], front: ['front', null],
};
const ALL = Object.keys(LOCATIONS);
// What each account may open. The single source for every comparison below.
const EXPECTED: Record<string, string[]> = {
    superAdmin: ALL,
    orgAdmin: ['auth', 'm365', 'hardware', 'retired', 'itA', 'payroll', 'hrA'],
    orgGroupAdmin: ['network', 'itB'],
    deptAdmin: ['payroll', 'hrA', 'auth'],
    deptAgent: ['auth', 'm365', 'hardware', 'retired', 'itA'],
    categoryAgent: ['auth', 'retired'],
    categoryGroupAgent: ['m365'],
    mixedAgent: ['auth', 'payroll', 'hrA'],
    agentWithAdminGrants: [],
    idleAgent: [],
};

const as = (person: string) => mockAuth.mockResolvedValue({ user: { ...people[person], email: `${person}@example.test` } });
const request = (path: string, init?: { method?: string; body?: unknown }) => new NextRequest(new URL(path, ORIGIN), init ? { method: init.method ?? 'POST', body: JSON.stringify(init.body), headers: { 'Content-Type': 'application/json' } } : undefined);
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const labels = (ids: Iterable<string>) => [...ids].map((id) => Object.keys(ticket).find((key) => ticket[key] === id)).sort();

async function newTicket(key: string, [department, filed]: [string, string | null]) {
    const template = await db.ticketFormTemplate.findFirstOrThrow({ where: { isSystemDefault: true } });
    const created = await db.ticket.create({ data: {
        key: `T-${key}`, title: `Subject ${key}`, description: 'Body', status: 'OPEN', priority: 'NORMAL', severity: 'S3', queueId: queue[department], categoryId: filed && category[filed],
        requesterId: people.requester.id, resolvedTemplateId: template.id, resolvedTemplateVersion: template.version, submittedFormValues: {}, formSchemaSnapshot: Prisma.JsonNull,
    } });
    ticket[key] = created.id;
    return created;
}

/** Starts a request while another transaction holds its change open, then lets that change commit. */
async function during<T>(change: (tx: Prisma.TransactionClient) => Promise<unknown>, start: () => Promise<T>) {
    let pending: Promise<T>;
    await db.$transaction(async (tx) => { await change(tx); pending = start(); await new Promise((resolve) => setTimeout(resolve, 400)); }, { timeout: 10_000 });
    return pending!;
}

suite('tickets follow department, category and organization grants', () => {
    beforeAll(async () => {
        ({ database: db, drop } = await createTestDatabase(testDatabaseUrl!));
        mockHolder.database = db;
        await ensureSystemDefaultTemplate();
        const ROLES: Record<string, Role> = { superAdmin: 'SUPER_ADMIN', orgAdmin: 'ADMIN', orgGroupAdmin: 'ADMIN', deptAdmin: 'ADMIN', requester: 'USER', otherRequester: 'USER' };
        for (const name of [...Object.keys(EXPECTED), 'requester', 'otherRequester', 'disabledAgent']) {
            people[name] = await db.user.create({
                data: { name, email: `${name}@example.test`, normalizedEmail: `${name.toLowerCase()}@example.test`, role: ROLES[name] ?? 'AGENT', isActive: name !== 'disabledAgent' },
                select: { id: true, role: true, name: true },
            });
        }
        for (const name of ['a', 'b']) organization[name] = (await db.organization.create({ data: { name: `Organization ${name}` } })).id;
        for (const [name, data] of Object.entries({ itA: { organizationId: organization.a }, hrA: { organizationId: organization.a }, itB: { organizationId: organization.b }, front: { isPublic: true } })) {
            queue[name] = (await db.queue.create({ data: { name: `Department ${name}`, ...data } })).id;
        }
        for (const [department, filed] of Object.values(LOCATIONS)) {
            if (filed) category[filed] = (await db.category.create({ data: { name: filed, queueId: queue[department], ...(filed === 'retired' ? { isActive: false, archivedAt: new Date() } : {}) } })).id;
        }
        for (const [key, location] of Object.entries(LOCATIONS)) await newTicket(key, location);

        const p = (name: string) => people[name].id;
        await db.queueMember.createMany({ data: [
            { userId: p('deptAdmin'), queueId: queue.hrA, role: 'admin' },
            { userId: p('deptAgent'), queueId: queue.itA, role: 'agent' },
            { userId: p('agentWithAdminGrants'), queueId: queue.itA, role: 'admin' },
            { userId: p('requester'), queueId: queue.hrA, role: 'requester' },
            { userId: p('categoryAgent'), queueId: queue.hrA, role: 'requester' },
            { userId: p('disabledAgent'), queueId: queue.itA, role: 'agent' },
        ] });
        await db.categoryMember.createMany({ data: [
            ...['deptAdmin', 'categoryAgent', 'mixedAgent', 'otherRequester', 'disabledAgent'].map((name) => ({ userId: p(name), categoryId: category.auth })),
            { userId: p('categoryAgent'), categoryId: category.retired },
        ] });
        await db.organizationMember.createMany({ data: ['orgAdmin', 'agentWithAdminGrants'].map((name) => ({ organizationId: organization.a, userId: p(name) })) });
        const group = (name: string, members: string[], data: object) => db.group.create({ data: { name, members: { create: members.map((member) => ({ userId: p(member) })) }, ...data } });
        await group('Organization B administrators', ['orgGroupAdmin', 'idleAgent'], { organizationAssignments: { create: { organizationId: organization.b } } });
        await group('Microsoft 365 team', ['categoryGroupAgent'], { categoryAssignments: { create: { categoryId: category.m365 } } });
        await group('Human resources', ['mixedAgent'], { queueAssignments: { create: { queueId: queue.hrA, role: 'agent' } } });

        // Work that outlived its grant: it must never bring access back.
        await db.ticketAssignee.createMany({ data: ['categoryAgent', 'deptAgent', 'idleAgent'].map((name) => ({ ticketId: ticket.hardware, userId: p(name), assignedById: p('superAdmin') })) });
        await db.ticketWatcher.createMany({ data: ['categoryAgent', 'deptAgent', 'disabledAgent', 'requester'].map((name) => ({ ticketId: ticket.hardware, userId: p(name) })) });
        for (const key of ALL) await db.timelineEvent.create({ data: { ticketId: ticket[key], userId: p('requester'), type: 'COMMENT', content: `Comment on ${key}` } });
        await db.timelineEvent.create({ data: { ticketId: ticket.hardware, userId: p('categoryAgent'), type: 'COMMENT', content: 'Old reply' } });
    }, 120_000);
    afterAll(async () => { await drop?.(); }, 30_000);

    it('matches email only where the ticket would show that contact, including totals', async () => {
        const search = async (viewer: string, value: string) => {
            as(viewer);
            const result = await listTickets(request('/api/tickets?view=all&search=' + encodeURIComponent(value)));
            expect(result.status).toBe(200);
            const { tickets, pagination } = await result.json();
            expect(pagination.total).toBe(tickets.length);
            return tickets.map((row: { id: string }) => row.id);
        };
        const email = 'deptAgent@example.test';
        expect(await search('requester', email)).toEqual([]);
        expect(await search('requester', 'deptAgent')).toEqual([ticket.hardware]);
        expect(await search('deptAgent', email)).toEqual([ticket.hardware]);
        expect(await search('deptAgent', 'idleAgent@example.test')).toEqual([]);
        expect(await search('orgAdmin', email)).toEqual([ticket.hardware]);
        expect(await search('superAdmin', email)).toEqual([ticket.hardware]);
        expect(await search('deptAgent', 'requester@example.test')).toHaveLength(EXPECTED.deptAgent.length);

        // The department admin handles auth as an agent but administers payroll.
        await db.ticketAssignee.createMany({ data: [ticket.auth, ticket.payroll].map((ticketId) => ({
            ticketId, userId: people.mixedAgent.id, assignedById: people.superAdmin.id,
        })) });
        try {
            expect(await search('deptAdmin', 'mixedAgent@example.test')).toEqual([ticket.payroll]);
        } finally {
            await db.ticketAssignee.deleteMany({ where: { userId: people.mixedAgent.id, ticketId: { in: [ticket.auth, ticket.payroll] } } });
        }
    });

    it.each(Object.keys(EXPECTED))('gives %s the same tickets through every rule', async (name) => {
        const { id, role } = people[name];
        const expected = [...EXPECTED[name]].sort();
        const scope = await loadStaffScope(id, role);
        const opened = [];
        for (const key of ALL) {
            const [department, filed] = LOCATIONS[key];
            const location = { queueId: queue[department], categoryId: filed && category[filed] };
            if (await canAccessTicket(id, role, { requesterId: people.requester.id, ...location })) opened.push(key);
            // Seen from the ticket's side: who may take it.
            expect(await db.user.count({ where: { AND: [{ id }, staffAtWhere(location)] } })).toBe(expected.includes(key) ? 1 : 0);
        }
        // Colleagues are exactly the people who can open at least one of the same tickets, and Super Admins.
        const colleagues = await db.user.findMany({ where: { AND: [colleaguesWhere(scope), { name: { in: Object.keys(EXPECTED) } }] }, select: { name: true } });
        const sharing = role === 'SUPER_ADMIN' ? Object.keys(EXPECTED) : Object.keys(EXPECTED).filter((other) => other === 'superAdmin' || EXPECTED[other].some((key) => expected.includes(key)));
        expect(colleagues.map((user) => user.name).sort()).toEqual(sharing.sort());
        expect(opened.sort()).toEqual(expected);
        const listed = await db.ticket.findMany({ where: buildTicketVisibilityWhere(id, role, broadestTicketView(role), scope), select: { id: true } });
        expect(labels(listed.map((row) => row.id))).toEqual(expected);
        const raw = await db.$queryRaw<Array<{ id: string }>>`SELECT t.id FROM tickets t WHERE ${ticketScopeSql(scope)}`;
        expect(labels(raw.map((row) => row.id))).toEqual(expected);

        as(name);
        const page = await (await listTickets(request('/api/tickets?view=all&limit=50'))).json();
        expect(labels(page.tickets.map((row: { id: string }) => row.id))).toEqual(expected);
        expect(page.pagination.total).toBe(expected.length);
        // Part of a reference finds it, in any case, and never outside what this person may open.
        const byReference = async (part: string) => (await (await listTickets(request(`/api/tickets?view=all&limit=50&ticketKey=${part}`))).json()).pagination.total;
        expect(await byReference('t-')).toBe(expected.length);
        expect(await byReference('ARDWAR')).toBe(expected.includes('hardware') ? 1 : 0);
        expect((await (await dashboard()).json()).stats.total).toBe(expected.length);
        expect((await statisticsOverview(id, role, 30, null))?.active.OPEN).toBe(expected.length);
        const departments = (await departmentStatistics(id, role))!.departments;
        expect(departments.reduce((total, department) => total + department.active.OPEN, 0)).toBe(expected.length);
    });

    it('never gives staff access through a requester, stale or disabled account', async () => {
        expect((await loadStaffScope(people.otherRequester.id, 'USER'))).toMatchObject({ global: false, departmentIds: [], categories: [] });
        expect(await canAccessTicket(people.otherRequester.id, 'USER', { requesterId: people.requester.id, queueId: queue.itA, categoryId: category.auth })).toBe(false);
    });

    it('closes every ticket endpoint to a category agent outside their categories', async () => {
        as('categoryAgent');
        const probes = async (key: string) => {
            const id = ticket[key];
            const file = await db.attachment.create({ data: { ticketId: id, uploaderId: people.requester.id, filename: 'a.txt', mimetype: 'text/plain', detectedMimetype: 'text/plain', size: 1, path: `private/${id}/a.txt`, sha256: 'x', scanStatus: 'CLEAN' } });
            return (await Promise.all([
                ticketDetail(request(`/api/tickets/${id}`), params(id)),
                addComment(request(`/api/tickets/${id}/comments`, { body: { content: 'Hello', isInternal: true } }), params(id)),
                presence(request(`/api/tickets/${id}/presence`, { body: {} }), params(id)),
                reminders(request(`/api/tickets/${id}/reminders`), params(id)),
                escalate(request(`/api/tickets/${id}/escalate`, { body: { expectedVersion: 999 } }), params(id)),
                patchTicket(request(`/api/tickets/${id}`, { method: 'PATCH', body: { expectedVersion: 999, priority: 'LOW' } }), params(id)),
                download(request(`/api/upload/${file.id}`), params(file.id)),
            ])).map((response) => response?.status === 403);
        };
        // Assigned and watching, but the category is not theirs.
        for (const key of ['hardware', 'm365', 'itA', 'payroll', 'network', 'general']) expect(await probes(key)).toEqual(Array(7).fill(true));
        expect(await probes('auth')).toEqual(Array(7).fill(false));

        for (const query of [`queueId=${queue.hrA}`, `queueId=${queue.itA}&categoryId=${category.hardware}`, `categoryId=${category.network}`]) {
            expect((await listTickets(request(`/api/tickets?view=all&${query}`))).status).toBe(403);
        }
        const total = async (query: string) => (await (await listTickets(request(`/api/tickets?${query}`))).json()).pagination.total;
        expect(await total(`view=all&queueId=${queue.itA}`)).toBe(2);
        expect(await total('view=all&search=hardware')).toBe(0);
        expect(await total(`view=all&ticketId=${ticket.hardware}`)).toBe(0);
        expect(await total('view=my')).toBe(0);

        // The bell holds tickets this agent follows or is assigned to, and only those they may still open.
        await db.ticketWatcher.createMany({ data: ['auth', 'retired'].map((key) => ({ ticketId: ticket[key], userId: people.categoryAgent.id })) });
        const bell = await (await notifications()).json();
        expect([...new Set(labels(bell.items.map((item: { ticketId: string }) => item.ticketId)))]).toEqual(['auth', 'retired']);
        await db.ticketWatcher.deleteMany({ where: { userId: people.categoryAgent.id, ticketId: { in: [ticket.auth, ticket.retired] } } });
        // The old reply and assignment on the hardware ticket are out of reach now; only the note just added counts as work.
        const own = (await performanceReport(people.categoryAgent.id, 'AGENT', 'personal', 30, null))!.agents[0];
        expect(own).toMatchObject({ replies: 0, active: { NEW: 0, OPEN: 0, PENDING_USER: 0, PENDING_AGENT: 0 } });
    });

    it('offers a category agent only their categories when filing or moving a ticket', async () => {
        as('categoryAgent');
        const departments = await (await listQueues(request('/api/queues?accessible=true'))).json();
        expect(departments).toEqual([expect.objectContaining({ id: queue.itA, wholeDepartment: false, organization: { id: organization.a, name: 'Organization a' } })]);
        const names = async (query: string) => { const response = (await listCategories(request(`/api/categories?${query}`)))!; return response.ok ? (await response.json()).map((item: { name: string }) => item.name) : response.status; };
        expect(await names(`queueId=${queue.itA}`)).toEqual(['auth']);
        expect(await names(`queueId=${queue.hrA}`)).toBe(403);

        const resolve = async (department: string, filed?: string) => (await resolveForm(request(`/api/ticket-form/resolve?queueId=${queue[department]}${filed ? `&categoryId=${category[filed]}` : ''}`))).status;
        expect([await resolve('itA', 'auth'), await resolve('itA', 'hardware'), await resolve('itA'), await resolve('hrA', 'payroll')]).toEqual([200, 403, 403, 200]);
        // A granted category does not open another department.
        expect(await resolve('hrA', 'auth')).toBe(400);
        expect((await helpSuggestions(request(`/api/help/suggestions?categoryId=${category.hardware}`))).status).toBe(403);

        const file = (department: string, filed?: string) => createTicket(request('/api/tickets', { body: { title: 'New', description: 'Body', priority: 'NORMAL', queueId: queue[department], ...(filed ? { categoryId: category[filed] } : {}) } }));
        expect((await file('itA', 'hardware')).status).toBe(403);
        expect((await file('itA')).status).toBe(403);
        const created = await (await file('itA', 'auth')).json();
        // Nobody follows a new ticket, and only its requester is emailed; agents find it in the queue.
        expect(await db.ticketWatcher.count({ where: { ticketId: created.id } })).toBe(0);
        expect(await db.emailDelivery.findMany({ where: { ticketId: created.id }, select: { event: true, recipientId: true } })).toEqual([{ event: 'TICKET_CREATED', recipientId: people.categoryAgent.id }]);

        const move = (body: object) => patchTicket(request(`/api/tickets/${created.id}`, { method: 'PATCH', body: { expectedVersion: 1, ...body } }), params(created.id));
        expect((await move({ categoryId: category.hardware })).status).toBe(403);
        expect((await move({ categoryId: null })).status).toBe(403);
        await db.ticket.delete({ where: { id: created.id } });
    });

    it('lets requesters and staff file tickets exactly where they could before', async () => {
        const file = (body: object) => createTicket(request('/api/tickets', { body: { title: 'Mine', description: 'Body', priority: 'NORMAL', ...body } }));
        as('requester');
        const accepted = [await file({ queueId: queue.hrA, categoryId: category.payroll }), await file({ queueId: queue.front, categoryId: category.general })];
        expect(accepted.map((response) => response.status)).toEqual([201, 201]);
        expect((await file({ queueId: queue.itA, categoryId: category.auth })).status).toBe(403);
        expect((await file({ queueId: queue.front, categoryId: category.auth })).status).toBe(400);
        for (const response of accepted) await db.ticket.delete({ where: { id: (await response.json()).id } });
        // A formatted description: the stored text is derived from it, and images must wait for the ticket's attachments.
        const formatted = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cannot <b>sign in</b>', marks: [{ type: 'bold' }] }] }] };
        const withFormatting = await file({ queueId: queue.hrA, categoryId: category.payroll, description: 'ignored', descriptionRich: formatted });
        expect(withFormatting.status).toBe(201);
        const stored = await db.ticket.findUniqueOrThrow({ where: { id: (await withFormatting.json()).id } });
        // Typed markup is removed from both, so the page shows exactly what emails and search see.
        expect([stored.description, stored.descriptionRich]).toEqual(['Cannot sign in', { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cannot sign in', marks: [{ type: 'bold' }] }] }] }]);
        await db.ticket.delete({ where: { id: stored.id } });
        const withImage = { type: 'doc', content: [{ type: 'image', attrs: { attachmentId: category.payroll, alt: '' } }] };
        expect((await file({ queueId: queue.hrA, categoryId: category.payroll, descriptionRich: withImage })).status).toBe(400);
        // A requester grant never authorizes actions as staff.
        const personal = { requesterId: people.categoryAgent.id, queueId: queue.hrA, categoryId: category.payroll };
        expect(await canAccessTicket(people.categoryAgent.id, 'AGENT', personal)).toBe(true);
        expect(await canHandleTicketsAt(people.categoryAgent.id, 'AGENT', personal)).toBe(false);
    });

    it('keeps forms and personal requests across a promotion without granting staff rights over them', async () => {
        const owner = await db.user.create({ data: { name: 'Promoted', role: 'USER', email: 'promoted@example.test', normalizedEmail: 'promoted@example.test' } });
        const userId = owner.id;
        const change = async (body: object) => {
            as('superAdmin');
            expect((await patchUser(request('/api/users', { method: 'PATCH', body: { userId, ...body } }))).status).toBe(200);
        };
        await change({ requestQueueIds: [queue.hrA] });
        mockAuth.mockResolvedValue({ user: owner });
        const file = (queueId: string, categoryId: string) => createTicket(request('/api/tickets', { body: { title: 'My request', description: 'Body', priority: 'NORMAL', queueId, categoryId } }));
        const before = await file(queue.hrA, category.payroll);
        expect(before.status).toBe(201);
        const { id } = await before.json();
        try {
            await change({ role: 'AGENT', queueIds: [queue.itB] });
            mockAuth.mockResolvedValue({ user: { ...owner, role: 'AGENT' } });
            const choices = await (await listQueues(request('/api/queues?requestable=true'))).json();
            expect(choices.map((row: { id: string }) => row.id).sort()).toEqual([queue.itB, queue.front, queue.hrA].sort());
            const forms = async (queueId: string, categoryId: string) => (await resolveForm(request(`/api/ticket-form/resolve?queueId=${queueId}&categoryId=${categoryId}`))).json();
            expect((await forms(queue.front, category.general)).role).toBe('USER');
            expect((await forms(queue.hrA, category.payroll)).role).toBe('USER');
            expect((await forms(queue.itB, category.network)).role).toBe('AGENT');
            expect((await file(queue.front, category.general)).status).toBe(201);
            expect((await file(queue.itA, category.hardware)).status).toBe(403);
            const internal = await db.timelineEvent.create({ data: { ticketId: id, userId: people.deptAdmin.id, type: 'INTERNAL_NOTE', content: 'Staff can read this' } });
            const hidden = await db.attachment.create({ data: { ticketId: id, isInternal: true, filename: 'private.txt', mimetype: 'text/plain', detectedMimetype: 'text/plain', size: 1, path: `private/${id}/private.txt`, sha256: 'x', scanStatus: 'CLEAN' } });
            const detail = await (await ticketDetail(request('/x'), params(id))).json();
            expect(detail).toMatchObject({ canHandle: false, watchers: [], attachments: [], tagPermissions: { editable: false }, conversationPermissions: { canReply: true, canModerate: false } });
            expect(detail.timeline.map((event: { id: string }) => event.id)).not.toContain(internal.id);
            expect((await download(request('/x'), params(hidden.id))).status).toBe(403);
            expect((await ticketDetail(request('/x'), params(ticket.payroll))).status).toBe(403);
            expect((await presence(request('/x'), params(id)))?.status).toBe(403);
            expect((await patchTicket(request('/x', { method: 'PATCH', body: { expectedVersion: 1, priority: 'LOW' } }), params(id)))?.status).toBe(403);
            const reply = (isInternal: boolean) => addComment(request('/x', { body: { content: 'Reply', isInternal } }), params(id));
            expect((await reply(true)).status).toBe(403);
            expect((await reply(false)).status).toBe(201);
            expect((await db.ticket.findUniqueOrThrow({ where: { id } })).firstPublicResponseAt).toBeNull();
            expect(await ticketNotificationRecipients(id, people.deptAdmin.id, db)).toContain(userId);
            expect(await ticketNotificationRecipients(id, people.deptAdmin.id, db, 'internal')).not.toContain(userId);
            const mine = await (await listTickets(request('/api/tickets?view=my'))).json();
            expect(mine.pagination.total).toBe(2);
            expect(mine.tickets.find((row: { id: string }) => row.id === id)._count.timeline).toBe(2);
            expect((await (await listTickets(request('/api/tickets?search=My%20request'))).json()).pagination.total).toBe(2);
            expect((await (await listTickets(request('/api/tickets?view=queue&search=My%20request'))).json()).pagination.total).toBe(0);
            const options = await (await listQueues(request('/api/queues?accessible=true&includeOwn=true'))).json();
            expect(options.map((row: { id: string }) => row.id).sort()).toEqual([queue.itB, queue.front, queue.hrA].sort());
            const categories = await (await listCategories(request(`/api/categories?includeOwn=true&queueId=${queue.hrA}`))).json();
            expect(categories.map((row: { id: string }) => row.id)).toEqual([category.payroll]);
            const actor = { id: userId, role: 'AGENT' as const };
            await expect(addAssignee(actor, id, userId, 1)).rejects.toMatchObject({ status: 403 });
            expect((await escalate(request('/x', { body: { expectedVersion: 1 } }), params(id))).status).toBe(403);
            await db.ticketAssignee.create({ data: { ticketId: id, userId: people.deptAdmin.id, assignedById: people.superAdmin.id } });
            const assignments = await listAssignments(actor, id);
            expect(assignments[0].user.name).toBe('deptAdmin');
            expect(assignments[0].user).not.toHaveProperty('email');
        } finally {
            await db.ticket.deleteMany({ where: { requesterId: userId } });
            await db.user.delete({ where: { id: userId } });
        }
    });

    it('shows public and granted form shortcuts, but does not expose private tags or closed categories', async () => {
        as('categoryAgent');
        const links = [['front', 'general'], ['itA', 'auth'], ['itA', 'retired'], ['itA', 'hardware'], ['hrA', 'payroll'], ['itB', 'network']]
            .map(([q, c]) => ({ type: 'ticket_form', title: c, queueId: queue[q], categoryId: category[c] }));
        await db.appSetting.createMany({ data: [
            { key: 'feature_dashboard_links_enabled', value: 'true' },
            { key: 'dashboard_links', value: JSON.stringify(links) },
        ] });
        try {
            const result = await (await dashboard()).json();
            expect(result.customLinks.map((link: { title: string }) => link.title)).toEqual(['general', 'auth', 'payroll']);
            expect((await listTags(request(`/api/tags?queueId=${queue.itB}&categoryId=${category.network}`))).status).toBe(403);
        } finally {
            await db.appSetting.deleteMany({ where: { key: { in: ['feature_dashboard_links_enabled', 'dashboard_links'] } } });
        }
    });

    it.each([['orgAdmin', 'hrA', 'payroll'], ['orgGroupAdmin', 'itB', 'network'], ['categoryAgent', 'itA', 'auth']])(
        'allows %s to read internal notes on their own requests only inside their actual grants', async (name, department, filed) => {
            as(name);
            for (const [q, c, handles] of [[department, filed, true], ['front', 'general', false]] as const) {
                const response = await createTicket(request('/api/tickets', { body: { queueId: queue[q], categoryId: category[c], title: 'Personal', description: 'Body', priority: 'NORMAL' } }));
                expect(response.status).toBe(201);
                const { id } = await response.json();
                try {
                    await db.timelineEvent.create({ data: { ticketId: id, userId: people.superAdmin.id, type: 'INTERNAL_NOTE', content: 'Staff only' } });
                    const detail = await (await ticketDetail(request('/x'), params(id))).json();
                    expect(detail.canHandle).toBe(handles);
                    expect(detail.timeline.some((event: { type: string }) => event.type === 'INTERNAL_NOTE')).toBe(handles);
                    if (handles && name === 'categoryAgent') {
                        await db.ticket.update({ where: { id }, data: { categoryId: category.hardware } });
                        const moved = await (await ticketDetail(request('/x'), params(id))).json();
                        expect(moved.canHandle).toBe(false);
                        expect(moved.timeline.some((event: { type: string }) => event.type === 'INTERNAL_NOTE')).toBe(false);
                    }
                } finally {
                    await db.ticket.delete({ where: { id } });
                }
            }
        });

    it('assigns and reclassifies only among people who can take the ticket', async () => {
        const created = await newTicket('moving', ['itA', 'auth']);
        as('deptAgent');
        const found = async (filed: string) => (await (await searchUsers(request(`/api/users/search?kind=assignee&queueId=${queue.itA}&categoryId=${filed}`))).json()).map((user: Person) => user.name);
        expect(await found(category.auth)).toEqual(['categoryAgent', 'deptAdmin', 'deptAgent', 'mixedAgent', 'orgAdmin', 'superAdmin']);
        expect(await found('')).toEqual(['deptAgent', 'orgAdmin', 'superAdmin']);
        const actor = people.deptAgent;
        await expect(addAssignee(actor, created.id, people.categoryGroupAgent.id, 1)).rejects.toMatchObject({ status: 400 });
        await expect(addAssignee(actor, created.id, people.disabledAgent.id, 1)).rejects.toMatchObject({ status: 400 });
        await addAssignee(actor, created.id, people.categoryAgent.id, 1);
        await expect(replaceAssignmentSet(people.orgAdmin, created.id, [people.orgGroupAdmin.id], 2)).rejects.toMatchObject({ status: 400 });

        const move = (body: object) => patchTicket(request(`/api/tickets/${created.id}`, { method: 'PATCH', body: { expectedVersion: 2, ...body } }), params(created.id));
        // The category alone changes who may see the ticket, so it is checked like a department move.
        expect((await move({ categoryId: category.m365 })).status).toBe(409);
        expect((await move({ queueId: queue.hrA, categoryId: category.payroll })).status).toBe(403);
        await db.ticketAssignee.deleteMany({ where: { ticketId: created.id } });
        expect((await move({ categoryId: category.m365 })).status).toBe(200);

        // A racing assignment and move cannot both win: they share the ticket version.
        const race = await newTicket('race', ['itA', 'auth']);
        const [assigned, moved] = await Promise.allSettled([
            addAssignee(actor, race.id, people.categoryAgent.id, 1),
            patchTicket(request(`/api/tickets/${race.id}`, { method: 'PATCH', body: { expectedVersion: 1, categoryId: category.m365 } }), params(race.id)),
        ]);
        const movedOk = moved.status === 'fulfilled' && moved.value.status === 200;
        expect(Number(assigned.status === 'fulfilled') + Number(movedOk)).toBe(1);
        await db.ticket.deleteMany({ where: { id: { in: [created.id, race.id] } } });
    });

    it('keeps people of different categories apart', async () => {
        const card = async (viewer: string, subject: string) => { as(viewer); return (await personCard(request(`/api/users/${people[subject].id}/card`), params(people[subject].id))).status; };
        expect(await card('categoryAgent', 'categoryGroupAgent')).toBe(404);
        expect(await card('categoryAgent', 'mixedAgent')).toBe(200);
        expect(await card('categoryAgent', 'deptAgent')).toBe(200);
        expect(await card('categoryAgent', 'orgGroupAdmin')).toBe(404);
        // The requester has eleven open tickets; only the reachable ones are counted.
        as('categoryAgent');
        const requester = await (await personCard(request(`/api/users/${people.requester.id}/card?ticketId=${ticket.auth}`), params(people.requester.id))).json();
        expect(requester.openRequests).toBe(2);
        const staff = (await (await directory(request('/api/users'))).json()) as Array<Person & { categoryMemberships?: unknown }>;
        expect(staff.map((user) => user.name).sort()).toEqual(['categoryAgent', 'deptAdmin', 'deptAgent', 'disabledAgent', 'mixedAgent', 'orgAdmin', 'superAdmin']);
        expect(staff.some((user) => 'categoryMemberships' in user)).toBe(false);
        // deptAdmin administers HR, which this category agent of IT cannot reach: that grant stays hidden.
        const memberships = (name: string) => (staff.find((user) => user.name === name) as unknown as { queueMemberships: Array<{ queueId: string }> }).queueMemberships.map(({ queueId }) => queueId);
        expect(memberships('deptAdmin')).toEqual([]);
        expect(memberships('deptAgent')).toEqual([queue.itA]);
        expect(await (await searchUsers(request('/api/users/search?kind=assignee&q=categoryGroupAgent'))).json()).toEqual([]);
    });

    it('separates administering from handling', async () => {
        const administers = (name: string, department: string) => canAdministerQueue(people[name].id, people[name].role, queue[department]);
        expect([await administers('orgAdmin', 'itA'), await administers('orgAdmin', 'hrA'), await administers('orgAdmin', 'itB'), await administers('orgAdmin', 'front')]).toEqual([true, true, false, false]);
        expect([await administers('deptAdmin', 'hrA'), await administers('deptAdmin', 'itA')]).toEqual([true, false]);
        expect(await administers('agentWithAdminGrants', 'itA')).toBe(false);
        expect(await canModerateTicketConversation(people.deptAdmin, { queueId: queue.itA })).toBe(false);

        as('orgAdmin');
        expect((await listOrganizations()).status).toBe(403);
        expect((await patchOrganization(request('/api/organizations', { method: 'PATCH', body: { id: organization.b, administratorIds: [people.orgAdmin.id] } }))).status).toBe(403);
        const bulk = async (body: object) => (await bulkCategories(request('/api/categories/bulk', { body }))).status;
        expect(await bulk({ action: 'archive', ids: [category.auth] })).toBe(403);
        expect(await bulk({ action: 'assign_template', ids: [category.network], templateId: null })).toBe(403);
        expect(await bulk({ action: 'assign_template', ids: [category.auth], templateId: null })).toBe(200);
        expect((await staffAccess(request('/x'), params(people.deptAgent.id))).status).toBe(403);

        const report = await performanceReport(people.deptAdmin.id, 'ADMIN', 'agents', 30, null);
        expect(report!.departments.map((department) => department.id)).toEqual([queue.hrA]);
        // Comparisons include agents of single categories, with only the work from their categories.
        const managed = await performanceReport(people.orgAdmin.id, 'ADMIN', 'agents', 30, null);
        expect(Object.fromEntries(managed!.agents.map((agent) => [agent.name, agent.active.OPEN])))
            .toEqual({ categoryAgent: 0, categoryGroupAgent: 0, deptAdmin: 0, deptAgent: 1, disabledAgent: 0, mixedAgent: 0 });
        expect(await performanceReport(people.deptAgent.id, 'AGENT', 'agents', 30, null)).toBeNull();
    });

    it('covers departments and categories added later', async () => {
        const later = await db.category.create({ data: { name: 'later', queueId: queue.itA } });
        const newcomer = await db.queue.create({ data: { name: 'Department later', organizationId: organization.a } });
        const can = (name: string, queueId: string, categoryId: string | null) => canAccessTicket(people[name].id, people[name].role, { requesterId: 'x', queueId, categoryId });
        expect([await can('deptAgent', queue.itA, later.id), await can('categoryAgent', queue.itA, later.id)]).toEqual([true, false]);
        expect([await can('orgAdmin', newcomer.id, null), await can('deptAgent', newcomer.id, null)]).toEqual([true, false]);
        await db.category.delete({ where: { id: later.id } });
        await db.queue.delete({ where: { id: newcomer.id } });
    });

    it('edits agent access in one step without touching other grants', async () => {
        const id = people.mixedAgent.id;
        as('superAdmin');
        const read = async () => (await staffAccess(request('/x'), params(id))).json();
        const before = await read();
        expect(before).toMatchObject({ grants: { departmentIds: [], categoryIds: [category.auth] }, groups: [{ name: 'Human resources', departmentIds: [queue.hrA] }] });
        expect(before.effective).toEqual([
            { id: queue.hrA, name: 'Department hrA', categories: null },
            { id: queue.itA, name: 'Department itA', categories: [{ id: category.auth, name: 'auth' }] },
        ]);
        const save = (grants: object, expected: object, target = id) => putStaffAccess(request('/x', { method: 'PUT', body: { grants, expected } }), params(target));
        const none = { departmentIds: [], categoryIds: [] };
        expect((await save(none, none)).status).toBe(409);
        expect((await save({ departmentIds: [queue.itA], categoryIds: [category.auth] }, before.grants)).status).toBe(400);
        expect((await save({ departmentIds: [], categoryIds: [category.auth, category.retired] }, before.grants)).status).toBe(400);
        expect((await save({ ...none, categoryIds: [organization.a] }, before.grants)).status).toBe(400);
        expect((await save(none, none, people.requester.id)).status).toBe(400);
        expect((await read()).grants).toEqual(before.grants);
        // The editor showed m365 under another department than its current one: nothing is saved.
        const stale = await putStaffAccess(request('/x', { method: 'PUT', body: {
            grants: { ...none, categoryIds: [category.m365] }, expected: before.grants, categoryDepartments: { [category.m365]: queue.hrA },
        } }), params(id));
        expect(stale.status).toBe(409);
        // Sent at all, the mapping has to name every chosen category.
        const partial = (categoryDepartments: object) => putStaffAccess(request('/x', { method: 'PUT', body: {
            grants: { ...none, categoryIds: [category.auth, category.m365] }, expected: before.grants, categoryDepartments,
        } }), params(id));
        for (const mapping of [{}, { [category.auth]: queue.itA }]) expect((await partial(mapping)).status).toBe(400);
        expect((await read()).grants).toEqual(before.grants);
        expect((await partial({ [category.auth]: queue.itA, [category.m365]: queue.itA })).status).toBe(200);
        expect((await save(before.grants, { ...none, categoryIds: [category.auth, category.m365] })).status).toBe(200);
        await db.auditLog.deleteMany({ where: { action: 'user.access_changed', entityId: id } });

        const held = await newTicket('held', ['itA', 'auth']);
        await db.ticketAssignee.create({ data: { ticketId: held.id, userId: id, assignedById: id } });
        const saved = await save({ departmentIds: [queue.itB], categoryIds: [category.m365] }, before.grants);
        expect(await saved.json()).toEqual({ unreachableAssignments: 1 });
        expect((await read()).effective.map((department: { name: string }) => department.name)).toEqual(['Department hrA', 'Department itA', 'Department itB']);
        expect(await db.auditLog.count({ where: { action: 'user.access_changed', entityId: id } })).toBe(1);

        // Losing the role removes direct grants for good; promoting again does not restore them.
        for (const role of ['USER', 'AGENT']) expect((await patchUser(request('/api/users', { method: 'PATCH', body: { userId: id, role } }))).status).toBe(200);
        expect((await read()).grants).toEqual(none);
        await db.ticket.delete({ where: { id: held.id } });
        await db.categoryMember.create({ data: { userId: id, categoryId: category.auth } });
    });

    it('stops everything when the last grant is removed', async () => {
        const { id } = people.categoryAgent;
        await db.ticketWatcher.create({ data: { ticketId: ticket.auth, userId: id } });
        await db.ticketAssignee.create({ data: { ticketId: ticket.auth, userId: id, assignedById: id } });
        const told = (key: string) => db.$transaction((tx) => ticketNotificationRecipients(ticket[key], people.superAdmin.id, tx));
        expect(await told('auth')).toContain(id);
        expect((await told('hardware')).sort()).toEqual([people.deptAgent.id, people.requester.id].sort());
        await db.categoryMember.deleteMany({ where: { userId: id } });
        as('categoryAgent');
        expect(await told('auth')).not.toContain(id);
        expect((await ticketDetail(request('/x'), params(ticket.auth))).status).toBe(403);
        expect((await (await listTickets(request('/api/tickets?view=my'))).json()).pagination.total).toBe(0);
        expect((await (await notifications()).json())).toMatchObject({ items: [], unreadCount: 0 });
        await db.categoryMember.createMany({ data: [category.auth, category.retired].map((categoryId) => ({ userId: id, categoryId })) });
    });

    it('never moves agents or tickets along with a category', async () => {
        as('superAdmin');
        const move = (id: string, queueId: string) => patchCategory(request('/api/categories', { method: 'PATCH', body: { id, queueId } }));
        expect((await move(category.auth, queue.hrA)).status).toBe(409);
        const spare = await db.category.create({ data: { name: 'spare', queueId: queue.itA, members: { create: { userId: people.categoryAgent.id } } } });
        expect(await (await move(spare.id, queue.hrA)).json()).toEqual({ error: 'Remove the agents of this category before moving it to another department' });
        await db.categoryMember.deleteMany({ where: { categoryId: spare.id } });

        const misplaced = async () => (await db.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM tickets t JOIN categories c ON c.id = t.category_id WHERE c.queue_id <> t.queue_id`)[0].count;
        const moveAway = async (tx: Prisma.TransactionClient) => { await lockCategories(tx, [spare.id]); await tx.category.update({ where: { id: spare.id }, data: { queueId: queue.hrA } }); };
        const file = () => createTicket(request('/api/tickets', { body: { title: 'Race', description: 'Body', priority: 'NORMAL', queueId: queue.itA, categoryId: spare.id } }));
        expect((await during(moveAway, file)).status).toBe(409);
        await db.category.update({ where: { id: spare.id }, data: { queueId: queue.itA } });

        const other = await newTicket('other', ['itA', 'auth']);
        const reclassify = () => patchTicket(request('/x', { method: 'PATCH', body: { expectedVersion: 1, categoryId: spare.id } }), params(other.id));
        expect((await during(moveAway, reclassify)).status).toBe(409);
        await db.category.update({ where: { id: spare.id }, data: { queueId: queue.itA } });

        // The other way round: the move waits for the ticket, then finds it.
        const refused = await during((tx) => tx.ticket.update({ where: { id: other.id }, data: { categoryId: spare.id } }), () => move(spare.id, queue.hrA));
        expect(refused.status).toBe(409);
        expect(await misplaced()).toBe(0);
        await db.ticket.delete({ where: { id: other.id } });
        await db.category.delete({ where: { id: spare.id } });
    }, 60_000);

    it('saves nothing on access that is being removed', async () => {
        const { id } = people.categoryAgent;
        const open = await newTicket('closing', ['itA', 'auth']);
        // What the access editor does: it holds the account, then removes the grants.
        const revoke = async (tx: Prisma.TransactionClient) => { await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`; await tx.categoryMember.deleteMany({ where: { userId: id } }); };
        const restore = () => db.categoryMember.createMany({ data: [category.auth, category.retired].map((categoryId) => ({ userId: id, categoryId })), skipDuplicates: true });
        const asAgent = async (start: () => Promise<Response>) => { as('categoryAgent'); try { return (await during(revoke, start)).status; } finally { await restore(); } };
        expect(await asAgent(() => patchTicket(request('/x', { method: 'PATCH', body: { expectedVersion: 1, priority: 'LOW' } }), params(open.id)))).toBe(403);
        expect(await asAgent(() => escalate(request('/x', { body: { expectedVersion: 1 } }), params(open.id)))).toBe(403);
        expect(await asAgent(() => createTicket(request('/api/tickets', { body: { title: 'Late', description: 'Body', priority: 'NORMAL', queueId: queue.itA, categoryId: category.auth } })))).toBe(403);
        const assign = () => addAssignee(people.deptAgent, open.id, id, 1).then(() => 'assigned', (error: { status: number }) => error.status);
        expect(await during(revoke, assign)).toBe(400);
        await restore();
        const disable = (tx: Prisma.TransactionClient) => tx.user.update({ where: { id }, data: { isActive: false } });
        expect(await during(disable, assign)).toBe(400);
        await db.user.update({ where: { id }, data: { isActive: true } });

        // A requester loses a private department while their ticket is being prepared.
        as('requester');
        const closeDepartment = async (tx: Prisma.TransactionClient) => { await tx.user.update({ where: { id: people.requester.id }, data: { updatedAt: new Date() } }); await tx.queueMember.deleteMany({ where: { userId: people.requester.id, role: 'requester' } }); };
        expect((await during(closeDepartment, () => createTicket(request('/api/tickets', { body: { title: 'Late', description: 'Body', priority: 'NORMAL', queueId: queue.hrA, categoryId: category.payroll } })))).status).toBe(403);
        await db.queueMember.create({ data: { userId: people.requester.id, queueId: queue.hrA, role: 'requester' } });

        expect(await db.ticket.findUniqueOrThrow({ where: { id: open.id } })).toMatchObject({ version: 1, priority: 'NORMAL', escalationLevel: 0 });
        expect(await db.ticketAssignee.count({ where: { ticketId: open.id } })).toBe(0);
        expect(await db.ticket.count({ where: { title: 'Late' } })).toBe(0);

        // The other way round: removing access waits for the assignment, then reports it.
        as('superAdmin');
        const grants = { departmentIds: [], categoryIds: [category.auth, category.retired] };
        const assignNow = async (tx: Prisma.TransactionClient) => { await holdAccounts(tx, [id]); await tx.ticketAssignee.create({ data: { ticketId: open.id, userId: id, assignedById: id } }); };
        const before = await db.ticketAssignee.count({ where: { userId: id, ticket: { status: 'OPEN' } } });
        const saved = await during(assignNow, () => putStaffAccess(request('/x', { method: 'PUT', body: { grants: { departmentIds: [], categoryIds: [] }, expected: grants } }), params(id)));
        expect(await saved.json()).toEqual({ unreachableAssignments: before + 1 });
        await restore();
        await db.ticket.delete({ where: { id: open.id } });
    }, 60_000);

    it('never withdraws a ticket that is being assigned', async () => {
        as('requester');
        for (let round = 0; round < 5; round += 1) {
            const contested = await newTicket(`contested-${round}`, ['itA', 'auth']);
            const [withdrawn, assigned] = await Promise.allSettled([
                withdrawTicket(request(`/api/tickets/${contested.id}?expectedVersion=1`, { method: 'DELETE', body: {} }), params(contested.id)),
                addAssignee(people.deptAgent, contested.id, people.categoryAgent.id, 1),
            ]);
            const withdrew = withdrawn.status === 'fulfilled' && withdrawn.value.status === 200;
            expect(Number(withdrew) + Number(assigned.status === 'fulfilled')).toBe(1);
            const stored = await db.ticket.findUniqueOrThrow({ where: { id: contested.id }, include: { assignments: true } });
            expect([stored.status === 'WITHDRAWN', stored.assignments.length]).toEqual([withdrew, withdrew ? 0 : 1]);
            await db.ticket.delete({ where: { id: contested.id } });
        }
    });

    it('checks a category that is being moved against its new department', async () => {
        const moving = await db.category.create({ data: { name: 'moving', queueId: queue.hrA } });
        const form = await db.ticketFormTemplate.findFirstOrThrow({ where: { isSystemDefault: true } });
        as('deptAdmin');
        const moveAway = async (tx: Prisma.TransactionClient) => { await lockCategories(tx, [moving.id]); await tx.category.update({ where: { id: moving.id }, data: { queueId: queue.itB } }); };
        const assign = () => bulkCategories(request('/api/categories/bulk', { body: { action: 'assign_template', ids: [moving.id], templateId: form.id } }));
        expect((await during(moveAway, assign)).status).toBe(403);
        expect((await db.category.findUniqueOrThrow({ where: { id: moving.id } })).templateId).toBeNull();
        await db.category.delete({ where: { id: moving.id } });
    });

    it('reviews a department before it changes organization and keeps used organizations', async () => {
        as('superAdmin');
        const enable = async (value: string) => (await patchSettings(request('/api/settings', { method: 'PATCH', body: { feature_organizations_enabled: value } }))).status;
        const create = () => createOrganization(request('/x', { body: { name: 'Organization c' } }));
        expect((await create()).status).toBe(409);
        expect(await enable('true')).toBe(200);
        const c = await (await create()).json();
        expect((await create()).status).toBe(409);

        const patch = (body: object) => patchOrganization(request('/api/organizations', { method: 'PATCH', body }));
        expect((await patch({ id: c.id, administratorIds: [people.deptAgent.id] })).status).toBe(400);
        // Already an agent of the department, so they could open its tickets before: the review must still show the administration they gain.
        const lead = await db.user.create({ data: {
            name: 'agentLead', email: 'agent-lead@example.test', normalizedEmail: 'agent-lead@example.test', role: 'ADMIN',
            queueMemberships: { create: { queueId: queue.itB, role: 'agent' } },
        } });
        expect((await patch({ id: c.id, administratorIds: [people.deptAdmin.id, lead.id] })).status).toBe(200);
        const asked = await patch({ id: c.id, departmentIds: [queue.itB] });
        expect(asked.status).toBe(409);
        const { code, review } = await asked.json();
        expect(code).toBe('REVIEW_REQUIRED');
        expect(review.departments).toEqual([{ id: queue.itB, name: 'Department itB', tickets: 2, from: 'Organization b', to: 'Organization c', gaining: ['agentLead', 'deptAdmin'], losing: ['orgGroupAdmin'] }]);
        expect((await db.queue.findUniqueOrThrow({ where: { id: queue.itB } })).organizationId).toBe(organization.b);
        // The confirmation is worthless once the outcome changes.
        await db.organizationMember.create({ data: { organizationId: c.id, userId: people.orgAdmin.id } });
        expect((await patch({ id: c.id, departmentIds: [queue.itB], reviewToken: review.token })).status).toBe(409);
        await db.organizationMember.deleteMany({ where: { organizationId: c.id, userId: people.orgAdmin.id } });
        expect((await patch({ id: c.id, departmentIds: [queue.itB], reviewToken: review.token })).status).toBe(200);
        expect(await canAdministerQueue(people.deptAdmin.id, 'ADMIN', queue.itB)).toBe(true);
        expect(await canAdministerQueue(people.orgGroupAdmin.id, 'ADMIN', queue.itB)).toBe(false);

        const remove = async (id: string) => (await deleteOrganization(request(`/api/organizations?id=${id}`, { method: 'DELETE', body: {} }))).status;
        expect(await remove(c.id)).toBe(409);
        expect(await enable('false')).toBe(409);
        const back = await (await patch({ id: organization.b, departmentIds: [queue.itB] })).json();
        expect((await patch({ id: organization.b, departmentIds: [queue.itB], reviewToken: back.review.token })).status).toBe(200);
        expect((await patch({ id: c.id, administratorIds: [] })).status).toBe(200);
        expect(await remove(c.id)).toBe(200);
        expect(await db.ticket.count({ where: { queueId: queue.itB } })).toBe(2);

        // With the feature off its page is hidden: what is left may be cleared, nothing may be added.
        await db.appSetting.update({ where: { key: 'feature_organizations_enabled' }, data: { value: 'false' } });
        try {
            expect((await patch({ id: organization.b, name: 'Renamed' })).status).toBe(409);
            expect((await patch({ id: organization.b, administratorIds: [people.deptAdmin.id] })).status).toBe(409);
            expect((await patch({ id: organization.b, administratorIds: [] })).status).toBe(200);
        } finally {
            await db.appSetting.update({ where: { key: 'feature_organizations_enabled' }, data: { value: 'true' } });
        }
    });

    it('creates no organization while the feature is being turned off', async () => {
        as('superAdmin');
        const feature = { key: 'feature_organizations_enabled' };
        await db.appSetting.upsert({ where: feature, update: { value: 'true' }, create: { ...feature, value: 'true' } });
        const create = () => createOrganization(request('/x', { body: { name: 'Too late' } }));
        const turnOff = async (tx: Prisma.TransactionClient) => { await lockOrganizations(tx); await tx.appSetting.update({ where: feature, data: { value: 'false' } }); };
        expect((await during(turnOff, create)).status).toBe(409);
        expect(await db.organization.count({ where: { name: 'Too late' } })).toBe(0);
        await db.appSetting.update({ where: feature, data: { value: 'true' } });
    });

    it('rejects grants the database does not know', async () => {
        await expect(db.categoryMember.create({ data: { userId: people.idleAgent.id, categoryId: category.auth, role: 'admin' } })).rejects.toThrow(/check/i);
        await expect(db.organizationMember.create({ data: { userId: people.idleAgent.id, organizationId: organization.a, role: 'agent' } })).rejects.toThrow(/check/i);
        await expect(db.organization.delete({ where: { id: organization.a } })).rejects.toThrow(/foreign key|violat/i);
    });
});
