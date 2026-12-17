import { Prisma, type PrismaClient } from '@prisma/client';
import { createTestDatabase, testDatabaseUrl } from './helpers/postgres-database';

const mockHolder: { database?: PrismaClient } = {};
jest.mock('@/lib/prisma', () => ({ get prisma() { return mockHolder.database; } }));

import { reserveNextTicketKey, saveTicketNumbering, type TicketNumberingChange } from '@/lib/ticket-counter';
import { ensureSystemDefaultTemplate } from '@/lib/ticket-form/service';

const suite = testDatabaseUrl ? describe : describe.skip;
const year = new Date().getFullYear();
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
let drop: () => Promise<void>;
let db: PrismaClient;
let ticket: (key: string) => Prisma.TicketCreateManyInput;

// As the application creates a ticket: the key is reserved and used in the same transaction.
const createTicket = () => db.$transaction(async (tx) => {
    const key = await reserveNextTicketKey(tx, year);
    await tx.ticket.create({ data: ticket(key) });
    return key;
}, { maxWait: 10_000, timeout: 20_000 });
const importTickets = (numbers: number[]) => db.ticket.createMany({ data: numbers.map((number) => ticket(`ACME-${number}`)) });
const save = (change: TicketNumberingChange) => db.$transaction((tx) => saveTicketNumbering(tx, change, year));

suite('ticket numbering in PostgreSQL', () => {
    beforeAll(async () => {
        ({ database: db, drop } = await createTestDatabase(testDatabaseUrl!));
        mockHolder.database = db;
        await ensureSystemDefaultTemplate();
        const template = await db.ticketFormTemplate.findFirstOrThrow({ where: { isSystemDefault: true } });
        const requester = await db.user.create({ data: { name: 'Requester', email: 'requester@example.test', normalizedEmail: 'requester@example.test', role: 'USER' } });
        const queue = await db.queue.create({ data: { name: 'Support' } });
        ticket = (key) => ({
            key, title: key, queueId: queue.id, requesterId: requester.id,
            resolvedTemplateId: template.id, resolvedTemplateVersion: template.version, formSchemaSnapshot: Prisma.JsonNull,
        });
    }, 120_000);
    afterAll(async () => { await drop?.(); }, 30_000);

    it('gives concurrent creations the default keys without a gap or a duplicate', async () => {
        const keys = await Promise.all(range(1, 12).map(createTicket));
        expect(keys.sort()).toEqual(range(1, 12).map((count) => `TCK-${year}-${String(count).padStart(6, '0')}`));
    }, 30_000);

    it('continues an imported series under concurrent creations and skips numbers taken later', async () => {
        await importTickets(range(18, 2524));
        await save({ style: 'sequential', prefix: 'ACME' });
        await importTickets([2527, 2530]);
        const keys = await Promise.all(range(1, 12).map(createTicket));
        expect(keys.map((key) => Number(key.slice('ACME-'.length))).sort((a, b) => a - b)).toEqual([2525, 2526, 2528, 2529, ...range(2531, 2538)]);
        expect(await db.ticketCounter.findUniqueOrThrow({ where: { id: 'singleton' } })).toMatchObject({ year: 0, count: 2538 });
    }, 30_000);

    it('passes a long imported run, resumes the yearly series after a switch back and refuses a taken next number', async () => {
        await importTickets(range(2539, 2800));
        expect(await createTicket()).toBe('ACME-2801');
        await save({ style: 'yearly', prefix: 'TCK' });
        expect(await createTicket()).toBe(`TCK-${year}-000013`);
        await expect(save({ style: 'sequential', prefix: 'ACME', nextNumber: 2801 })).rejects.toThrow('at least 2802 because ACME-2801 already exists');
        await save({ style: 'sequential', prefix: 'ACME' });
        expect(await createTicket()).toBe('ACME-2802');
    }, 30_000);
});
