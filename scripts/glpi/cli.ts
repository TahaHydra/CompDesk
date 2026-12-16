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
import {
    applyMigration, deletedCounts, deletedReferences, inspectDestination, previewMigration, requireOrganizations, reviewOrganizations,
    reviewTicketForm, startImport, verifySourceBinding,
    type AttachmentIssue,
} from './destination';
import { backfillFormatting } from './formatting';
import { createMigrationMapper, nativeKeyLabel, planTicketFields } from './mapping';
import { readGlpi, validTimeZone } from './source';

const help = `GLPI 11 → CompDesk

  npm run migrate:glpi -- [options]
  node scripts/glpi-migration.mjs [options]   (CompDesk Docker image)

The guided command reads GLPI, shows a preview and asks before importing.

  --dry-run               Preview only.
  --apply --yes           Apply in automation after printing the preview.
  --source NAME           Stable label (2–24 letters, numbers or hyphens).
  --files PATH            Read-only snapshot of the GLPI files directory.
  --report PATH           Save a JSON summary and every unresolved attachment ID.
  --env-file PATH         Load GLPI connection settings from a private file.
  --entity-organizations  Group private departments by top-level GLPI entity. Root stays separate.
  --entra-object-ids      Set the Microsoft Entra object ID of new users from the GLPI singlesignon plugin.
  --ticket-fields         Import custom ticket fields and their values from the GLPI Fields plugin.
  --plain-ticket-keys     Use ticket keys like HEAD-OFFICE-123, without GLPI- in front. Keep it on every retry.
  --technical-history     Add one internal note per ticket with its GLPI change log and related records.
  --restore-deleted       Recreate records deleted in CompDesk after an earlier import.
  --backfill-formatting   Import nothing. Give tickets and follow-ups imported earlier their formatting back.
  --ticket KEY            With --backfill-formatting: only this CompDesk ticket, shown before and after.
  --source-timezone ZONE  GLPI server time zone for dates stored without one, such as Europe/Paris.
  --assume-utc            Read GLPI dates stored without a time zone as UTC.
  --help                  Show this help.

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

const deletedLabels: Record<string, string> = {
    users: 'Users', groups: 'Groups', departments: 'Departments', categories: 'Categories',
    helpCollections: 'Knowledge base collections', knowledgeArticles: 'Knowledge articles', ticketForms: 'Ticket forms', tickets: 'Tickets',
};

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
        'entity-organizations': { type: 'boolean' }, 'entra-object-ids': { type: 'boolean' }, 'ticket-fields': { type: 'boolean' },
        'plain-ticket-keys': { type: 'boolean' }, 'technical-history': { type: 'boolean' }, 'restore-deleted': { type: 'boolean' },
        'source-timezone': { type: 'string' }, 'assume-utc': { type: 'boolean' },
        'backfill-formatting': { type: 'boolean' }, ticket: { type: 'string' },
    } });
    if (values.help) {
        console.log(help);
        return;
    }
    if ((values['dry-run'] && values.apply) || (values.yes && !values.apply)) {
        throw new Error('Use --dry-run for preview only, or --apply --yes for unattended import.');
    }
    const backfill = Boolean(values['backfill-formatting']);
    if (values.ticket !== undefined && !backfill) throw new Error('--ticket is only used with --backfill-formatting.');
    const zone = values['source-timezone'];
    if (zone !== undefined && values['assume-utc']) throw new Error('Use either --source-timezone or --assume-utc.');
    if (zone !== undefined && !validTimeZone(zone)) throw new Error('Use an IANA time zone such as Europe/Paris with --source-timezone.');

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
        const plainTicketKeys = Boolean(values['plain-ticket-keys']);
        if (plainTicketKeys && nativeKeyLabel(source)) {
            throw new Error('With --plain-ticket-keys this label would give imported tickets keys like those CompDesk issues itself. Choose another label.');
        }
        const secret = await password();
        const fileInput = backfill ? '' : await ask('GLPI files directory (leave blank for tickets and history only)', values.files ?? get('GLPI_FILES_DIR'));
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
        const target = await inspectDestination(db, source, plainTicketKeys);
        const entityOrganizations = Boolean(values['entity-organizations']);
        if (entityOrganizations) await requireOrganizations(db);
        const entraObjectIds = Boolean(values['entra-object-ids']);
        const technicalHistory = Boolean(values['technical-history']);
        const progress = (message: string) => console.log(`  ${message}`);
        snapshot = await readGlpi(mysql, progress, zone, { enabled: entityOrganizations, binding: target.binding?.value },
            { entraObjectIds, ticketFields: values['ticket-fields'] });
        verifySourceBinding(target, snapshot.fingerprint);
        if (backfill) {
            if (!target.binding) throw new Error('Nothing was imported under this label. Use the label of the earlier import.');
            const confirm = async (changes: number) => Boolean(values.yes || (ui
                && (await ui.question(`\nConfirm you have a CompDesk database backup. Type FORMAT to update ${changes.toLocaleString()} record(s). `, { signal: interrupt.signal })) === 'FORMAT'));
            const result = await backfillFormatting(db, snapshot.pages, { source, ticket: values.ticket, log: message => console.log(message), confirm: values['dry-run'] ? undefined : confirm });
            if (!result.written) console.log('\nNothing was changed.');
            return;
        }
        const ticketFields = values['ticket-fields'] ? planTicketFields(snapshot.data, source, snapshot.schema) : undefined;
        const mapper = createMigrationMapper(snapshot.data, source, target.emails, entityOrganizations,
            { ticketFields, heldObjectIds: entraObjectIds ? target.objectIds : undefined, plainTicketKeys, technicalHistory, existingNames: target.names });
        const sourcePages = snapshot.pages;
        async function* pages() {
            for await (const batch of sourcePages(ticketFields?.tables)) yield mapper.mapTickets(batch);
        }
        const preview = await previewMigration(db, pages, target, files, progress);
        const plan = mapper.finishPreview();
        const ticketForm = await reviewTicketForm(db, plan);
        const formFields = new Set(ticketForm?.template.fields.filter(field => field.isActive).map(field => field.fieldKey));
        const fieldRowsWithoutTicket = ticketFields && await snapshot.unmatchedFieldRows(ticketFields.tables);
        const organizationReview = entityOrganizations ? await reviewOrganizations(db, plan, source) : undefined;
        const newOrganizations = organizationReview?.create.length ?? 0;
        const newLinks = organizationReview?.links.filter(link => link.status === 'create').length ?? 0;
        const existingLinks = organizationReview?.links.filter(link => link.status === 'linked').length ?? 0;
        const needsReview = (organizationReview?.links.length ?? 0) - newLinks - existingLinks;
        // An organization only takes its planned name when this run creates it.
        const renamedRecords = plan.renamed.filter(record => record.kind !== 'organization'
            || organizationReview?.create.some(item => item.id === record.compDeskId));
        const deleted = await deletedReferences(db, plan, source);
        const deletedInCompDesk = deletedCounts(deleted, preview.deleted.tickets);
        const deletedTotal = Object.values(deletedInCompDesk).reduce((total, count) => total + count, 0) + preview.deleted.orphanedTickets;
        const localTimeColumns = snapshot.localTimeColumns;
        const timeZoneMissing = localTimeColumns.length > 0 && zone === undefined && !values['assume-utc'];
        const createdUsers = (restore: boolean) => plan.users.filter(user => user.id && !target.userIds.has(user.id)
            && (restore || !deleted.user.has(user.id)));
        const summarize = (restore: boolean) => {
            const waiting = restore ? preview.deleted : { tickets: 0, orphanedTickets: 0, historyEntries: 0, attachments: 0, attachmentBytes: 0, issues: [] };
            const created = createdUsers(restore);
            const formStatus = !plan.ticketForm ? 'none' : ticketForm ? 'existing'
                : !deleted['ticket-form'].size ? 'create' : restore ? 'restore' : 'deleted';
            return {
                source, glpiVersion: snapshot!.version,
                newUsers: created.length, existingUsers: plan.users.filter(user => user.id && target.userIds.has(user.id)).length,
                // Object IDs are written only with a new user. A user imported earlier keeps what CompDesk has.
                ...(entraObjectIds && {
                    entraObjectIdsToSet: created.filter(user => user.entraObjectId).length,
                    entraObjectIdsNotUpdated: plan.users.filter(user => user.entraObjectId && target.userIds.has(user.id!)
                        && target.objectIds.get(user.entraObjectId) !== user.id).length,
                    entraObjectIdReview: plan.entraReview,
                }),
                newTickets: preview.totalTickets - preview.existingTickets - preview.deleted.tickets - preview.deleted.orphanedTickets
                    + waiting.tickets + waiting.orphanedTickets,
                existingTickets: preview.existingTickets, plainTicketKeys, ticketKeyExample: plan.ticketKeyExample,
                // An existing form decides which fields imported tickets show. A deleted one leaves them on the system form.
                ...(ticketFields && {
                    ticketForm: { id: ticketFields.id, name: ticketFields.name, status: formStatus },
                    ticketFields: ticketFields.fields.map(({ data, ...field }) => ({
                        ...field, fieldKey: data.fieldKey, label: data.label, type: data.type, required: data.required,
                        ticketsWithValue: plan.fieldValueCounts[data.fieldKey] ?? 0,
                        onForm: ticketForm ? formFields.has(data.fieldKey) : formStatus !== 'deleted',
                    })),
                    ticketFieldsNotImported: ticketFields.notImported, ticketFieldRowsWithoutTicket: fieldRowsWithoutTicket,
                }),
                departments: plan.queues.length, categories: plan.categories.length, renamedRecords,
                ...(organizationReview && { newOrganizations, newLinks, existingLinks, linksNeedingReview: needsReview, organizationReview: organizationReview.links }),
                groups: plan.groups.length, knowledgeArticles: plan.articles.length,
                historyEntries: preview.historyEntries + waiting.historyEntries, existingHistoryEntries: preview.existingHistoryEntries,
                // GLPI's change log and related records are not timeline entries. With the option each new ticket gets them in one note.
                technicalHistory: { written: technicalHistory, sourceRecords: plan.technicalRecords, ...(technicalHistory && { truncatedNotes: plan.truncatedNotes }) },
                initialMemberships: target.binding ? 0 : plan.groupMembers.length,
                attachmentsReady: preview.attachmentsReady + waiting.attachments,
                attachmentsNeedingAttention: preview.issues.length + waiting.issues.length,
                attachmentBytes: preview.attachmentBytes + waiting.attachmentBytes,
                deletedInCompDesk, ticketsInDeletedDepartments: preview.deleted.orphanedTickets,
                deletedRecords: deletedTotal ? restore ? 'restore' : 'skip' : 'none',
                localTimeColumns, sourceTimeZone: zone ?? (values['assume-utc'] ? 'UTC' : null),
                warnings: plan.warnings, schemaWarnings: snapshot!.warnings,
            };
        };
        let restore = Boolean(values['restore-deleted']);
        const summary = summarize(restore);
        console.log(`\nMigration preview for ${target.target.replace(/[\x00-\x1f\x7f]/g, '')} · GLPI ${snapshot.version}\n`);
        for (const [label, count] of Object.entries({
            'New users (disabled pending review)': summary.newUsers, 'Previously imported users': summary.existingUsers,
            ...(entraObjectIds && {
                'Microsoft Entra object IDs to set on new users': summary.entraObjectIdsToSet ?? 0,
                'Previously imported users not given their GLPI object ID': summary.entraObjectIdsNotUpdated ?? 0,
            }),
            'Initial group memberships': summary.initialMemberships,
            'New tickets': summary.newTickets, 'Previously imported tickets': summary.existingTickets,
            ...(ticketFields && {
                'Custom ticket fields': ticketFields.fields.length, 'Custom ticket fields not imported': ticketFields.notImported.length,
                'Custom field rows without a GLPI ticket': Object.values(fieldRowsWithoutTicket ?? {}).reduce((total, count) => total + count, 0),
            }),
            'Departments': summary.departments, 'Categories': summary.categories, 'Groups': summary.groups,
            'Names changed to stay unique': renamedRecords.length,
            ...(organizationReview && {
                'New organizations': newOrganizations, 'New department links': newLinks, 'Already linked': existingLinks, 'Entity links needing review': needsReview,
            }),
            'Knowledge articles (drafts)': summary.knowledgeArticles, 'Source timeline entries': summary.historyEntries,
            'Attachments ready to copy': summary.attachmentsReady,
            'Attachment data to copy (bytes)': summary.attachmentBytes,
        })) console.log(`  ${count.toLocaleString().padStart(8)}  ${label}`);
        for (const [label, count] of Object.entries(plan.warnings)) console.log(`  ${count.toLocaleString().padStart(8)}  ${label}`);
        for (const warning of snapshot.warnings) console.log(`  ${warning}`);
        const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
        for (const record of renamedRecords.slice(0, 10)) {
            console.log(`  The ${record.kind} ${clean(record.glpiName)} becomes ${clean(record.name)} (${record.reason}).`);
        }
        if (renamedRecords.length > 10) console.log('  Use --report for every changed name in renamedRecords.');
        console.log(technicalHistory ? '  GLPI records gathered in one internal note per ticket:'
            : '  GLPI records left out of ticket timelines. Add --technical-history to keep them in one internal note per ticket:');
        for (const [label, count] of Object.entries(plan.technicalRecords)) console.log(`  ${count.toLocaleString().padStart(8)}  ${label}`);
        if (plan.truncatedNotes) console.log(`  ${plan.truncatedNotes.toLocaleString()} of these notes are shortened to fit. The GLPI backup has the rest.`);
        if (organizationReview) {
            console.log('  Each top-level GLPI entity groups its own department and descendants. Root stays separate. No administrator grants are imported.');
            console.log('  Organization administrators can access every ticket in their branch. Review this grouping before granting access.');
            const sizes = new Map<string, number>();
            for (const link of organizationReview.links) {
                if (link.status === 'create' && link.organizationId) sizes.set(link.organizationId, (sizes.get(link.organizationId) ?? 0) + 1);
            }
            for (const { id, name } of organizationReview.create.slice(0, 10)) {
                console.log(`  ${clean(name)} → ${sizes.get(id)} private department(s)`);
            }
            if (needsReview) console.log('  Some links need manual review in Admin → Organizations. Existing assignments stay in place.');
            if (needsReview || sizes.size > 10) console.log('  Use --report for the complete entity map in organizationReview.');
        } else {
            console.log('  Entities map to private departments. To also create organizations for new entities, preview with --entity-organizations.');
        }
        console.log('  New departments are private: nobody can open a ticket in them until you make one public in Departments, or give people access in Users.');
        if (plan.ticketKeyExample) {
            console.log(`  Ticket keys look like ${plan.ticketKeyExample}.` + (plainTicketKeys ? ' Keep --plain-ticket-keys on every retry of this label.'
                : target.binding ? '' : ' To leave out GLPI-, preview with --plain-ticket-keys.'));
        }
        if (entraObjectIds) {
            console.log('  CompDesk can match a user to their Microsoft account by this object ID at sign-in. Accounts stay disabled until you enable them.');
            if (summary.entraObjectIdsNotUpdated) console.log('  Users imported earlier are never updated, so this run gives them no object ID.');
            if (plan.entraReview.length) console.log('  Some users got no object ID. Use --report for the list in entraObjectIdReview.');
        }
        if (ticketFields) {
            for (const field of (summary.ticketFields ?? []).slice(0, 10)) {
                console.log(`  ${clean(field.label)} (${field.type}${field.required ? ', required' : ''}) → ${field.ticketsWithValue.toLocaleString()} ticket(s) with a value`
                    + (field.onForm ? '' : ' · not on the form in CompDesk, so not shown'));
            }
            for (const field of ticketFields.notImported.slice(0, 10)) {
                console.log(`  Not imported: ${clean(field.label)} (${clean(field.type)}, ${field.reason})`);
            }
            console.log({
                none: '  No custom ticket field can be imported, so no form is created.',
                create: '  These fields are added to a new ticket form, the default form of departments created by this import.',
                restore: '  The imported ticket form was deleted in CompDesk and will be created again.',
                existing: '  The imported ticket form already exists and stays as it is in CompDesk.',
                deleted: '  The imported ticket form was deleted in CompDesk, so tickets imported now record the system form without these fields. Use --restore-deleted to create it again.',
            }[summary.ticketForm?.status ?? 'none']);
            if (ticketFields.fields.length > 10 || ticketFields.notImported.length > 10) console.log('  Use --report for every field in ticketFields and ticketFieldsNotImported.');
        }
        if (target.binding) console.log('  Retry with existing source label. Group memberships and removals will be preserved.');
        if (deletedTotal) {
            console.log(`\nDeleted in CompDesk after an earlier import (${restore ? 'will be restored' : 'will be skipped'}):`);
            for (const [kind, count] of Object.entries(deletedInCompDesk)) {
                if (count) console.log(`  ${count.toLocaleString().padStart(8)}  ${deletedLabels[kind]}`);
            }
            if (preview.deleted.orphanedTickets) {
                console.log(`  ${preview.deleted.orphanedTickets.toLocaleString().padStart(8)}  New tickets in deleted departments`);
            }
        }
        if (timeZoneMissing) {
            console.log(`\nWarning: ${localTimeColumns.length} GLPI date columns store server local time without a time zone, such as ${localTimeColumns.slice(0, 3).join(', ')}.`);
            console.log('Rerun with --source-timezone set to the GLPI server time zone, such as Europe/Paris, or with --assume-utc if it used UTC. The import will not start without one.');
        } else if (localTimeColumns.length) {
            console.log(`  GLPI dates stored without a time zone are read as ${zone ?? 'UTC'}.`);
        }
        printIssues(preview.issues);

        const wantsImport = !interrupt.signal.aborted && !values['dry-run'];
        if (wantsImport && timeZoneMissing) {
            throw new Error('GLPI stores some dates without a time zone. Rerun with --source-timezone <IANA zone> or --assume-utc.');
        }
        if (wantsImport && deletedTotal && !restore && !values.yes && ui) {
            const answer = await ui.question(`\n${deletedTotal.toLocaleString()} records were deleted in CompDesk after an earlier import. Restore them? [y/N] `,
                { signal: interrupt.signal });
            restore = /^y(es)?$/i.test(answer.trim());
            console.log(restore ? 'Deleted records will be restored.' : 'Deleted records will be skipped.');
        }
        const apply = wantsImport && !interrupt.signal.aborted && (values.yes || (ui
            && (await ui.question('\nConfirm you have a CompDesk database and attachment backup. Type IMPORT to write the records. ',
                { signal: interrupt.signal })) === 'IMPORT'));
        ui?.close();
        const newObjectIds = new Map(createdUsers(restore).flatMap(user => user.entraObjectId ? [[user.id, user.entraObjectId]] : []));
        const identityReview = plan.identities.map(person => newObjectIds.has(person.compDeskUserId)
            ? { ...person, entraObjectId: newObjectIds.get(person.compDeskUserId) } : person);
        if (apply) {
            const outcome = summarize(restore);
            const result = startImport(preview, restore);
            try {
                await applyMigration(db, plan, pages, target, files, preview,
                    { label: source, fingerprint: snapshot.fingerprint, organizationReview, ticketForm }, result, progress);
            } catch (error) {
                // Keep a record of what was written before the failure.
                if (report) {
                    await writeFile(report, JSON.stringify({ ...outcome, mode: 'import', status: 'failed', error: optionError(error), ...result, identityReview },
                        null, 2) + '\n', { flag: 'wx', mode: 0o600 }).then(() => console.error('Partial migration report saved.'), () => undefined);
                }
                throw error;
            }
            console.log(`\nImported ${result.createdTickets.toLocaleString()} tickets and ${result.copiedAttachments.toLocaleString()} files.`);
            if (result.restoredTickets) console.log(`Restored ${result.restoredTickets.toLocaleString()} tickets deleted in CompDesk.`);
            const skipped = result.skippedDeleted.tickets + result.skippedDeleted.orphanedTickets;
            if (skipped) console.log(`Skipped ${skipped.toLocaleString()} tickets deleted in CompDesk or in deleted departments. Use --restore-deleted to bring them back.`);
            const known = startImport(preview, restore).issues.length;
            if (result.issues.length > known) printIssues(result.issues.slice(known));
            if (report) await writeFile(report, JSON.stringify({ ...outcome, mode: 'import', status: 'finished', ...result, identityReview }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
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
