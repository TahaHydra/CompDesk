import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deletedIds, deletedUsers, noDeletions, referenceIds, referencesToWrite, skippedReferences, ticketToWrite } from './ledger';
import { buildMigration, migrationId, planTicketFields } from './mapping';
import { fieldSource, wallClockToUtc } from './source';
import type { SourceRow, SourceTable } from './source';

const created = new Date('2024-06-07T10:00:00Z');
const id = (type: string, key: number | string) => migrationId('office', type, key);

function fixture() {
    return new Map<SourceTable, SourceRow[]>([
        ['users', [{ id: 1, name: 'client', is_active: 1 }, { id: 2, name: 'tech', is_active: 1 }]],
        ['entities', [{ id: 0, name: 'Root' }, { id: 1, name: 'Branch' }]],
        ['itilcategories', [{ id: 5, entities_id: 0, name: 'Printers' }]],
        ['groups', [{ id: 1, name: 'Support' }]],
        ['groups_users', [{ id: 1, groups_id: 1, users_id: 2 }]],
        ['knowbaseitems', [{ id: 3, name: 'Reset a password' }]],
        ['tickets', [
            { id: 70, entities_id: 0, itilcategories_id: 5, date: created, status: 2 },
            { id: 71, entities_id: 1, date: created, status: 2 },
        ]],
        ['tickets_users', [
            { id: 1, tickets_id: 70, users_id: 1, type: 1 },
            { id: 2, tickets_id: 70, users_id: 2, type: 2 },
            { id: 3, tickets_id: 70, users_id: 1, type: 3 },
        ]],
        ['itilfollowups', [{ id: 1, items_id: 70, itemtype: 'Ticket', users_id: 2, date: created, is_private: 0, content: 'Reply' }]],
        ['documents', [{ id: 9, filepath: 'TXT/a.txt', filename: 'a.txt', users_id: 2 }]],
        ['documents_items', [{ id: 1, documents_id: 9, itemtype: 'Ticket', items_id: 70 }]],
    ]);
}

// Simulates a rerun where the ledger lists everything and CompDesk lost some records.
function rerun(removed: string[]) {
    const plan = buildMigration(fixture(), 'office', new Map());
    const ids = referenceIds(plan);
    const deleted = noDeletions();
    for (const [kind, list] of Object.entries(ids) as [keyof typeof ids, string[]][]) {
        deleted[kind] = deletedIds(list, new Set(list), new Set(list.filter(item => !removed.includes(item))));
    }
    deletedUsers(deleted.user, 'office');
    return { plan, deleted };
}

test('skips records deleted in CompDesk by default and keeps dependent tickets importable', () => {
    const { plan, deleted } = rerun([id('user', 2), id('category', '0/5'), id('department', 1), id('group', 1), id('help-article', 3)]);
    assert.equal(deleted.user.size, 1);
    const skip = skippedReferences(deleted, false);
    const write = referencesToWrite(plan, skip);
    assert.ok(!write.users.some(user => user.id === id('user', 2)));
    assert.ok(!write.queues.some(queue => queue.id === id('department', 1)));
    assert.equal(write.categories.length, 0);
    assert.equal(write.groups.length, 0);
    assert.equal(write.groupMembers.length, 0);
    assert.equal(write.articles.length, 0);
    assert.equal(write.collections.length, 1);
    const [first, second] = plan.tickets;
    const ticket = ticketToWrite(first, skip, 'office');
    const history = id('user', 'history');
    assert.ok(ticket);
    assert.equal(ticket.data.categoryId, null);
    assert.equal(ticket.data.requesterId, id('user', 1));
    assert.equal(ticket.assignments.length, 0);
    assert.equal(ticket.timeline.find(event => event.content === 'Reply')?.userId, history);
    assert.equal(ticket.documents[0].uploaderId, history);
    assert.ok(write.users.some(user => user.id === history));
    assert.ok(ticket.timeline.every(event => !skip.user.has(event.userId)));
    assert.equal(ticketToWrite(second, skip, 'office'), undefined);
});

test('restores deleted records with --restore-deleted', () => {
    const { plan, deleted } = rerun([id('user', 2), id('category', '0/5'), id('department', 1), id('help-collection', 0)]);
    assert.equal(deleted['help-collection'].size, 1);
    const skip = skippedReferences(deleted, true);
    const write = referencesToWrite(plan, skip);
    assert.equal(write.users.length, plan.users.length);
    assert.equal(write.queues.length, plan.queues.length);
    assert.equal(write.categories.length, plan.categories.length);
    assert.equal(write.articles.length, plan.articles.length);
    assert.equal(ticketToWrite(plan.tickets[0], skip, 'office'), plan.tickets[0]);
    assert.equal(ticketToWrite(plan.tickets[1], skip, 'office'), plan.tickets[1]);
    assert.deepEqual(referencesToWrite(plan, skippedReferences(deleted, false)).orphaned, { categories: 0, knowledgeArticles: 1 });
});

test('the history account and records missing from the ledger are never treated as deleted', () => {
    const { deleted } = rerun([id('user', 'history')]);
    assert.equal(deleted.user.size, 0);
    assert.deepEqual([...deletedIds(['a', 'b'], new Set(['a']), new Set())], ['a']);
});

test('the imported ticket form is recorded like other records and stays deleted unless restored', () => {
    const data = fixture();
    data.set('plugin_fields_containers', [{ id: 2, name: 'office', itemtypes: '["Ticket"]', is_active: 1 }]);
    data.set('plugin_fields_fields', [{ id: 2, name: 'roomfield', label: 'Room', type: 'text', plugin_fields_containers_id: 2, is_active: 1 }]);
    const schema = new Map([['glpi_plugin_fields_ticketoffices', new Set(['id', 'items_id', 'itemtype', 'roomfield'])]]);
    const plan = buildMigration(data, 'office', new Map(), { ticketFields: planTicketFields(data, 'office', schema) });
    const ids = referenceIds(plan)['ticket-form'];
    assert.deepEqual(ids, [id('ticket-form', 'fields')]);
    assert.deepEqual(referenceIds(buildMigration(fixture(), 'office', new Map()))['ticket-form'], []);
    const deleted = { ...noDeletions(), 'ticket-form': deletedIds(ids, new Set(ids), new Set()) };
    assert.ok(skippedReferences(deleted, false)['ticket-form'].has(ids[0]));
    assert.equal(skippedReferences(deleted, true)['ticket-form'].size, 0);
    // A form that still exists, or one no earlier run recorded, is not a deletion.
    assert.equal(deletedIds(ids, new Set(ids), new Set(ids)).size, 0);
    assert.equal(deletedIds(ids, new Set(), new Set()).size, 0);
});

test('only plain custom field names found in the schema become SQL identifiers', () => {
    const schema = new Map([['glpi_plugin_fields_ticketoffices', new Set(['id', 'items_id', 'itemtype', 'roomfield', 'Room`field'])]]);
    const source = (table: string, name: string) => fieldSource({ table, columns: [{ name, fieldId: 2 }] }, schema);
    assert.equal(source('glpi_plugin_fields_ticketoffices', 'roomfield'), '`glpi_plugin_fields_ticketoffices`');
    assert.throws(() => source('glpi_plugin_fields_ticketoffices', 'Room`field'), /plain name/);
    assert.throws(() => source('glpi_plugin_fields_ticketoffices', 'floorfield'), /plain name/);
    assert.throws(() => source('glpi_plugin_fields_ticketlabs', 'roomfield'), /plain name/);
    assert.throws(() => source('glpi_users` --', 'id'), /plain name/);
});

test('reads GLPI DATETIME values in the source server time zone', () => {
    assert.equal(wallClockToUtc(new Date('2025-01-15T10:00:00Z'), 'Europe/Paris').toISOString(), '2025-01-15T09:00:00.000Z');
    assert.equal(wallClockToUtc(new Date('2025-07-15T10:00:00Z'), 'Europe/Paris').toISOString(), '2025-07-15T08:00:00.000Z');
    assert.equal(wallClockToUtc(new Date('2025-07-15T10:00:00.250Z'), 'America/New_York').toISOString(), '2025-07-15T14:00:00.250Z');
    assert.equal(wallClockToUtc(new Date('2025-07-15T10:00:00Z'), 'UTC').toISOString(), '2025-07-15T10:00:00.000Z');
});
