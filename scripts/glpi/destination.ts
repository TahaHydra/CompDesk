import { isDeepStrictEqual } from 'node:util';
import { Prisma, type PrismaClient } from '@prisma/client';
import { attachmentLimits } from '@/lib/attachment-security';
import { getFeatureFlag } from '@/lib/feature-flags';
import { lockOrganizations, ORGANIZATIONS_DISABLED } from '@/lib/organizations';
import { IMPORTED_FORM_DESCRIPTION } from '@/lib/ticket-form/built-in-text';
import { buildTicketFormSchemaSnapshot, serializeTemplate } from '@/lib/ticket-form/service';
import { verifyDatabaseSchema } from '../database-schema.mjs';
import { inspectGlpiFile, storedGlpiFileState, type AttachmentOutcome } from './files';
import {
    deletedIds, deletedUsers, ledgerTables, noDeletions, referenceIds, referenceKinds, referencesToWrite, reportNames, skippedReferences, ticketToWrite,
    type DeletedReferences, type LedgerKind,
} from './ledger';
import { ticketKeyPrefix, type Migration, type MigrationTicket, type TicketPages } from './mapping';

const batchSize = 250;
const sourceSetting = (source: string) => `migration_glpi_source_${source}`;
const attachmentFields = { id: true, path: true, sha256: true, size: true, deletedAt: true, blobRemovedAt: true } as const;
type ExistingAttachment = Prisma.AttachmentGetPayload<{ select: typeof attachmentFields }>;
type ReadyAttachment = Exclude<AttachmentOutcome, { reason: string }>;
type Usage = { files: number; bytes: number };
type Client = Prisma.TransactionClient;

function attachmentUsage(attachments: ExistingAttachment[]): Usage {
    const live = attachments.filter(item => !item.deletedAt);
    return { files: live.length, bytes: live.reduce((total, item) => total + item.size, 0) };
}

function quotaReason(bytes: number, ticket: Usage, overallBytes: number) {
    const limits = attachmentLimits();
    if (ticket.files >= limits.maxFilesPerTicket) return 'CompDesk per-ticket attachment count limit reached';
    if (ticket.bytes + bytes > limits.maxBytesPerTicket) return 'CompDesk per-ticket attachment storage limit reached';
    if (overallBytes + bytes > limits.globalMaxBytes) return 'CompDesk global attachment storage limit reached';
}

async function batches<T>(items: T[], write: (items: T[]) => Promise<unknown>) {
    for (let offset = 0; offset < items.length; offset += batchSize) {
        await write(items.slice(offset, offset + batchSize));
    }
}

async function recordedIds(db: Client, source: string, kind: LedgerKind, ids: string[]) {
    if (!ids.length) return new Set<string>();
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT target_id AS id FROM glpi_import_records
        WHERE source = ${source} AND kind = ${kind} AND target_id = ANY(${ids}::text[])`;
    return new Set(rows.map(row => row.id));
}

async function presentIds(db: Client, kind: LedgerKind, ids: string[]) {
    if (!ids.length) return new Set<string>();
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM ${Prisma.raw(`"${ledgerTables[kind]}"`)} WHERE id = ANY(${ids}::text[])`;
    return new Set(rows.map(row => row.id));
}

// Records every planned record that exists. This also adopts records imported before the ledger existed.
async function recordExisting(db: Client, source: string, kind: LedgerKind, ids: string[]) {
    if (!ids.length) return;
    await db.$executeRaw`INSERT INTO glpi_import_records (source, kind, target_id)
        SELECT ${source}::text, ${kind}::text, id FROM ${Prisma.raw(`"${ledgerTables[kind]}"`)} WHERE id = ANY(${ids}::text[])
        ON CONFLICT DO NOTHING`;
}

async function deletedAmong(db: Client, source: string, kind: LedgerKind, ids: string[]) {
    const recorded = await recordedIds(db, source, kind, ids);
    return recorded.size ? deletedIds(ids, recorded, await presentIds(db, kind, [...recorded])) : new Set<string>();
}

// Records this label imported earlier that no longer exist in CompDesk. Archived or disabled records still exist.
export async function deletedReferences(db: Client, plan: Migration, source: string): Promise<DeletedReferences> {
    const ids = referenceIds(plan);
    const result = noDeletions();
    for (const kind of referenceKinds) result[kind] = await deletedAmong(db, source, kind, ids[kind]);
    deletedUsers(result.user, source);
    return result;
}

export function deletedCounts(deleted: DeletedReferences, tickets: number) {
    return { ...Object.fromEntries(referenceKinds.map(kind => [reportNames[kind], deleted[kind].size])), tickets } as Record<string, number>;
}

export async function inspectDestination(db: PrismaClient, source: string, plainKeys = false) {
    await verifyDatabaseSchema(sql => db.$queryRawUnsafe(sql));
    const [templateRecord, users, installation, existing, storage, binding, departments, organizations, categories] = await Promise.all([
        db.ticketFormTemplate.findFirst({
            where: { isSystemDefault: true, isActive: true, archivedAt: null },
            include: { fields: true },
            orderBy: { id: 'asc' },
        }),
        db.user.findMany({ select: { id: true, normalizedEmail: true, entraObjectId: true } }),
        db.installationRecord.findUnique({ where: { id: 'primary' }, select: { applicationUrl: true } }),
        db.$queryRaw<{ found: boolean }[]>`SELECT EXISTS (SELECT FROM tickets WHERE key ~ ${'^' + ticketKeyPrefix(source, plainKeys) + '[0-9]+$'}) AS found`,
        db.attachment.aggregate({ where: { blobRemovedAt: null }, _sum: { size: true } }),
        db.appSetting.findUnique({ where: { key: sourceSetting(source) }, select: { value: true } }),
        db.queue.findMany({ select: { id: true, name: true } }),
        db.organization.findMany({ select: { id: true, name: true } }),
        db.category.findMany({ select: { id: true, name: true, queueId: true } }),
    ]);
    if (!templateRecord) throw new Error('CompDesk has no active system form template. Finish setup and apply its database migrations before importing.');
    const template = serializeTemplate(templateRecord);
    const snapshot = buildTicketFormSchemaSnapshot({ template, allFields: template.fields });
    const target = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    // New records must avoid these names. A category name only has to be free within its department.
    const categoryNames = new Map<string, Map<string, string>>();
    for (const { id, name, queueId } of categories) categoryNames.set(queueId, (categoryNames.get(queueId) ?? new Map()).set(id, name));
    return {
        names: { departments: new Map(departments.map(({ id, name }) => [id, name])),
            organizations: new Map(organizations.map(({ id, name }) => [id, name])), categories: categoryNames },
        template, snapshot, binding, source, plainKeys, target: installation?.applicationUrl ?? target[0].name,
        emails: new Map(users.map(user => [user.normalizedEmail, user.id])),
        objectIds: new Map(users.flatMap(user => user.entraObjectId ? [[user.entraObjectId.toLowerCase(), user.id]] : [])),
        hasSourceKeys: existing[0].found,
        storageBytes: storage._sum.size ?? 0,
        userIds: new Set(users.map(user => user.id)),
    };
}

type Destination = Awaited<ReturnType<typeof inspectDestination>>;
export type AttachmentIssue = { ticket: string; document: number; reason: string };

export function verifySourceBinding(target: Destination, fingerprint: string) {
    if (target.binding && target.binding.value !== fingerprint) {
        throw new Error('This label belongs to a different GLPI installation or database snapshot. Reconnect to the original source or choose a new label.');
    }
    if (!target.binding && target.hasSourceKeys) {
        throw new Error('Existing tickets use this label without a verified source. Choose a different label before importing.');
    }
}

export async function previewMigration(db: PrismaClient, pages: TicketPages, target: Destination, sourceFiles: string | undefined,
    progress: (message: string) => void) {
    const issues: AttachmentIssue[] = [];
    const hashes = new Map<string, string>();
    const removedDepartments = new Map<string, boolean>();
    let existingTickets = 0;
    let storageBytes = target.storageBytes;
    let attachmentBytes = 0;
    let attachmentsReady = 0;
    let totalTickets = 0;
    let historyEntries = 0;
    let existingHistoryEntries = 0;
    // Tickets deleted in CompDesk, or new tickets whose department was, wait for --restore-deleted.
    const deleted = { tickets: 0, orphanedTickets: 0, historyEntries: 0, attachments: 0, attachmentBytes: 0, issues: [] as AttachmentIssue[] };
    for await (const tickets of pages()) {
        const records = await db.ticket.findMany({
            where: { OR: [{ key: { in: tickets.map(ticket => ticket.data.key) } }, { id: { in: tickets.map(ticket => ticket.data.id) } }] },
            select: { id: true, key: true, attachments: { select: attachmentFields } },
        });
        const byKey = new Map(records.map(record => [record.key, record]));
        const importedKeys = new Map(records.map(record => [record.id, record.key]));
        const recorded = await recordedIds(db, target.source, 'ticket', tickets.map(ticket => ticket.data.id));
        const queues = [...new Set(tickets.map(ticket => ticket.data.queueId))].filter(id => !removedDepartments.has(id));
        const gone = await deletedAmong(db, target.source, 'department', queues);
        for (const id of queues) removedDepartments.set(id, gone.has(id));
        for (const ticket of tickets) {
            totalTickets++;
            const existing = byKey.get(ticket.data.key);
            if (existing && existing.id !== ticket.data.id) {
                throw new Error(`The ticket key ${ticket.data.key} already belongs to a different CompDesk ticket. Use a different source label for this GLPI database.`);
            }
            // A ticket keeps its ID in both key formats. Under another key it would look new and be created twice.
            const importedKey = importedKeys.get(ticket.data.id);
            if (importedKey && importedKey !== ticket.data.key) {
                throw new Error(`This label already imported ${importedKey}, so its keys cannot become ${ticket.data.key}. `
                    + `A label keeps the key format of its first import. Run again ${target.plainKeys ? 'without' : 'with'} --plain-ticket-keys.`);
            }
            const deferred = !existing && (recorded.has(ticket.data.id) || Boolean(removedDepartments.get(ticket.data.queueId)));
            if (existing) {
                existingTickets++;
                existingHistoryEntries += ticket.timeline.length;
            } else if (deferred) {
                if (recorded.has(ticket.data.id)) deleted.tickets++;
                else deleted.orphanedTickets++;
                deleted.historyEntries += ticket.timeline.length;
            } else historyEntries += ticket.timeline.length;
            const ticketIssues = deferred ? deleted.issues : issues;
            const existingFiles = existing?.attachments ?? [];
            const byId = new Map(existingFiles.map(file => [file.id, file]));
            const usage = attachmentUsage(existingFiles);
            for (const document of ticket.documents) {
                const issue = { ticket: ticket.data.key, document: document.sourceId };
                const saved = byId.get(document.id);
                if (saved?.deletedAt || saved?.blobRemovedAt) continue;
                if (saved) {
                    const state = await storedGlpiFileState(saved.path, ticket.data.id, saved.size, saved.sha256);
                    if (state === 'present') continue;
                    if (state !== 'missing') {
                        ticketIssues.push({ ...issue, reason: state === 'corrupt'
                            ? 'Existing CompDesk attachment failed size or SHA-256 verification. Check your backup before restoring.'
                            : 'Existing CompDesk attachment cannot be verified' });
                        continue;
                    }
                }
                const result = await inspectGlpiFile(sourceFiles, document, ticket.data.id);
                if ('reason' in result) {
                    ticketIssues.push({ ...issue, reason: result.reason });
                    continue;
                }
                if (saved && (saved.sha256 !== result.data.sha256 || saved.path !== result.data.path)) {
                    ticketIssues.push({ ...issue, reason: 'Source file does not match the previously imported attachment' });
                    continue;
                }
                const capacity = saved ? undefined : quotaReason(result.data.size, usage, storageBytes);
                if (capacity) {
                    ticketIssues.push({ ...issue, reason: capacity });
                    continue;
                }
                if (!saved) {
                    usage.files++;
                    usage.bytes += result.data.size;
                    if (!deferred) storageBytes += result.data.size;
                }
                if (deferred) {
                    deleted.attachments++;
                    deleted.attachmentBytes += result.data.size;
                } else {
                    attachmentsReady++;
                    attachmentBytes += result.data.size;
                }
                hashes.set(document.id, result.data.sha256);
            }
        }
        progress(`Checked ${totalTickets.toLocaleString()} tickets.`);
    }
    return { issues, hashes, existingTickets, attachmentBytes, attachmentsReady, totalTickets, historyEntries, existingHistoryEntries, deleted };
}

export async function requireOrganizations(db: Client) {
    if (!await getFeatureFlag('feature_organizations_enabled', db)) throw new Error(ORGANIZATIONS_DISABLED);
}

// Only create links when both sides are new. Linking an existing department or organization
// could give administrators ticket history without CompDesk's department transfer review.
export async function reviewOrganizations(db: Client, plan: Migration, source: string) {
    const recorded = await recordedIds(db, source, 'department', plan.entityLinks.map(link => link.departmentId));
    const departments = new Map<string, string | null>();
    const organizations = new Map<string, string>();
    const names = new Set<string>();
    await batches(plan.entityLinks, async links => {
        const queues = await db.queue.findMany({
            where: { id: { in: links.map(link => link.departmentId) } }, select: { id: true, organizationId: true },
        });
        for (const queue of queues) departments.set(queue.id, queue.organizationId);
        const existing = await db.organization.findMany({
            where: { OR: [
                { id: { in: links.flatMap(link => link.organizationId ? [link.organizationId] : []) } },
                { name: { in: links.flatMap(link => link.organizationName ? [link.organizationName] : []) } },
            ] }, select: { id: true, name: true },
        });
        for (const row of existing) {
            organizations.set(row.id, row.name);
            names.add(row.name);
        }
    });
    // A branch may have hundreds of children. Only its top-level entity can create an organization.
    const create = plan.entityLinks.flatMap(link => {
        const { entityId, topLevelEntityId, organizationId: id, organizationName: name, departmentId } = link;
        if (entityId !== topLevelEntityId || !id || !name || organizations.has(id) || names.has(name)
            || departments.has(departmentId) || recorded.has(departmentId)) return [];
        return [{ id, name }];
    });
    const newIds = new Set(create.map(item => item.id));
    const links = plan.entityLinks.map(link => {
        const current = departments.get(link.departmentId);
        const id = link.organizationId;
        const row = { ...link, currentOrganizationId: current ?? null };
        if (!id) return { ...row, status: link.issue };
        if (current === id) return { ...row, organizationName: organizations.get(id) ?? link.organizationName, status: 'linked' };
        if (current !== undefined) return { ...row, status: 'existing-department' };
        if (recorded.has(link.departmentId)) return { ...row, status: 'deleted-department' };
        if (!newIds.has(id)) return { ...row, status: 'review-branch' };
        return { ...row, status: 'create' };
    });
    return { create, links };
}

// The import form is created once and then belongs to CompDesk. Later runs read it back, so an
// administrator's changes decide which imported fields a newly imported ticket shows.
export async function reviewTicketForm(db: Client, plan: Migration) {
    const record = plan.ticketForm && await db.ticketFormTemplate.findUnique({
        where: { id: plan.ticketForm.id }, include: { fields: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
    });
    if (!record) return undefined;
    const template = serializeTemplate(record);
    return { template, snapshot: buildTicketFormSchemaSnapshot({ template, allFields: template.fields }) };
}

// The same copy as cloning the system form in the administration, followed by the GLPI fields.
async function createTicketForm(tx: Client, form: NonNullable<Migration['ticketForm']>, systemId: string) {
    const system = await tx.ticketFormTemplateField.findMany({ where: { templateId: systemId } });
    const last = Math.max(0, ...system.map(field => field.sortOrder));
    await tx.ticketFormTemplate.create({ data: {
        id: form.id, name: form.name, description: IMPORTED_FORM_DESCRIPTION,
    } });
    await tx.ticketFormTemplateField.createMany({ data: [
        ...system.map(field => ({
            ...field, id: undefined, templateId: form.id, createdAt: undefined, updatedAt: undefined,
            defaultValue: field.defaultValue ?? undefined, options: field.options ?? undefined,
            validationRules: field.validationRules ?? undefined, conditionalRules: field.conditionalRules ?? undefined,
        })),
        ...form.fields.map(field => ({ ...field, templateId: form.id, sortOrder: last + field.sortOrder })),
    ] });
}

type ImportSource = {
    label: string; fingerprint: string; organizationReview?: Awaited<ReturnType<typeof reviewOrganizations>>;
    ticketForm?: Awaited<ReturnType<typeof reviewTicketForm>>;
};

async function importReferences(db: PrismaClient, plan: Migration, input: ImportSource, target: Destination, restore: boolean) {
    const { label: source, fingerprint, organizationReview } = input;
    // These records are insert-only. A later run leaves edits made by CompDesk admins intact.
    return db.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1537706910)`;
        const key = sourceSetting(source);
        const marker = await tx.appSetting.findUnique({ where: { key } });
        if (marker && marker.value !== fingerprint) throw new Error('This label was just bound to a different GLPI source. Run the preview again.');
        if (!marker) await tx.appSetting.create({ data: { key, value: fingerprint } });
        const deleted = await deletedReferences(tx, plan, source);
        const skip = skippedReferences(deleted, restore);
        const write = referencesToWrite(plan, skip);
        let form = await reviewTicketForm(tx, plan);
        if (!isDeepStrictEqual(form, input.ticketForm)) throw new Error('The imported ticket form changed after preview. Run the preview again.');
        if (plan.ticketForm && !form && !skip['ticket-form'].has(plan.ticketForm.id)) {
            await createTicketForm(tx, plan.ticketForm, target.template.id);
            form = await reviewTicketForm(tx, plan);
        }
        // Only departments created by this run get the form. An archived form is never offered for new tickets.
        const defaultTemplateId = form?.template.isActive && !form.template.archivedAt ? form.template.id : undefined;
        if (defaultTemplateId) write.queues = write.queues.map(queue => ({ ...queue, defaultTemplateId }));
        if (organizationReview) {
            await lockOrganizations(tx);
            await requireOrganizations(tx);
            const reviewed = await reviewOrganizations(tx, plan, source);
            if (!isDeepStrictEqual(reviewed, organizationReview)) {
                throw new Error('Organization or department assignments changed after preview. Run the preview again.');
            }
            const parents = new Map(reviewed.links.filter(link => link.status === 'create').map(link => [link.departmentId, link.organizationId!]));
            await batches(reviewed.create, data => tx.organization.createMany({ data }));
            const linked = write.queues.filter(queue => parents.has(queue.id!));
            await batches(linked, queues => tx.queue.createMany({
                data: queues.map(queue => ({ ...queue, organizationId: parents.get(queue.id!) })),
            }));
            write.queues = write.queues.filter(queue => !parents.has(queue.id!));
        }
        await batches(write.users, async users => {
            await tx.user.createMany({ data: users, skipDuplicates: true });
            const ids = users.map(user => user.id!);
            if (await tx.user.count({ where: { id: { in: ids } } }) !== ids.length) {
                throw new Error('A CompDesk email or Microsoft object ID changed after preview. Run the preview again to resolve the conflict.');
            }
        });
        await batches(write.groups, data => tx.group.createMany({ data, skipDuplicates: true }));
        // The binding and initial grants commit together. Missing grants on retries may be deliberate revocations.
        if (!marker) await batches(write.groupMembers, data => tx.groupMember.createMany({ data, skipDuplicates: true }));
        await batches(write.queues, data => tx.queue.createMany({ data, skipDuplicates: true }));
        await batches(write.categories, data => tx.category.createMany({ data, skipDuplicates: true }));
        // skipDuplicates also skips a record whose name was taken after the preview. Its tickets would then have no parent.
        if ((await presentIds(tx, 'department', write.queues.map(queue => queue.id!))).size !== write.queues.length
            || (await presentIds(tx, 'category', write.categories.map(category => category.id!))).size !== write.categories.length) {
            throw new Error('A CompDesk department or category name changed after preview. Run the preview again.');
        }
        await batches(write.collections, data => tx.helpCollection.createMany({ data, skipDuplicates: true }));
        await batches(write.articles, data => tx.helpArticle.createMany({ data, skipDuplicates: true }));
        const ids = referenceIds(plan);
        for (const kind of referenceKinds) await recordExisting(tx, source, kind, ids[kind]);
        return { deleted, skip, orphaned: write.orphaned, form };
    }, { timeout: 180_000 });
}

async function createTicket(tx: Prisma.TransactionClient, ticket: MigrationTicket, target: Destination) {
    const { title, description, priority } = ticket.data;
    // Severity is optional. GLPI's impact only fills it where the form shows it.
    const severity = target.snapshot.fields.some(field => field.builtIn === 'SEVERITY' && field.isActive) ? ticket.data.severity : null;
    const builtIns: Record<string, string | null> = { TITLE: title, DESCRIPTION: description, PRIORITY: priority, SEVERITY: severity };
    const submittedFormValues: Prisma.InputJsonObject = { ...Object.fromEntries(target.snapshot.fields.flatMap(field =>
        field.builtIn && builtIns[field.builtIn] != null ? [[field.fieldKey, builtIns[field.builtIn]]] : [])), ...ticket.fieldValues };
    await tx.ticket.create({ data: {
        ...ticket.data, severity, resolvedTemplateId: target.template.id, resolvedTemplateVersion: target.template.version,
        formSchemaSnapshot: target.snapshot as unknown as Prisma.InputJsonValue, submittedFormValues,
    } });
    await tx.glpiImportRecord.createMany({ data: [{ source: target.source, kind: 'ticket', targetId: ticket.data.id }], skipDuplicates: true });
    await batches(ticket.timeline, data => tx.timelineEvent.createMany({ data, skipDuplicates: true }));
    await batches(ticket.assignments, data => tx.ticketAssignee.createMany({ data, skipDuplicates: true }));
    await batches(ticket.watchers, data => tx.ticketWatcher.createMany({ data, skipDuplicates: true }));
}

export function startImport(preview: Awaited<ReturnType<typeof previewMigration>>, restoreDeleted: boolean) {
    return {
        restoreDeleted, referencesImported: false, createdTickets: 0, restoredTickets: 0, copiedAttachments: 0,
        deletedInCompDesk: {} as Record<string, number>, skippedDeleted: { tickets: 0, orphanedTickets: 0, categories: 0, knowledgeArticles: 0 },
        issues: [...preview.issues, ...restoreDeleted ? preview.deleted.issues : []],
    };
}
export type ImportResult = ReturnType<typeof startImport>;

// Updates `result` as it goes, so a failed run can still report what was written.
export async function applyMigration(db: PrismaClient, plan: Migration, pages: TicketPages, target: Destination, sourceFiles: string | undefined,
    preview: Awaited<ReturnType<typeof previewMigration>>, source: ImportSource,
    result: ImportResult, progress: (message: string) => void) {
    const restore = result.restoreDeleted;
    const references = await importReferences(db, plan, source, target, restore);
    // Imported tickets record the form with the GLPI fields when CompDesk has it, and the system form otherwise.
    const destination = { ...target, ...references.form };
    result.referencesImported = true;
    result.deletedInCompDesk = deletedCounts(references.deleted, preview.deleted.tickets);
    if (!restore) Object.assign(result.skippedDeleted, references.orphaned);
    const { issues } = result;
    let processed = 0;
    for await (const tickets of pages()) {
        const ids = tickets.map(ticket => ticket.data.id);
        await recordExisting(db, source.label, 'ticket', ids);
        const existingIds = new Set((await db.ticket.findMany({
            where: { key: { in: tickets.map(ticket => ticket.data.key) } }, select: { id: true },
        })).map(record => record.id));
        const recorded = await recordedIds(db, source.label, 'ticket', ids);
        for (const original of tickets) {
            const known = existingIds.has(original.data.id);
            if (!known && recorded.has(original.data.id) && !restore) {
                result.skippedDeleted.tickets++;
                continue;
            }
            const ticket = ticketToWrite(original, references.skip, source.label);
            if (!ticket) {
                result.skippedDeleted.orphanedTickets++;
                continue;
            }
            const attach: Array<ReadyAttachment & { sourceId: number }> = [];
            for (const document of ticket.documents) {
                const hash = preview.hashes.get(document.id);
                if (!hash) continue;
                const outcome = await inspectGlpiFile(sourceFiles, document, ticket.data.id);
                if ('reason' in outcome || outcome.data.sha256 !== hash) {
                    issues.push({ ticket: ticket.data.key, document: document.sourceId,
                        reason: 'reason' in outcome ? outcome.reason : 'File changed after preview. Run the importer again.' });
                    continue;
                }
                attach.push({ ...outcome, sourceId: document.sourceId });
            }
            if (known && !attach.length) continue;
            const written = await db.$transaction(async tx => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(1537706910)`;
                const existing = await tx.ticket.findUnique({ where: { key: ticket.data.key }, select: { id: true } });
                if (existing && existing.id !== ticket.data.id) throw new Error(`Ticket key collision on ${ticket.data.key}. Review the destination and rerun.`);
                const restored = !existing && (await recordedIds(tx, source.label, 'ticket', [ticket.data.id])).size > 0;
                if (restored && !restore) return { created: false, restored: false, skipped: true, copied: 0 };
                if (!existing) await createTicket(tx, ticket, destination);
                let copied = 0;
                if (attach.length) {
                    // Coordinate with ordinary uploads so concurrent writes cannot overrun the quotas.
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1449756210)`;
                    const [files, storage] = await Promise.all([
                        tx.attachment.findMany({ where: { ticketId: ticket.data.id }, select: attachmentFields }),
                        tx.attachment.aggregate({ where: { blobRemovedAt: null }, _sum: { size: true } }),
                    ]);
                    const byId = new Map(files.map(file => [file.id, file]));
                    const usage = attachmentUsage(files);
                    let storageBytes = storage._sum.size ?? 0;
                    for (const file of attach) {
                        const saved = byId.get(file.data.id!);
                        if (saved?.deletedAt || saved?.blobRemovedAt) continue;
                        const issue = { ticket: ticket.data.key, document: file.sourceId };
                        if (saved) {
                            const state = await storedGlpiFileState(saved.path, ticket.data.id, saved.size, saved.sha256);
                            if (state === 'present') continue;
                            if (state !== 'missing' || saved.sha256 !== file.data.sha256 || saved.path !== file.data.path) {
                                issues.push({ ...issue, reason: 'Existing CompDesk attachment changed after preview' });
                                continue;
                            }
                        }
                        const capacity = saved ? undefined : quotaReason(file.data.size, usage, storageBytes);
                        if (capacity) {
                            issues.push({ ...issue, reason: capacity });
                            continue;
                        }
                        await file.write();
                        if (!saved) {
                            await tx.attachment.create({ data: file.data });
                            usage.files++;
                            usage.bytes += file.data.size;
                            storageBytes += file.data.size;
                        }
                        copied++;
                    }
                }
                return { created: !existing, restored, skipped: false, copied };
            }, { timeout: 180_000 });
            if (written.skipped) result.skippedDeleted.tickets++;
            if (written.created) result.createdTickets++;
            if (written.restored) result.restoredTickets++;
            result.copiedAttachments += written.copied;
        }
        processed += tickets.length;
        progress(`Processed ${processed.toLocaleString()} of ${preview.totalTickets.toLocaleString()} tickets.`);
    }
    return result;
}
