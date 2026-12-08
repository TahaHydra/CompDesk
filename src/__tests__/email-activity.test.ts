import { NextRequest } from 'next/server';
import { GET } from '@/app/api/email-activity/route';

const mockAuth = jest.fn();
const mockFind = jest.fn();
jest.mock('@/lib/auth', () => ({ auth: () => mockAuth() }));
jest.mock('@/lib/prisma', () => ({ prisma: { emailDelivery: { findMany: (...args: unknown[]) => mockFind(...args) } } }));

beforeEach(() => {
    mockFind.mockReset();
    mockAuth.mockResolvedValue({ user: { role: 'SUPER_ADMIN' } });
});

it('denies department admins before touching the delivery table', async () => {
    mockAuth.mockResolvedValue({ user: { role: 'ADMIN' } });
    const response = await GET(new NextRequest('http://localhost/api/email-activity?view=history'));
    expect(response.status).toBe(403);
    expect(mockFind).not.toHaveBeenCalled();
});

it('limits the delivery history to safe, explicitly selected columns', async () => {
    mockFind.mockImplementation(({ select }) => [{
        id: 'mail',
        ...(select.recipient ? { recipient: { email: 'private@example.com' } } : {}),
        ...(select.timelineIds ? { timelineIds: ['private'] } : {}),
        ...(select.ticket ? { ticket: { id: 'ticket', key: 'TCK-1' } } : {}),
    }]);
    const response = await GET(new NextRequest('http://localhost/api/email-activity?view=history'));
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ items: [{ id: 'mail', ticket: { id: 'ticket', key: 'TCK-1' } }], hasMore: false });
});

it('combines provider and outcome filters for email history', async () => {
    mockFind.mockResolvedValue([]);
    const response = await GET(new NextRequest('http://localhost/api/email-activity?view=history&state=FAILED&provider=smtp'));
    expect(response.status).toBe(200);
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({
        where: { provider: 'smtp', state: 'FAILED', finishedAt: { not: null } },
    }));
});

it('filters queue dates by scheduled attempt and pages after ticket and event filtering', async () => {
    mockFind.mockResolvedValue(Array.from({ length: 26 }, (_, index) => ({ id: String(index) })));
    const response = await GET(new NextRequest('http://localhost/api/email-activity?view=queue&page=2&event=PUBLIC_COMMENT&state=RETRYING&ticket=demo001&dateFrom=2026-12-08'));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({ hasMore: true });
    expect(payload.items).toHaveLength(25);
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({
        where: {
            state: 'RETRYING', event: 'PUBLIC_COMMENT',
            ticket: { is: { key: { contains: 'demo001', mode: 'insensitive' } } },
            nextAttemptAt: { gte: new Date('2026-12-08T00:00:00Z') },
        },
        skip: 25,
        take: 26,
    }));
});

it('searches email delivery status labels and sorts the results before paging', async () => {
    mockFind.mockResolvedValue([]);
    const response = await GET(new NextRequest('http://localhost/api/email-activity?view=history&search=accepted&sort=date&direction=asc&page=2'));
    expect(response.status).toBe(200);
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ OR: expect.arrayContaining([
            { ticket: { is: { key: { contains: 'accepted', mode: 'insensitive' } } } },
            { state: { in: ['ACCEPTED'] } },
        ]) }),
        orderBy: [{ finishedAt: 'asc' }, { id: 'desc' }],
        skip: 25,
    }));
});

it('allows paging past 5,000 retained deliveries', async () => {
    mockFind.mockResolvedValue(Array.from({ length: 26 }, (_, index) => ({ id: String(index) })));
    const response = await GET(new NextRequest('http://localhost/api/email-activity?view=history&page=201'));
    expect(response.status).toBe(200);
    expect((await response.json()).hasMore).toBe(true);
    expect(mockFind).toHaveBeenCalledWith(expect.objectContaining({ skip: 5000, take: 26 }));
});
