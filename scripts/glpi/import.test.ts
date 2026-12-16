import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import { createConnection } from 'mysql2/promise';
import { performanceSql } from '../../src/lib/agent-performance';
import { projectTicketFormForRole } from '../../src/lib/api-dto';
import { loadStaffScope, ticketScopeWhere } from '../../src/lib/permissions';
import { ticketActivitySql } from '../../src/lib/statistics-server';
import { serializeTemplate } from '../../src/lib/ticket-form/service';
import { TicketFormValidationError, validateTicketFormSubmission } from '../../src/lib/ticket-form/validation';
import { migrationId } from './mapping';
import { formattedVersion } from '../../src/lib/rich-text';

const mysql = process.env.GLPI_TEST_MYSQL_URL;
const postgres = process.env.GLPI_TEST_POSTGRES_URL;
const fixture = [
    "configs (context text, name text, value text)",
    "users (id int primary key, name text, is_active int)",
    "useremails (id int primary key, users_id int, email text)",
    "entities (id int primary key, name text, entities_id int)",
    "itilcategories (id int primary key, name text)",
    "groups (id int primary key, name text)",
    "groups_users (id int primary key, users_id int, groups_id int)",
    "tickets (id int primary key, name text, date datetime, solvedate datetime, status int, entities_id int)",
    "tickets_users (id int primary key, tickets_id int, users_id int, type int)",
    "tickets_tickets (id int primary key, tickets_id_1 int, tickets_id_2 int, link int)",
    "itilfollowups (id int primary key, items_id int, itemtype text, users_id int, is_private int, date datetime, content text)",
    "tickettasks (id int primary key, tickets_id int, is_private int)",
    "itilsolutions (id int primary key, items_id int, itemtype text, users_id int, date_creation datetime, status int)",
    "logs (id int primary key, items_id int, itemtype text)",
    "documents (id int primary key, tickets_id int, filename text, filepath text, mime text)",
    "documents_items (id int primary key, documents_id int, itemtype text, items_id int)",
];
// The singlesignon and Fields plugins are installed after the first import.
const plugins = [
    "plugin_singlesignon_providers (id int primary key, type text, url_resource_owner_details text, client_secret text, is_deleted int)",
    "plugin_singlesignon_providers_users (id int primary key, plugin_singlesignon_providers_id int, users_id int, remote_id varchar(255))",
    "plugin_fields_containers (id int primary key, name text, label text, itemtypes text, is_active int)",
    "plugin_fields_fields (id int primary key, name text, label text, type text, plugin_fields_containers_id int, mandatory int, is_active int)",
    "plugin_fields_ticketclientinfos (id int primary key, items_id int, itemtype varchar(255), clientnamefield varchar(255), visitfield date, sitefield int)",
];
const clientObjectId = '11111111-aaaa-4bbb-8ccc-000000000001', technicianObjectId = '22222222-aaaa-4bbb-8ccc-000000000002';
const clientSecret = 'singlesignon-client-secret';

test('GLPI rehearsal uses both disposable database services', { skip: !process.env.CI && !mysql && !postgres }, () => {
    assert.ok(mysql && postgres, 'Set both GLPI_TEST_MYSQL_URL and GLPI_TEST_POSTGRES_URL');
});

test('read-only GLPI preview, paged import, reports, access removal and attachment repair', {
    skip: !mysql || !postgres, timeout: 300_000,
}, async () => {
    const name = 'glpi_test_' + randomBytes(6).toString('hex');
    const password = randomBytes(18).toString('hex');
    const base = await mkdtemp(path.join(tmpdir(), 'compdesk-glpi-'));
    const files = path.join(base, 'files');
    const storage = path.join(base, 'private');
    const pg = new PrismaClient({ datasourceUrl: postgres });
    const target = new URL(postgres!);
    target.pathname = '/' + name;
    const db = new PrismaClient({ datasourceUrl: target.href });
    const admin = await createConnection(mysql!);
    const origin = new URL(mysql!);
    const env = {
        ...process.env, DATABASE_URL: target.href, ATTACHMENT_STORAGE_DIR: storage,
        GLPI_DB_HOST: origin.hostname, GLPI_DB_PORT: origin.port || '3306', GLPI_DB_NAME: name,
        GLPI_DB_USER: name, GLPI_DB_PASSWORD: password, GLPI_DB_TLS: 'disabled', GLPI_DB_CA_FILE: '',
    };
    let reportNumber = 0;
    async function run(source: string, preview = false, expected = 0, extra = ['--assume-utc']) {
        const report = path.join(base, ++reportNumber + '.json');
        const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/glpi/cli.ts', '--source', source,
            '--files', files, '--report', report, ...(preview ? ['--dry-run'] : ['--apply', '--yes']), ...extra],
        { env, encoding: 'utf8', timeout: 45000 });
        assert.equal(result.status, expected, result.stderr + result.stdout);
        const output = (result.stdout + result.stderr).toLowerCase();
        assert.ok(![clientObjectId, technicianObjectId, clientSecret].some(value => output.includes(value)), 'Object IDs and secrets stay out of the console');
        if (expected === 1) return result.stderr;
        return JSON.parse(await readFile(report, 'utf8'));
    }
    let createdPg = false, createdMysql = false, createdReader = false;
    try {
        await mkdir(files);
        await pg.$executeRawUnsafe('CREATE DATABASE ' + name);
        createdPg = true;
        const deploy = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env, encoding: 'utf8' });
        assert.equal(deploy.status, 0, deploy.stderr);
        await admin.query('CREATE DATABASE ' + name);
        createdMysql = true;
        await admin.query('USE ' + name);
        await admin.query("CREATE USER ?@'%' IDENTIFIED BY ?", [name, password]);
        createdReader = true;
        await admin.query("GRANT SELECT ON " + name + ".* TO ?@'%'", [name]);
        for (const table of fixture) await admin.query('CREATE TABLE glpi_' + table);
        await admin.query("INSERT INTO glpi_configs VALUES ('core','version','11.0.0')");
        await admin.query("INSERT INTO glpi_users VALUES (1,'Client',1),(2,'Technician',1),(3,'Former',0)");
        await admin.query("INSERT INTO glpi_entities VALUES (1,'IT',0)");
        await admin.query("INSERT INTO glpi_groups VALUES (1,'Support')");
        await admin.query('INSERT INTO glpi_groups_users VALUES (1,2,1)');
        await admin.query("INSERT INTO glpi_tickets VALUES (1,'First','2025-03-10 10:00','2025-03-12 10:00',5,1)");
        await admin.query("INSERT INTO glpi_tickets SELECT seq,'Later','2026-03-10',NULL,1,1 FROM seq_2_to_101");
        await admin.query('INSERT INTO glpi_tickets_users VALUES (1,1,1,1),(2,1,2,2)');
        await admin.query('INSERT INTO glpi_tickets_tickets VALUES (1,1,101,1)');
        // The private follow-up is stored the way GLPI 10 stored rich text.
        await admin.query("INSERT INTO glpi_itilfollowups VALUES (1,1,'Ticket',2,0,'2025-03-10 10:25','<p>Reply <b>now</b></p>'),(2,101,'Ticket',2,1,'2026-03-11',?)",
            ['&#60;p&#62;Bonjour,&#60;/p&#62;&#60;p&#62;Note priv&#38;eacute;e &#38;lt;br&#38;gt;&#60;/p&#62;']);
        await admin.query("INSERT INTO glpi_logs VALUES (1,1,'Ticket'),(2,1,'Ticket'),(3,101,'Ticket')");
        await admin.query("INSERT INTO glpi_itilsolutions VALUES (1,1,'Ticket',2,'2025-03-12 10:00',3)");
        await admin.query("INSERT INTO glpi_documents VALUES (1,0,'note.txt','note.txt','text/plain')");
        await admin.query("INSERT INTO glpi_documents_items VALUES (1,1,'ITILFollowup',2),(2,1,'Ticket',101)");

        const source = 'branch-east';
        assert.ok((await run(source, true, 0, [])).localTimeColumns.includes('glpi_tickets.date'));
        assert.match(await run(source, false, 1, []), /without a time zone/);
        const preview = await run(source, true);
        assert.equal(preview.newTickets, 101);
        assert.deepEqual([preview.plainTicketKeys, preview.ticketKeyExample], [false, 'GLPI-BRANCH-EAST-1']);
        assert.equal(preview.attachmentsNeedingAttention, 1);
        assert.equal(await db.ticket.count(), 0);
        assert.equal(await db.groupMember.count(), 0);
        assert.equal((await run(source, false, 2)).createdTickets, 101);
        // The timeline holds the conversation: 101 creations, two follow-ups, one solution and both sides of a ticket link.
        // GLPI's change log, ticket details and document list are counted and left out.
        assert.deepEqual([preview.historyEntries, preview.technicalHistory], [106, { written: false, sourceRecords: { 'Ticket details': 101, 'Document lists': 1, Changes: 3 } }]);
        assert.equal(await db.timelineEvent.count(), 106);
        const timelineOf = (ticketId: string, type: 'CREATED' | 'INTERNAL_NOTE') => db.timelineEvent.findMany({ where: { ticketId, type }, orderBy: { id: 'asc' } });
        assert.deepEqual((await timelineOf(migrationId(source, 'ticket', 1), 'CREATED')).map(event => event.content), ['Ticket created: First']);
        assert.deepEqual((await timelineOf(migrationId(source, 'ticket', 101), 'INTERNAL_NOTE')).map(event => event.content).sort(),
            ['Bonjour,\n\nNote privée <br>', 'Linked ticket: GLPI-BRANCH-EAST-1']);
        assert.equal(await db.user.count({ where: { name: 'Imported history' } }), 1);
        // A second label meets the department name the first one took.
        const other = await run('branch', true);
        assert.equal(other.newTickets, 101);
        assert.deepEqual([preview.renamedRecords, other.renamedRecords], [[], [{ kind: 'department', sourceId: 1,
            compDeskId: migrationId('branch', 'department', 1), glpiName: 'IT', name: 'IT (#1)', reason: 'used-in-compdesk' }]]);
        assert.equal((await db.queue.findUniqueOrThrow({ where: { id: migrationId(source, 'department', 1) } })).name, 'IT');
        assert.equal(await db.timelineEvent.count({ where: { content: { startsWith: 'Linked ticket:' } } }), 2);
        assert.equal(await db.user.count({ where: { isActive: true } }), 0);
        const userId = migrationId(source, 'user', 2);
        const groupId = migrationId(source, 'group', 1);
        const queueId = migrationId(source, 'department', 1);
        await db.user.update({ where: { id: userId }, data: { isActive: true, role: 'AGENT' } });
        await db.queueGroup.create({ data: { groupId, queueId, role: 'agent' } });
        const from = new Date('2025-01-01Z'), through = new Date('2025-12-31Z');
        type Measure = { day?: string; responses: number; resolved: number; responseSeconds: number };
        const managed = () => db.$queryRaw<Measure[]>(performanceSql({ kind: 'managed', queueIds: [queueId] }, from, through));
        const overview = await db.$queryRaw<Measure[]>(ticketActivitySql(Prisma.sql`t.queue_id = ${queueId}`, from, through));
        for (const row of [overview.find(item => !item.day), (await managed())[0]]) {
            assert.equal(row?.responses, 1);
            assert.equal(row?.resolved, 1);
            assert.equal(row?.responseSeconds, 1500);
        }
        assert.equal((await db.groupMember.deleteMany({ where: { userId } })).count, 1);
        await writeFile(path.join(files, 'note.txt'), 'abc');
        // Earlier builds kept no ledger. A rerun adopts the records that still exist.
        await db.glpiImportRecord.deleteMany({ where: { source } });
        const retry = await run(source);
        assert.equal(await db.glpiImportRecord.count({ where: { source, kind: 'ticket' } }), 101);
        assert.equal(retry.initialMemberships, 0);
        assert.equal(retry.createdTickets, 0);
        assert.equal(retry.copiedAttachments, 1);
        const attachment = await db.attachment.findFirstOrThrow();
        assert.equal(attachment.isInternal, true);
        const stored = path.join(storage, attachment.ticketId, attachment.id + '.txt');
        await writeFile(stored, 'xyz');
        assert.match((await run(source, true)).issues[0].reason, /SHA-256/);
        assert.equal((await run(source, false, 2)).copiedAttachments, 0);
        assert.equal(await readFile(stored, 'utf8'), 'xyz');
        await unlink(stored);
        assert.equal((await run(source)).copiedAttachments, 1);
        assert.equal(await readFile(stored, 'utf8'), 'abc');
        assert.equal((await run(source)).copiedAttachments, 0);
        assert.equal(await db.groupMember.count({ where: { userId } }), 0);
        assert.deepEqual(await managed(), []);
        assert.equal(await db.ticket.count(), 101);
        // An import made before formatting was kept gets it back with a command of its own.
        const reply = { id: migrationId(source, 'event', '1/follow-up/1') };
        const formattedReply = await db.timelineEvent.findUniqueOrThrow({ where: reply });
        assert.ok(formattedVersion((formattedReply.metadata as { rich: unknown }).rich, formattedReply.content));
        const earlier = Object.fromEntries(Object.entries(formattedReply.metadata as Prisma.JsonObject).filter(([key]) => key !== 'rich'));
        await db.timelineEvent.update({ where: reply, data: { metadata: earlier } });
        const formatting = (...extra: string[]) => {
            const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/glpi/cli.ts', '--backfill-formatting', '--source', source, '--assume-utc', ...extra], { env, encoding: 'utf8', timeout: 45000 });
            assert.equal(result.status, 0, result.stderr + result.stdout);
            return result.stdout;
        };
        const shown = formatting('--dry-run', '--ticket', 'GLPI-BRANCH-EAST-1');
        assert.match(shown, /0 ticket description\(s\) and 1 follow-up\(s\)/);
        assert.match(shown, /"now" \(bold\)[^]*Nothing was changed/);
        assert.deepEqual((await db.timelineEvent.findUniqueOrThrow({ where: reply })).metadata, earlier);
        assert.match(formatting('--apply', '--yes'), /1 record\(s\) updated/);
        assert.deepEqual(await db.timelineEvent.findUniqueOrThrow({ where: reply }), formattedReply);
        assert.match(formatting('--apply', '--yes'), /Nothing was changed/);
        const deletedTicket = migrationId(source, 'ticket', 50), deletedUser = migrationId(source, 'user', 3);
        await db.ticket.delete({ where: { id: deletedTicket } });
        await db.user.delete({ where: { id: deletedUser } });
        const pending = await run(source, true);
        assert.deepEqual([pending.deletedInCompDesk.tickets, pending.deletedInCompDesk.users, pending.newTickets], [1, 1, 0]);
        assert.equal(pending.deletedRecords, 'skip');
        const kept = await run(source);
        assert.equal(kept.createdTickets, 0);
        assert.equal(kept.skippedDeleted.tickets, 1);
        assert.equal(await db.ticket.count({ where: { id: deletedTicket } }), 0);
        assert.equal(await db.user.count({ where: { id: deletedUser } }), 0);
        const restored = await run(source, false, 0, ['--assume-utc', '--restore-deleted']);
        assert.equal(restored.restoredTickets, 1);
        assert.equal(await db.ticket.count(), 101);
        assert.equal(await db.user.count({ where: { id: deletedUser } }), 1);
        const options = ['--assume-utc', '--entity-organizations'];
        assert.equal(await db.organization.count(), 0);
        assert.match(await run(source, false, 1, options), /Turn on Organizations/);
        await db.appSetting.create({ data: { key: 'feature_organizations_enabled', value: 'true' } });
        const legacy = await run(source, false, 0, options);
        assert.equal(legacy.organizationReview[0].status, 'existing-department');
        assert.equal(await db.organization.count(), 0);
        assert.equal((await db.queue.findUniqueOrThrow({ where: { id: queueId } })).organizationId, null);

        // Plugin options on a label imported without them. The label keeps its binding and nothing that exists changes.
        const extras = ['--assume-utc', '--entra-object-ids', '--ticket-fields'];
        assert.match(await run(source, true, 1, extras), /--entra-object-ids requires glpi_plugin_singlesignon_providers/);
        for (const table of plugins) await admin.query('CREATE TABLE glpi_' + table);
        await admin.query("INSERT INTO glpi_plugin_singlesignon_providers VALUES (1,'generic','https://graph.microsoft.com/v1.0/me',?,0),"
            + "(2,'generic','https://sso.example.org/me',?,0)", [clientSecret, clientSecret]);
        await admin.query('INSERT INTO glpi_plugin_singlesignon_providers_users VALUES (1,1,1,?),(2,1,2,?),(3,1,3,?),(4,2,3,?)',
            [clientObjectId.toUpperCase(), technicianObjectId, 'former@example.org', '33333333-aaaa-4bbb-8ccc-000000000003']);
        await admin.query("INSERT INTO glpi_plugin_fields_containers VALUES (2,'clientinfo','Client information',?,1)", ['["Ticket"]']);
        await admin.query("INSERT INTO glpi_plugin_fields_fields VALUES (2,'clientnamefield','Client name','text',2,1,1),"
            + "(3,'visitfield','Visit','date',2,0,1),(4,'sitefield','Site','dropdown-Location',2,0,1)");
        await admin.query("INSERT INTO glpi_plugin_fields_ticketclientinfos VALUES (1,1,'Ticket',' Client  NORTH ','2025-03-10',5),"
            + "(2,100,'Ticket','',NULL,0),(3,101,'Ticket','client north',NULL,0),(4,999,'Ticket','Purged',NULL,0)");
        await db.user.update({ where: { id: userId }, data: { entraObjectId: technicianObjectId.toUpperCase() } });
        const late = await run(source, false, 0, extras);
        assert.ok(!JSON.stringify(late).includes(clientSecret));
        assert.deepEqual([late.entraObjectIdsToSet, late.entraObjectIdsNotUpdated, late.createdTickets], [0, 1, 0]);
        assert.equal(late.warnings['Sign-in links of other providers ignored'], 1);
        assert.equal(late.warnings['Microsoft sign-in links without a valid object ID'], 1);
        assert.equal((await db.user.findUniqueOrThrow({ where: { id: migrationId(source, 'user', 1) } })).entraObjectId, null);
        assert.equal((await db.user.findUniqueOrThrow({ where: { id: userId } })).entraObjectId, technicianObjectId.toUpperCase());
        assert.deepEqual([late.ticketForm.status, late.ticketFields[0].ticketsWithValue], ['create', 2]);
        const lateForm = migrationId(source, 'ticket-form', 'fields');
        assert.equal(await db.ticketFormTemplateField.count({ where: { templateId: lateForm, fieldKey: { startsWith: 'glpi_' } } }), 2);
        assert.equal((await db.queue.findUniqueOrThrow({ where: { id: queueId } })).defaultTemplateId, null);
        assert.equal(await db.ticket.count({ where: { resolvedTemplateId: lateForm } }), 0);
        await db.ticketFormTemplate.delete({ where: { id: lateForm } });
        const gone = await run(source, true, 0, extras);
        assert.deepEqual([gone.deletedInCompDesk.ticketForms, gone.ticketForm.status, gone.ticketFields[0].onForm], [1, 'deleted', false]);
        const plain = ['--assume-utc', '--plain-ticket-keys'];
        assert.match(await run(source, true, 1, plain), /already imported GLPI-BRANCH-EAST-1, .*Run again without --plain-ticket-keys/);
        await admin.query("UPDATE glpi_tickets SET name='Changed' WHERE id=1");
        assert.match(await run(source, true, 1), /different GLPI installation/);
        await db.appSetting.delete({ where: { key: 'migration_glpi_source_' + source } });
        assert.match(await run(source, true, 1), /without a verified source/);

        // A separate installation has two branches, a nested child and a dangling reference.
        await admin.query('ALTER TABLE glpi_entities ADD completename text');
        await admin.query("INSERT INTO glpi_entities VALUES (0,'Root',0,'Root'),(2,'Desk',1,'Root > IT > Desk'),(3,'IT',0,'Root > IT')");
        await admin.query('UPDATE glpi_tickets SET entities_id=0 WHERE id=1');
        await admin.query('UPDATE glpi_tickets SET entities_id=2 WHERE id=101');
        await admin.query('UPDATE glpi_tickets SET entities_id=3 WHERE id=99');
        await admin.query('UPDATE glpi_tickets SET entities_id=99 WHERE id=100');
        await admin.query('ALTER TABLE glpi_itilcategories ADD entities_id int');
        await admin.query("INSERT INTO glpi_itilcategories VALUES (7,'Service',0)");
        await admin.query('ALTER TABLE glpi_tickets ADD itilcategories_id int DEFAULT 7');
        const label = 'branches';
        const key = (kind: string, id: number) => migrationId(label, kind, id);
        const org = (id: number) => key('organization', id);
        const department = (id: number) => key('department', id);
        const readQueue = (id: number) => db.queue.findUniqueOrThrow({ where: { id: department(id) } });
        // A first import with every option. The technician's object ID already belongs to the account of the other label.
        const full = [...options, '--entra-object-ids', '--ticket-fields'];
        const form = migrationId(label, 'ticket-form', 'fields');
        // CompDesk already has an organization called like the root entity. Both top-level entities 1 and 3 are called IT,
        // and the first label's department holds that name.
        const unrelated = await db.organization.create({ data: { name: 'root' } });
        const planned = await run(label, true, 0, full);
        assert.equal(planned.newOrganizations, 3);
        assert.equal(planned.newLinks, 4);
        assert.equal(planned.linksNeedingReview, 1);
        assert.equal(planned.organizationReview[4].status, 'missing-entity');
        assert.equal(await db.organization.count(), 1);
        assert.deepEqual(planned.renamedRecords.map((record: Record<string, unknown>) => [record.kind, record.sourceId, record.glpiName, record.name, record.reason]), [
            ['organization', 0, 'Root', 'Root (#0)', 'used-in-compdesk'],
            ['department', 1, 'IT', 'IT (#1)', 'used-in-compdesk'], ['organization', 1, 'IT', 'IT (#1)', 'repeated-in-glpi'],
            ['department', 3, 'IT', 'Root > IT', 'used-in-compdesk'], ['organization', 3, 'IT', 'Root > IT', 'repeated-in-glpi'],
        ]);
        assert.equal(planned.entraObjectIdsToSet, 1);
        assert.deepEqual(planned.entraObjectIdReview, [{ sourceUserId: 2, compDeskUserId: key('user', 2), issue: 'used-in-compdesk',
            objectIds: [technicianObjectId], heldByCompDeskUserId: userId }]);
        assert.equal(planned.ticketForm.status, 'create');
        assert.deepEqual(planned.ticketFields.map((field: Record<string, unknown>) => [field.fieldKey, field.type, field.required, field.ticketsWithValue, field.onForm]),
            [['glpi_2_clientnamefield', 'TEXT', true, 2, true], ['glpi_3_visitfield', 'DATE', false, 1, true]]);
        assert.deepEqual(planned.ticketFieldsNotImported,
            [{ sourceFieldId: 4, container: 'Client information', label: 'Site', type: 'dropdown-Location', reason: 'unsupported-type' }]);
        assert.deepEqual(planned.ticketFieldRowsWithoutTicket, { glpi_plugin_fields_ticketclientinfos: 1 });
        assert.equal(await db.ticketFormTemplate.count({ where: { id: form } }), 0);
        const created = await run(label, false, 0, full);
        assert.deepEqual(created.organizationReview, planned.organizationReview);
        assert.equal(created.createdTickets, 101);
        assert.equal((await db.user.findUniqueOrThrow({ where: { id: key('user', 1) } })).entraObjectId, clientObjectId);
        assert.equal((await db.user.findUniqueOrThrow({ where: { id: key('user', 2) } })).entraObjectId, null);
        assert.equal(created.identityReview.find((person: { sourceUserId?: number }) => person.sourceUserId === 1).entraObjectId, clientObjectId);
        const template = await db.ticketFormTemplate.findUniqueOrThrow({ where: { id: form }, include: { fields: true } });
        assert.equal(template.fields.length, await db.ticketFormTemplateField.count({ where: { template: { isSystemDefault: true } } }) + 2);
        assert.equal(await db.queue.count({ where: { defaultTemplateId: form } }), 5);
        // The ticket page reads custom fields through this projection. A requester sees the values as typed.
        const imported = async (id: number) => projectTicketFormForRole(await db.ticket.findUniqueOrThrow({ where: { id: key('ticket', id) } }), 'USER');
        const first = await imported(1);
        assert.equal(first.resolvedTemplateId, form);
        assert.equal(first.formSchemaSnapshot?.fields.find(field => field.fieldKey === 'glpi_2_clientnamefield')?.label, 'Client name');
        assert.deepEqual([first.submittedFormValues.glpi_2_clientnamefield, first.submittedFormValues.glpi_3_visitfield], ['Client  NORTH', '2025-03-10']);
        assert.equal((await imported(101)).submittedFormValues.glpi_2_clientnamefield, 'client north');
        assert.equal('glpi_2_clientnamefield' in (await imported(100)).submittedFormValues, false);
        // A new ticket in an imported department must answer the field GLPI made mandatory.
        const fields = serializeTemplate(template).fields;
        assert.throws(() => validateTicketFormSubmission({ template: serializeTemplate(template), fields, allFields: fields, source: 'department',
            queue: { id: department(1), name: 'IT' }, category: null, role: 'USER' }, { title: 'New request' }),
        (error: TicketFormValidationError) => 'glpi_2_clientnamefield' in error.issues && !('glpi_3_visitfield' in error.issues));
        assert.equal(await db.organization.count(), 4);
        assert.equal(await db.organizationMember.count(), 0);
        assert.equal(await db.organizationGroup.count(), 0);
        assert.equal((await readQueue(99)).organizationId, null);
        // Records carry their GLPI names. The organization that only shares a name with the root entity gains nothing.
        assert.deepEqual(await Promise.all([0, 1, 2, 3, 99].map(async id => (await readQueue(id)).name)), ['Root', 'IT (#1)', 'Desk', 'Root > IT', 'Entity #99']);
        assert.deepEqual(await Promise.all([0, 1, 3].map(async id => (await db.organization.findUniqueOrThrow({ where: { id: org(id) } })).name)),
            ['Root (#0)', 'IT (#1)', 'Root > IT']);
        assert.deepEqual([await db.queue.count({ where: { organizationId: unrelated.id } }), (await db.organization.findUniqueOrThrow({ where: { id: unrelated.id } })).name], [0, 'root']);
        assert.equal(await db.category.count({ where: { name: 'Service', queueId: { in: [0, 1, 2, 3, 99].map(department) } } }), 5);
        assert.equal(template.name, 'Imported ticket form');
        for (const id of [0, 1, 2, 3]) {
            const queue = await readQueue(id);
            assert.deepEqual([queue.organizationId, queue.isPublic, queue.autoAssign], [org(id === 2 ? 1 : id), false, false]);
            assert.equal(await db.category.count({ where: { queueId: queue.id } }), 1);
        }
        const manager = key('user', 2);
        await db.user.update({ where: { id: manager }, data: { role: 'ADMIN', isActive: true } });
        await db.organizationMember.create({ data: { userId: manager, organizationId: org(1) } });
        const scope = await loadStaffScope(manager, 'ADMIN', db);
        assert.deepEqual(scope.administeredDepartmentIds.sort(), [department(1), department(2)].sort());
        assert.equal(await db.ticket.count({ where: ticketScopeWhere(scope) }), 98);
        await db.organizationMember.deleteMany({ where: { userId: manager } });
        await db.organization.update({ where: { id: org(0) }, data: { name: 'Local root' } });
        await db.queue.update({ where: { id: department(1) }, data: { organizationId: org(3) } });
        await db.queue.update({ where: { id: department(2) }, data: { organizationId: null } });
        await db.organization.delete({ where: { id: org(1) } });
        await db.ticketFormTemplateField.updateMany({ where: { templateId: form, fieldKey: 'glpi_3_visitfield' }, data: { isActive: false } });
        await db.queue.update({ where: { id: department(3) }, data: { defaultTemplateId: null } });
        const repeated = await run(label, false, 0, [...full, '--restore-deleted']);
        assert.deepEqual([repeated.newOrganizations, repeated.existingLinks, repeated.createdTickets], [0, 2, 0]);
        assert.deepEqual([repeated.entraObjectIdsToSet, repeated.entraObjectIdsNotUpdated, repeated.ticketForm.status], [0, 0, 'existing']);
        assert.deepEqual(repeated.ticketFields.map((field: { onForm: boolean }) => field.onForm), [true, false]);
        assert.equal(await db.ticketFormTemplateField.count({ where: { templateId: form } }), template.fields.length);
        assert.equal((await readQueue(3)).defaultTemplateId, null);
        assert.deepEqual(await imported(1), first);
        assert.equal((await readQueue(1)).organizationId, org(3));
        assert.equal((await readQueue(2)).organizationId, null);
        assert.equal(await db.organization.count(), 3);
        assert.equal((await db.organization.findUniqueOrThrow({ where: { id: org(0) } })).name, 'Local root');
        assert.deepEqual(repeated.renamedRecords, []);
        assert.equal((await readQueue(1)).name, 'IT (#1)');
        assert.equal((await run(label, true)).newTickets, 0);
        await admin.query('UPDATE glpi_entities SET entities_id=3 WHERE id=2');
        assert.match(await run(label, true, 1, options), /different GLPI installation/);

        // Plain keys are chosen on the first import. A retry in the other format stops before it writes anything.
        assert.match(await run('tck-2026', true, 1, plain), /Choose another label/);
        // This label also asks for the technical history: exactly one note per ticket, by the history account.
        const acme = await run('acme', false, 0, [...plain, '--technical-history']);
        assert.deepEqual([acme.createdTickets, acme.plainTicketKeys, acme.ticketKeyExample], [101, true, 'ACME-1']);
        assert.deepEqual([acme.historyEntries, acme.technicalHistory.written, acme.technicalHistory.truncatedNotes, acme.technicalHistory.sourceRecords.Changes], [207, true, 0, 3]);
        const technical = { metadata: { path: ['recordType'], equals: 'technical history' }, ticket: { key: { startsWith: 'ACME-' } } };
        const notes = await db.timelineEvent.findMany({ where: technical, include: { user: { select: { name: true } } } });
        assert.deepEqual([notes.length, new Set(notes.map(note => note.ticketId)).size, [...new Set(notes.map(note => `${note.type} ${note.user.name}`))]],
            [101, 101, ['INTERNAL_NOTE Imported history']]);
        assert.match(notes.find(note => note.ticketId === migrationId('acme', 'ticket', 1))?.content ?? '',
            /^Source ticket #1 · status 5 · .* · times in UTC\nParticipant: user #1 \(requester\)\nParticipant: user #2 \(assigned\)\n\nChanges\nno date · Unknown · field 0\nno date · Unknown · field 0$/);
        assert.equal(await db.timelineEvent.count({ where: { ticket: technical.ticket, metadata: { path: ['recordType'], equals: 'change log' } } }), 0);
        const acmeTicket = migrationId('acme', 'ticket', 1);
        assert.equal((await db.ticket.findUniqueOrThrow({ where: { id: acmeTicket } })).key, 'ACME-1');
        // Every plain name is taken by the earlier labels, down to the first numbered one.
        const acmeNames = ['Root (#0)', 'IT (#1-2)', 'Root > IT > Desk', 'IT (#3)', 'Entity #99 (#99)'];
        assert.deepEqual(acme.renamedRecords.map((record: { name: string }) => record.name), acmeNames);
        assert.deepEqual((await db.queue.findMany({ where: { id: { in: [0, 1, 2, 3, 99].map(id => migrationId('acme', 'department', id)) } }, select: { name: true } }))
            .map(queue => queue.name).sort(), [...acmeNames].sort());
        assert.equal(await db.timelineEvent.count({ where: { ticketId: acmeTicket, content: 'Linked ticket: ACME-101' } }), 1);
        assert.match(await run('acme', false, 1, ['--assume-utc', '--restore-deleted']), /already imported ACME-1, .*Run again with --plain-ticket-keys/);
        const again = await run('acme', true, 0, plain);
        assert.deepEqual([again.newTickets, again.existingTickets], [0, 101]);
        assert.deepEqual([await db.ticket.count({ where: { key: { startsWith: 'ACME-' } } }), await db.ticket.count({ where: { key: { startsWith: 'GLPI-ACME-' } } })], [101, 0]);
        await db.appSetting.delete({ where: { key: 'migration_glpi_source_acme' } });
        assert.match(await run('acme', true, 1, plain), /without a verified source/);
    } finally {
        await db.$disconnect();
        if (createdPg) await pg.$executeRawUnsafe('DROP DATABASE ' + name);
        await pg.$disconnect();
        if (createdReader) await admin.query("DROP USER ?@'%'", [name]);
        if (createdMysql) await admin.query('DROP DATABASE ' + name);
        await admin.end();
        await rm(base, { recursive: true, force: true });
    }
});
