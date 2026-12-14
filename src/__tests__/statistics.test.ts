const mockAuth = jest.fn();
const mockPrisma = {
    queue: { findMany: jest.fn() },
    queueGroup: { findMany: jest.fn() },
    queueMember: { findMany: jest.fn() },
    ticket: { groupBy: jest.fn() },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn((queries) => Promise.all(queries)),
};

jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/audit', () => ({ auditLog: jest.fn() }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/statistics/route';
import { auditLog } from '@/lib/audit';
import { strFromU8, unzipSync } from 'fflate';
import { activityBuckets, durationLabel, statisticsStart, statisticsWindow, ticketListHref } from '@/lib/statistics';

function request(query = '') {
    return GET(new NextRequest('http://localhost/api/statistics?' + query));
}

function signIn(role: string) {
    mockAuth.mockResolvedValue({ user: { id: 'alice', role } });
}

describe('statistics access', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        signIn('USER');
        mockPrisma.queueMember.findMany.mockResolvedValue([]);
        mockPrisma.queueGroup.findMany.mockResolvedValue([]);
        mockPrisma.queue.findMany.mockResolvedValue([]);
        mockPrisma.ticket.groupBy.mockResolvedValue([]);
        mockPrisma.$queryRaw.mockResolvedValue([]);
    });

    it('requires a valid identity and a known role', async () => {
        mockAuth.mockResolvedValue(null);
        expect((await request()).status).toBe(401);
        signIn('UNKNOWN');
        expect((await request()).status).toBe(403);
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    });

    it.each(['AGENT', 'USER'])('blocks comparison exports for %s before querying the report', async (role) => {
        signIn(role);
        for (const format of ['csv', 'xlsx']) {
            const result = await request('report=agents&format=' + format);
            expect(result.status).toBe(403);
            expect(result.headers.get('Cache-Control')).toContain('no-store');
        }
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('rechecks managed departments, keeps the selected cohort and exports all matching pages', async () => {
        signIn('ADMIN');
        mockPrisma.queueMember.findMany.mockResolvedValue([{ queueId: 'it' }]);
        mockPrisma.queue.findMany.mockResolvedValue([{ id: 'it', name: 'Support' }]);
        expect((await request('report=agents&format=xlsx&queueId=finance')).status).toBe(403);
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        const agents = Array.from({ length: 32 }, (_, i) => ({
            id: 'private-id-' + i, name: i === 0 ? '  =1+1' : 'René, "Test" ' + i,
            active: { OPEN: 2, NEW: 1, PENDING_USER: 0, PENDING_AGENT: 0 }, replies: 4, answered: 3, resolved: 2,
            responseSeconds: 0, resolutionSeconds: null, responses: 3, resolutions: 0,
        }));
        mockPrisma.$queryRaw.mockResolvedValue([{ agents, total: agents.length }]);
        const url = 'report=agents&year=2024&queueId=it&activity=resolved&language=fr&format=';
        const csv = await request(url + 'csv');
        expect(csv.status).toBe(200);
        expect(csv.headers.get('Content-Type')).toContain('text/csv');
        expect(csv.headers.get('Cache-Control')).toContain('no-store');
        const text = await csv.text();
        expect(text.trimEnd().split('\r\n')).toHaveLength(33);
        expect(text).toContain("'  =1+1");
        expect(text).toContain('René, ""Test"" 31');
        expect(text).not.toContain('private-id-');
        const file = await request(url + 'xlsx');
        expect(file.headers.get('Content-Disposition')).toMatch(/attachment.*2024-01-01.*2024-12-31.*xlsx/);
        const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
        const sheet = strFromU8(entries['xl/worksheets/sheet1.xml']);
        expect(sheet).toContain('Tickets résolus');
        expect(sheet).toContain('autoFilter ref="A4:I36"');
        expect(sheet).toContain('state="frozen"');
        expect(sheet).toContain('=1+1');
        expect(sheet).not.toMatch(/<f[ >]|private-id-/);
        expect(sheet).toMatch(/<c r="F5"[^>]*><v>0<\/v>/);
        expect(sheet).not.toMatch(/<c r="H5"[^>]*><v>/);
        expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'statistics.agents_exported',
            metadata: expect.objectContaining({ format: 'xlsx', rows: 32 }) }));
        await request('report=agents&format=csv&selected=selected01,selected02');
        expect(mockPrisma.$queryRaw.mock.calls.at(-1)[0].values).toEqual(expect.arrayContaining(['it', 'selected01', 'selected02']));
    });

    it('refuses oversized exports instead of returning a partial report', async () => {
        signIn('SUPER_ADMIN');
        mockPrisma.$queryRaw.mockResolvedValue([{ agents: [], total: 10001 }]);
        expect((await request('report=agents&format=csv')).status).toBe(413);
        expect(auditLog).not.toHaveBeenCalled();
    });

    it.each(['report=departments', 'report=personal', 'report=agents', 'queueId=other'])('denies staff data to requesters (%s)', async (query) => {
        const denied = await request(query);
        expect(denied.status).toBe(403);
        expect(denied.headers.get('Cache-Control')).toContain('no-store');
        expect(mockPrisma.queue.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('rechecks management access after a group change even if the viewer remains an agent there', async () => {
        signIn('ADMIN');
        mockPrisma.queueMember.findMany.mockImplementation(({ where }) => where.role === 'agent' ? [{ queueId: 'ops' }] : []);
        mockPrisma.queueGroup.findMany.mockResolvedValueOnce([{ queueId: 'ops' }]).mockResolvedValue([]);
        mockPrisma.queue.findMany.mockResolvedValueOnce([{ id: 'ops', name: 'Facilities' }]);
        const query = 'report=agents&queueId=ops';
        expect((await request(query)).status).toBe(200);
        const denied = await request(query);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({ error: 'Forbidden' });
        expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
        expect(mockPrisma.queueGroup.findMany).toHaveBeenCalledTimes(2);
    });

    it('does not disclose query details if the membership lookup fails', async () => {
        signIn('ADMIN');
        mockPrisma.queueMember.findMany.mockRejectedValueOnce(new Error('sensitive database error'));
        const response = await request('report=agents');
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'Unable to load statistics' });
        expect(response.headers.get('Cache-Control')).toContain('no-store');
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('binds personal performance to the signed-in agent and refuses attempts to compare or impersonate', async () => {
        signIn('AGENT');
        mockPrisma.queueMember.findMany.mockResolvedValue([{ queueId: 'tech' }]);
        mockPrisma.queue.findMany.mockResolvedValue([{ id: 'tech', name: 'IT' }]);
        expect((await request('report=agents')).status).toBe(403);
        expect((await request('report=personal&userId=bob')).status).toBe(400);
        expect((await request('report=personal&agentId=bob')).status).toBe(400);
        expect((await request('report=personal&queueId=ops')).status).toBe(403);
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        const response = await request('report=personal&days=7');
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toContain('no-store');
        expect(mockPrisma.$queryRaw.mock.calls[0][0].values).toEqual(expect.arrayContaining(['alice', 'tech']));
    });

    it('limits comparison to managed departments even if the manager is an agent elsewhere', async () => {
        signIn('ADMIN');
        mockPrisma.queueGroup.findMany.mockImplementation(({ where }) => where.role === 'admin' ? [{ queueId: 'ops' }] : []);
        mockPrisma.queueMember.findMany.mockImplementation(({ where }) => [{ queueId: where.role === 'agent' ? 'tech' : 'hr' }]);
        mockPrisma.queue.findMany.mockResolvedValue([{ id: 'ops', name: 'Ops' }, { id: 'hr', name: 'HR' }]);
        expect((await request('report=agents&queueId=tech')).status).toBe(403);
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        const result = await (await request('report=agents')).json();
        expect(result).toMatchObject({ report: 'agents', agents: [] });
        expect(mockPrisma.queue.findMany.mock.calls[0][0].where.id.in.sort()).toEqual(['hr', 'ops']);
        const values = mockPrisma.$queryRaw.mock.calls[0][0].values;
        expect(values).toEqual(expect.arrayContaining(['ops', 'hr']));
        expect(values).not.toContain('tech');
        await request('report=agents&queueId=hr');
        expect(mockPrisma.$queryRaw.mock.calls[1][0].values).not.toContain('ops');
    });

    it('fails closed with no managed departments and gives super admins global comparisons', async () => {
        signIn('ADMIN');
        expect(await (await request('report=agents')).json()).toMatchObject({ departments: [], agents: [] });
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        signIn('SUPER_ADMIN');
        mockPrisma.queue.findMany.mockResolvedValue([{ id: 'tech', name: 'IT' }]);
        expect((await request('report=agents')).status).toBe(200);
        expect(mockPrisma.queue.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: {} }));
        expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
        expect((await request('report=agents&queueId=unknown')).status).toBe(403);
    });

    it('supports historical calendar years and a rolling year without expanding access', async () => {
        const data = await (await request('year=2024')).json();
        expect(data.buckets).toHaveLength(12);
        expect(data.buckets[1]).toMatchObject({ start: '2024-02-01', end: '2024-02-29' });
        expect(data.buckets[11].end).toBe('2024-12-31');
        expect(mockPrisma.$queryRaw.mock.calls[0][0].values).toEqual(expect.arrayContaining(['alice', '2024-12-31T23:59:59.999']));
        expect((await request('days=365')).status).toBe(200);
        expect((await request('report=agents&year=2024')).status).toBe(403);
    });

    it.each(['report=agents&format=html', 'format=csv', 'report=personal&format=xlsx', 'report=agents&language=fr',
        'report=agents&format=csv&language=de', 'report=agents&format=csv&page=3', 'report=agents&activity=other',
        'days=366', 'year=2024&days=30', 'year=9999', 'year=1969', 'year=2024&year=2023',
        'report=departments&year=2024', 'report=personal&page=2', 'report=agents&page=0',
        'report=agents&limit=10000', 'report=agents&sort=unknown', 'report=agents&direction=up',
        'report=agents&selected=bad', 'report=agents&q=' + 'a'.repeat(101),
        'days=7.1', 'days=7&days=30', 'report=people', 'requesterId=bob', 'queueId=',
        'report=personal&report=agents', 'queueId=ops&queueId=hr', 'report=personal&role=SUPER_ADMIN'])('rejects invalid filters (%s)', async (query) => {
        expect((await request(query)).status).toBe(400);
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('limits both activity and current work to the requester and omits the department directory', async () => {
        mockPrisma.ticket.groupBy.mockResolvedValue([{ status: 'NEW', _count: { _all: 2 } }]);
        const response = await request('days=7');
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toContain('no-store');
        expect(mockPrisma.queue.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.ticket.groupBy.mock.calls[0][0].where.requesterId).toBe('alice');
        const sql = mockPrisma.$queryRaw.mock.calls[0][0];
        expect(sql.text).toMatch(/requester_id = \$\d+/);
        expect(sql.values).toContain('alice');
        expect(await response.json()).toMatchObject({
            report: 'overview', view: 'my', departments: [], active: { NEW: 2, OPEN: 0 },
            received: 0, resolved: 0, responseSeconds: null, resolutionSeconds: null,
        });
    });

    it('refuses a department outside agent membership, even when other queues are available', async () => {
        signIn('AGENT');
        mockPrisma.queueGroup.findMany.mockResolvedValue([{ queueId: 'tech' }]);
        expect((await request('queueId=finance')).status).toBe(403);
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        expect(mockPrisma.ticket.groupBy).not.toHaveBeenCalled();
    });

    it('gives staff with no departments an empty report without querying tickets', async () => {
        signIn('AGENT');
        expect(await (await request()).json()).toMatchObject({ departments: [], received: 0, active: { NEW: 0 } });
        expect(await (await request('report=departments')).json()).toMatchObject({ departments: [] });
        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        expect(mockPrisma.ticket.groupBy).not.toHaveBeenCalled();
    });

    it('combines direct, group and administered departments and restricts a filtered overview', async () => {
        signIn('ADMIN');
        mockPrisma.queueGroup.findMany.mockImplementation(({ where }) => where.role === 'admin' ? [{ queueId: 'ops' }] : []);
        mockPrisma.queueMember.findMany.mockImplementation(({ where }) => where.role === 'agent' ? [{ queueId: 'tech' }] : []);
        mockPrisma.queue.findMany.mockResolvedValue([{ id: 'tech', name: 'IT' }, { id: 'ops', name: 'Ops' }]);
        const data = await (await request('queueId=tech')).json();
        expect(data.view).toBe('all');
        expect(mockPrisma.queue.findMany.mock.calls[0][0].where.id.in.sort()).toEqual(['ops', 'tech']);
        expect(mockPrisma.ticket.groupBy.mock.calls[0][0].where.queueId.in).toEqual(['tech']);
        const sql = mockPrisma.$queryRaw.mock.calls[0][0];
        expect(sql.values).toContain('tech');
        expect(sql.values).not.toContain('ops');
    });

    it('keeps every department workload count within agent scope, including unassigned work', async () => {
        signIn('AGENT');
        mockPrisma.queueGroup.findMany.mockResolvedValue([{ queueId: 'tech' }]);
        mockPrisma.queue.findMany.mockResolvedValue([{ id: 'tech', name: 'IT' }]);
        mockPrisma.ticket.groupBy
            .mockResolvedValueOnce([{ queueId: 'tech', status: 'OPEN', _count: { _all: 4 } }])
            .mockResolvedValueOnce([{ queueId: 'tech', _count: { _all: 1 } }])
            .mockResolvedValueOnce([{ queueId: 'tech', _count: { _all: 2 } }]);
        const data = await (await request('report=departments')).json();
        expect(data).toMatchObject({ view: 'queue', departments: [{ id: 'tech', active: { OPEN: 4 }, unassigned: 1, escalated: 2 }] });
        for (const [args] of mockPrisma.ticket.groupBy.mock.calls) {
            expect(args.where.queueId.in).toEqual(['tech']);
            expect(args.where.status.in).toEqual(['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT']);
        }
        expect(mockPrisma.ticket.groupBy.mock.calls[1][0].where.assignments).toEqual({ none: {} });
        expect(mockPrisma.ticket.groupBy.mock.calls[2][0].where.escalationLevel).toEqual({ gt: 0 });
    });

    it('allows global access only to super administrators and preserves measured zeros', async () => {
        signIn('SUPER_ADMIN');
        mockPrisma.$queryRaw.mockResolvedValue([{ day: null, received: 3, resolved: 1, responses: 2, resolutions: 1, responseSeconds: 0, resolutionSeconds: 60 }]);
        const data = await (await request()).json();
        expect(data).toMatchObject({ view: 'all', received: 3, resolved: 1, responseSeconds: 0 });
        expect(mockPrisma.ticket.groupBy.mock.calls[0][0].where.queueId).toBeUndefined();
        expect(mockPrisma.queueMember.findMany).not.toHaveBeenCalled();
    });
});

describe('statistics display', () => {
    it('ends a partial year at the current UTC instant and includes leap day and both partial months', () => {
        const now = new Date('2024-03-02T03:00Z');
        const current = statisticsWindow({ year: 2024 }, now);
        expect(current.end).toEqual(now);
        const buckets = activityBuckets(current.start, current.days, [{ day: '2024-02-29', received: 2, resolved: 1 }], true);
        expect(buckets).toHaveLength(3);
        expect(buckets[1].received).toBe(2);
        expect(buckets[2].end).toBe('2024-03-02');
        const rolling = statisticsWindow(365, now);
        const months = activityBuckets(rolling.start, rolling.days, [], true);
        expect(months[0].start).toBe('2023-03-04');
        expect(months.at(-1)?.end).toBe('2024-03-02');
    });

    it('includes today in UTC, fills gaps and combines adjacent days without dropping the end date', () => {
        const start = statisticsStart(30, new Date('2026-01-03T23:59:59Z'));
        expect(start.toISOString()).toBe('2025-12-05T00:00:00.000Z');
        const buckets = activityBuckets(start, 30, [
            { day: '2025-12-05', received: 2, resolved: 0 },
            { day: '2025-12-07', received: 1, resolved: 3 },
            { day: '2026-01-03', received: 1, resolved: 0 },
        ]);
        expect(buckets).toHaveLength(10);
        expect(buckets[0]).toEqual({ start: '2025-12-05', end: '2025-12-07', received: 3, resolved: 3 });
        expect(buckets[1].received).toBe(0);
        expect(buckets[9]).toMatchObject({ end: '2026-01-03', received: 1 });
        expect(activityBuckets(start, 7, [])).toHaveLength(7);
        expect(activityBuckets(start, 90, [])[9].end).toBe('2026-03-04');
    });

    it('distinguishes missing data, short waits and long waits in both languages', () => {
        expect(durationLabel(null, 'en')).toBe('—');
        expect(durationLabel(0, 'en')).toBe('< 1 min');
        expect(durationLabel(7380, 'en')).toBe('2 h 3 min');
        expect(durationLabel(90000, 'fr')).toBe('1 j 1 h');
    });

    it('drills into supported list filters without allowing the department to inject parameters', () => {
        const url = new URL(ticketListHref('queue', 'active', 'a&view=all', true), 'http://localhost');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            view: 'queue', queueId: 'a&view=all', status: 'NEW,OPEN,PENDING_USER,PENDING_AGENT', assigneeId: 'unassigned',
        });
    });
});
