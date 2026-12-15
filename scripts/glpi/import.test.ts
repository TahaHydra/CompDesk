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
import { loadStaffScope, ticketScopeWhere } from '../../src/lib/permissions';
import { ticketActivitySql } from '../../src/lib/statistics-server';
import { migrationId } from './mapping';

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

test('GLPI rehearsal uses both disposable database services', { skip: !process.env.CI && !mysql && !postgres }, () => {
    assert.ok(mysql && postgres, 'Set both GLPI_TEST_MYSQL_URL and GLPI_TEST_POSTGRES_URL');
});

test('read-only GLPI preview, paged import, reports, access removal and attachment repair', {
    skip: !mysql || !postgres, timeout: 210_000,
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
        await admin.query("INSERT INTO glpi_itilfollowups VALUES (1,1,'Ticket',2,0,'2025-03-10 10:25','Reply'),(2,101,'Ticket',2,1,'2026-03-11','Private')");
        await admin.query("INSERT INTO glpi_itilsolutions VALUES (1,1,'Ticket',2,'2025-03-12 10:00',3)");
        await admin.query("INSERT INTO glpi_documents VALUES (1,0,'note.txt','note.txt','text/plain')");
        await admin.query("INSERT INTO glpi_documents_items VALUES (1,1,'ITILFollowup',2),(2,1,'Ticket',101)");

        const source = 'paris-east';
        assert.ok((await run(source, true, 0, [])).localTimeColumns.includes('glpi_tickets.date'));
        assert.match(await run(source, false, 1, []), /without a time zone/);
        const preview = await run(source, true);
        assert.equal(preview.newTickets, 101);
        assert.equal(preview.attachmentsNeedingAttention, 1);
        assert.equal(await db.ticket.count(), 0);
        assert.equal(await db.groupMember.count(), 0);
        assert.equal((await run(source, false, 2)).createdTickets, 101);
        assert.equal((await run('paris', true)).newTickets, 101);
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
        const planned = await run(label, true, 0, options);
        assert.equal(planned.newOrganizations, 3);
        assert.equal(planned.newLinks, 4);
        assert.equal(planned.linksNeedingReview, 1);
        assert.equal(planned.organizationReview[4].status, 'missing-entity');
        assert.equal(await db.organization.count(), 0);
        const created = await run(label, false, 0, options);
        assert.deepEqual(created.organizationReview, planned.organizationReview);
        assert.equal(created.createdTickets, 101);
        assert.equal(await db.organization.count(), 3);
        assert.equal(await db.organizationMember.count(), 0);
        assert.equal(await db.organizationGroup.count(), 0);
        assert.equal((await readQueue(99)).organizationId, null);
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
        const repeated = await run(label, false, 0, [...options, '--restore-deleted']);
        assert.deepEqual([repeated.newOrganizations, repeated.existingLinks, repeated.createdTickets], [0, 2, 0]);
        assert.equal((await readQueue(1)).organizationId, org(3));
        assert.equal((await readQueue(2)).organizationId, null);
        assert.equal(await db.organization.count(), 2);
        assert.equal((await db.organization.findUniqueOrThrow({ where: { id: org(0) } })).name, 'Local root');
        assert.equal((await run(label, true)).newTickets, 0);
        await admin.query('UPDATE glpi_entities SET entities_id=3 WHERE id=2');
        assert.match(await run(label, true, 1, options), /different GLPI installation/);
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
