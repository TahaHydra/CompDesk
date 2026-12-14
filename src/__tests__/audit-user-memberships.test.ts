const mockAuth = jest.fn();
const mockPrisma = {
    user: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
    queue: { count: jest.fn() }, queueMember: { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
    categoryMember: { count: jest.fn() },
    $executeRaw: jest.fn(), $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/audit', () => ({ auditLog: jest.fn() }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));
jest.mock('@/lib/login-throttle', () => ({ clearLoginFailures: jest.fn() }));
jest.mock('@/lib/permissions', () => ({ isAgentRole: () => true }));
import { NextRequest } from 'next/server';
import { GET, PATCH } from '@/app/api/users/route';
const userId = '550e8400-e29b-41d4-a716-446655440000';
const archivedId = '550e8400-e29b-41d4-a716-446655440001';
const activeId = '550e8400-e29b-41d4-a716-446655440002';
beforeEach(() => {
    jest.clearAllMocks(); mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
    mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
    mockPrisma.user.findUnique.mockResolvedValue({ id: userId, role: 'AGENT', isActive: true });
    mockPrisma.user.update.mockResolvedValue({ id: userId, role: 'AGENT' });
    mockPrisma.queueMember.findMany.mockResolvedValue([{ queueId: archivedId }]);
    mockPrisma.queue.count.mockResolvedValue(1);
    mockPrisma.categoryMember.count.mockResolvedValue(0);
});
function update(queueIds: string[]) { return PATCH(new NextRequest('http://localhost/api/users', { method: 'PATCH', body: JSON.stringify({ userId, queueIds }), headers: { 'Content-Type': 'application/json' } })); }
test('directory projects membership role so agent and administration access remain distinct', async () => {
    mockPrisma.user.findMany.mockResolvedValue([]);
    expect(await (await GET(new NextRequest('http://localhost/api/users'))).json()).toEqual([]);
    expect(mockPrisma.user.findMany.mock.calls[0][0].select.queueMemberships.select.role).toBe(true);
});
test('only super admins can search the paginated management directory, without exposing password hashes', async () => {
    const request = (query: string) => GET(new NextRequest('http://localhost/api/users?' + query));
    mockPrisma.user.findMany.mockResolvedValue([{ id: userId, name: 'Taylor', passwordHash: 'secret' }]);
    mockPrisma.user.count.mockResolvedValue(31);
    const result = await request('page=2&limit=25&q=Taylor');
    expect(await result.json()).toEqual({ users: [{ id: userId, name: 'Taylor', loginMethod: 'Local', hasPassword: true }], total: 31 });
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
        skip: 25, take: 25, orderBy: [{ name: 'asc' }, { id: 'asc' }],
        where: { OR: [{ name: { contains: 'Taylor', mode: 'insensitive' } }, { email: { contains: 'Taylor', mode: 'insensitive' } }] },
    }));
    expect((await request('page=0')).status).toBe(400);
    expect((await request('page=1&limit=999')).status).toBe(400);
    mockAuth.mockResolvedValue({ user: { id: 'staff', role: 'ADMIN' } });
    expect((await request('page=1&q=Taylor')).status).toBe(403);
    expect(mockPrisma.user.count).toHaveBeenCalledTimes(1);
});
test('existing archived membership can remain while another assignment is changed', async () => {
    const response = await update([archivedId, activeId]);
    expect(response.status).toBe(200);
    expect(mockPrisma.queue.count).toHaveBeenCalledWith({ where: { id: { in: [activeId] }, isActive: true } });
});
test('a whole department is refused beside selected categories of the same department', async () => {
    mockPrisma.categoryMember.count.mockResolvedValue(1);
    const response = await update([activeId]);
    expect(response.status).toBe(400);
    expect(mockPrisma.categoryMember.count).toHaveBeenCalledWith({ where: { userId, category: { queueId: { in: [activeId] } } } });
    expect(mockPrisma.queueMember.createMany).not.toHaveBeenCalled();
});
test('archived agent membership can be removed and replaced with an active one', async () => {
    expect((await update([activeId])).status).toBe(200);
    expect(mockPrisma.queueMember.createMany).toHaveBeenCalledWith({ data: [{ userId, queueId: activeId, role: 'agent' }] });
});
test('new inactive memberships are rejected even when another archived assignment already exists', async () => {
    mockPrisma.queue.count.mockResolvedValue(0);
    expect((await update([activeId])).status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
});
