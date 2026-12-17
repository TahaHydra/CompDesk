import { reserveNextTicketCount } from '@/lib/ticket-counter';
import { randomUUID } from 'node:crypto';
import { Prisma, Role, type User } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { PUBLIC_REQUESTER_SELECT, STAFF_USER_SELECT, projectTicketFormForRole } from '@/lib/api-dto';
import { auditLog } from '@/lib/audit';
import { enqueueTicketEmails } from '@/lib/email-queue';
import { fireWebhook } from '@/lib/webhooks';
import { requestRoleAt } from '@/lib/permissions';
import { generateTicketKey, sanitizeHtml } from '@/lib/utils';
import type { CreateTicketInput } from '@/lib/validations';
import { cleanRichDocument, normalizeRichDocument, richTextToPlainText, RichTextError, type RichDocument } from '@/lib/rich-text';
import {
    buildTicketFormSchemaSnapshot,
    resolveTicketFormTemplate,
    TemplateResolutionError,
} from '@/lib/ticket-form/service';
import {
    TicketFormValidationError,
    validateTicketFormSubmission,
} from '@/lib/ticket-form/validation';
import type { TicketFormFieldDefinition, UploadedFieldFile } from '@/lib/ticket-form/types';
import logger from '@/lib/logger';
import { authenticatedAttachmentUrl } from '@/lib/attachment-storage';
import { commitAttachments, prepareUploadedFiles, restoreMovedFiles, type PreparedAttachment } from '@/lib/tickets/commit-attachments';
import { ticketPublicTitle } from '@/lib/ticket-form/privacy';
import { tagAvailabilityWhere } from '@/lib/tag-scope';
import { shareNewTicket, ticketAccess, ticketRole } from '@/lib/teams';
import { assertCategoryInDepartment } from '@/lib/tickets/category-routing';
import { holdAccounts } from '@/lib/tickets/current-access';

export interface TicketCreationActor {
    id: string;
    email: string;
    role: Role;
}

export interface CreateTicketOptions {
    source: 'web' | 'api';
    actor: TicketCreationActor;
    requester: Pick<User, 'id' | 'email' | 'role'>;
    input: CreateTicketInput;
    apiClient?: { id: string; name: string; allowedQueueIds: string[]; allowAllQueues: boolean };
}

/** The formatted description, validated. Images are not allowed: the ticket does not exist yet, so files go in its attachments. */
function formattedDescription(input: CreateTicketInput): RichDocument | null {
    if (input.descriptionRich === undefined || input.descriptionRich === null) return null;
    try {
        const document = cleanRichDocument(normalizeRichDocument(input.descriptionRich, { allowImages: false }), sanitizeHtml);
        const text = richTextToPlainText(document);
        if (sanitizeHtml(text) !== text) throw new RichTextError('The message contains markup that cannot be kept. Remove it and try again.');
        return document;
    }
    catch (error) {
        if (error instanceof RichTextError) throw new TicketFormValidationError({ description: error.message });
        throw error;
    }
}

function submissionValues(input: CreateTicketInput, description: RichDocument | null): Record<string, unknown> {
    const values: Record<string, unknown> = { ...(input.formData ?? {}), ...(input.values ?? {}) };
    if (input.title !== undefined) values.title = input.title;
    if (input.description !== undefined) values.description = input.description;
    if (description) values.description = richTextToPlainText(description);
    if (input.priority !== undefined) values.priority = input.priority;
    if (input.severity !== undefined) values.severity = input.severity;
    if (input.tagIds !== undefined) values.tags = input.tagIds;
    if (input.attachments !== undefined) values.attachments = input.attachments;
    return values;
}

function fileValuesForFields(values: Record<string, unknown>, fields: TicketFormFieldDefinition[]): UploadedFieldFile[] {
    const files: UploadedFieldFile[] = [];
    for (const field of fields) {
        if (field.type !== 'FILE') continue;
        const value = values[field.fieldKey];
        if (!Array.isArray(value)) continue;
        for (const item of value) {
            if (item && typeof item === 'object' && !Array.isArray(item) && 'url' in item) {
                files.push(item as UploadedFieldFile);
            }
        }
    }
    return [...new Map(files.map((file) => [file.url, file])).values()];
}

function replaceUploadedUrls(
    values: Record<string, unknown>,
    fields: TicketFormFieldDefinition[],
    urlMap: Map<string, string>
): Record<string, unknown> {
    const next = { ...values };
    for (const field of fields) {
        if (field.type !== 'FILE' || !Array.isArray(next[field.fieldKey])) continue;
        next[field.fieldKey] = (next[field.fieldKey] as UploadedFieldFile[]).map((file) => ({
            ...file,
            url: urlMap.get(file.url) ?? file.url,
        }));
    }
    return next;
}

export async function createTicketFromResolvedTemplate(options: CreateTicketOptions) {
    const { actor, requester, input, source, apiClient } = options;
    const location = { queueId: input.queueId, categoryId: input.categoryId ?? null };
    const formRole = source === 'web' ? await requestRoleAt(actor.id, actor.role, location) : requester.role;
    if (!formRole) throw new Error('FORBIDDEN_QUEUE');
    const replay = async <T extends { id: string; queueId: string; categoryId: string | null; requesterId: string; formSchemaSnapshot?: unknown; submittedFormValues?: unknown }>(existing: T) => {
        if (existing.queueId !== input.queueId) {
            throw new TemplateResolutionError('IDEMPOTENCY_CONFLICT', 'This idempotency key belongs to a different department. Use a new key.', 409);
        }
        const access = source === 'web' ? await ticketAccess(actor, existing) : null;
        const role = source === 'web'
            ? access && ticketRole(actor.role, access)
            : apiClient && (apiClient.allowAllQueues || apiClient.allowedQueueIds.includes(existing.queueId)) && requester.role;
        if (!role) throw new TemplateResolutionError('FORBIDDEN_QUEUE', 'You do not have access to this department', 403);
        return { ticket: projectTicketFormForRole(existing, role), replayed: true, role };
    };

    if (input.idempotencyKey) {
        const existing = await prisma.ticket.findFirst({
            where: { requesterId: requester.id, idempotencyKey: input.idempotencyKey },
            include: { queue: true, requester: { select: PUBLIC_REQUESTER_SELECT }, assignments: { include: { user: { select: STAFF_USER_SELECT } } } },
        });
        if (existing) return replay(existing);
    }

    const resolved = await resolveTicketFormTemplate(input.queueId, input.categoryId, formRole);
    const descriptionRich = formattedDescription(input);
    const validated = validateTicketFormSubmission(resolved, submissionValues(input, descriptionRich));

    const uniqueTagIds = [...new Set(validated.tagIds)];
    if (uniqueTagIds.length > 0) {
        const count = await prisma.tag.count({ where: { id: { in: uniqueTagIds }, ...tagAvailabilityWhere(input.queueId, input.categoryId ?? null) } });
        if (count !== uniqueTagIds.length) throw new TicketFormValidationError({ tags: 'One or more selected tags are not available for this department or category' });
    }

    const ticketId = randomUUID();
    const uploadedFiles = fileValuesForFields(validated.submittedValues, resolved.allFields);
    const preparedAttachments = await prepareUploadedFiles(ticketId, uploadedFiles.map((file) => ({ path: file.url })), actor.id);
    const urlMap = new Map(preparedAttachments.map((item) => [item.file.url, authenticatedAttachmentUrl(item.id)]));
    const storedValues = replaceUploadedUrls(validated.submittedValues, resolved.allFields, urlMap);

    const sla = await prisma.slaPolicy.findUnique({
        where: { queueId_priority: { queueId: input.queueId, priority: validated.priority } },
    });
    const dueAt = sla ? new Date(Date.now() + sla.resolutionMinutes * 60000) : null;
    const snapshot = buildTicketFormSchemaSnapshot(resolved);
    const movedFiles: PreparedAttachment[] = [];

    let ticket;
    try {
        ticket = await prisma.$transaction(async (tx) => {
            // Reading the uploaded files can take a while; the department may have been closed to this person since.
            if (source === 'web') {
                const role = (await holdAccounts(tx, [actor.id])).get(actor.id);
                if (!role || await requestRoleAt(actor.id, role, location, tx) !== formRole) throw new Error('FORBIDDEN_QUEUE');
            }
            const year = new Date().getFullYear();
            const ticketKey = generateTicketKey(year, await reserveNextTicketCount(tx, year));
            await tx.ticket.create({
                data: {
                    id: ticketId,
                    key: ticketKey,
                    idempotencyKey: input.idempotencyKey,
                    title: validated.title,
                    description: validated.description,
                    // Kept only when the template has a description that was filled in.
                    ...(descriptionRich && validated.description ? { descriptionRich: descriptionRich as unknown as Prisma.InputJsonValue } : {}),
                    status: 'NEW',
                    priority: validated.priority,
                    severity: validated.severity,
                    queueId: input.queueId,
                    categoryId: input.categoryId,
                    requesterId: requester.id,
                    dueAt,
                    resolvedTemplateId: resolved.template.id,
                    resolvedTemplateVersion: resolved.template.version,
                    formSchemaSnapshot: snapshot as unknown as Prisma.InputJsonValue,
                    submittedFormValues: storedValues as Prisma.InputJsonValue,
                },
            });

            await assertCategoryInDepartment(tx, location);
            await shareNewTicket(tx, { id: ticketId, requesterId: requester.id, queueId: input.queueId }, input.sharedTeamIds);
            if (uniqueTagIds.length > 0) {
                await tx.ticketTag.createMany({
                    data: uniqueTagIds.map((tagId) => ({ ticketId, tagId })),
                    skipDuplicates: true,
                });
            }

            await commitAttachments(tx, { ticketId, uploaderId: actor.id, isInternal: false }, preparedAttachments, movedFiles);

            // Nobody follows a new ticket: its requester is told as the requester, and agents
            // find it in the new tickets queue and are told once they claim it or choose to follow it.
            await tx.timelineEvent.create({
                data: {
                    ticketId,
                    userId: requester.id,
                    type: 'CREATED',
                    content: source === 'api' ? `Ticket created via API: ${ticketPublicTitle({ title: validated.title, formSchemaSnapshot: snapshot })}` : `Ticket created: ${ticketPublicTitle({ title: validated.title, formSchemaSnapshot: snapshot })}`,
                    metadata: { templateId: resolved.template.id, templateVersion: resolved.template.version, resolutionSource: resolved.source, ...(apiClient ? { apiClientId: apiClient.id, apiClientName: apiClient.name } : {}) },
                },
            });

            await enqueueTicketEmails(tx, ticketId, { event: 'TICKET_CREATED', recipientIds: [requester.id] });
            return tx.ticket.findUniqueOrThrow({
                where: { id: ticketId },
                include: { queue: true, requester: { select: PUBLIC_REQUESTER_SELECT }, assignments: { include: { user: { select: STAFF_USER_SELECT } } } },
            });
        }, { maxWait: 5_000, timeout: 15_000 });
    } catch (error) {
        await restoreMovedFiles(movedFiles);
        if (input.idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            const existing = await prisma.ticket.findFirst({
                where: { requesterId: requester.id, idempotencyKey: input.idempotencyKey },
                include: { queue: true, requester: { select: PUBLIC_REQUESTER_SELECT }, assignments: { include: { user: { select: STAFF_USER_SELECT } } } },
            });
            if (existing) return replay(existing);
        }
        throw error;
    }

    void fireWebhook('ticket.created', {
        ticketId: ticket.id,
        key: ticket.key,
        title: ticket.title,
        queueId: ticket.queueId,
        categoryId: ticket.categoryId,
        requesterId: requester.id,
        templateId: resolved.template.id,
        templateVersion: resolved.template.version,
    });
    void auditLog({
        userId: actor.id,
        action: 'ticket.created',
        entity: 'ticket',
        entityId: ticket.id,
        metadata: { key: ticket.key, queueId: ticket.queueId, categoryId: ticket.categoryId, templateId: resolved.template.id, source, ...(apiClient ? { apiClientId: apiClient.id, apiClientName: apiClient.name } : {}) },
    });

    logger.info('Ticket created with resolved form template', {
        ticketId: ticket.id,
        templateId: resolved.template.id,
        templateVersion: resolved.template.version,
        source,
    });
    return { ticket: projectTicketFormForRole(ticket, formRole), replayed: false, role: formRole };
}
