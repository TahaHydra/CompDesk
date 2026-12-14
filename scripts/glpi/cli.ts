import { access, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs, parseEnv } from 'node:util';
import { stdin, stdout } from 'node:process';
import { PrismaClient } from '@prisma/client';
import type { ConnectionOptions } from 'mysql2/promise';
import { parseEnvFile } from '../orchestrator-core.mjs';
import { resolveRuntimeEnvFiles } from '@/lib/runtime-paths';
import { verifyFileRoots } from './files';
import { applyMigration, inspectDestination, previewMigration, verifySourceBinding, type AttachmentIssue } from './destination';
import { createMigrationMapper } from './mapping';
import { readGlpi } from './source';

const help = `GLPI 11 → CompDesk

  npm run migrate:glpi -- [options]
  node scripts/glpi-migration.mjs [options]   (CompDesk Docker image)

The guided command reads GLPI, shows a preview and asks before importing.

  --dry-run          Preview only.
  --apply --yes     Apply in automation after printing the preview.
  --source NAME     Stable label (2–24 letters, numbers or hyphens).
  --files PATH      Read-only snapshot of the GLPI files directory.
  --report PATH     Save a JSON summary and every unresolved attachment ID.
  --env-file PATH   Load GLPI connection settings from a private file.
  --help            Show this help.

GLPI connection environment:
  GLPI_DB_HOST, GLPI_DB_PORT (3306), GLPI_DB_NAME, GLPI_DB_USER,
  GLPI_DB_PASSWORD, GLPI_DB_TLS (required or disabled), GLPI_DB_CA_FILE (optional).

CompDesk connection and file storage use the existing runtime configuration.
See docs/GLPI_MIGRATION.md for preparation, Docker and post-import steps.`;

function optionError(error: unknown) {
    const failure = error as { code?: string; message?: string };
    if (failure.code?.startsWith('ERR_PARSE_ARGS')) return 'Invalid option. Run with --help for the supported options.';
    if (failure.code === 'ER_ACCESS_DENIED_ERROR') return 'GLPI refused the login. Check the read-only database user and password.';
    if (failure.code === 'ER_BAD_DB_ERROR' || failure.code === 'ER_NO_SUCH_TABLE') return 'The selected database is missing the GLPI schema. Check the database name and SELECT grants.';
    if (failure.code === 'ER_TABLEACCESS_DENIED_ERROR') return 'The source account needs SELECT access to the GLPI database.';
    if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'PROTOCOL_SEQUENCE_TIMEOUT', 'P1001'].includes(failure.code ?? '')) {
        return 'A database could not be reached. Check the configured database hosts, ports and network access.';
    }
    if (failure.code === 'P1000') return 'CompDesk refused its database login. Check its runtime DATABASE_URL.';
    if (failure.code === 'P2002' || failure.code === 'P2003') return 'A destination record conflicted with the import. Review the destination, rerun the preview and use the same source label when retrying.';
    if (failure.code === 'EEXIST') return 'The report path already exists. Choose a new report filename.';
    if (error instanceof Error && error.constructor === Error && !failure.code) return failure.message;
    return 'The migration stopped. Check database connectivity, TLS configuration, and filesystem permissions, then rerun the preview with the same source label.';
}

async function loadRuntime() {
    for (const file of resolveRuntimeEnvFiles()) {
        const contents = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return '';
            throw error;
        });
        const settings = process.env.COMPDESK_CONFIG_DIR ? parseEnvFile(contents) : parseEnv(contents);
        for (const [key, value] of Object.entries(settings)) {
            if (process.env[key] === undefined && typeof value === 'string') process.env[key] = value;
        }
    }
    if (!process.env.DATABASE_URL) throw new Error('CompDesk database configuration is missing. Finish CompDesk setup or set DATABASE_URL in your environment.');
}

function printIssues(issues: AttachmentIssue[]) {
    if (!issues.length) return;
    console.log(`\n${issues.length.toLocaleString()} attachments need attention.`);
    const counts = new Map<string, number>();
    for (const issue of issues) counts.set(issue.reason, (counts.get(issue.reason) ?? 0) + 1);
    for (const [reason, count] of counts) console.log(`  ${count} · ${reason}`);
    for (const issue of issues.slice(0, 5)) console.log(`  ${issue.ticket}, GLPI document #${issue.document} · ${issue.reason}`);
    if (issues.length > 5) console.log('Use --report to save every affected ticket and document ID.');
}

async function main() {
    const { values } = parseArgs({ options: {
        help: { type: 'boolean', short: 'h' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, yes: { type: 'boolean' },
        source: { type: 'string' }, files: { type: 'string' }, 'env-file': { type: 'string' }, report: { type: 'string' },
    } });
    if (values.help) {
        console.log(help);
        return;
    }
    if ((values['dry-run'] && values.apply) || (values.yes && !values.apply)) {
        throw new Error('Use --dry-run for preview only, or --apply --yes for unattended import.');
    }

    await loadRuntime();
    const input = values['env-file'] ? parseEnv(await readFile(values['env-file'], 'utf8')) : {};
    const get = (name: string): string | undefined => process.env[name] ?? input[name];
    const terminal = Boolean(stdin.isTTY && stdout.isTTY);
    if (values.apply && !values.yes && !terminal) throw new Error('Use --apply --yes to run an unattended import.');
    let hidden = false;
    const output = new Writable({ write(chunk, encoding, callback) {
        if (hidden) callback();
        else stdout.write(chunk, encoding, callback);
    } });
    const ui = terminal ? createInterface({ input: stdin, output, terminal }) : undefined;
    const db = new PrismaClient();
    let snapshot: Awaited<ReturnType<typeof readGlpi>> | undefined;
    const interrupt = new AbortController();
    const confirmInterrupt = () => { process.exitCode = 130; interrupt.abort(); ui?.close(); };
    ui?.on('SIGINT', confirmInterrupt);

    async function ask(prompt: string, value?: string, fallback?: string) {
        if (value !== undefined) return value;
        if (!ui) return fallback ?? '';
        return (await ui.question(fallback ? `${prompt} [${fallback}] ` : `${prompt} `, { signal: interrupt.signal })).trim() || fallback || '';
    }

    async function password() {
        const configured = get('GLPI_DB_PASSWORD');
        if (configured !== undefined || !ui) return configured ?? '';
        stdout.write('GLPI database password (hidden) ');
        hidden = true;
        try {
            return await ui.question('', { signal: interrupt.signal });
        } finally {
            hidden = false;
            stdout.write('\n');
        }
    }

    try {
        console.log('GLPI 11 → CompDesk\nStart with a GLPI database backup and a SELECT-only login.');
        const host = await ask('GLPI database host', get('GLPI_DB_HOST'), '127.0.0.1');
        const portInput = await ask('GLPI database port', get('GLPI_DB_PORT'), '3306');
        const port = Number(portInput);
        if (!/^\d+$/.test(portInput) || port < 1 || port > 65535) throw new Error('Enter a GLPI database port between 1 and 65535.');
        const database = await ask('GLPI database name', get('GLPI_DB_NAME'), 'glpi');
        const user = await ask('GLPI read-only database user', get('GLPI_DB_USER'), 'glpi_migration');
        const tls = await ask('GLPI database TLS (required or disabled)', get('GLPI_DB_TLS'), 'required');
        if (tls !== 'required' && tls !== 'disabled') throw new Error('GLPI_DB_TLS must be required or disabled.');
        const caFile = get('GLPI_DB_CA_FILE');
        if (caFile && tls !== 'required') throw new Error('A GLPI CA file requires TLS.');
        const source = await ask('Source label', values.source ?? get('GLPI_SOURCE'), 'glpi');
        if (!/^[a-z0-9][a-z0-9-]{0,22}[a-z0-9]$/.test(source)) throw new Error('Use a source label of 2–24 lowercase letters, numbers or hyphens, with a letter or number at each end.');
        const secret = await password();
        const fileInput = await ask('GLPI files directory (leave blank for tickets and history only)', values.files ?? get('GLPI_FILES_DIR'));
        const files = fileInput ? await realpath(fileInput).catch(() => { throw new Error('The GLPI files directory could not be opened. Check its path and permissions.'); }) : undefined;
        if (files && !(await stat(files)).isDirectory()) throw new Error('The GLPI files path must be a directory.');
        await verifyFileRoots(files);
        const report = values.report ? path.resolve(values.report) : undefined;
        if (report) {
            await access(path.dirname(report));
            const exists = await stat(report).then(() => true, (error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return false;
                throw error;
            });
            if (exists) throw new Error('The report path already exists. Choose a new report filename.');
        }

        const mysql: ConnectionOptions = {
            host, port, database, user, password: secret,
            ssl: tls === 'required' ? { rejectUnauthorized: true, verifyIdentity: true,
                ca: caFile ? await readFile(caFile, 'utf8') : undefined } : undefined,
        };
        console.log('\nChecking the CompDesk destination and reading the GLPI snapshot.');
        const target = await inspectDestination(db, source);
        const progress = (message: string) => console.log(`  ${message}`);
        snapshot = await readGlpi(mysql, progress);
        verifySourceBinding(target, snapshot.fingerprint);
        const mapper = createMigrationMapper(snapshot.data, source, target.emails);
        const sourcePages = snapshot.pages;
        async function* pages() {
            for await (const batch of sourcePages()) yield mapper.mapTickets(batch);
        }
        const preview = await previewMigration(db, pages, target, files, progress);
        const plan = mapper.finishPreview();
        const newUsers = plan.users.filter(user => user.id && !target.userIds.has(user.id)).length;
        const summary = {
            source, glpiVersion: snapshot.version,
            newUsers, existingUsers: plan.users.length - newUsers,
            newTickets: preview.totalTickets - preview.existingTickets, existingTickets: preview.existingTickets,
            departments: plan.queues.length, categories: plan.categories.length,
            groups: plan.groups.length, knowledgeArticles: plan.articles.length,
            historyEntries: preview.historyEntries,
            initialMemberships: target.binding ? 0 : plan.groupMembers.length,
            attachmentsReady: preview.hashes.size, attachmentsNeedingAttention: preview.issues.length,
            attachmentBytes: preview.attachmentBytes,
            warnings: plan.warnings, schemaWarnings: snapshot.warnings,
        };
        console.log(`\nMigration preview for ${target.target.replace(/[\x00-\x1f\x7f]/g, '')} · GLPI ${snapshot.version}\n`);
        for (const [label, count] of Object.entries({
            'New users (disabled pending review)': summary.newUsers, 'Previously imported users': summary.existingUsers,
            'Initial group memberships': summary.initialMemberships,
            'New tickets': summary.newTickets, 'Previously imported tickets': summary.existingTickets,
            'Departments': summary.departments, 'Categories': summary.categories, 'Groups': summary.groups,
            'Knowledge articles (drafts)': summary.knowledgeArticles, 'Source timeline entries': summary.historyEntries,
            'Attachments ready to copy': summary.attachmentsReady,
            'Attachment data to copy (bytes)': summary.attachmentBytes,
        })) console.log(`  ${count.toLocaleString().padStart(8)}  ${label}`);
        for (const [label, count] of Object.entries(plan.warnings)) console.log(`  ${count.toLocaleString().padStart(8)}  ${label}`);
        for (const warning of snapshot.warnings) console.log(`  ${warning}`);
        if (target.binding) console.log('  Retry with existing source label. Group memberships and removals will be preserved.');
        printIssues(preview.issues);

        const apply = !interrupt.signal.aborted && !values['dry-run'] && (values.yes || (ui
            && (await ui.question('\nConfirm you have a CompDesk database and attachment backup. Type IMPORT to write the records. ',
                { signal: interrupt.signal })) === 'IMPORT'));
        ui?.close();
        const identityReview = plan.identities;
        if (apply) {
            const result = await applyMigration(db, plan, pages, target, files, preview, { label: source, fingerprint: snapshot.fingerprint }, progress);
            console.log(`\nImported ${result.createdTickets.toLocaleString()} tickets and ${result.copiedAttachments.toLocaleString()} files.`);
            if (result.issues.length > preview.issues.length) printIssues(result.issues.slice(preview.issues.length));
            if (report) await writeFile(report, JSON.stringify({ ...summary, mode: 'import', ...result, identityReview }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
            console.log('Review a few tickets and their private history in CompDesk. Enable accounts and set their roles after checking their identities.');
            if (result.issues.length) {
                console.log(`${result.issues.length} attachments still need attention. Review the report and your backups before retrying with the same label.`);
                process.exitCode = 2;
            }
        } else {
            if (report) await writeFile(report, JSON.stringify({ ...summary, mode: 'preview', issues: preview.issues, identityReview }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
            console.log('\nPreview finished. Neither database nor attachment storage was changed.');
        }
        if (report) console.log('Migration report saved.');
    } finally {
        ui?.close();
        await Promise.all([snapshot?.close(), db.$disconnect()]);
    }
}

void main().catch(error => {
    if (process.exitCode !== 130) {
        console.error(`GLPI migration stopped. ${optionError(error)}`);
        process.exitCode = 1;
    }
});
