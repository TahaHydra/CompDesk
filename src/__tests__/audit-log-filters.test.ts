import { NextRequest } from 'next/server';
import { GET } from '@/app/api/audit-logs/route';

const mockAuth = jest.fn();
const mockFind = jest.fn();
const mockCount = jest.fn();
const mockOptions = jest.fn();
jest.mock('@/lib/auth', () => ({ auth: () => mockAuth() }));
jest.mock('@/lib/prisma', () => ({ prisma: {
    auditLog: { findMany: (...args: unknown[]) => mockFind(...args), count: (...args: unknown[]) => mockCount(...args) },
    $queryRaw: (...args: unknown[]) => mockOptions(...args),
} }));

beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { role: 'SUPER_ADMIN' } });
    mockFind.mockResolvedValue([]);
    mockCount.mockResolvedValue(0);
});

it('combines action, entity and inclusive UTC dates with actor search', async () => {
    const response = await GET(new NextRequest('http://localhost/api/audit-logs?action=auth.login&entity=auth&dateFrom=2026-12-01&dateTo=2026-12-08&search=admin'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
            action: 'auth.login',
            entity: 'auth',
            createdAt: { gte: new Date('2026-12-01T00:00:00Z'), lte: new Date('2026-12-08T23:59:59.999Z') },
            OR: expect.arrayContaining([{
                user: { is: { OR: [
                    { name: { contains: 'admin', mode: 'insensitive' } },
                    { email: { contains: 'admin', mode: 'insensitive' } },
                ] } },
            }]),
        }),
    }));
});

it.each([
    'dateFrom=2026-02-31',
    'dateFrom=2026-12-09&dateTo=2026-12-08',
    'page=abc',
])('rejects invalid filters before querying the database (%s)', async (params) => {
    const response = await GET(new NextRequest(`http://localhost/api/audit-logs?${params}`));
    expect(response.status).toBe(400);
    expect(mockFind).not.toHaveBeenCalled();
});

it('pages through a column-filtered audit result using that same filter for the count', async () => {
    mockCount.mockResolvedValue(53);
    mockFind.mockResolvedValue([{ id: 'later-match' }]);
    const response = await GET(new NextRequest('http://localhost/api/audit-logs?page=2&actor=Marie&ipAddress=10.1'));
    expect(await response.json()).toMatchObject({ pagination: { total: 53, page: 2, limit: 50, totalPages: 2 } });
    const where = {
        user: { is: { OR: [
            { name: { contains: 'Marie', mode: 'insensitive' } },
            { email: { contains: 'Marie', mode: 'insensitive' } },
        ] } },
        ipAddress: { contains: '10.1', mode: 'insensitive' },
    };
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 50, take: 50 }));
    expect(mockCount).toHaveBeenCalledWith({ where });
});

it('lists action and entity suggestions without returning audit rows', async () => {
    mockOptions.mockResolvedValue([{ actions: ['auth.login', 'auth.logout'], entities: ['auth'] }]);
    const response = await GET(new NextRequest('http://localhost/api/audit-logs?options=true'));
    expect(await response.json()).toEqual({ actions: ['auth.login', 'auth.logout'], entities: ['auth'] });
    expect(mockFind).not.toHaveBeenCalled();
});

it('sorts a filtered action group before taking the requested page', async () => {
    const response = await GET(new NextRequest('http://localhost/api/audit-logs?actionGroup=auth&entity=auth&sort=actor&direction=asc&page=2'));
    expect(response.status).toBe(200);
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({
        where: { action: { startsWith: 'auth.' }, entity: 'auth' },
        orderBy: [{ user: { name: 'asc' } }, { createdAt: 'desc' }, { id: 'desc' }],
        skip: 50,
    }));
});

it('treats SQL pattern characters as literal search text and preserves the page-size cap', async () => {
    const response = await GET(new NextRequest('http://localhost/api/audit-logs?search=95%25_team&limit=200'));
    expect(response.status).toBe(200);
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({
        take: 100,
        where: expect.objectContaining({ OR: expect.arrayContaining([
            { action: { contains: '95\\%\\_team', mode: 'insensitive' } },
        ]) }),
    }));
});
