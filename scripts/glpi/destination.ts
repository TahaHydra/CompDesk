import { type PrismaClient, type Prisma } from '@prisma/client';
import { attachmentLimits } from '@/lib/attachment-security';
import { buildTicketFormSchemaSnapshot, serializeTemplate } from '@/lib/ticket-form/service';
import { verifyDatabaseSchema } from '../database-schema.mjs';
import { inspectGlpiFile, storedGlpiFileState, type AttachmentOutcome } from './files';
import type { Migration, MigrationTicket, TicketPages } from './mapping';

const batchSize = 250;
const sourceSetting = (source: string) => `migration_glpi_source_${source}`;
const attachmentFields = { id: true, path: true, sha256: true, size: true, deletedAt: true, blobRemovedAt: true } as const;
type ExistingAttachment = Prisma.AttachmentGetPayload<{ select: typeof attachmentFields }>;
type ReadyAttachment = Exclude<AttachmentOutcome, { reason: string }>;
type Usage = { files: number; bytes: number };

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

export async function inspectDestination(db: PrismaClient, source: string) {
    await verifyDatabaseSchema(sql => db.$queryRawUnsafe(sql));
    const [templateRecord, users, installation, existing, storage, binding] = await Promise.all([
        db.ticketFormTemplate.findFirst({
            where: { isSystemDefault: true, isActive: true, archivedAt: null },
            include: { fields: true },
            orderBy: { id: 'asc' },
        }),
        db.user.findMany({ select: { id: true, normalizedEmail: true } }),
        db.installationRecord.findUnique({ where: { id: 'primary' }, select: { applicationUrl: true } }),
        db.$queryRaw<{ found: boolean }[]>`SELECT EXISTS (SELECT FROM tickets WHERE key ~ ${'^GLPI-' + source.toUpperCase() + '-[0-9]+$'}) AS found`,
        db.attachment.aggregate({ where: { blobRemovedAt: null }, _sum: { size: true } }),
        db.appSetting.findUnique({ where: { key: sourceSetting(source) }, select: { value: true } }),
    ]);
    if (!templateRecord) throw new Error('CompDesk has no active system form template. Finish setup and apply its database migrations before importing.');
    const template = serializeTemplate(templateRecord);
    const snapshot = buildTicketFormSchemaSnapshot({ template, allFields: template.fields });
    const target = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    return {
        template, snapshot, binding, target: installation?.applicationUrl ?? target[0].name,
        emails: new Map(users.map(user => [user.normalizedEmail, user.id])),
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
    let existingTickets = 0;
    let storageBytes = target.storageBytes;
    let attachmentBytes = 0;
    let totalTickets = 0;
    let historyEntries = 0;
    for await (const tickets of pages()) {
        const records = await db.ticket.findMany({
            where: { key: { in: tickets.map(ticket => ticket.data.key) } },
            select: { id: true, key: true, attachments: { select: attachmentFields } },
        });
        const byKey = new Map(records.map(record => [record.key, record]));
        for (const ticket of tickets) {
            totalTickets++;
            historyEntries += ticket.timeline.length;
            const existing = byKey.get(ticket.data.key);
            if (existing && existing.id !== ticket.data.id) {
                throw new Error(`The ticket key ${ticket.data.key} already belongs to a different CompDesk ticket. Use a different source label for this GLPI database.`);
            }
            if (existing) existingTickets++;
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
                        issues.push({ ...issue, reason: state === 'corrupt'
                            ? 'Existing CompDesk attachment failed size or SHA-256 verification. Check your backup before restoring.'
                            : 'Existing CompDesk attachment cannot be verified' });
                        continue;
                    }
                }
                const result = await inspectGlpiFile(sourceFiles, document, ticket.data.id);
                if ('reason' in result) {
                    issues.push({ ...issue, reason: result.reason });
                    continue;
                }
                if (saved && (saved.sha256 !== result.data.sha256 || saved.path !== result.data.path)) {
                    issues.push({ ...issue, reason: 'Source file does not match the previously imported attachment' });
                    continue;
                }
                const capacity = saved ? undefined : quotaReason(result.data.size, usage, storageBytes);
                if (capacity) {
                    issues.push({ ...issue, reason: capacity });
                    continue;
                }
                if (!saved) {
                    usage.files++;
                    usage.bytes += result.data.size;
                    storageBytes += result.data.size;
                }
                attachmentBytes += result.data.size;
                hashes.set(document.id, result.data.sha256);
            }
        }
        progress(`Checked ${totalTickets.toLocaleString()} tickets.`);
    }
    return { issues, hashes, existingTickets, attachmentBytes, totalTickets, historyEntries };
}

async function importReferences(db: PrismaClient, plan: Migration, source: string, fingerprint: string) {
    // These records are insert-only. A later run leaves edits made by CompDesk admins intact.
    await db.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1537706910)`;
        const key = sourceSetting(source);
        const marker = await tx.appSetting.findUnique({ where: { key } });
        if (marker && marker.value !== fingerprint) throw new Error('This label was just bound to a different GLPI source. Run the preview again.');
        if (!marker) await tx.appSetting.create({ data: { key, value: fingerprint } });
        await batches(plan.users, async users => {
            await tx.user.createMany({ data: users, skipDuplicates: true });
            const ids = users.map(user => user.id!);
            if (await tx.user.count({ where: { id: { in: ids } } }) !== ids.length) {
                throw new Error('A CompDesk email changed after preview. Run the preview again to resolve the conflict.');
            }
        });
        await batches(plan.groups, data => tx.group.createMany({ data, skipDuplicates: true }));
        // The binding and initial grants commit together. Missing grants on retries may be deliberate revocations.
        if (!marker) await batches(plan.groupMembers, data => tx.groupMember.createMany({ data, skipDuplicates: true }));
        await batches(plan.queues, data => tx.queue.createMany({ data, skipDuplicates: true }));
        await batches(plan.categories, data => tx.category.createMany({ data, skipDuplicates: true }));
        await batches(plan.collections, data => tx.helpCollection.createMany({ data, skipDuplicates: true }));
        await batches(plan.articles, data => tx.helpArticle.createMany({ data, skipDuplicates: true }));
    }, { timeout: 180_000 });
}

async function createTicket(tx: Prisma.TransactionClient, ticket: MigrationTicket, target: Destination) {
    const { title, description, priority, severity } = ticket.data;
    const builtIns: Record<string, string | null> = { TITLE: title, DESCRIPTION: description, PRIORITY: priority, SEVERITY: severity };
    const submittedFormValues: Prisma.InputJsonObject = Object.fromEntries(target.snapshot.fields.flatMap(field =>
        field.builtIn && builtIns[field.builtIn] != null ? [[field.fieldKey, builtIns[field.builtIn]]] : []));
    await tx.ticket.create({ data: {
        ...ticket.data, resolvedTemplateId: target.template.id, resolvedTemplateVersion: target.template.version,
        formSchemaSnapshot: target.snapshot as unknown as Prisma.InputJsonValue, submittedFormValues,
    } });
    await batches(ticket.timeline, data => tx.timelineEvent.createMany({ data, skipDuplicates: true }));
    await batches(ticket.assignments, data => tx.ticketAssignee.createMany({ data, skipDuplicates: true }));
    await batches(ticket.watchers, data => tx.ticketWatcher.createMany({ data, skipDuplicates: true }));
}

export async function applyMigration(db: PrismaClient, plan: Migration, pages: TicketPages, target: Destination, sourceFiles: string | undefined,
    preview: Awaited<ReturnType<typeof previewMigration>>, source: { label: string; fingerprint: string },
    progress: (message: string) => void) {
    await importReferences(db, plan, source.label, source.fingerprint);
    let createdTickets = 0;
    let copiedAttachments = 0;
    const issues = [...preview.issues];
    let processed = 0;
    for await (const tickets of pages()) {
        const existingIds = new Set((await db.ticket.findMany({
            where: { key: { in: tickets.map(ticket => ticket.data.key) } }, select: { id: true },
        })).map(record => record.id));
        for (const ticket of tickets) {
            const attach: Array<ReadyAttachment & { sourceId: number }> = [];
            for (const document of ticket.documents) {
                const hash = preview.hashes.get(document.id);
                if (!hash) continue;
                const result = await inspectGlpiFile(sourceFiles, document, ticket.data.id);
                if ('reason' in result || result.data.sha256 !== hash) {
                    issues.push({ ticket: ticket.data.key, document: document.sourceId,
                        reason: 'reason' in result ? result.reason : 'File changed after preview. Run the importer again.' });
                    continue;
                }
                attach.push({ ...result, sourceId: document.sourceId });
            }
            if (existingIds.has(ticket.data.id) && !attach.length) continue;
            const result = await db.$transaction(async tx => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(1537706910)`;
                const existing = await tx.ticket.findUnique({ where: { key: ticket.data.key }, select: { id: true } });
                if (existing && existing.id !== ticket.data.id) throw new Error(`Ticket key collision on ${ticket.data.key}. Review the destination and rerun.`);
                if (!existing) await createTicket(tx, ticket, target);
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
                return { created: !existing, copied };
            }, { timeout: 180_000 });
            if (result.created) createdTickets++;
            copiedAttachments += result.copied;
        }
        processed += tickets.length;
        progress(`Processed ${processed.toLocaleString()} of ${preview.totalTickets.toLocaleString()} tickets.`);
    }
    return { createdTickets, copiedAttachments, issues };
}
