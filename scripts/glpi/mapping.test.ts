import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMigration, createMigrationMapper, migrationId } from './mapping';
import { hasUncertainImportedResponse } from '../../src/lib/sla-deadline';
import type { SourceRow, SourceTable } from './source';

const created = new Date('2024-06-07T10:00:00Z');

test('top-level organizations follow parent IDs, even with repeated names, deep nesting and broken branches', () => {
    const data = fixture();
    const path = 'Root > ' + '🌍'.repeat(100) + ' > Service';
    data.set('entities', [
        { id: 0, name: 'Root', entities_id: 0 },
        { id: 12, name: 'Service', completename: path, entities_id: 5 },
        { id: 1, name: 'North', entities_id: 0 },
        { id: 5, name: 'North', entities_id: 1 },
        { id: 6, name: 'North', entities_id: 0 },
        { id: 7, entities_id: 8 }, { id: 8, entities_id: 7 }, { id: 9, entities_id: 90 },
        { id: 10, entities_id: null }, { id: 11, entities_id: 11 },
    ]);
    data.set('itilcategories', [{ id: 1, entities_id: 12, completename: path }]);
    const source = 'x'.repeat(24);
    const mapper = createMigrationMapper(data, source, new Map(), true);
    const tickets = mapper.mapTickets(data);
    const plan = mapper.finishPreview();
    const links = new Map(plan.entityLinks.map(link => [link.entityId, link]));
    assert.equal(links.get(0)?.topLevelEntityId, 0);
    assert.equal(links.get(12)?.organizationId, migrationId(source, 'organization', 1));
    assert.equal(links.get(12)?.path, path);
    assert.equal(links.get(12)?.departmentId, tickets[1].data.queueId);
    assert.notEqual(links.get(1)?.organizationName, links.get(6)?.organizationName);
    for (const id of [7, 8, 9, 10, 11]) {
        assert.equal(links.get(id)?.issue, 'invalid-hierarchy');
        assert.equal(links.get(id)?.organizationId, null);
    }
    for (const { name } of [...plan.queues, ...plan.categories]) {
        assert.ok(name.length <= 100 && !/[\uD800-\uDFFF]/u.test(name));
    }
    assert.match(links.get(12)!.departmentName, /Service \(#12\)$/);
    assert.equal(buildMigration(data, source, new Map()).entityLinks.length, 0);
});

test('a ticket without an entity ID cannot silently fall into the root organization', () => {
    const mapper = createMigrationMapper(fixture(), 'office', new Map(), true);
    assert.throws(() => mapper.mapTickets(new Map([['tickets', [{ id: 7, entities_id: null }]]])), /valid entity ID/);
});

test('only dated public follow-ups by a known assigned non-requester establish a staff response', () => {
    const data = fixture();
    const reply = new Date(+created + 25 * 60000);
    data.get('tickets_users')!.push({ id: 8, tickets_id: 70, type: 2, users_id: 3 });
    const base = { items_id: 70, is_private: 0, date: created };
    data.get('itilfollowups')!.push(
        { ...base, id: 10, users_id: 3 }, // secondary requester, also assigned
        { ...base, id: 11, users_id: 2, date: new Date(+created - 1) },
        { ...base, id: 12, users_id: 2, date: null },
        { ...base, id: 13, users_id: 4 },
        { ...base, id: 14, users_id: 99 },
    );
    data.set('tickettasks', [{ ...base, tickets_id: 70, id: 11, users_id: 2 }]);
    const ticket = () => buildMigration(data, 'office', new Map()).tickets[0];
    assert.equal(ticket().data.firstPublicResponseAt, undefined);
    assert.ok(hasUncertainImportedResponse(ticket().timeline));
    data.get('itilfollowups')!.push(
        { ...base, id: 15, users_id: 2, date: new Date(+reply + 500) },
        { ...base, id: 16, users_id: 2, date: reply },
    );
    assert.equal(ticket().data.firstPublicResponseAt, reply);
    assert.equal(hasUncertainImportedResponse([{ type: 'COMMENT', metadata: {} }]), false);
    assert.equal(hasUncertainImportedResponse(buildMigration(fixture(), 'office', new Map()).tickets[0].timeline), false);
});

test('a solution stays private and only a unique final, non-refused match gives resolution credit', () => {
    const data = fixture();
    const ticket = data.get('tickets')![0];
    const solved = new Date(+created + 60000);
    Object.assign(ticket, { status: 5, solvedate: solved });
    const solution = { id: 8, items_id: 70, users_id: 2, date_creation: solved, status: 3 };
    data.set('itilsolutions', [solution]);
    const confirmed = () => buildMigration(data, 'office', new Map()).tickets[0].timeline.filter(event => {
        const meta = event.metadata as { recordType: string; glpi: { confirmedResolution: boolean } };
        if (meta.recordType !== 'solution') return false;
        assert.equal(event.type, 'INTERNAL_NOTE');
        return meta.glpi.confirmedResolution;
    }).length;
    assert.equal(confirmed(), 1);
    solution.status = 4;
    assert.equal(confirmed(), 0);
    solution.status = 2;
    ticket.status = 2;
    assert.equal(confirmed(), 0);
    ticket.status = 6;
    assert.equal(confirmed(), 1);
    solution.users_id = 1;
    assert.equal(confirmed(), 0);
    solution.users_id = 2;
    ticket.solvedate = null;
    assert.equal(confirmed(), 0);
    ticket.solvedate = solved;
    data.get('itilsolutions')!.push({ ...solution, id: 9 });
    assert.equal(confirmed(), 0);
});

test('keeps supported GLPI profile languages and lets other accounts inherit the installation default', () => {
    const data = fixture();
    const users = data.get('users')!;
    users[0].language = 'fr_FR';
    users[1].language = 'en_GB';
    users[2].language = 'de_DE';
    const plan = buildMigration(data, 'office', new Map());
    const language = (name: string) => plan.users.find((user) => user.name === name)?.preferredLanguage;
    assert.equal(language('Jane Doe'), 'fr');
    assert.equal(language('tech'), 'en');
    assert.equal(language('duplicate'), undefined);
    assert.equal(language('current-admin-email'), undefined);
});

function fixture() {
    return new Map<SourceTable, SourceRow[]>([
        ['users', [
            { id: 1, name: 'jdoe', firstname: 'Jane', realname: 'Doe', is_active: 1 },
            { id: 2, name: 'tech', is_active: 1 },
            { id: 3, name: 'duplicate', is_active: 1 },
            { id: 4, name: 'current-admin-email', is_active: 1 },
        ]],
        ['useremails', [
            { id: 1, users_id: 1, is_default: 1, email: ' Jane@example.org ' },
            { id: 2, users_id: 3, is_default: 1, email: 'jane@example.org' },
            { id: 3, users_id: 4, email: 'admin@example.org' },
        ]],
        ['entities', [{ id: 0, name: 'Root' }]],
        ['tickets', [
            { id: 70, entities_id: 0, date: created, status: 4, priority: 5, impact: 4, content: '<p>Hello &amp; welcome</p><script>hidden</script>' },
            { id: 71, entities_id: 12, status: 6, is_deleted: 1, name: 'Trashed ticket' },
        ]],
        ['tickets_users', [
            { id: 1, tickets_id: 70, users_id: 1, type: 1 },
            { id: 2, tickets_id: 70, users_id: 2, type: 2 },
            { id: 3, tickets_id: 70, users_id: 3, type: 1 },
            { id: 4, tickets_id: 70, users_id: 99, type: 3 },
        ]],
        ['itilfollowups', [
            { id: 1, items_id: 70, itemtype: 'Ticket', users_id: 2, date: created, is_private: 1, content: 'Private' },
            { id: 2, items_id: 70, itemtype: 'Ticket', users_id: 1, date: created, is_private: 0, content: 'Public' },
        ]],
        ['logs', [{ id: 1, items_id: 70, itemtype: 'Ticket', date_mod: created, old_value: 'Old', new_value: 'New' }]],
        ['documents', [{ id: 5, filepath: 'PDF/file.pdf', filename: 'file.pdf' }]],
        ['documents_items', [
            { id: 1, documents_id: 5, itemtype: 'Ticket', items_id: 70 },
            { id: 2, documents_id: 5, itemtype: 'ITILFollowup', items_id: 1 },
        ]],
    ]);
}

test('preserves people without granting access or conflating duplicate or existing identities', () => {
    const plan = buildMigration(fixture(), 'office', new Map([['admin@example.org', 'compdesk-admin']]));
    assert.equal(plan.users.find(user => user.name === 'Jane Doe')?.email, 'jane@example.org');
    assert.equal(new Set(plan.users.map(user => user.email)).size, plan.users.length);
    assert.equal(plan.users.filter(user => user.email.endsWith('.invalid')).length, 5);
    assert.ok(plan.users.every(user => !user.isActive && user.role === 'USER' && !user.passwordHash));
});

test('uses a free secondary email when the GLPI default is already used', () => {
    const data = fixture();
    data.get('useremails')?.push({ id: 4, users_id: 4, email: 'secondary@example.org' });
    const plan = buildMigration(data, 'office', new Map([['admin@example.org', 'compdesk-admin']]));
    assert.equal(plan.users.find(user => user.name === 'current-admin-email')?.email, 'secondary@example.org');
});

test('maps required fields, ticket history, visibility, actor roles and missing references', () => {
    const plan = buildMigration(fixture(), 'office', new Map());
    const [active, trashed] = plan.tickets;
    assert.equal(active.data.key, 'GLPI-OFFICE-70');
    assert.equal(active.data.title, 'GLPI ticket #70');
    assert.equal(active.data.description, 'Hello & welcome');
    assert.equal(active.data.status, 'PENDING_USER');
    assert.equal(active.data.priority, 'URGENT');
    assert.equal(active.data.severity, 'S2');
    assert.equal(active.data.createdAt, created);
    assert.equal(active.data.requesterId, plan.users.find(user => user.name === 'Jane Doe')?.id);
    assert.equal(active.assignments.length, 1);
    assert.equal(active.watchers.length, 2);
    assert.equal(active.timeline.find(event => event.content === 'Private')?.type, 'INTERNAL_NOTE');
    assert.equal(active.timeline.find(event => event.content === 'Public')?.type, 'COMMENT');
    assert.ok(active.timeline.some(event => event.type === 'INTERNAL_NOTE' && event.content?.includes('Old')));
    assert.equal(active.documents.length, 1);
    assert.equal(active.documents[0].isInternal, true);
    assert.equal(trashed.data.status, 'WITHDRAWN');
    assert.equal(trashed.data.requesterId, plan.users.find(user => user.name === 'GLPI history')?.id);
    assert.equal(trashed.data.createdAt.toISOString(), '1970-01-01T00:00:00.000Z');
    assert.ok(plan.queues.every(queue => !queue.isPublic && !queue.autoAssign));
    assert.deepEqual(buildMigration(fixture(), 'office', new Map()).tickets.map(ticket => ticket.data.id),
        plan.tickets.map(ticket => ticket.data.id));
});

test('preserves one disabled identity for repeat email-only requesters and observers', () => {
    const data = fixture();
    data.get('tickets_users')?.unshift({ id: 8, tickets_id: 70, users_id: 0, type: 1, alternative_email: ' GUEST@example.org ' });
    data.get('tickets_users')?.push(
        { id: 9, tickets_id: 71, users_id: 0, type: 1, alternative_email: 'guest@example.org' },
        { id: 10, tickets_id: 70, users_id: 0, type: 3, alternative_email: 'admin@example.org' },
    );
    const plan = buildMigration(data, 'office', new Map([['admin@example.org', 'compdesk-admin']]));
    const guest = plan.users.find(user => user.email === 'guest@example.org');
    assert.ok(guest?.id);
    assert.equal(guest.isActive, false);
    assert.equal(plan.tickets[1].data.requesterId, guest.id);
    assert.ok(plan.tickets[0].watchers.some(watcher => watcher.userId === guest.id));
    assert.equal(plan.tickets[0].data.requesterId, plan.users.find(user => user.name === 'Jane Doe')?.id);
    const observer = plan.identities.find(person => 'sourceTicketActorId' in person && person.sourceTicketActorId === 10);
    assert.ok(observer?.needsEmailReview);
    assert.ok(plan.tickets[0].watchers.some(watcher => watcher.userId === observer.compDeskUserId));
});

test('requester-visible events carry only the source reference and statistics flags', () => {
    const data = fixture();
    data.get('itilfollowups')![1].users_id_editor = 7;
    data.set('tickettasks', [{ id: 4, tickets_id: 70, users_id: 2, is_private: 0, actiontime: 3600, content: 'Public task' }]);
    const [ticket] = buildMigration(data, 'office', new Map()).tickets;
    const meta = (content: string) => ticket.timeline.find(event => event.content?.endsWith(content))?.metadata as Record<string, unknown>;
    assert.deepEqual(meta('Public'), { source: 'glpi', recordType: 'follow-up',
        glpi: { table: 'glpi_itilfollowups', id: 2, staffReply: false, unattributed: false } });
    assert.deepEqual(meta('Public task'), { source: 'glpi', recordType: 'task', glpi: { table: 'glpi_tickettasks', id: 4 } });
    assert.deepEqual(ticket.timeline.find(event => event.type === 'CREATED')?.metadata,
        { source: 'glpi', recordType: 'created', glpi: { table: 'glpi_tickets', id: 70 } });
    const note = meta('Private') as { glpi: Record<string, unknown> };
    assert.equal(note.glpi.is_private, 1);
    assert.equal(note.glpi.itemtype, 'Ticket');
});

test('a shared email goes to the active, most recently used GLPI account', () => {
    const data = fixture();
    const users = data.get('users')!;
    users[0].is_active = 0;
    const plan = () => buildMigration(data, 'office', new Map());
    const email = (name: string) => plan().users.find(user => user.name === name)?.email;
    assert.equal(email('duplicate'), 'jane@example.org');
    assert.match(email('Jane Doe')!, /\.invalid$/);
    users[0].is_active = 1;
    users[2].is_deleted = 1;
    assert.equal(email('Jane Doe'), 'jane@example.org');
    users[2].is_deleted = 0;
    users[2].last_login = new Date('2025-01-01Z');
    users[0].date_mod = new Date('2024-01-01Z');
    assert.equal(email('duplicate'), 'jane@example.org');
    users[2].last_login = null;
    assert.equal(email('Jane Doe'), 'jane@example.org');
});

test('marks a carried-over GLPI language as the person\'s own choice', () => {
    const data = fixture();
    data.get('users')![0].language = 'fr_FR';
    const plan = buildMigration(data, 'office', new Map());
    assert.ok(plan.users.find(user => user.name === 'Jane Doe')?.languageChosenAt instanceof Date);
    assert.equal(plan.users.find(user => user.name === 'tech')?.languageChosenAt, undefined);
});
