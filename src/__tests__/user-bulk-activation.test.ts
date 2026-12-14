const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockPrisma = {
    user: { findMany: jest.fn(), count: jest.fn(), updateMany: jest.fn() },
    $executeRaw: jest.fn(), $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/users/bulk-activation/route';
import { userListWhere } from '@/lib/user-list-filter';

const ids = ['550e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440001', '550e8400-e29b-41d4-a716-446655440002'];
const send = (body: unknown) => POST(new NextRequest('http://localhost/api/users/bulk-activation', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: ids[0], role: 'SUPER_ADMIN' } });
    mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
    mockPrisma.user.updateMany.mockImplementation(async ({ where }: any) => ({ count: where.id.in.length }));
});

test('only super admins can change activation in bulk', async () => {
    mockAuth.mockResolvedValue({ user: { id: ids[0], role: 'ADMIN' } });
    expect((await send({ isActive: true, ids })).status).toBe(403);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
});

test('requires exactly one of ids or a filter', async () => {
    expect((await send({ isActive: true })).status).toBe(400);
    expect((await send({ isActive: true, ids, filter: { status: 'inactive' } })).status).toBe(400);
});

test('enabling by filter uses the list search and skips placeholder addresses', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
        { id: ids[1], role: 'USER', email: 'jane@example.org' },
        { id: ids[2], role: 'USER', email: 'glpi-12@glpi-migration.invalid' },
    ]);
    const response = await send({ isActive: true, filter: { q: 'jane', status: 'inactive' } });
    expect(await response.json()).toEqual({ updated: 1, skippedPlaceholderEmail: 1, skippedSelf: 0 });
    expect(mockPrisma.user.findMany.mock.calls[0][0].where).toEqual({ AND: [userListWhere('jane', 'inactive'), { isActive: false }] });
    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: { in: [ids[1]] }, isActive: false },
        data: expect.objectContaining({ isActive: true, sessionVersion: { increment: 1 } }),
    }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.bulk_activated', metadata: expect.objectContaining({ count: 1, userIds: [ids[1]] }) }));
});

test('disabling never includes your own account', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
        { id: ids[0], role: 'SUPER_ADMIN', email: 'me@example.org' },
        { id: ids[1], role: 'AGENT', email: 'agent@example.org' },
    ]);
    expect(await (await send({ isActive: false, ids })).json()).toEqual({ updated: 1, skippedPlaceholderEmail: 0, skippedSelf: 1 });
    expect(mockPrisma.user.updateMany.mock.calls[0][0].where.id.in).toEqual([ids[1]]);
});

test('disabling refuses to remove the last active super admin', async () => {
    mockPrisma.user.findMany.mockResolvedValue([{ id: ids[1], role: 'SUPER_ADMIN', email: 'other@example.org' }]);
    mockPrisma.user.count.mockResolvedValue(1);
    expect((await send({ isActive: false, ids: [ids[1]] })).status).toBe(409);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
});

test('list filter keeps the plain search shape and adds status only when asked', () => {
    expect(userListWhere('', 'all')).toEqual({});
    expect(userListWhere('', 'inactive')).toEqual({ isActive: false });
    expect(userListWhere('a_b', 'active')).toEqual({
        OR: [{ name: { contains: 'a\\_b', mode: 'insensitive' } }, { email: { contains: 'a\\_b', mode: 'insensitive' } }],
        isActive: true,
    });
});
