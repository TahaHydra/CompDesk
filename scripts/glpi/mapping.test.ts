import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    buildMigration, createMigrationMapper, migrationId, nameText, nativeKeyLabel, nativeKeyPrefix, plain as richText, planTicketFields, ticketKeyPrefix,
    type MapperOptions,
} from './mapping';
import { hasUncertainImportedResponse } from '../../src/lib/sla-deadline';
import { generateTicketKey } from '../../src/lib/utils';
import { templateFieldsSchema } from '../../src/lib/ticket-form/schemas';
import { ticketHistoryText } from '../../src/lib/ticket-history';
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
    assert.equal(links.get(12)!.departmentName, 'Service');
    assert.deepEqual([1, 5, 6].map(id => links.get(id)?.departmentName), ['North (#1)', 'North (#5)', 'North (#6)']);
    assert.deepEqual([0, 1, 5, 6].map(id => links.get(id)?.organizationName), ['Root', 'North (#1)', 'North (#1)', 'North (#6)']);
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
    assert.deepEqual(active.timeline.map(event => [event.type, event.content]),
        [['CREATED', 'Ticket created: GLPI ticket #70'], ['INTERNAL_NOTE', 'Private'], ['COMMENT', 'Public']]);
    assert.equal(active.documents.length, 1);
    assert.equal(active.documents[0].isInternal, true);
    assert.equal(trashed.data.status, 'WITHDRAWN');
    assert.equal(trashed.data.requesterId, plan.users.find(user => user.name === 'Imported history')?.id);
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

const objectId = (digit: number) => `${digit}f0c2e44-6d1b-4c3a-8f5e-2b7a1d9c0e11`;
const signIn = (id: number, provider: number, users_id: number, remote_id: string) => (
    { id, plugin_singlesignon_providers_id: provider, users_id, remote_id });

test('only a well-formed ID from a live Microsoft provider becomes an Entra object ID', () => {
    const data = fixture();
    data.set('plugin_singlesignon_providers', [
        { id: 1, type: 'generic', url_resource_owner_details: 'https://graph.microsoft.com/v1.0/me', is_deleted: 0 },
        { id: 2, type: 'azure', url_resource_owner_details: null, is_deleted: 0 },
        { id: 3, type: 'generic', url_resource_owner_details: 'https://graph.microsoft.com.example.org/v1.0/me', is_deleted: 0 },
        { id: 4, type: 'generic', url_resource_owner_details: 'http://graph.microsoft.com/v1.0/me', is_deleted: 0 },
        { id: 5, type: 'azure', url_resource_owner_details: 'https://login.example.org/me', is_deleted: 0 },
        { id: 6, type: 'azure', url_resource_owner_details: '', is_deleted: 1 },
        { id: 7, type: 'google', url_resource_owner_details: '', is_deleted: 0 },
    ]);
    data.set('plugin_singlesignon_providers_users', [
        signIn(1, 1, 1, objectId(1).toUpperCase()),
        signIn(2, 2, 2, objectId(2)),
        signIn(3, 1, 3, 'jane@example.org'),
        signIn(4, 1, 3, objectId(3).replaceAll('-', '')),
        signIn(12, 1, 3, objectId(3) + ' '),
        ...[3, 4, 5, 6, 7, 8].map((provider, index) => signIn(5 + index, provider, 4, objectId(4))),
        signIn(11, 1, 99, objectId(9)),
    ]);
    const plan = buildMigration(data, 'office', new Map(), { heldObjectIds: new Map() });
    assert.deepEqual(Object.fromEntries(plan.users.flatMap(user => user.entraObjectId ? [[user.name, user.entraObjectId]] : [])),
        { 'Jane Doe': objectId(1), tech: objectId(2) });
    assert.equal(plan.warnings['Sign-in links of other providers ignored'], 6);
    assert.equal(plan.warnings['Microsoft sign-in links without a valid object ID'], 3);
    assert.equal(plan.warnings['Microsoft sign-in links of unknown GLPI users'], 1);
    assert.deepEqual(plan.entraReview, []);
    const unchanged = buildMigration(data, 'office', new Map());
    assert.ok(unchanged.users.every(user => !('entraObjectId' in user)));
    assert.deepEqual(unchanged.warnings, buildMigration(fixture(), 'office', new Map()).warnings);
});

test('an ambiguous or already used object ID goes to nobody and is listed for review', () => {
    const data = fixture();
    data.set('plugin_singlesignon_providers', [{ id: 1, type: 'azure', url_resource_owner_details: '', is_deleted: 0 }]);
    data.set('plugin_singlesignon_providers_users', [
        signIn(1, 1, 1, objectId(1)), signIn(2, 1, 1, objectId(1).toUpperCase()), signIn(3, 1, 1, objectId(5)),
        signIn(4, 1, 2, objectId(2)), signIn(5, 1, 98, objectId(2)),
        signIn(6, 1, 3, objectId(3)), signIn(7, 1, 3, objectId(3)),
        signIn(8, 1, 4, objectId(4)),
    ]);
    const user = (key: number) => migrationId('office', 'user', key);
    const plan = buildMigration(data, 'office', new Map(), { heldObjectIds: new Map([[objectId(4), 'compdesk-admin']]) });
    assert.deepEqual(plan.users.flatMap(person => person.entraObjectId ? [[person.id, person.entraObjectId]] : []), [[user(3), objectId(3)]]);
    assert.deepEqual(plan.entraReview.sort((a, b) => a.sourceUserId - b.sourceUserId), [
        { sourceUserId: 1, compDeskUserId: user(1), issue: 'several-object-ids', objectIds: [objectId(1), objectId(5)] },
        { sourceUserId: 2, compDeskUserId: user(2), issue: 'shared-object-id', objectIds: [objectId(2)] },
        { sourceUserId: 4, compDeskUserId: user(4), issue: 'used-in-compdesk', objectIds: [objectId(4)], heldByCompDeskUserId: 'compdesk-admin' },
    ]);
    assert.equal(plan.warnings['Users whose Microsoft object ID already belongs to a CompDesk account (not set)'], 1);
    // On a retry the imported user holds its own ID, which is not a conflict.
    const retry = buildMigration(data, 'office', new Map(), { heldObjectIds: new Map([[objectId(3), user(3)], [objectId(4), user(4)]]) });
    assert.deepEqual(retry.users.flatMap(person => person.entraObjectId ? [person.id] : []).sort(), [user(3), user(4)].sort());
    assert.equal(retry.entraReview.length, 2);
});

test('a GLPI user who already has a CompDesk account by email gets no object ID on the disabled duplicate', () => {
    const data = fixture();
    data.set('plugin_singlesignon_providers', [{ id: 1, type: 'azure', url_resource_owner_details: '', is_deleted: 0 }]);
    data.set('plugin_singlesignon_providers_users', [signIn(1, 1, 4, objectId(4))]);
    const user = (key: number) => migrationId('office', 'user', key);
    const email = buildMigration(data, 'office', new Map(), { heldObjectIds: new Map() }).users.find(person => person.id === user(4))!.email;
    assert.ok(!email.endsWith('.invalid'));
    // Otherwise that person's Microsoft sign-in would land on the duplicate and be refused as deactivated.
    const plan = buildMigration(data, 'office', new Map([[email, 'existing-compdesk-user']]), { heldObjectIds: new Map() });
    assert.equal(plan.users.find(person => person.id === user(4))!.entraObjectId, undefined);
    assert.deepEqual(plan.entraReview, [{ sourceUserId: 4, compDeskUserId: user(4), issue: 'email-in-compdesk', objectIds: [objectId(4)] }]);
});

test('an & that does not start a complete entity stays as typed', () => {
    assert.equal(richText('https://intranet.example/?id=5&notify=1&param=2&timestamp=3'), 'https://intranet.example/?id=5&notify=1&param=2&timestamp=3');
    assert.equal(richText('&copy 2024, R&D'), '&copy 2024, R&D');
    // GLPI 10 stored & itself as &#38;.
    assert.equal(richText('&#60;p&#62;Open ?id=5&#38;notify=1&#60;/p&#62;'), 'Open ?id=5&notify=1');
    // Complete entities are still decoded once.
    assert.equal(richText('Caf&eacute; &amp; th&#233;'), 'Café & thé');
});

const clientTable = 'glpi_plugin_fields_ticketclientinfos';
function fieldFixture() {
    const data = fixture();
    const field = (id: number, name: string, type: string, extra: Partial<SourceRow> = {}) => (
        { id, name, label: name, type, plugin_fields_containers_id: 2, mandatory: 0, is_active: 1, ...extra });
    data.set('plugin_fields_containers', [
        { id: 2, name: 'clientinfo', label: 'Client information', itemtypes: '["Ticket"]', is_active: 1 },
        { id: 3, name: 'asset', label: 'Asset', itemtypes: '["Computer"]', is_active: 1 },
        { id: 4, name: 'legacy', label: 'Legacy', itemtypes: '["Change","Ticket"]', is_active: 0 },
        { id: 5, name: 'bad`name', label: 'Bad', itemtypes: '["Ticket"]', is_active: 1 },
    ]);
    data.set('plugin_fields_fields', [
        field(12, 'safefield', 'text', { plugin_fields_containers_id: 5 }),
        field(2, 'clientnamefield', 'text', { label: ' Client name ', mandatory: 1 }),
        field(3, 'notesfield', 'textarea'),
        field(4, 'urgentfield', 'yesno', { mandatory: 1 }),
        field(5, 'visitfield', 'date'),
        field(6, 'sitefield', 'dropdown-Location', { label: 'Site' }),
        field(7, 'serialfield', 'text', { plugin_fields_containers_id: 3 }),
        field(8, 'legacyfield', 'text', { plugin_fields_containers_id: 4 }),
        field(9, 'x` FROM glpi_users; --', 'text'),
        field(10, 'ghostfield', 'number'),
        field(11, 'retiredfield', 'url', { is_active: 0 }),
    ]);
    const schema = new Map([
        [clientTable, new Set(['id', 'items_id', 'itemtype', 'clientnamefield', 'notesfield', 'urgentfield', 'visitfield', 'retiredfield'])],
        ['glpi_plugin_fields_ticketlegacys', new Set(['id', 'items_id', 'itemtype', 'legacyfield'])],
    ]);
    return { data, schema };
}

test('plans supported ticket fields with stable keys and lists every field it leaves out', () => {
    const { data, schema } = fieldFixture();
    const plan = planTicketFields(data, 'office', schema);
    assert.deepEqual(plan.fields.map(({ data: field }) => [field.fieldKey, field.label, field.type, field.required]), [
        ['glpi_2_clientnamefield', 'Client name', 'TEXT', true],
        ['glpi_3_notesfield', 'notesfield', 'TEXTAREA', false],
        ['glpi_4_urgentfield', 'urgentfield', 'CHECKBOX', false],
        ['glpi_5_visitfield', 'visitfield', 'DATE', false],
    ]);
    assert.deepEqual(plan.tables, [{ table: clientTable, columns: [2, 3, 4, 5].map((fieldId, index) => (
        { name: ['clientnamefield', 'notesfield', 'urgentfield', 'visitfield'][index], fieldId })) }]);
    assert.deepEqual(plan.notImported.map(field => [field.sourceFieldId, field.type, field.reason]), [
        [6, 'dropdown-Location', 'unsupported-type'], [9, 'text', 'invalid-name'], [10, 'number', 'missing-column'], [11, 'url', 'inactive'],
        [8, 'text', 'inactive'], [12, 'text', 'invalid-name'],
    ]);
    assert.deepEqual(plan.notImported[0], { sourceFieldId: 6, container: 'Client information', label: 'Site', type: 'dropdown-Location', reason: 'unsupported-type' });
    // A retry plans the same records, and the form editor accepts them.
    assert.deepEqual(planTicketFields(data, 'office', schema), plan);
    assert.equal(templateFieldsSchema.safeParse(plan.fields.map(field => field.data)).error, undefined);
    assert.notEqual(planTicketFields(data, 'branch', schema).id, plan.id);

    const name = 'n'.repeat(64);
    data.get('plugin_fields_fields')!.push({ id: 13, name, label: 'a' + '🌍'.repeat(60), type: 'text', plugin_fields_containers_id: 2, is_active: 1 },
        { id: 130, name, label: '', type: 'text', plugin_fields_containers_id: 2, is_active: 1 });
    schema.get(clientTable)!.add(name);
    const long = planTicketFields(data, 'office', schema).fields.slice(-2).map(field => field.data);
    assert.equal(templateFieldsSchema.safeParse(long).error, undefined);
    assert.deepEqual(long.map(field => field.label), ['a' + '🌍'.repeat(49), name]);
});

test('keeps each ticket\'s custom values as typed and imports tickets without one', () => {
    const { data, schema } = fieldFixture();
    const ticketFields = planTicketFields(data, 'office', schema);
    const value = (plugin_fields_fields_id: number, stored: SourceRow['value']) => ({ id: 1, items_id: 70, plugin_fields_fields_id, value: stored });
    data.set('plugin_fields_values', [
        value(2, ' Client  NORTH & sons\n'), value(3, ''), value(4, 0), value(5, new Date('2025-03-10T00:00:00Z')),
        value(6, 'North'), value(10, 12), { ...value(2, 'Unknown ticket'), items_id: 404 },
    ]);
    const plan = buildMigration(data, 'office', new Map(), { ticketFields });
    assert.deepEqual(plan.tickets[0].fieldValues,
        { glpi_2_clientnamefield: 'Client  NORTH & sons', glpi_4_urgentfield: false, glpi_5_visitfield: '2025-03-10' });
    assert.deepEqual(plan.tickets[1].fieldValues, {});
    assert.equal(plan.tickets[1].data.status, 'WITHDRAWN');
    assert.deepEqual(plan.fieldValueCounts, { glpi_2_clientnamefield: 1, glpi_4_urgentfield: 1, glpi_5_visitfield: 1 });
    assert.deepEqual(plan.ticketForm, { id: migrationId('office', 'ticket-form', 'fields'), name: 'Imported ticket form',
        fields: ticketFields.fields.map(field => field.data) });

    const without = buildMigration(data, 'office', new Map());
    assert.deepEqual([without.tickets[0].fieldValues, without.ticketForm], [{}, undefined]);
    data.set('plugin_fields_fields', data.get('plugin_fields_fields')!.filter(field => field.id === 6));
    assert.equal(buildMigration(data, 'office', new Map(), { ticketFields: planTicketFields(data, 'office', schema) }).ticketForm, undefined);
});

test('plain ticket keys leave out GLPI- in keys and linked ticket notes, and change nothing else', () => {
    const data = fixture();
    data.set('tickets_tickets', [{ id: 1, tickets_id_1: 70, tickets_id_2: 71, link: 1 }]);
    const prefixed = buildMigration(data, 'head-office', new Map());
    const plain = buildMigration(data, 'head-office', new Map(), { plainTicketKeys: true });
    const links = (plan: typeof plain) => plan.tickets.map(ticket => ticket.timeline.find(event => event.content?.startsWith('Linked ticket:'))?.content);
    assert.deepEqual(prefixed.tickets.map(ticket => ticket.data.key), ['GLPI-HEAD-OFFICE-70', 'GLPI-HEAD-OFFICE-71']);
    assert.deepEqual(plain.tickets.map(ticket => ticket.data.key), ['HEAD-OFFICE-70', 'HEAD-OFFICE-71']);
    assert.deepEqual(links(prefixed), ['Linked ticket: GLPI-HEAD-OFFICE-71', 'Linked ticket: GLPI-HEAD-OFFICE-70']);
    assert.deepEqual(links(plain), ['Linked ticket: HEAD-OFFICE-71', 'Linked ticket: HEAD-OFFICE-70']);
    assert.deepEqual([prefixed.ticketKeyExample, plain.ticketKeyExample], ['GLPI-HEAD-OFFICE-70', 'HEAD-OFFICE-70']);
    assert.deepEqual([ticketKeyPrefix('head-office'), ticketKeyPrefix('head-office', true)], ['GLPI-HEAD-OFFICE-', 'HEAD-OFFICE-']);
    // A ticket has the same ID in both formats. That is how a retry with the other format is recognised.
    assert.deepEqual(plain.tickets.map(ticket => [ticket.data.id, ...ticket.timeline.map(event => event.id)]),
        prefixed.tickets.map(ticket => [ticket.data.id, ...ticket.timeline.map(event => event.id)]));
    assert.equal(buildMigration(new Map(), 'head-office', new Map(), { plainTicketKeys: true }).ticketKeyExample, null);
});

test('a plain label cannot reach into CompDesk\'s own ticket numbering', () => {
    const year = new Date().getFullYear();
    const [prefix] = generateTicketKey(year, 1).split('-');
    assert.equal(nativeKeyPrefix, prefix);
    assert.equal(generateTicketKey(year, 1), `${nativeKeyPrefix}-${year}-000001`);
    for (const label of [prefix, prefix.toLowerCase(), `${prefix.toLowerCase()}-${year}`, `${prefix}-1999`]) assert.ok(nativeKeyLabel(label), label);
    assert.equal(ticketKeyPrefix(`${prefix.toLowerCase()}-${year}`, true) + 123456, generateTicketKey(year, 123456));
    for (const label of ['acme', 'head-office', `${prefix}2`, `${prefix}-a`, `${prefix}-${year}-1`, `my-${prefix}`, `${prefix}-`, 'glpi']) {
        assert.ok(!nativeKeyLabel(label), label);
    }
});

function organized(data: ReturnType<typeof fixture>, options: MapperOptions = {}) {
    const mapper = createMigrationMapper(data, 'acme', new Map(), true, options);
    mapper.mapTickets(data);
    return mapper.finishPreview();
}
const noNames = { departments: new Map<string, string>(), organizations: new Map<string, string>(), categories: new Map<string, Map<string, string>>() };

test('departments, organizations, categories and collections arrive under their GLPI names', () => {
    const data = fixture();
    data.set('entities', [
        { id: 0, name: 'Entité racine', completename: 'Entité racine', entities_id: 0 },
        { id: 1, name: 'Head office', completename: 'Entité racine > Head office', entities_id: 0 },
        { id: 2, name: 'North', completename: 'Entité racine > Head office > North', entities_id: 1 },
    ]);
    data.set('itilcategories', [{ id: 5, entities_id: 1, name: 'Outlook', completename: 'Logiciel > Outlook' }]);
    data.get('tickets')![1].itilcategories_id = 9;
    data.set('groups', [{ id: 1, name: 'Level 1', completename: 'Support > Level 1' }]);
    data.set('knowbaseitems', [{ id: 3, name: 'Reset a password' }, { id: 4, name: 'Unsorted' }]);
    data.set('knowbaseitemcategories', [{ id: 8, name: 'Accounts', completename: 'FAQ > Accounts' }]);
    data.set('knowbaseitems_knowbaseitemcategories', [{ id: 1, knowbaseitems_id: 3, knowbaseitemcategories_id: 8 }]);
    const plan = organized(data);
    assert.deepEqual(plan.queues.map(queue => queue.name), ['Entité racine', 'Head office', 'North', 'Entity #12']);
    assert.deepEqual(plan.entityLinks.map(link => [link.organizationName, link.path]), [
        ['Entité racine', 'Entité racine'], ['Head office', 'Entité racine > Head office'],
        ['Head office', 'Entité racine > Head office > North'], [null, 'Entity #12'],
    ]);
    assert.deepEqual(plan.categories.map(category => category.name), ['Logiciel > Outlook', 'Imported category (#9)']);
    assert.deepEqual(plan.groups.map(group => group.name), ['Support > Level 1']);
    assert.deepEqual(plan.collections.map(collection => [collection.titleEn, collection.titleFr]), [['Accounts', 'Accounts'], ['Knowledge base', 'Base de connaissances']]);
    // Addresses come from the titles, never from the label of the import.
    assert.match(plan.collections[0].slug, /^accounts-[a-z0-9]{8}$/);
    assert.match(plan.collections[1].slug, /^knowledge-base-[a-z0-9]{8}$/);
    assert.match(plan.articles[0].slug, /^reset-a-password-[a-z0-9]{8}$/);
    assert.deepEqual(plan.renamed, []);
});

test('a GLPI name that is shared or already used in CompDesk falls back to the path, then to the GLPI ID', () => {
    const long = '🌍'.repeat(60);
    const entities: SourceRow[] = [
        { id: 0, name: 'Root', completename: 'Root', entities_id: 0 },
        { id: 1, name: 'North', completename: 'Root > North', entities_id: 0 },
        { id: 2, name: 'South', completename: 'Root > South', entities_id: 0 },
        { id: 3, name: 'IT', completename: 'Root > North > IT', entities_id: 1 },
        { id: 4, name: 'it', completename: 'Root > South > it', entities_id: 2 },
        { id: 5, name: 'Desk', completename: 'Root > North > Desk', entities_id: 1 },
        { id: 6, name: 'HR', entities_id: 0 },
        { id: 7, name: 'Lab', entities_id: 0 },
        { id: 8, name: 'Lab', entities_id: 2 },
        { id: 9, name: long, entities_id: 0 },
    ];
    const existingNames = { ...noNames, organizations: new Map([['compdesk-north', 'NORTH']]),
        departments: new Map([['compdesk-desk', 'desk'], ['compdesk-hr', 'HR'], ['compdesk-hr-6', 'hr (#6)']]) };
    const plan = (rows: SourceRow[], names = existingNames) => {
        const data = fixture();
        data.set('entities', rows);
        return organized(data, { existingNames: names });
    };
    const department = (entity: number) => migrationId('acme', 'department', entity);
    const names = (result: ReturnType<typeof organized>) => Object.fromEntries(result.entityLinks.map(link => [link.entityId, link.departmentName]));
    const first = plan(entities);
    assert.deepEqual(names(first), {
        0: 'Root', 1: 'North', 2: 'South', 3: 'Root > North > IT', 4: 'Root > South > it', 5: 'Root > North > Desk',
        6: 'HR (#6-2)', 7: 'Lab (#7)', 8: 'Lab (#8)', 9: '🌍'.repeat(49) + '…', 12: 'Entity #12',
    });
    assert.deepEqual(Object.fromEntries(first.entityLinks.map(link => [link.topLevelEntityId, link.organizationName])),
        { 0: 'Root', 1: 'Root > North', 2: 'South', 6: 'HR', 7: 'Lab', 9: '🌍'.repeat(49) + '…', null: null });
    assert.deepEqual(Object.fromEntries(first.renamed.map(record => [`${record.kind} ${record.sourceId}`, [record.glpiName, record.name, record.reason]])), {
        'department 3': ['IT', 'Root > North > IT', 'repeated-in-glpi'], 'department 4': ['it', 'Root > South > it', 'repeated-in-glpi'],
        'department 5': ['Desk', 'Root > North > Desk', 'used-in-compdesk'], 'department 6': ['HR', 'HR (#6-2)', 'used-in-compdesk'],
        'department 7': ['Lab', 'Lab (#7)', 'repeated-in-glpi'], 'department 8': ['Lab', 'Lab (#8)', 'repeated-in-glpi'],
        'department 9': [long, '🌍'.repeat(49) + '…', 'too-long'], 'organization 9': [long, '🌍'.repeat(49) + '…', 'too-long'],
        'organization 1': ['North', 'Root > North', 'used-in-compdesk'],
    });
    assert.equal(first.renamed.find(record => record.sourceId === 5)?.compDeskId, department(5));
    const taken = [...existingNames.departments.values(), ...first.queues.map(queue => queue.name)].map(name => name.toLowerCase());
    assert.equal(new Set(taken).size, taken.length);
    for (const name of [...first.queues.map(queue => queue.name), ...first.entityLinks.map(link => link.organizationName ?? '')]) {
        assert.ok(name.length <= 100 && !/[\uD800-\uDFFF]/u.test(name), name);
    }
    // The same snapshot and destination give the same names, whatever the order of the rows.
    assert.deepEqual(names(plan([...entities].reverse())), names(first));
    assert.deepEqual(plan(entities).queues, first.queues);
    // Two entities that share a long name stay within the limit with their IDs.
    assert.deepEqual(plan([{ id: 1, name: long }, { id: 22, name: long }]).queues.slice(0, 2).map(queue => queue.name),
        ['🌍'.repeat(47) + '… (#1)', '🌍'.repeat(46) + '… (#22)']);

    // On a retry each imported department keeps the name CompDesk has, also after an administrator renamed it.
    const imported = new Map(first.queues.map(queue => [queue.id!, queue.name])).set(department(1), 'Renamed in CompDesk');
    const retry = plan(entities, { ...existingNames, departments: new Map([...existingNames.departments, ...imported]) });
    assert.deepEqual(names(retry), { ...names(first), 1: 'Renamed in CompDesk' });
    assert.deepEqual(retry.renamed.filter(record => record.kind === 'department'), []);
});

test('an existing CompDesk organization with the name of a GLPI top-level entity is never the one new departments join', () => {
    const data = fixture();
    data.set('entities', [
        { id: 0, name: 'Root', entities_id: 0 }, { id: 1, name: 'North', completename: 'Root > North', entities_id: 0 }, { id: 2, name: 'IT', entities_id: 1 },
    ]);
    const organization = (entity: number) => migrationId('acme', 'organization', entity);
    const plan = organized(data, { existingNames: { ...noNames, organizations: new Map([['compdesk-north', 'North'], ['compdesk-root', 'root']]) } });
    assert.deepEqual(plan.entityLinks.map(link => [link.entityId, link.organizationId, link.organizationName]), [
        [0, organization(0), 'Root (#0)'], [1, organization(1), 'Root > North'], [2, organization(1), 'Root > North'], [12, null, null],
    ]);
    assert.deepEqual(plan.queues.map(queue => queue.name), ['Root', 'North', 'IT', 'Entity #12']);
    assert.deepEqual(plan.renamed.map(record => [record.kind, record.compDeskId, record.reason]),
        [['organization', organization(0), 'used-in-compdesk'], ['organization', organization(1), 'used-in-compdesk']]);
});

test('a category keeps its GLPI path and takes the GLPI ID only when its department already has that name', () => {
    const data = fixture();
    data.set('entities', [{ id: 0, name: 'Root' }, { id: 1, name: 'Branch' }]);
    data.set('itilcategories', [
        { id: 5, entities_id: 0, name: 'Printers', completename: 'Hardware > Printers' },
        { id: 6, entities_id: 0, name: 'printers', completename: 'hardware > printers' },
        { id: 7, entities_id: 1, name: 'Printers', completename: 'Hardware > Printers' },
        { id: 8, entities_id: 1, name: 'Access' },
        { id: 10, entities_id: 1, completename: 'Root > ' + '🌍'.repeat(60) },
    ]);
    data.get('tickets')![0].itilcategories_id = 9;
    const branch = migrationId('office', 'department', 1);
    const plan = buildMigration(data, 'office', new Map(), { existingNames: { ...noNames, categories: new Map([[branch, new Map([['compdesk-category', 'Access']])]]) } });
    const name = (entity: number, key: number) => plan.categories.find(category => category.id === migrationId('office', 'category', `${entity}/${key}`))?.name;
    assert.deepEqual([name(0, 5), name(0, 6), name(1, 7), name(1, 8), name(0, 9), name(1, 10)],
        ['Hardware > Printers', 'hardware > printers (#6)', 'Hardware > Printers', 'Access (#8)', 'Imported category (#9)', '…' + '🌍'.repeat(49)]);
    assert.deepEqual(plan.renamed.map(record => [record.kind, record.sourceId, record.reason]),
        [['category', 6, 'repeated-in-glpi'], ['category', 8, 'used-in-compdesk'], ['category', 10, 'too-long']]);
});

const recordType = (event: { metadata?: unknown }) => (event.metadata as { recordType: string }).recordType;
function conversation() {
    const data = fixture();
    data.get('tickets')![0].name = 'Imprimante en panne';
    data.set('tickettasks', [
        { id: 4, tickets_id: 70, users_id: 2, is_private: 1, date: created, content: '&#60;p&#62;Remplacer le toner&#60;/p&#62;' },
        { id: 5, tickets_id: 70, users_id: 2, is_private: 0, date: created, content: '' },
    ]);
    data.set('itilsolutions', [{ id: 8, items_id: 70, users_id: 2, date_creation: created, status: 3, content: '<p>Toner remplacé</p>' }]);
    data.set('ticketvalidations', [{ id: 3, tickets_id: 70, users_id: 1, users_id_validate: 2, comment_submission: '', comment_validation: 'OK',
        status: 3, submission_date: created, validation_date: created }]);
    data.set('tickets_tickets', [{ id: 1, tickets_id_1: 70, tickets_id_2: 71, link: 3 }]);
    data.set('items_tickets', [{ id: 6, tickets_id: 70, itemtype: 'Computer', items_id: 45 }]);
    data.set('groups_tickets', [{ id: 2, tickets_id: 70, groups_id: 1, type: 2 }]);
    data.get('logs')!.push({ id: 2, items_id: 70, itemtype: 'Ticket', date_mod: created, user_name: 'Jane Doe (10)', id_search_option: 150,
        linked_action: 0, old_value: '0', new_value: '82726' });
    return data;
}

test('the timeline holds what people wrote, and GLPI\'s own records are counted instead of written', () => {
    const plan = buildMigration(conversation(), 'office', new Map());
    const [ticket, other] = plan.tickets;
    const history = plan.users.find(user => user.name === 'Imported history')?.id;
    assert.deepEqual(ticket.timeline.map(event => [recordType(event), event.type, event.content]), [
        ['created', 'CREATED', 'Ticket created: Imprimante en panne'],
        ['follow-up', 'INTERNAL_NOTE', 'Private'], ['follow-up', 'COMMENT', 'Public'],
        ['task', 'INTERNAL_NOTE', 'Remplacer le toner'], ['task', 'COMMENT', 'Task'],
        ['solution', 'INTERNAL_NOTE', 'Solution\nToner remplacé'],
        ['approval request', 'INTERNAL_NOTE', 'Approval request'], ['approval response', 'INTERNAL_NOTE', 'Approval granted\nOK'],
        ['ticket link', 'INTERNAL_NOTE', 'Parent ticket: GLPI-OFFICE-71'],
    ]);
    assert.deepEqual(other.timeline.map(event => event.content), ['Ticket created: Trashed ticket', 'Child ticket: GLPI-OFFICE-70']);
    assert.deepEqual(ticket.timeline.filter(event => event.userId === history).map(recordType), ['ticket link']);
    assert.deepEqual(plan.technicalRecords, { 'Ticket details': 2, 'Document lists': 1, Changes: 2, 'Group participants': 1, 'Linked items': 1 });
    assert.equal(plan.truncatedNotes, 0);
    // The ticket page translates the creation sentence only in the form CompDesk writes itself.
    assert.equal(ticketHistoryText(ticket.timeline[0], 'fr', (message, values) => `${message} ← ${values?.title}`), 'Ticket created: {title} ← Imprimante en panne');
    // A requester reads the creation event, so it still carries nothing but the source reference.
    assert.deepEqual(ticket.timeline[0].metadata, { source: 'glpi', recordType: 'created', glpi: { table: 'glpi_tickets', id: 70 } });
});

test('the technical history option gathers GLPI\'s records in one note per ticket and changes nothing else', () => {
    const data = conversation();
    const base = buildMigration(data, 'office', new Map());
    const plan = buildMigration(data, 'office', new Map(), { technicalHistory: true });
    const technical = (event: { metadata?: unknown }) => recordType(event) === 'technical history';
    assert.deepEqual(plan.tickets.map(ticket => ticket.timeline.filter(technical).length), [1, 1]);
    assert.deepEqual(plan.tickets.map(ticket => ticket.timeline.filter(event => !technical(event))), base.tickets.map(ticket => ticket.timeline));
    assert.deepEqual(plan.technicalRecords, base.technicalRecords);
    const note = plan.tickets[0].timeline.find(technical)!;
    assert.equal(note.content, [
        'Source ticket #70 · status 4 · priority 5 · urgency ? · impact 4 · entity #0 · category #0 · request type #0 · times in UTC',
        'Participant: user #1 (requester)', 'Participant: user #2 (assigned)', 'Participant: user #3 (requester)', 'Participant: user #99 (observer)',
        '', 'Changes', '2024-06-07 10:00 · Unknown · field 0: Old → New', '2024-06-07 10:00 · Jane Doe (10) · field 150: 0 → 82726',
        '', 'Group participants', '#2 · groups id 1 · type 2',
        '', 'Linked items', '#6 · itemtype Computer · items id 45',
        '', 'Documents', '#5 · file.pdf',
    ].join('\n'));
    assert.deepEqual([note.type, note.userId], ['INTERNAL_NOTE', plan.users.find(user => user.name === 'Imported history')?.id]);
    const source = (note.metadata as { glpi: Record<string, unknown> & { participants: unknown[] } }).glpi;
    assert.deepEqual([source.status, source.priority, source.entities_id, source.participants[0]], [4, 5, 0, { users_id: 1, type: 1, alternative_email: null }]);
    assert.equal(plan.tickets[1].timeline.find(technical)?.content,
        'Source ticket #71 · status 6 · priority ? · urgency ? · impact ? · entity #12 · category #0 · request type #0 · times in UTC');

    data.get('logs')!.push(...Array.from({ length: 400 }, (_, index) => ({ id: 100 + index, items_id: 70, itemtype: 'Ticket', date_mod: created,
        user_name: 'Agent', old_value: 'x'.repeat(300), new_value: String(index) })));
    const long = buildMigration(data, 'office', new Map(), { technicalHistory: true });
    const content = long.tickets[0].timeline.find(technical)!.content!;
    assert.ok(content.length <= 10_000 && content.length > 9_000, String(content.length));
    assert.match(content, /\n2024-06-07 10:00 · Agent · field 0: x{199}… → \d+\n… \d+ more lines are in the GLPI backup\.$/);
    assert.deepEqual([long.truncatedNotes, long.tickets[0].timeline.filter(technical).length, long.technicalRecords.Changes], [1, 1, 402]);
});

test('GLPI rich text becomes clean text, whichever way GLPI stored its markup', () => {
    const paragraphs = 'Bonjour,\n\nLa licence a bien été attribué.\n\nCordialement,';
    const breaks = 'Bonjour,\nL\'accès a bien été configuré.\nBien cordialement';
    // GLPI 10 rows: the markup under one layer of &#60; &#62; &#38;.
    assert.equal(richText('&#60;p&#62;Bonjour,&#60;/p&#62;\n&#60;p&#62;La licence a bien été attribué.&#60;/p&#62;\n&#60;p&#62;Cordialement,&#60;/p&#62;'), paragraphs);
    assert.equal(richText('&#60;p&#62;Bonjour,&#60;br data-start="12" data-end="15"&#62;L\'accès a bien été configuré.'
        + '&#60;br data-start="40" data-end="43" data-is-only-node=""&#62;Bien cordialement&#60;/p&#62;'), breaks);
    assert.equal(richText('&#60;p&#62;Bonjour&#38;nbsp;!&#60;/p&#62;&#60;p&#62;&#38;nbsp;&#60;/p&#62;&#60;p&#62;&#60;/p&#62;&#60;p&#62;Fin &#38;amp; suite&#60;/p&#62;'), 'Bonjour !\n\nFin & suite');
    // GLPI 11 rows: the markup itself.
    assert.equal(richText('<p>Bonjour,</p>\r\n<p>La licence a bien été attribué.</p>\r\n<p>Cordialement,</p>'), paragraphs);
    assert.equal(richText('<p>Bonjour,<br data-start="12" data-end="15">L\'accès a bien été configuré.<br data-start="40" data-end="43" data-is-only-node="">Bien cordialement</p>'), breaks);
    assert.equal(richText('<p>Merci</p>'), 'Merci');
    assert.equal(richText('<p>Bonjour&nbsp;!</p><p>&nbsp;</p><p></p><p>Fin</p>'), 'Bonjour !\n\nFin');
    // Rows from before GLPI 10: < and > as &lt; and &gt;, and nothing else.
    assert.equal(richText('&lt;p&gt;Merci&lt;/p&gt;&lt;p&gt;R&amp;D&lt;/p&gt;'), 'Merci\n\nR&D');

    // A tag typed as visible text is escaped once more than the markup and stays visible.
    assert.equal(richText('&#60;p&#62;Tapez &#38;lt;br&#38;gt; ici&#60;/p&#62;'), 'Tapez <br> ici');
    assert.equal(richText('<p>Tapez &lt;br&gt; ici</p>'), 'Tapez <br> ici');
    // Text without markup keeps its brackets, ampersands and line breaks.
    assert.equal(richText('a < b && c > d'), 'a < b && c > d');
    assert.equal(richText('Contact : Jean <jean@example.com>'), 'Contact : Jean <jean@example.com>');
    assert.equal(richText('a &#60; b &#38;&#38; c &#62; d, Jean &#60;jean@example.com&#62;, R&#38;D'), 'a < b && c > d, Jean <jean@example.com>, R&D');
    assert.equal(richText('Ligne 1\r\nLigne 2\r\n\r\nLigne 4'), 'Ligne 1\nLigne 2\n\nLigne 4');
    assert.equal(richText('R&D\r\nLigne 2\r\n\r\nLigne 4'), 'R&D\nLigne 2\n\nLigne 4');

    assert.equal(richText('&#60;ul&#62;&#60;li&#62;Un&#60;ul&#62;&#60;li&#62;Un A&#60;/li&#62;&#60;li&#62;Un B&#60;/li&#62;&#60;/ul&#62;&#60;/li&#62;&#60;li&#62;Deux&#60;/li&#62;&#60;/ul&#62;'
        + '&#60;ol&#62;&#60;li&#62;Premier&#60;/li&#62;&#60;li&#62;Second&#60;/li&#62;&#60;/ol&#62;'), ' * Un\n   * Un A\n   * Un B\n * Deux\n\n 1. Premier\n 2. Second');
    assert.equal(richText('<p>Postes :</p><table><tr><th>Poste</th><th>IP</th></tr><tr><td>PC-01</td><td>10.0.0.1</td></tr></table>'),
        'Postes :\n\nPoste   IP\nPC-01   10.0.0.1');
    assert.equal(richText('<h2>Étapes</h2><div>Une</div><div><br></div><div>Deux</div>'), 'Étapes\n\nUne\n\nDeux');
    // Link targets, inline images, scripts and styles are left out, as before.
    assert.equal(richText('<p>Voir <a href="https://example.org/doc">la doc</a> <img src="x.png" alt="capture"><script>alert(1)</script><style>p{}</style></p>'), 'Voir la doc');
    assert.equal(richText('   '), '');
});

test('names and titles are plain text: entities are decoded once and brackets stay', () => {
    assert.equal(nameText('R&#38;D &#60;urgent&#62; &#38;amp; caf&eacute; &quot;x&quot; x?a=1&para=2'), 'R&D <urgent> &amp; café "x" x?a=1&para=2');
    assert.equal(nameText('Jean <jean@example.com>'), 'Jean <jean@example.com>');
    assert.equal(nameText('a < b && c > d'), 'a < b && c > d');
    assert.equal(nameText('&#60;b&#62;Urgent&#60;/b&#62; Prix&nbsp;: 5&#8364; &foo;'), '<b>Urgent</b> Prix : 5€ &foo;');

    const data = fixture();
    Object.assign(data.get('tickets')![0], { name: 'Licence R&#38;D &#60;Office&#62;', content: '&#60;p&#62;Bonjour,&#60;/p&#62;&#60;p&#62;Merci&#60;/p&#62;' });
    data.get('itilfollowups')![1].content = '&#60;p&#62;C\'est fait.&#60;br&#62;Cordialement&#60;/p&#62;';
    data.set('entities', [{ id: 0, name: 'Si&#232;ge', completename: 'Si&#232;ge' }, { id: 1, name: 'R&#38;D', completename: 'Si&#232;ge &#62; R&#38;D' }]);
    data.set('itilcategories', [{ id: 5, entities_id: 1, name: 'Outlook', completename: 'Logiciel &#62; Outlook' }]);
    data.set('knowbaseitems', [{ id: 3, name: 'Mot de passe &#38; compte', answer: '&#60;h2&#62;Étapes&#60;/h2&#62;&#60;ul&#62;&#60;li&#62;Ouvrir&#60;/li&#62;&#60;/ul&#62;' }]);
    const plan = buildMigration(data, 'office', new Map());
    const [ticket] = plan.tickets;
    assert.deepEqual([ticket.data.title, ticket.data.description], ['Licence R&D <Office>', 'Bonjour,\n\nMerci']);
    assert.deepEqual(ticket.timeline.map(event => event.content), ['Ticket created: Licence R&D <Office>', 'Private', 'C\'est fait.\nCordialement']);
    assert.deepEqual(plan.queues.slice(0, 2).map(queue => queue.name), ['Siège', 'R&D']);
    assert.deepEqual(plan.categories.map(category => category.name), ['Logiciel > Outlook']);
    assert.deepEqual([plan.articles[0].titleEn, plan.articles[0].contentFr], ['Mot de passe & compte', 'Étapes\n\n * Ouvrir']);
});
