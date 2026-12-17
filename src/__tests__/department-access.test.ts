import { randomUUID } from 'node:crypto';

const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockPrisma = {
    queue: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    queueMember: { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
    categoryMember: { deleteMany: jest.fn() },
    organizationMember: { deleteMany: jest.fn() },
    teamMember: { deleteMany: jest.fn() },
    appSetting: { findUnique: jest.fn() },
    category: { findMany: jest.fn() },
    tag: { findMany: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@/lib/people-privacy-server', () => ({ loadPrivacyContext: jest.fn(), staffDepartmentsByUser: jest.fn() }));

import { NextRequest } from 'next/server';
import { GET as getCategories } from '@/app/api/categories/route';
import { GET as getQueues } from '@/app/api/queues/route';
import { GET as getTags } from '@/app/api/tags/route';
import { GET as resolveForm } from '@/app/api/ticket-form/resolve/route';
import { GET as listUsers, PATCH as updateUser } from '@/app/api/users/route';
import { POST as bulkActivation } from '@/app/api/users/bulk-activation/route';
import { canRequestAt, requestableQueueWhere } from '@/lib/permissions';
import { createTicketFromResolvedTemplate } from '@/lib/tickets/create-ticket';

const PUBLIC = randomUUID(), PRIVATE = randomUUID(), TARGET = randomUUID();
const signIn = (role: string, id = 'person') => mockAuth.mockResolvedValue({ user: { id, role } });
const request = (path: string, init?: { method: string; body: unknown }) => new NextRequest(`http://localhost${path}`, init
    ? { method: init.method, body: JSON.stringify(init.body), headers: { 'Content-Type': 'application/json' } } : undefined);
const patchUser = (changes: object) => updateUser(request('/api/users', { method: 'PATCH', body: { userId: TARGET, ...changes } }));

beforeEach(() => {
    jest.resetAllMocks();
    mockPrisma.$transaction.mockImplementation((callback: (tx: typeof mockPrisma) => unknown) => callback(mockPrisma));
    mockPrisma.queueMember.findMany.mockResolvedValue([]);
    mockPrisma.queue.findMany.mockResolvedValue([]);
    mockPrisma.category.findMany.mockResolvedValue([]);
    mockPrisma.queue.findFirst.mockResolvedValue(null);
});

describe('who may request from a department', () => {
    it('uses the same rule for categories, tags, the form and ticket creation', async () => {
        signIn('USER');
        expect((await getCategories(request(`/api/categories?queueId=${PRIVATE}`))).status).toBe(403);
        expect((await getTags(request(`/api/tags?queueId=${PRIVATE}`))).status).toBe(403);
        expect((await resolveForm(request(`/api/ticket-form/resolve?queueId=${PRIVATE}`))).status).toBe(403);
        const actor = { id: 'person', email: 'p@example.com', role: 'USER' as const };
        await expect(createTicketFromResolvedTemplate({ source: 'web', actor, requester: actor, input: { queueId: PRIVATE, values: {} } as never })).rejects.toThrow('FORBIDDEN_QUEUE');
        for (const [query] of mockPrisma.queue.findFirst.mock.calls) expect(query.where).toEqual({ AND: [{ id: PRIVATE }, await requestableQueueWhere('person')] });
        expect(mockPrisma.queue.findFirst).toHaveBeenCalledTimes(4);
    });

    it('opens the department once access is granted', async () => {
        signIn('USER');
        mockPrisma.queue.findFirst.mockResolvedValue({ id: PRIVATE });
        mockPrisma.category.findMany.mockResolvedValue([{ id: 'c', queueId: PRIVATE, name: 'Access', description: null, templateId: 'hidden' }]);
        const response = await getCategories(request(`/api/categories?queueId=${PRIVATE}`));
        expect(await response.json()).toEqual([{ id: 'c', queueId: PRIVATE, name: 'Access', description: null }]);
    });

    it('lists only requestable departments and tags to requesters', async () => {
        signIn('USER');
        mockPrisma.queue.findMany.mockResolvedValue([]);
        mockPrisma.tag.findMany.mockResolvedValue([]);
        await getQueues(request('/api/queues?accessible=true&includeInactive=true'));
        expect(mockPrisma.queue.findMany.mock.calls[0][0].where).toEqual(await requestableQueueWhere('person'));
        await getTags(request('/api/tags'));
        expect(mockPrisma.tag.findMany.mock.calls[0][0].where.OR).toContainEqual({ scopes: { some: { queue: await requestableQueueWhere('person') } } });
    });

    it.each(['AGENT', 'ADMIN'] as const)('keeps requester forms available to %s without granting a private department by default', async (role) => {
        const here = { queueId: PRIVATE, categoryId: null };
        expect(await canRequestAt('agent', role, here)).toBe(false);
        mockPrisma.queue.findFirst.mockResolvedValue({ id: PRIVATE });
        expect(await canRequestAt('agent', role, here)).toBe(true);
        signIn(role, 'agent');
        expect((await getCategories(request(`/api/categories?requestable=true&queueId=${PRIVATE}`))).status).toBe(200);
        expect((await getCategories(request(`/api/categories?queueId=${PRIVATE}`))).status).toBe(403);
        mockPrisma.queue.findFirst.mockResolvedValue(null);
        expect((await resolveForm(request(`/api/ticket-form/resolve?queueId=${PRIVATE}&previewRole=SUPER_ADMIN`))).status).toBe(403);
    });
});

describe('granting access', () => {
    beforeEach(() => {
        signIn('SUPER_ADMIN', 'root');
        mockPrisma.user.findUnique.mockResolvedValue({ id: TARGET, role: 'USER', isActive: true, normalizedEmail: 'p@example.com' });
        mockPrisma.user.update.mockResolvedValue({ id: TARGET, role: 'USER', normalizedEmail: 'p@example.com' });
        mockPrisma.queue.count.mockResolvedValue(1);
    });

    it.each(['ADMIN', 'AGENT', 'USER'])('is refused to %s', async (role) => {
        signIn(role);
        expect((await patchUser({ requestQueueIds: [PRIVATE] })).status).toBe(403);
        expect(mockPrisma.queueMember.createMany).not.toHaveBeenCalled();
    });

    it('replaces requester memberships only and records the change', async () => {
        expect((await patchUser({ requestQueueIds: [PRIVATE] })).status).toBe(200);
        expect(mockPrisma.queueMember.deleteMany.mock.calls).toEqual([[{ where: { userId: TARGET, role: 'requester' } }]]);
        expect(mockPrisma.queueMember.createMany).toHaveBeenCalledWith({ data: [{ userId: TARGET, queueId: PRIVATE, role: 'requester' }] });
        expect(mockPrisma.user.update.mock.calls[0][0].data).toEqual({});
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ changes: ['requestQueueIds'], requestQueueIds: [PRIVATE] }) }));
    });

    it('refuses staff departments for a requester', async () => {
        expect((await patchUser({ queueIds: [PRIVATE] })).status).toBe(400);
        expect(mockPrisma.queueMember.createMany).not.toHaveBeenCalled();
    });

    it('rejects inactive departments and duplicates but allows independent request grants for staff', async () => {
        mockPrisma.queue.count.mockResolvedValue(0);
        expect((await patchUser({ requestQueueIds: [PRIVATE] })).status).toBe(400);
        expect((await patchUser({ requestQueueIds: [PRIVATE, PRIVATE] })).status).toBe(400);
        mockPrisma.queue.count.mockResolvedValue(1);
        expect((await patchUser({ role: 'AGENT', requestQueueIds: [PRIVATE] })).status).toBe(200);
        mockPrisma.user.findUnique.mockResolvedValue({ id: TARGET, role: 'AGENT', isActive: true, normalizedEmail: 'p@example.com' });
        expect((await patchUser({ requestQueueIds: [PRIVATE] })).status).toBe(200);
    });

    it('clears obsolete staff grants but preserves request access on promotion', async () => {
        await patchUser({ role: 'AGENT' });
        const dropped = () => mockPrisma.queueMember.deleteMany.mock.calls.map(([{ where }]) => where.role).sort();
        expect(dropped()).toEqual(['admin']);
        expect(mockPrisma.organizationMember.deleteMany).toHaveBeenCalledWith({ where: { userId: TARGET } });
        expect(mockPrisma.categoryMember.deleteMany).not.toHaveBeenCalled();
        mockPrisma.queueMember.deleteMany.mockClear();
        await patchUser({ role: 'USER' });
        expect(dropped()).toEqual(['admin', 'agent']);
        expect(mockPrisma.categoryMember.deleteMany).toHaveBeenCalledWith({ where: { userId: TARGET } });
        mockPrisma.queueMember.deleteMany.mockClear();
        await patchUser({ role: 'ADMIN' });
        expect(dropped()).toEqual([]);
    });
});

describe('filtering users by department', () => {
    const queue = { id: PUBLIC };
    const organization = { departments: { some: queue } };
    const inDepartment = { OR: [
        { queueMemberships: { some: { queue } } },
        { categoryMemberships: { some: { category: { queue } } } },
        { organizationMemberships: { some: { organization } } },
        { teamMemberships: { some: { team: { departments: { some: { use: 'OPEN_TICKETS', queue: { id: PUBLIC } } } } } } },
        { groupMemberships: { some: { group: { OR: [
            { queueAssignments: { some: { queue } } },
            { categoryAssignments: { some: { category: { queue } } } },
            { organizationAssignments: { some: { organization } } },
        ] } } } },
    ] };
    beforeEach(() => {
        signIn('SUPER_ADMIN', 'root');
        mockPrisma.user.findMany.mockResolvedValue([]);
        mockPrisma.user.count.mockResolvedValue(0);
    });

    it('combines the department with search and status, and rejects anything else', async () => {
        expect((await listUsers(request(`/api/users?page=1&limit=25&q=ann&status=active&department=${PUBLIC}`))).status).toBe(200);
        expect(mockPrisma.user.findMany.mock.calls[0][0].where).toMatchObject({ isActive: true, AND: [inDepartment] });
        expect((await listUsers(request('/api/users?page=1&limit=25&department=everything'))).status).toBe(400);
        signIn('ADMIN');
        expect((await listUsers(request(`/api/users?department=${PUBLIC}`))).status).toBe(403);
    });

    it('enables only the accounts the filter shows', async () => {
        await bulkActivation(request('/api/users/bulk-activation', { method: 'POST', body: { isActive: true, filter: { status: 'inactive', department: PUBLIC } } }));
        expect(mockPrisma.user.findMany.mock.calls[0][0].where).toEqual({ AND: [{ isActive: false, AND: [inDepartment] }, { isActive: false }] });
    });
});
