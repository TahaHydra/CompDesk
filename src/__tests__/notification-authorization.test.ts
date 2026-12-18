const mockAuth = jest.fn();
const mockScope = jest.fn();
const mockPrisma = {
    ticketReminder: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    appSetting: { findUnique: jest.fn(), upsert: jest.fn() },
    timelineEvent: { findMany: jest.fn(), count: jest.fn() },
};

jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), loadStaffScope: mockScope }));

import { GET as getNotifications } from '@/app/api/notifications/route';
import { internalNoteInvolvementWhere, ticketInvolvementWhere } from '@/lib/tickets/notification-recipients';
import { departmentScope, GLOBAL_SCOPE } from './helpers/staff-scope';

describe('notification authorization', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockPrisma.appSetting.findUnique.mockResolvedValue(null);
        mockPrisma.timelineEvent.findMany.mockResolvedValue([]);
        mockPrisma.timelineEvent.count.mockResolvedValue(0);
        mockScope.mockResolvedValue(departmentScope());
    });

    // Each branch of the feed: the events of tickets the person may open, limited to those they are involved in.
    const branches = () => mockPrisma.timelineEvent.findMany.mock.calls[0][0].where.OR as Array<{ type: unknown; ticket: { AND: unknown[] } }>;

    it('excludes internal notes from end-user notification queries', async () => {
        mockAuth.mockResolvedValue({
            user: { id: 'user-id', email: 'user@example.com', name: 'User', role: 'USER', groupIds: [] },
        });
        const response = await getNotifications();
        expect(response.status).toBe(200);
        expect(mockPrisma.timelineEvent.findMany.mock.calls[0][0].where.userId).toEqual({ not: 'user-id' });
        expect(branches()).toEqual([{ type: { not: 'INTERNAL_NOTE' }, ticket: { AND: [{ requesterId: 'user-id' }, ticketInvolvementWhere('user-id')] } }]);
    });

    it('limits department-administrator notifications to their departments and their own tickets', async () => {
        mockAuth.mockResolvedValue({
            user: { id: 'admin-id', email: 'admin@example.com', name: 'Admin', role: 'ADMIN', groupIds: [] },
        });
        mockScope.mockResolvedValue(departmentScope('queue-1', 'queue-2'));
        await getNotifications();
        const departments = { queueId: { in: ['queue-1', 'queue-2'] } };
        expect(branches()[0].ticket.AND[0]).toEqual({ OR: [{ requesterId: 'admin-id' }, departments] });
        expect(branches()[1].ticket.AND[0]).toEqual(departments);
    });

    it('tells staff only about tickets they requested, are assigned to or follow, whatever they can open', async () => {
        mockAuth.mockResolvedValue({
            user: { id: 'agent-id', email: 'agent@example.com', name: 'Agent', role: 'AGENT', groupIds: [] },
        });
        mockScope.mockResolvedValue(departmentScope('queue-1'));
        await getNotifications();
        expect(branches()).toEqual([
            { type: { not: 'INTERNAL_NOTE' }, ticket: { AND: [{ OR: [{ requesterId: 'agent-id' }, { queueId: { in: ['queue-1'] } }] }, ticketInvolvementWhere('agent-id')] } },
            // Internal notes: assigned, or followed without being the requester.
            { type: 'INTERNAL_NOTE', ticket: { AND: [{ queueId: { in: ['queue-1'] } }, internalNoteInvolvementWhere('agent-id')] } },
        ]);
        expect(internalNoteInvolvementWhere('agent-id')).toEqual({ OR: [
            { assignments: { some: { userId: 'agent-id' } } },
            { requesterId: { not: 'agent-id' }, watchers: { some: { userId: 'agent-id' } } },
        ] });
    });

    it('counts all unread events independently of the 20-item display limit', async () => {
        mockAuth.mockResolvedValue({
            user: { id: 'super-id', email: 'super@example.com', name: 'Super', role: 'SUPER_ADMIN', groupIds: [] },
        });
        mockScope.mockResolvedValue(GLOBAL_SCOPE);
        mockPrisma.timelineEvent.count.mockResolvedValue(65);
        const response = await getNotifications();
        expect(response.status).toBe(200);
        expect((await response.json()).unreadCount).toBe(65);
        expect(mockPrisma.timelineEvent.count).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ createdAt: { gt: expect.any(Date) } }),
        }));
    });

    it('does not disclose a tombstoned comment to its requester through notifications', async () => {
        mockAuth.mockResolvedValue({ user: { id: 'requester', role: 'USER' } });
        mockPrisma.timelineEvent.findMany.mockResolvedValue([{
            id: 'removed', type: 'COMMENT', content: 'removed-sensitive-comment', deletedAt: new Date(),
            createdAt: new Date(), notificationReads: [], user: { name: 'Agent' }, ticket: { id: 'ticket', key: 'TCK-1', title: 'Title' },
        }]);
        const response = await getNotifications();
        expect(response.status).toBe(200);
        expect(await response.text()).not.toContain('removed-sensitive-comment');
    });
});
