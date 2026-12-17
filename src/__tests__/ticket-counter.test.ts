const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockHolder: { prisma?: unknown } = {};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ get prisma() { return mockHolder.prisma; } }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() } }));

import { NextRequest } from 'next/server';
import { PATCH } from '@/app/api/settings/route';
import { GET as preview } from '@/app/api/settings/ticket-numbering/route';
import { previewTicketNumbering, reserveNextTicketKey, saveTicketNumbering, type TicketNumberingChange } from '@/lib/ticket-counter';
import { DEFAULT_TICKET_NUMBERING, formatTicketKey, MAX_TICKET_NUMBER } from '@/lib/ticket-numbering';

const imported = Array.from({ length: 2507 }, (_, index) => `ACME-${index + 18}`);

/** Ticket keys, settings and the counter in memory. The advisory lock is held until its transaction ends, as in PostgreSQL. */
function database(existing: string[] = [], initial: { year: number; count: number } | null = null) {
    const keys = new Set(existing);
    const settings = new Map<string, string>();
    const stats = { searches: 0, lookups: 0 };
    let counter = initial;
    let queue = Promise.resolve();
    const tables = {
        $queryRaw: async (_sql: TemplateStringsArray, pattern: string) => {
            stats.searches++;
            const numbers = [...keys].filter((key) => new RegExp(pattern).test(key)).map((key) => Number(/[0-9]+$/.exec(key)![0]));
            return [{ highest: numbers.length ? Math.max(...numbers).toLocaleString('fullwide', { useGrouping: false }) : null }];
        },
        appSetting: {
            findMany: async ({ where }: any) => [...settings].filter(([key]) => where.key.in.includes(key)).map(([key, value]) => ({ key, value })),
            upsert: async ({ where, update }: any) => { settings.set(where.key, update.value); },
        },
        ticketCounter: { findUnique: async () => counter, upsert: async ({ update }: any) => { counter = { ...update }; } },
        ticket: { findUnique: async ({ where }: any) => { stats.lookups++; return keys.has(where.key) ? { id: where.key } : null; } },
    };
    const transaction = async <T>(work: (tx: any) => Promise<T>): Promise<T> => {
        let release = () => {};
        const lock = async () => { const previous = queue; queue = new Promise<void>((resolve) => { release = resolve; }); await previous; };
        try { return await work({ ...tables, $executeRaw: lock }); } finally { release(); }
    };
    return {
        keys, settings, stats,
        get counter() { return counter; },
        prisma: { ...tables, $transaction: (work: any) => typeof work === 'function' ? transaction(work) : Promise.all(work) },
        createTicket: (year = 2026) => transaction(async (tx) => {
            const key = await reserveNextTicketKey(tx, year);
            if (keys.has(key)) throw new Error(`${key} was issued twice`);
            keys.add(key);
            return key;
        }),
        save: (change: TicketNumberingChange, year = 2026) => transaction((tx) => saveTicketNumbering(tx, change, year)),
    };
}

describe('ticket key formats', () => {
    test('yearly keys carry the year and six digits, sequential keys only the number', () => {
        expect(formatTicketKey(DEFAULT_TICKET_NUMBERING, 2026, 123)).toBe('TCK-2026-000123');
        expect(formatTicketKey({ style: 'yearly', prefix: 'HD' }, 2027, 1234567)).toBe('HD-2027-1234567');
        expect(formatTicketKey({ style: 'sequential', prefix: 'ACME' }, 2026, 2525)).toBe('ACME-2525');
        expect(formatTicketKey({ style: 'sequential', prefix: 'IT-2' }, 2026, 1)).toBe('IT-2-1');
    });
});

describe('default numbering', () => {
    test.each([null, { year: 2025, count: 999 }])('concurrent initialization/rollover allocations remain unique (%j)', async (initial) => {
        const db = database([], initial);
        expect(await Promise.all([db.createTicket(), db.createTicket(), db.createTicket()])).toEqual(['TCK-2026-000001', 'TCK-2026-000002', 'TCK-2026-000003']);
        expect(db.counter).toEqual({ year: 2026, count: 3 });
    });

    test('issues the keys it always did, with one index lookup per ticket and no search', async () => {
        const db = database([], { year: 2026, count: 122 });
        expect([await db.createTicket(), await db.createTicket()]).toEqual(['TCK-2026-000123', 'TCK-2026-000124']);
        expect(db.stats).toEqual({ searches: 0, lookups: 2 });
        expect(db.settings.size).toBe(0);
    });

    test('a new year restarts at 1, above any key that year already has', async () => {
        const db = database(['TCK-2025-000057', 'TCK-2026-000001', 'TCK-2026-000002'], { year: 2025, count: 57 });
        expect(await db.createTicket(2026)).toBe('TCK-2026-000003');
        expect(await db.createTicket(2027)).toBe('TCK-2027-000001');
    });

    test('unusable saved values fall back to the default', async () => {
        const db = database();
        db.settings.set('ticket_key_style', 'monthly').set('ticket_key_prefix', 'no spaces');
        expect(await db.createTicket()).toBe('TCK-2026-000001');
    });
});

describe('sequential numbering', () => {
    test('continues an imported series without a next number being typed', async () => {
        const db = database(imported);
        await db.save({ style: 'sequential', prefix: 'ACME' });
        expect(db.counter).toEqual({ year: 0, count: 2524 });
        expect(await Promise.all([db.createTicket(), db.createTicket(), db.createTicket(2027)])).toEqual(['ACME-2525', 'ACME-2526', 'ACME-2527']);
    });

    test('starts at 1 when no key has the prefix', async () => {
        const db = database(['TCK-2026-000001', 'ACMEX-7', 'ACME-A', 'XACME-9']);
        await db.save({ style: 'sequential', prefix: 'ACME' });
        expect(await db.createTicket()).toBe('ACME-1');
    });

    test('skips numbers that were taken after the numbering was saved', async () => {
        const db = database(imported);
        await db.save({ style: 'sequential', prefix: 'ACME' });
        for (const key of ['ACME-2525', 'ACME-2526', 'ACME-2528']) db.keys.add(key);
        expect([await db.createTicket(), await db.createTicket()]).toEqual(['ACME-2527', 'ACME-2529']);
        expect(db.counter).toEqual({ year: 0, count: 2529 });
    });

    test('finds the end of a long taken run with one search instead of failing', async () => {
        const db = database(imported);
        await db.save({ style: 'sequential', prefix: 'ACME' });
        for (let number = 2525; number <= 3000; number++) db.keys.add(`ACME-${number}`);
        const before = { ...db.stats };
        expect(await db.createTicket()).toBe('ACME-3001');
        expect(db.stats).toEqual({ searches: before.searches + 1, lookups: before.lookups + 100 });
        expect(await db.createTicket()).toBe('ACME-3002');
        expect(db.stats.searches).toBe(before.searches + 1);
    });

    test('accepts a next number above the existing keys and refuses a lower one, saying the minimum', async () => {
        const db = database(imported);
        await expect(db.save({ style: 'sequential', prefix: 'ACME', nextNumber: 2524 }))
            .rejects.toThrow('The next ticket number must be at least 2525 because ACME-2524 already exists.');
        expect([db.settings.size, db.counter]).toEqual([0, null]);
        await db.save({ style: 'sequential', prefix: 'ACME', nextNumber: 5000 });
        expect(await db.createTicket()).toBe('ACME-5000');
        // Saving again keeps the counter. Only a next number moves it, down to the lowest free one.
        await db.save({ nextNumber: 9000 });
        await db.save({ prefix: 'ACME' });
        expect(db.counter).toEqual({ year: 0, count: 8999 });
        await db.save({ nextNumber: 5001 });
        expect(await db.createTicket()).toBe('ACME-5001');
        await expect(db.save({ nextNumber: 5001 })).rejects.toThrow('at least 5002 because ACME-5001 already exists');
    });

    test('a next number is refused for yearly numbering', async () => {
        await expect(database().save({ nextNumber: 10 })).rejects.toThrow('only be set for sequential numbering');
    });

    test('never passes the largest number the counter can hold', async () => {
        const db = database([`BIG-${MAX_TICKET_NUMBER}`, 'HUGE-99999999999999999999']);
        for (const prefix of ['BIG', 'HUGE']) {
            await expect(db.save({ style: 'sequential', prefix })).rejects.toThrow(`Ticket keys starting with ${prefix}- have reached the largest ticket number`);
        }
        await db.save({ style: 'sequential', prefix: 'OK', nextNumber: MAX_TICKET_NUMBER });
        expect(await db.createTicket()).toBe(`OK-${MAX_TICKET_NUMBER}`);
        await expect(db.createTicket()).rejects.toThrow('reached its largest number');
        expect(db.counter).toEqual({ year: 0, count: MAX_TICKET_NUMBER });
    });
});

describe('changing the numbering', () => {
    test('switching style and back resumes each series where it stopped', async () => {
        const db = database(imported);
        expect([await db.createTicket(), await db.createTicket()]).toEqual(['TCK-2026-000001', 'TCK-2026-000002']);
        await db.save({ style: 'sequential', prefix: 'ACME' });
        expect(await db.createTicket()).toBe('ACME-2525');
        await db.save({ style: 'yearly', prefix: 'TCK' });
        expect(db.counter).toEqual({ year: 2026, count: 2 });
        expect(await db.createTicket()).toBe('TCK-2026-000003');
        await db.save({ style: 'sequential', prefix: 'ACME' });
        expect(await db.createTicket()).toBe('ACME-2526');
    });

    test('changing only the prefix counts from the keys of the new prefix', async () => {
        const db = database([...imported, 'HD-41', 'HD-2026-000007']);
        await db.save({ style: 'sequential', prefix: 'ACME' });
        await db.save({ prefix: 'HD' });
        expect(await db.createTicket()).toBe('HD-42');
        await db.save({ style: 'yearly' });
        expect(await db.createTicket()).toBe('HD-2026-000008');
        await db.save({ style: 'sequential', prefix: 'ACME' });
        expect(await db.createTicket()).toBe('ACME-2525');
    });

    test('a counter that belongs to another style is not trusted', async () => {
        // As after settings written straight to the database: the counter still holds the yearly count.
        const db = database(imported, { year: 2026, count: 2 });
        db.settings.set('ticket_key_style', 'sequential').set('ticket_key_prefix', 'ACME');
        expect(await db.createTicket()).toBe('ACME-2525');
        db.settings.set('ticket_key_style', 'yearly').set('ticket_key_prefix', 'TCK');
        db.keys.add('TCK-2026-000001');
        expect(await db.createTicket()).toBe('TCK-2026-000002');
    });

    test('the preview is the key the next ticket gets and saves nothing', async () => {
        const db = database(imported);
        expect(await previewTicketNumbering(db.prisma as any, {}, 2026)).toMatchObject({ nextKey: 'TCK-2026-000001', minimum: 1 });
        expect(await previewTicketNumbering(db.prisma as any, { style: 'sequential', prefix: 'ACME' }, 2026)).toMatchObject({ nextKey: 'ACME-2525', minimum: 2525 });
        expect(await previewTicketNumbering(db.prisma as any, { style: 'sequential', prefix: 'ACME', nextNumber: 3000 }, 2026)).toMatchObject({ nextKey: 'ACME-3000', minimum: 2525 });
        expect([db.settings.size, db.counter]).toEqual([0, null]);
        expect(await db.createTicket()).toBe('TCK-2026-000001');
    });
});

describe('ticket numbering settings API', () => {
    const patch = (body: unknown) => PATCH(new Request('http://localhost/api/settings', { method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }));
    const get = (query = '') => preview(new NextRequest(`http://localhost/api/settings/ticket-numbering${query}`));
    let db: ReturnType<typeof database>;

    beforeEach(() => {
        jest.clearAllMocks();
        db = database(imported);
        mockHolder.prisma = db.prisma;
        mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
    });

    test('only Super Admins can preview or change the numbering', async () => {
        for (const role of ['ADMIN', 'AGENT', 'USER']) {
            mockAuth.mockResolvedValue({ user: { id: 'other', role } });
            expect((await patch({ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME' })).status).toBe(403);
            expect((await get()).status).toBe(403);
        }
        mockAuth.mockResolvedValue(null);
        expect((await get()).status).toBe(403);
        expect([db.settings.size, db.counter]).toEqual([0, null]);
    });

    test('saves the style and prefix with the counter and records the change', async () => {
        expect((await patch({ ticket_key_style: 'sequential', ticket_key_prefix: ' acme ' })).status).toBe(200);
        expect(Object.fromEntries(db.settings)).toEqual({ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME' });
        expect(db.counter).toEqual({ year: 0, count: 2524 });
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'super', action: 'settings.updated', metadata: expect.objectContaining({ keys: ['ticket_key_style', 'ticket_key_prefix'] }) }));
        expect(await (await get()).json()).toEqual({ nextKey: 'ACME-2525', minimumNextNumber: 2525 });
        expect(await db.createTicket()).toBe('ACME-2525');
    });

    test('the next number moves the counter and is not stored as a setting', async () => {
        await patch({ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME' });
        expect((await patch({ ticket_key_next_number: '3000' })).status).toBe(200);
        expect([...db.settings.keys()]).toEqual(['ticket_key_style', 'ticket_key_prefix']);
        expect(await db.createTicket()).toBe('ACME-3000');
    });

    test.each([
        [{ ticket_key_prefix: 'x' }, 'Use 2 to 16 letters and digits for the ticket prefix'],
        [{ ticket_key_prefix: null }, 'ticket_key_prefix cannot be removed.'],
        [{ ticket_key_style: 'monthly' }, 'Invalid'],
        [{ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME', ticket_key_next_number: '1.5' }, 'Enter the next ticket number as a whole number.'],
        [{ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME', ticket_key_next_number: 0 }, `between 1 and ${MAX_TICKET_NUMBER}`],
        [{ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME', ticket_key_next_number: MAX_TICKET_NUMBER + 1 }, `between 1 and ${MAX_TICKET_NUMBER}`],
        [{ ticket_key_style: 'sequential', ticket_key_prefix: 'ACME', ticket_key_next_number: 100 }, 'The next ticket number must be at least 2525 because ACME-2524 already exists.'],
        [{ ticket_key_next_number: 100 }, 'The next ticket number can only be set for sequential numbering.'],
    ])('refuses %j and saves nothing', async (body, message) => {
        const response = await patch(body);
        expect(response.status).toBe(400);
        expect((await response.json()).error).toContain(message);
        expect([db.settings.size, db.counter]).toEqual([0, null]);
        expect(mockAudit).not.toHaveBeenCalled();
    });

    test('previews unsaved values with the same validation', async () => {
        expect(await (await get()).json()).toEqual({ nextKey: `TCK-${new Date().getFullYear()}-000001`, minimumNextNumber: 1 });
        expect(await (await get('?ticket_key_style=sequential&ticket_key_prefix=acme')).json()).toEqual({ nextKey: 'ACME-2525', minimumNextNumber: 2525 });
        const low = await get('?ticket_key_style=sequential&ticket_key_prefix=ACME&ticket_key_next_number=7');
        expect([low.status, (await low.json()).error]).toEqual([400, 'The next ticket number must be at least 2525 because ACME-2524 already exists.']);
        expect((await get('?ticket_key_prefix=1A')).status).toBe(400);
        expect([db.settings.size, db.counter]).toEqual([0, null]);
    });
});
