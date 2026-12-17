/** @jest-environment node */
const mockAuth = jest.fn();
const mockPrisma = {
    appSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    ticket: { findMany: jest.fn(), count: jest.fn().mockResolvedValue(0) },
    ticketPresence: { findMany: jest.fn(), deleteMany: jest.fn(), upsert: jest.fn() },
    slaPolicy: { findMany: jest.fn().mockResolvedValue([]) },
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), loadStaffScope: jest.fn().mockResolvedValue({ global: false, departmentIds: [], categories: [], administeredDepartmentIds: [] }), getAdministeredQueueIds: jest.fn().mockResolvedValue([]) }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/tickets/route';
import { lastTicketList, recall, remember, rememberTicketList } from '@/lib/page-memory';
import { activeViewers } from '@/lib/ticket-presence';
import { countFilters, NO_FILTERS, parseTicketFilters, ticketApiQuery, writeTicketFilters } from '@/lib/ticket-list';

const parse = (query: string) => parseTicketFilters(new URLSearchParams(query));
const get = (query: string) => GET(new NextRequest(`http://localhost/api/tickets?${query}`));
const ticket = (id: string, values: object = {}) => ({ id, key: id, title: id, queueId: 'it', categoryId: null, status: 'NEW', priority: 'NORMAL', createdAt: new Date(), assignments: [], tags: [], formSchemaSnapshot: null, ...values });

beforeEach(() => {
    mockPrisma.ticket.findMany.mockReset().mockResolvedValue([]);
    mockAuth.mockResolvedValue({ user: { id: 'me', email: 'me@example.com', role: 'USER' } });
});

describe('the address of a list', () => {
    it('keeps every filter, the order and the page', () => {
        const filters = {
            ...NO_FILTERS, view: 'all', search: 'printer', title: 'jam', reference: '2524', statuses: ['NEW', 'OPEN'], priorities: ['HIGH'], queueId: 'it', categoryId: 'hardware',
            requesterId: 'anna', assigneeId: 'unassigned', tagIds: ['a', 'b'], from: '2026-12-01', to: '2026-12-15', order: { column: 'title' as const, direction: 'asc' as const }, page: 3, limit: 50,
        };
        expect(parse(writeTicketFilters(filters).toString())).toEqual(filters);
        expect(writeTicketFilters(NO_FILTERS).toString()).toBe('');
        expect(countFilters(filters)).toBe(11);
        expect(countFilters(NO_FILTERS)).toBe(0);
    });

    it('understands links of earlier versions and drops what it does not know', () => {
        expect(parse('view=all&status=pending').statuses).toEqual(['PENDING_USER', 'PENDING_AGENT']);
        expect(parse('status=NEW,OPEN&priority=URGENT')).toMatchObject({ statuses: ['NEW', 'OPEN'], priorities: ['URGENT'] });
        expect(parse('ticketKey=TCK-1').reference).toBe('TCK-1');
        expect(parse('status=WITHDRAWN,X&priority=X&sort=password&page=-2&limit=900&from=yesterday')).toEqual({ ...NO_FILTERS, limit: 50 });
    });

    it('ignores impossible dates in bookmarked filters and keeps leap days', () => {
        expect(parse('from=2026-02-29&to=2026-13-01')).toEqual(NO_FILTERS);
        expect(parse('from=0000-01-01&to=9999-12-31')).toEqual(NO_FILTERS);
        expect(parse('from=2028-02-29&to=2028-04-31')).toMatchObject({ from: '2028-02-29', to: '' });
    });

    it('asks the server for whole local days', () => {
        const query = ticketApiQuery(parse('from=2026-12-14&to=2026-12-15&page=2'), { view: 'my', limit: 20, order: { column: 'createdAt', direction: 'desc' } });
        expect(query.get('createdFrom')).toBe(new Date(2026, 11, 14).toISOString());
        expect(query.get('createdBefore')).toBe(new Date(2026, 11, 16).toISOString());
        expect(query.has('from')).toBe(false);
        expect(Object.fromEntries(query)).toMatchObject({ view: 'my', page: '2', limit: '20', sort: 'createdAt', direction: 'desc' });
    });
});

describe('GET /api/tickets', () => {
    it('lists the newest first unless another order is asked for', async () => {
        await get('');
        expect(mockPrisma.ticket.findMany.mock.calls[0][0]).toMatchObject({ orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: 0, take: 20 });
        await get('sort=status&direction=asc&page=2&limit=10');
        expect(mockPrisma.ticket.findMany.mock.calls[1][0]).toMatchObject({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }], skip: 10, take: 10 });
    });

    it('accepts several priorities, a title and a period, and refuses a wrong date', async () => {
        await get('priority=HIGH,URGENT&title=jam&createdFrom=2026-12-14T00:00:00.000Z&createdBefore=2026-12-16T00:00:00.000Z');
        const where = JSON.stringify(mockPrisma.ticket.findMany.mock.calls[0][0].where);
        expect(where).toContain('{"priority":{"in":["HIGH","URGENT"]}}');
        expect(where).toContain('{"title":{"contains":"jam","mode":"insensitive"}}');
        expect(where).toContain('{"createdAt":{"gte":"2026-12-14T00:00:00.000Z","lt":"2026-12-16T00:00:00.000Z"}}');
        // Both are form fields that a form may hide from this person.
        expect(where).toContain('"fieldKey":"title"');
        expect(where).toContain('"fieldKey":"priority"');
        mockPrisma.ticket.findMany.mockClear();
        expect((await get('createdFrom=yesterday')).status).toBe(400);
        expect(mockPrisma.ticket.findMany).not.toHaveBeenCalled();
    });

    it('orders texts the way people read them and keeps that order in the answer', async () => {
        const keys = ['GLPI-10', 'GLPI-9', 'École', 'zèbre', 'ecole 2'];
        mockPrisma.ticket.findMany
            .mockResolvedValueOnce(keys.map((key) => ({ id: key, key })))
            .mockImplementationOnce(async ({ where }) => where.AND[1].id.in.slice().sort().map((id: string) => ticket(id)));
        const order = async (query: string) => (await (await get(query)).json()).tickets.map((item: { id: string }) => item.id);
        expect(await order('sort=key&direction=asc&limit=4')).toEqual(['École', 'ecole 2', 'GLPI-9', 'GLPI-10']);
        // The page is read again under the same conditions as the list.
        expect(mockPrisma.ticket.findMany.mock.calls[1][0].where.AND[0]).toEqual(mockPrisma.ticket.findMany.mock.calls[0][0].where);
        expect(mockPrisma.ticket.findMany.mock.calls[0][0].where.AND[0]).toEqual({ requesterId: 'me' });
    });

    it('never lets the order reveal a priority hidden from this role', async () => {
        for (const direction of ['asc', 'desc']) {
            mockPrisma.ticket.findMany.mockReset()
                .mockResolvedValueOnce([{ id: 'hidden' }, { id: 'low' }, { id: 'urgent' }])
                // The database only returns the values this role may see.
                .mockResolvedValueOnce([{ id: 'low', priority: 'LOW' }, { id: 'urgent', priority: 'URGENT' }])
                .mockResolvedValueOnce(['urgent', 'low', 'hidden'].map((id) => ticket(id)));
            const { tickets } = await (await get(`sort=priority&direction=${direction}`)).json();
            expect(tickets.map((item: { id: string }) => item.id)).toEqual([...(direction === 'asc' ? ['low', 'urgent'] : ['urgent', 'low']), 'hidden']);
            expect(mockPrisma.ticket.findMany.mock.calls[0][0].select).toEqual({ id: true });
            expect(JSON.stringify(mockPrisma.ticket.findMany.mock.calls[1][0].where)).toContain('"visibleTo":["USER"]');
        }
    });
});

describe('remembered pages', () => {
    const storage = new Map<string, string>();
    beforeEach(() => {
        storage.clear();
        Object.assign(globalThis, { sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) } });
    });
    afterEach(() => { Reflect.deleteProperty(globalThis, 'sessionStorage'); });

    it('leads a ticket back to the list it was opened from, for that person only', () => {
        expect(lastTicketList('anna')).toBe('/tickets');
        rememberTicketList('anna', '/queue', 'status=NEW&page=2');
        expect(lastTicketList('anna')).toBe('/queue?status=NEW&page=2');
        expect(recall('anna', '/queue')).toBe('status=NEW&page=2');
        expect(lastTicketList('bob')).toBe('/tickets');
        expect(lastTicketList(undefined)).toBe('/tickets');
    });

    it('only ever leads to a ticket list', () => {
        for (const value of ['https://example.com/tickets', '//example.com', 'javascript:alert(1)', '/admin/users']) {
            remember('anna', 'last-list', value);
            expect(lastTicketList('anna')).toBe('/tickets');
        }
    });

    it('works without storage', () => {
        Reflect.deleteProperty(globalThis, 'sessionStorage');
        expect(() => rememberTicketList('anna', '/tickets', 'status=NEW')).not.toThrow();
        expect(lastTicketList('anna')).toBe('/tickets');
    });
});

it('lists as viewers only people whose page reported recently', async () => {
    const lastSeenAt = new Date();
    mockPrisma.ticketPresence.findMany.mockResolvedValue([{ lastSeenAt, user: { id: 'anna', name: 'Anna', image: null } }]);
    expect(await activeViewers('ticket')).toEqual([{ id: 'anna', name: 'Anna', image: null, lastSeenAt }]);
    const { gte } = mockPrisma.ticketPresence.findMany.mock.calls[0][0].where.lastSeenAt;
    expect(Date.now() - gte.getTime()).toBeLessThan(95_000);
});
