import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { createTestDatabase, testDatabaseUrl } from '../../src/__tests__/helpers/postgres-database';
import { formattedVersion } from '../../src/lib/rich-text';
import { applyFormatting, backfillFormatting, formattingChanges } from './formatting';
import { migrationId } from './mapping';
import type { SourceData, SourceRow } from './source';
import { plain } from './text';

// A throwaway database and invented GLPI rows: the command is never pointed at a real one here.
const url = testDatabaseUrl ?? process.env.GLPI_TEST_POSTGRES_URL;
const SOURCE = 'acme';
const html = (text: string) => `<p>${text} <b>bold</b></p><ul><li>one</li></ul>`;
const OLD = new Date('2024-03-01T08:00:00Z');
const originals: Record<number, string> = { 1: html('First'), 2: html('Second'), 3: '<p>No formatting</p>', 4: html('Edited since') };
const followUps: SourceRow[] = [
    { id: 11, itemtype: 'Ticket', items_id: 1, content: html('Reply') },
    { id: 12, itemtype: 'Ticket', items_id: 1, content: html('Reply edited in CompDesk') },
    { id: 13, itemtype: 'Ticket', items_id: 1, content: html('Removed reply') },
    { id: 14, itemtype: 'Ticket', items_id: 2, content: html('Other ticket') },
];
const pages = async function* (): AsyncGenerator<SourceData> {
    for (const ids of [[1, 2], [3, 4]]) yield new Map([
        ['tickets', ids.map((id) => ({ id, content: originals[id] }))],
        ['itilfollowups', followUps.filter((row) => ids.includes(Number(row.items_id)))],
    ]);
};
const ticketId = (id: number) => migrationId(SOURCE, 'ticket', id);
const eventId = (row: SourceRow) => migrationId(SOURCE, 'event', `${row.items_id}/follow-up/${row.id}`);

/** Whether an object has at least these values. */
const includes = (actual: object, expected: object) => assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, (actual as Record<string, unknown>)[key]])), expected);

describe('giving imported tickets their formatting back', { skip: !url }, () => {
    let db: PrismaClient;
    let drop: () => Promise<void>;
    let lines: string[] = [];
    const run = (options: { ticket?: string; yes?: boolean } = {}) => {
        lines = [];
        return backfillFormatting(db, pages, { source: SOURCE, ticket: options.ticket, log: (line) => { lines.push(line); }, confirm: options.yes ? async () => true : undefined });
    };
    const everything = async () => JSON.stringify([
        await db.ticket.findMany({ orderBy: { key: 'asc' } }), await db.timelineEvent.findMany({ orderBy: { id: 'asc' } }),
        await db.emailDelivery.count(), await db.auditLog.count(),
    ]);

    before(async () => {
        const created = await createTestDatabase(url!);
        db = created.database;
        drop = created.drop;
        const user = await db.user.create({ data: { name: 'Anna', email: 'anna@example.test', normalizedEmail: 'anna@example.test', role: 'USER' } });
        const queue = await db.queue.create({ data: { name: 'IT' } });
        const template = await db.ticketFormTemplate.create({ data: { name: 'Default' } });
        for (const id of [1, 2, 3, 4]) {
            await db.ticket.create({ data: { id: ticketId(id), key: `GLPI-ACME-${id}`, title: `T${id}`, queueId: queue.id, requesterId: user.id, updatedAt: OLD,
                description: id === 4 ? 'Someone rewrote this' : plain(originals[id]), resolvedTemplateId: template.id, resolvedTemplateVersion: 1, formSchemaSnapshot: {} } });
        }
        for (const row of followUps) await db.timelineEvent.create({ data: { id: eventId(row), ticketId: ticketId(Number(row.items_id)), userId: user.id, type: 'COMMENT',
            content: plain(row.content), deletedAt: row.id === 13 ? OLD : null, metadata: { source: 'glpi', recordType: 'follow-up', ...(row.id === 12 ? { edited: true } : {}) } } });
    });
    after(async () => { await drop?.(); });

    it('only counts in a dry run, and shows one ticket before and after', async () => {
        const start = await everything();
        includes(await run(), { descriptions: 2, followUps: 2, changed: 2, formatted: 0, written: 0 });
        includes(await run({ ticket: 'GLPI-ACME-1' }), { descriptions: 1, followUps: 1, written: 0 });
        const shown = lines.join('\n');
        assert.ok(shown.includes('GLPI-ACME-1 · description'));
        assert.ok(shown.includes('First bold'));
        assert.ok(shown.includes('"bold" (bold)'));
        assert.ok(!shown.includes('Second'));
        await assert.rejects(run({ ticket: 'GLPI-ACME-99' }), /GLPI-ACME-99/);
        assert.equal(await everything(), start);
    });

    it('changes one ticket when asked for one', async () => {
        includes(await run({ ticket: 'GLPI-ACME-1', yes: true }), { written: 2, skipped: 0 });
        const first = await db.ticket.findUniqueOrThrow({ where: { id: ticketId(1) } });
        assert.equal(first.description, 'First bold\n• one');
        assert.ok(formattedVersion(first.descriptionRich, first.description));
        assert.deepEqual(first.updatedAt, OLD);
        const reply = await db.timelineEvent.findUniqueOrThrow({ where: { id: eventId(followUps[0]) } });
        assert.ok(formattedVersion((reply.metadata as { rich: unknown }).rich, reply.content));
        includes(reply.metadata as object, { source: 'glpi', recordType: 'follow-up' });
        assert.equal((await db.ticket.findUniqueOrThrow({ where: { id: ticketId(2) } })).descriptionRich, null);
    });

    it('changes the rest, never what was edited or removed, and finds nothing to do a second time', async () => {
        includes(await run({ yes: true }), { written: 2, changed: 2, formatted: 2 });
        const edited = await db.ticket.findUniqueOrThrow({ where: { id: ticketId(4) } });
        includes(edited, { description: 'Someone rewrote this', descriptionRich: null });
        for (const row of [followUps[1], followUps[2]]) {
            const event = await db.timelineEvent.findUniqueOrThrow({ where: { id: eventId(row) } });
            assert.equal(event.content, plain(row.content));
            assert.equal('rich' in (event.metadata as object), false);
        }
        assert.deepEqual((await db.ticket.findMany()).map((ticket) => ticket.updatedAt), [OLD, OLD, OLD, OLD]);
        const done = await everything();
        includes(await run({ yes: true }), { descriptions: 0, followUps: 0, formatted: 4, written: 0 });
        assert.equal(await everything(), done);
        assert.deepEqual(JSON.parse(done).slice(2), [0, 0]);
    });

    it('leaves a text that someone changes while the command runs', async () => {
        await db.$executeRaw`UPDATE "tickets" SET "description" = ${plain(originals[2])}, "description_rich" = NULL WHERE "id" = ${ticketId(2)}`;
        const counts = { descriptions: 0, followUps: 0, formatted: 0, changed: 0 };
        for await (const change of formattingChanges(db, pages, SOURCE, counts, ticketId(2))) {
            await db.$executeRaw`UPDATE "tickets" SET "description" = 'Changed meanwhile' WHERE "id" = ${ticketId(2)}`;
            assert.equal(await applyFormatting(db, change), false);
        }
        assert.equal(counts.descriptions, 1);
        assert.equal((await db.ticket.findUniqueOrThrow({ where: { id: ticketId(2) } })).description, 'Changed meanwhile');
    });
});
