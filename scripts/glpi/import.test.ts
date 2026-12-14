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
import { ticketActivitySql } from '../../src/lib/statistics-server';
import { migrationId } from './mapping';

const mysql = process.env.GLPI_TEST_MYSQL_URL;
const postgres = process.env.GLPI_TEST_POSTGRES_URL;
const fixture = [
    "configs (context text, name text, value text)",
    "users (id int primary key, name text, is_active int)",
    "useremails (id int primary key, users_id int, email text)",
    "entities (id int primary key, name text)",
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
    skip: !mysql || !postgres, timeout: 150_000,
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
        await admin.query("INSERT INTO glpi_entities VALUES (1,'IT')");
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
        await admin.query("UPDATE glpi_tickets SET name='Changed' WHERE id=1");
        assert.match(await run(source, true, 1), /different GLPI installation/);
        await db.appSetting.delete({ where: { key: 'migration_glpi_source_' + source } });
        assert.match(await run(source, true, 1), /without a verified source/);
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
