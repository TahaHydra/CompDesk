const mockAuth = jest.fn();
const mockCreateDeliveries = jest.fn();
const mockPrisma = {
    ticket: { findUnique: jest.fn(), updateMany: jest.fn(), findUniqueOrThrow: jest.fn() },
    timelineEvent: { create: jest.fn() },
    ticketWatcher: { findMany: jest.fn() },
    ticketAssignee: { create: jest.fn() },
    user: { findMany: jest.fn(), findUnique: jest.fn() },
    appSetting: { findMany: jest.fn(), findUnique: jest.fn() },
    emailDelivery: { createMany: mockCreateDeliveries },
    $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/tickets/current-access', () => ({ holdAccounts: async (_tx: unknown, ids: string[]) => { const { user } = await mockAuth(); return new Map(ids.map((id) => [id, user.role])); } }));
jest.mock('@/lib/permissions', () => ({
    ...jest.requireActual('@/lib/permissions'),
    canAccessTicket: jest.fn().mockResolvedValue(true),
    canHandleTicketsAt: jest.fn().mockResolvedValue(true),
    canRequestAt: jest.fn().mockResolvedValue(true),
    isAgentRole: () => true,
}));
jest.mock('@/lib/api-dto', () => ({
    PUBLIC_REQUESTER_SELECT: {}, STAFF_USER_SELECT: {},
    assertApiResponseSafe: (value: unknown) => value, projectTicketFormForRole: (value: unknown) => value,
}));
jest.mock('@/lib/people-privacy-server', () => ({ loadPrivacyContext: jest.fn(), redactTicketPeople: (value: unknown) => value }));
jest.mock('@/lib/audit', () => ({ auditLog: jest.fn() }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/tickets/[id]/comments/route';
import { staffAtWhere } from '@/lib/permissions';
import { POST as escalate } from '@/app/api/tickets/[id]/escalate/route';

const person = (id: string, role: string) => ({ id, email: `${id}@example.com`, role, isActive: true });

beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: 'author', role: 'AGENT' } });
    mockPrisma.ticket.findUnique.mockResolvedValue({
        id: 'ticket', key: 'TCK-1', title: 'Title', requesterId: 'requester', queueId: 'current-department', categoryId: 'current-category',
        firstPublicResponseAt: new Date(), requester: { id: 'requester', email: 'requester@example.com' }, assignments: [],
    });
    mockPrisma.timelineEvent.create.mockResolvedValue({ id: 'comment' });
    mockPrisma.appSetting.findMany.mockResolvedValue([{ key: 'email_on_new_comment' }]);
    mockPrisma.$transaction.mockImplementation((callback) => callback(mockPrisma));
});

it('queues only recipients the current grants allow, whatever they watch or are assigned', async () => {
    // The database applies the rule; who matches it is covered in category-access-postgres.test.ts.
    mockPrisma.user.findMany.mockResolvedValue([person('requester', 'USER'), person('current-agent', 'AGENT')]);
    const response = await POST(new NextRequest('http://localhost/api/tickets/ticket/comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'Comment' }),
    }), { params: Promise.resolve({ id: 'ticket' }) });
    expect(response.status).toBe(201);
    const jobs = mockCreateDeliveries.mock.calls[0][0].data;
    expect(jobs.map((job: { recipientId: string }) => job.recipientId).sort()).toEqual(['current-agent', 'requester']);
    const { where } = mockPrisma.user.findMany.mock.calls[0][0];
    expect(where).toMatchObject({ isActive: true, id: { not: 'author' } });
    expect(where.AND[1]).toEqual({ OR: [{ id: 'requester', role: 'USER' }, staffAtWhere({ queueId: 'current-department', categoryId: 'current-category' })] });
    expect(jobs.find((job: { recipientId: string }) => job.recipientId === 'current-agent')).toEqual({
        event: 'PUBLIC_COMMENT', ticketId: 'ticket', recipientId: 'current-agent', timelineIds: ['comment'],
        createdAt: expect.any(Date), nextAttemptAt: expect.any(Date),
    });
});

it('queues internal notes for assigned and following staff only, never the requester', async () => {
    mockPrisma.user.findMany.mockResolvedValue([person('assigned-agent', 'AGENT')]);
    const response = await POST(new NextRequest('http://localhost/api/tickets/ticket/comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'Internal note', isInternal: true }),
    }), { params: Promise.resolve({ id: 'ticket' }) });
    expect(response.status).toBe(201);
    const { where } = mockPrisma.user.findMany.mock.calls[0][0];
    // Staff only, never the author, and the requester only when assigned.
    expect(where).toMatchObject({ isActive: true, id: { not: 'author' }, role: { not: 'USER' } });
    expect(where.AND).toEqual([
        { OR: [
            { ticketAssignments: { some: { ticketId: 'ticket' } } },
            { id: { not: 'requester' }, watchedTickets: { some: { ticketId: 'ticket' } } },
        ] },
        staffAtWhere({ queueId: 'current-department', categoryId: 'current-category' }),
    ]);
    const jobs = mockCreateDeliveries.mock.calls[0][0].data;
    expect(jobs).toEqual([expect.objectContaining({ event: 'INTERNAL_NOTE', recipientId: 'assigned-agent', timelineIds: ['comment'] })]);
});

it('records a skipped public reply when the dedicated email preference is disabled', async () => {
    mockPrisma.user.findMany.mockResolvedValue([person('requester', 'USER')]);
    mockPrisma.appSetting.findMany.mockResolvedValue([]);
    const response = await POST(new NextRequest('http://localhost/api/tickets/ticket/comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'Comment' }),
    }), { params: Promise.resolve({ id: 'ticket' }) });
    expect(response.status).toBe(201);
    expect(mockPrisma.appSetting.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { key: { in: ['email_on_new_comment'] }, value: 'true' },
    }));
    expect(mockCreateDeliveries).toHaveBeenCalledWith({ data: [expect.objectContaining({
        state: 'SKIPPED', reason: 'NOTIFICATION_DISABLED', timelineIds: [],
    })] });
});

it.each([
    ['Customer outage', 'Customer outage', true],
    [undefined, 'Ticket escalated to level 1', false],
])('stores the escalation level and whether a reason was typed for the notification (%s)', async (reason, content, reasonProvided) => {
    mockPrisma.ticket.findUnique.mockResolvedValue({
        id: 'ticket', key: 'TCK-1', title: 'Title', requesterId: 'requester', queueId: 'current-department',
        version: 1, status: 'OPEN', escalationLevel: 0, priority: 'HIGH', assignments: [],
    });
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'escalation-agent', name: 'Agent', role: 'AGENT', isActive: true });
    mockPrisma.ticket.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.ticket.findUniqueOrThrow.mockResolvedValue({ id: 'ticket' });
    mockPrisma.timelineEvent.create.mockResolvedValue({ id: 'escalation' });
    mockPrisma.appSetting.findMany.mockResolvedValue([{ key: 'email_on_ticket_updated' }]);
    const response = await escalate(new NextRequest('http://localhost/api/tickets/ticket/escalate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ escalateToId: '33333333-3333-4333-8333-333333333333', reason, expectedVersion: 1 }),
    }), { params: Promise.resolve({ id: 'ticket' }) });
    expect(response.status).toBe(200);
    expect(mockPrisma.timelineEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        type: 'ESCALATED', content, metadata: expect.objectContaining({ level: 1, reasonProvided }),
    }) });
    expect(mockCreateDeliveries).toHaveBeenCalledWith({ data: [expect.objectContaining({
        event: 'TICKET_ESCALATED', recipientId: 'escalation-agent', timelineIds: ['escalation'],
    })] });
});
