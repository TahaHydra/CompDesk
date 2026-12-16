import { hasUncertainImportedResponse, resolutionSlaBreached } from '@/lib/sla-deadline';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { PUBLIC_REQUESTER_SELECT, STAFF_USER_SELECT, assertApiResponseSafe, projectTicketFormForRole } from '@/lib/api-dto';
import { updateTicketSchema } from '@/lib/validations';
import { canTransition, isAgentOrAbove } from '@/lib/utils';
import { getStatusMode } from '@/lib/ticket-statuses-server';
import { enqueueTicketEmails } from '@/lib/email-queue';
import { fireWebhook } from '@/lib/webhooks';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { activeViewers, PRESENCE_SECONDS } from '@/lib/ticket-presence';
import { canAccessTicket, canDeleteTicket, canHandleTicketsAt, staffAtWhere } from '@/lib/permissions';
import { fieldsVisibleToRoleFromSnapshot, parseTicketFormSchemaSnapshot } from '@/lib/ticket-form/validation';
import { authenticatedAttachmentUrl } from '@/lib/attachment-storage';
import { restartedSlaDueAt, statusTimestampChanges } from '@/lib/tickets/lifecycle';
import { isAttachmentDownloadable } from '@/lib/attachment-security';
import { ticketNotificationRecipients } from '@/lib/tickets/notification-recipients';
import { projectFormFileValues, projectTicketBuiltIns, projectTicketTimelineEvent, ticketAttachmentVisibleToRole, ticketBuiltInAllowed } from '@/lib/ticket-form/privacy';
import { BuiltInTicketField, Prisma } from '@prisma/client';
import { tagAvailabilityWhere } from '@/lib/tag-scope';
import { canReply, describeTicketTeams, ticketAccess } from '@/lib/teams';
import { TemplateResolutionError } from '@/lib/ticket-form/service';
import { assertCategoryInDepartment } from '@/lib/tickets/category-routing';
import { holdAccounts } from '@/lib/tickets/current-access';
import { canFollowTicket } from '@/lib/tickets/following';
import { canDeleteTicketAttachment, canDeleteTimelineEntry, canEditTimelineEntry, canModerateTicketConversation } from '@/lib/ticket-moderation';
import { loadPrivacyContext, redactTicketPeople, sameNameHints } from '@/lib/people-privacy-server';

// GET /api/tickets/[id]
export async function GET(
    _req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;

        const ticket = await prisma.ticket.findUnique({
            where: { id },
            include: {
                queue: true,
                category: true,
                requester: { select: PUBLIC_REQUESTER_SELECT },
                assignments: {
                    include: { user: { select: { id: true, name: true, email: true, image: true, role: true } } },
                    orderBy: { assignedAt: 'asc' },
                },
                tags: { include: { tag: { include: { scopes: { select: { queueId: true, categoryId: true, queue: { select: { name: true } }, category: { select: { name: true } } } } } } } },
                watchers: { include: { user: { select: { id: true, name: true, email: true } } } },
                timeline: {
                    // The author role decides moderation rights and is shown as an identity label ("Agent", "Admin").
                    include: { user: { select: { id: true, name: true, image: true, role: true } } },
                    orderBy: { createdAt: 'asc' },
                },
                attachments: true,
                resolvedTemplate: { select: { isSystemDefault: true, fields: { where: { showInDetails: true }, select: { fieldKey: true } } } },
            },
        });

        if (!ticket) {
            return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        }

        const access = await ticketAccess(session.user, ticket);
        if (!access) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        // Per-entry rights come from the same rules the comment and upload APIs enforce,
        // so the page never offers an action the server refuses.
        const actor = { id: session.user.id, role: session.user.role };
        const isStaffViewer = isAgentOrAbove(session.user.role);
        const canModerate = await canModerateTicketConversation(actor, ticket);
        const canLeaveUncategorized = isStaffViewer && await canHandleTicketsAt(actor.id, actor.role, { queueId: ticket.queueId, categoryId: null });
        const deleterIds = isStaffViewer
            ? [...new Set(ticket.timeline.flatMap((event) => event.deletedAt && event.deletedById ? [event.deletedById] : []))]
            : [];
        const deleterNames = new Map(
            deleterIds.length > 0
                ? (await prisma.user.findMany({ where: { id: { in: deleterIds } }, select: { id: true, name: true } })).map((user) => [user.id, user.name] as const)
                : [],
        );
        const timelineExtras = new Map(ticket.timeline.map((event) => {
            const entry = { ...event, authorRole: event.user?.role ?? null };
            return [event.id, {
                permissions: {
                    canEdit: canReply(access) && canEditTimelineEntry(actor, entry, canModerate),
                    canDelete: canReply(access) && canDeleteTimelineEntry(actor, entry, canModerate),
                },
                // Staff see who removed an entry; requesters only see that it was removed.
                deletedBy: event.deletedAt && isStaffViewer && event.deletedById
                    ? { id: event.deletedById, name: deleterNames.get(event.deletedById) ?? null }
                    : null,
            }] as const;
        }));

        const uncertainResponse = !ticket.firstPublicResponseAt && hasUncertainImportedResponse(ticket.timeline);
        // Filter internal notes and historical form fields for the requesting role.
        if (session.user.role === 'USER') {
            ticket.timeline = ticket.timeline.filter((event) => event.type !== 'INTERNAL_NOTE');
        }
        if (session.user.role !== 'SUPER_ADMIN') {
            ticket.timeline = ticket.timeline.map((event) => event.deletedAt
                ? { ...event, content: '[Deleted comment]', metadata: { deleted: true }, deleteReason: null }
                : event);
        }
        ticket.timeline = ticket.timeline.map((event) => projectTicketTimelineEvent(ticket, event, session.user.role));
        const snapshot = parseTicketFormSchemaSnapshot(ticket.formSchemaSnapshot);
        const historicalFields = fieldsVisibleToRoleFromSnapshot(ticket.formSchemaSnapshot, session.user.role);
        const detailFields = new Set(ticket.resolvedTemplate?.fields.map((field) => field.fieldKey));
        const storedValues = ticket.submittedFormValues && typeof ticket.submittedFormValues === 'object' && !Array.isArray(ticket.submittedFormValues)
            ? ticket.submittedFormValues as Record<string, unknown>
            : {};
        const downloadableAttachments = ticket.attachments.filter(
            (attachment) => !attachment.deletedAt && isAttachmentDownloadable(attachment.scanStatus) && ticketAttachmentVisibleToRole(ticket, attachment, session.user.role)
        );
        const attachmentUrlsByStoredPath = new Map<string, string>(
            downloadableAttachments.map((attachment) => [attachment.path, authenticatedAttachmentUrl(attachment.id)] as const)
        );
        const attachmentUrlsByIdentity = new Map<string, string>(
            downloadableAttachments.map((attachment) => [`${attachment.filename}:${attachment.size}`, authenticatedAttachmentUrl(attachment.id)] as const)
        );
        const historicalValues = Object.fromEntries(
            historicalFields
                .filter((field) => Object.prototype.hasOwnProperty.call(storedValues, field.fieldKey))
                .map((field) => {
                    const value = field.type === 'FILE' ? projectFormFileValues(ticket, storedValues[field.fieldKey], session.user.role) : storedValues[field.fieldKey];
                    if (!Array.isArray(value)) return [field.fieldKey, value];
                    return [field.fieldKey, value.map((item) => {
                        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
                        const record = item as Record<string, unknown>;
                        const url = typeof record.url === 'string' ? record.url : null;
                        const identity = typeof record.filename === 'string' && typeof record.size === 'number'
                            ? `${record.filename}:${record.size}`
                            : null;
                        const authenticatedUrl = (url ? attachmentUrlsByStoredPath.get(url) : undefined)
                            ?? (identity ? attachmentUrlsByIdentity.get(identity) : undefined);
                        return authenticatedUrl ? { ...record, url: authenticatedUrl } : item;
                    })];
                })
        );

        // SLA info
        let slaInfo = null;
        const sla = await prisma.slaPolicy.findUnique({
            where: { queueId_priority: { queueId: ticket.queueId, priority: ticket.priority } },
        });
        if (sla) {
            const now = new Date();
            const created = new Date(ticket.createdAt);
            const minutesSinceCreation = (now.getTime() - created.getTime()) / 60000;
            slaInfo = {
                firstResponseMinutes: sla.firstResponseMinutes,
                resolutionMinutes: sla.resolutionMinutes,
                firstResponseBreached: !ticket.firstPublicResponseAt && !uncertainResponse && minutesSinceCreation > sla.firstResponseMinutes,
                resolutionBreached: resolutionSlaBreached(ticket, sla.resolutionMinutes, now.getTime()),
                dueAt: ticket.dueAt,
            };
        }

        // Read-only, non-exclusive viewer presence. Heartbeats use the dedicated
        // presence endpoint and never mutate ticket business timestamps. Never used for authorization.
        const activePresence = isAgentOrAbove(session.user.role)
            ? await activeViewers(id)
            : [];
        const presenceInfo = {
            viewers: activePresence,
            exclusive: false,
            expiresAfterSeconds: PRESENCE_SECONDS,
        };

        const projectedTicket = projectTicketBuiltIns(ticket, session.user.role);
        const privacy = await loadPrivacyContext(actor);
        const unredactedTicket = {
            ...projectedTicket,
            // Staff see where each tag applies; requesters only see the tag itself.
            tags: (projectedTicket.tags ?? []).map(({ tag, ...ticketTag }) => ({
                ...ticketTag,
                tag: session.user.role === 'USER'
                    ? { id: tag.id, name: tag.name, color: tag.color }
                    : { id: tag.id, name: tag.name, color: tag.color, allDepartments: tag.allDepartments, scopes: tag.scopes.map((scope) => ({ queueId: scope.queueId, categoryId: scope.categoryId, queueName: scope.queue.name, categoryName: scope.category?.name ?? null })) },
            })),
            ...(session.user.role === 'USER' ? {
                queue: { id: ticket.queue.id, name: ticket.queue.name, description: ticket.queue.description },
                category: ticket.category ? { id: ticket.category.id, name: ticket.category.name, description: ticket.category.description } : null,
                // Contact details are then filtered by the people privacy policy below.
                assignments: ticket.assignments.map((assignment) => ({
                    id: assignment.id,
                    userId: assignment.userId,
                    user: { id: assignment.user.id, name: assignment.user.name, image: assignment.user.image, role: assignment.user.role, email: assignment.user.email },
                })),
            } : {}),
            watchers: session.user.role === 'USER' ? [] : ticket.watchers.map((watcher) => ({
                id: watcher.id,
                user: { id: watcher.user.id, name: watcher.user.name },
            })),
            timeline: (projectedTicket.timeline ?? []).map((event) => ({
                ...event,
                user: event.user ? { id: event.user.id, name: event.user.name, image: event.user.image, role: event.user.role } : null,
                deletedById: isStaffViewer ? event.deletedById : null,
                ...timelineExtras.get(event.id),
            })),
            conversationPermissions: { canModerate, canReply: canReply(access) },
            // Null when the ticket is the viewer's own: its requester is always told. Staff and team members choose.
            following: canFollowTicket(actor, ticket, access) ? ticket.watchers.some((watcher) => watcher.userId === actor.id) : null,
            teams: await describeTicketTeams(actor, ticket),
            attachments: ticket.attachments.filter((attachment) => ticketAttachmentVisibleToRole(ticket, attachment, session.user.role)).map((attachment) => ({
                id: attachment.id,
                isInternal: attachment.isInternal,
                filename: attachment.filename,
                mimetype: attachment.detectedMimetype,
                size: attachment.size,
                scanStatus: attachment.scanStatus,
                createdAt: attachment.createdAt,
                deletedAt: attachment.deletedAt,
                path: !attachment.deletedAt && isAttachmentDownloadable(attachment.scanStatus)
                    ? authenticatedAttachmentUrl(attachment.id)
                    : null,
                canDelete: ticketAttachmentVisibleToRole(ticket, attachment, session.user.role, true) && canDeleteTicketAttachment(actor, attachment, canReply(access)),
            })),
            formSchemaSnapshot: undefined,
            submittedFormValues: undefined,
            resolvedTemplate: undefined,
        };
        // Contact details follow the organisation's people privacy policy (Admin → Settings → Privacy).
        const safeTicket = redactTicketPeople(unredactedTicket, privacy);
        const peopleHints = await sameNameHints([
            safeTicket.requester,
            ...safeTicket.assignments.map((assignment) => assignment.user),
            ...safeTicket.watchers.map((watcher) => watcher.user),
            ...safeTicket.timeline.flatMap((event) => event.user ? [event.user] : []),
        ], privacy, [ticket.queueId], ticket.requesterId);
        return NextResponse.json(assertApiResponseSafe({
            ...safeTicket,
            peopleHints,
            slaInfo,
            presenceInfo,
            // Same checks the PATCH handler enforces, so the page never offers an edit the server refuses.
            tagPermissions: {
                visible: ticketBuiltInAllowed(ticket, BuiltInTicketField.TAGS, session.user.role),
                editable: isAgentOrAbove(session.user.role) && ticketBuiltInAllowed(ticket, BuiltInTicketField.TAGS, session.user.role, true),
            },
            ...(isStaffViewer ? { canLeaveUncategorized } : {}),
            historicalForm: snapshot ? {
                templateId: snapshot.templateId,
                templateName: snapshot.templateName,
                version: snapshot.version,
                isSystemDefault: Boolean(ticket.resolvedTemplate?.isSystemDefault),
                // Where an answer is shown is a choice of the form as it is today.
                fields: historicalFields.map((field) => ({ ...field, showInDetails: detailFields.has(field.fieldKey) })),
                values: historicalValues,
            } : null,
        }));
    } catch (error) {
        logger.error('Failed to fetch ticket', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// PATCH /api/tickets/[id]
export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const { id } = await params;
        const parsed = updateTicketSchema.safeParse(await req.json());
        if (!parsed.success) return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 });

        const existingTicket = await prisma.ticket.findUnique({ where: { id } });
        if (!existingTicket) return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        if (!(await canAccessTicket(session.user.id, session.user.role, existingTicket))) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const { expectedVersion, tagIds, ...changes } = parsed.data;
        const builtInChanges = { title: BuiltInTicketField.TITLE, description: BuiltInTicketField.DESCRIPTION, priority: BuiltInTicketField.PRIORITY, severity: BuiltInTicketField.SEVERITY } as const;
        if (Object.entries(builtInChanges).some(([key, builtIn]) => changes[key as keyof typeof changes] !== undefined && !ticketBuiltInAllowed(existingTicket, builtIn, session.user.role, true))
            || tagIds !== undefined && !ticketBuiltInAllowed(existingTicket, BuiltInTicketField.TAGS, session.user.role, true)) {
            return NextResponse.json({ error: 'A requested field is not editable for your role' }, { status: 403 });
        }
        if (expectedVersion !== existingTicket.version) {
            return NextResponse.json({ error: 'Ticket changed since it was loaded. Refresh and review the latest values.', currentVersion: existingTicket.version }, { status: 409 });
        }
        if (changes.status === 'WITHDRAWN') {
            return NextResponse.json({ error: 'Use the ticket withdrawal action to preserve history' }, { status: 400 });
        }
        if (session.user.role === 'USER') {
            const protectedKeys = ['title', 'description', 'queueId', 'categoryId', 'priority', 'severity'] as const;
            if (tagIds !== undefined || protectedKeys.some((key) => changes[key] !== undefined)) {
                return NextResponse.json({ error: 'Requesters may only use their documented limited status transitions; other ticket fields require an agent' }, { status: 403 });
            }
        }

        const targetQueueId = changes.queueId ?? existingTicket.queueId;
        const targetCategoryId = changes.categoryId !== undefined ? changes.categoryId : existingTicket.categoryId;
        const destination = { queueId: targetQueueId, categoryId: targetCategoryId };
        const moves = targetQueueId !== existingTicket.queueId || targetCategoryId !== existingTicket.categoryId;
        if (targetCategoryId && (changes.categoryId !== undefined || changes.queueId !== undefined)) {
            const category = await prisma.category.findUnique({ where: { id: targetCategoryId }, select: { queueId: true, isActive: true, archivedAt: true } });
            if (!category) return NextResponse.json({ error: 'Category not found' }, { status: 404 });
            if (category.queueId !== targetQueueId) return NextResponse.json({ error: 'The selected category does not belong to the ticket department' }, { status: 400 });
            if (changes.categoryId !== undefined && (!category.isActive || category.archivedAt)) {
                return NextResponse.json({ error: 'Archived categories cannot be newly assigned' }, { status: 400 });
            }
        }
        // A new category can change who sees the ticket as much as a new department does.
        if (moves && !(await canHandleTicketsAt(session.user.id, session.user.role, destination))) {
            return NextResponse.json({ error: 'You can only move a ticket to a department or category you handle' }, { status: 403 });
        }
        if (moves && await prisma.ticketAssignee.count({ where: { ticketId: id, user: { NOT: staffAtWhere(destination) } } }) > 0) {
            return NextResponse.json({ error: 'Remove assignees who cannot access the destination department or category before moving this ticket' }, { status: 409 });
        }

        const timelineEvents: Array<{ type: string; content: string; metadata?: Record<string, unknown> }> = [];
        const mutationTime = new Date();
        const updateData: Record<string, unknown> = { ...changes };
        // A description edited as plain text replaces its formatted version, so the two never disagree.
        if (changes.description !== undefined) updateData.descriptionRich = Prisma.DbNull;
        if (changes.status && changes.status !== existingTicket.status) {
            if (!canTransition(existingTicket.status, changes.status, session.user.role, await getStatusMode())) {
                return NextResponse.json({ error: `Cannot transition from ${existingTicket.status} to ${changes.status}` }, { status: 400 });
            }
            Object.assign(updateData, statusTimestampChanges(existingTicket.status, changes.status, mutationTime));
            timelineEvents.push({ type: 'STATUS_CHANGE', content: `Status changed from ${existingTicket.status} to ${changes.status}`, metadata: { from: existingTicket.status, to: changes.status } });
        }
        if (changes.priority && changes.priority !== existingTicket.priority) {
            timelineEvents.push({ type: 'PRIORITY_CHANGE', content: `Priority changed from ${existingTicket.priority} to ${changes.priority}`, metadata: { from: existingTicket.priority, to: changes.priority } });
        }

        const slaPolicyChanged = targetQueueId !== existingTicket.queueId || (changes.priority !== undefined && changes.priority !== existingTicket.priority);
        let slaAudit: Record<string, unknown> | undefined;
        if (slaPolicyChanged) {
            const targetPriority = changes.priority ?? existingTicket.priority;
            const policy = await prisma.slaPolicy.findUnique({ where: { queueId_priority: { queueId: targetQueueId, priority: targetPriority } }, select: { resolutionMinutes: true } });
            updateData.dueAt = policy ? restartedSlaDueAt(policy.resolutionMinutes, mutationTime) : null;
            slaAudit = { rule: 'restart_on_policy_change', changedAt: mutationTime.toISOString(), resolutionMinutes: policy?.resolutionMinutes ?? null, dueAt: updateData.dueAt instanceof Date ? updateData.dueAt.toISOString() : null };
        }

        const uniqueTagIds = tagIds ? [...new Set(tagIds)] : undefined;
        if (uniqueTagIds && uniqueTagIds.length > 0) {
            // Tags already on the ticket stay even if its department or category no longer offers them;
            // only newly added tags must be available where the ticket ends up.
            const currentTagIds = new Set((await prisma.ticketTag.findMany({ where: { ticketId: id }, select: { tagId: true } })).map((row) => row.tagId));
            const addedTagIds = uniqueTagIds.filter((tagId) => !currentTagIds.has(tagId));
            if (addedTagIds.length > 0) {
                const validTagCount = await prisma.tag.count({ where: { id: { in: addedTagIds }, ...tagAvailabilityWhere(targetQueueId, targetCategoryId ?? null) } });
                if (validTagCount !== addedTagIds.length) return NextResponse.json({ error: 'One or more added tags are not available for this ticket\'s department or category' }, { status: 400 });
            }
        }

        let updatedTicket;
        try {
            updatedTicket = await prisma.$transaction(async (tx) => {
                // The checks above may be out of date by now.
                const { id: actorId, role } = session.user;
                if ((await holdAccounts(tx, [actorId])).get(actorId) !== role
                    || !(await canAccessTicket(actorId, role, existingTicket, tx))
                    || moves && !(await canHandleTicketsAt(actorId, role, destination, tx))) throw new Error('ACCESS_REMOVED');
                const changed = await tx.ticket.updateMany({ where: { id, version: expectedVersion }, data: { ...updateData, version: { increment: 1 } } as never });
                if (changed.count !== 1) throw new Error('TICKET_VERSION_CONFLICT');
                if (moves) await assertCategoryInDepartment(tx, destination);
                if (uniqueTagIds) {
                    await tx.ticketTag.deleteMany({ where: { ticketId: id } });
                    if (uniqueTagIds.length > 0) await tx.ticketTag.createMany({ data: uniqueTagIds.map((tagId) => ({ ticketId: id, tagId })) });
                }
                if (timelineEvents.length > 0) {
                    const created = await tx.timelineEvent.createManyAndReturn({
                        data: timelineEvents.map((event) => ({ ticketId: id, userId: session.user.id, type: event.type as never, content: event.content, metadata: event.metadata as never })),
                        select: { id: true },
                    });
                    const recipientIds = await ticketNotificationRecipients(id, session.user.id, tx);
                    await enqueueTicketEmails(tx, id, { event: 'TICKET_UPDATED', recipientIds, timelineIds: created.map(({ id }) => id) });
                }
                return tx.ticket.findUniqueOrThrow({ where: { id }, include: { queue: true, requester: { select: PUBLIC_REQUESTER_SELECT }, assignments: { include: { user: { select: STAFF_USER_SELECT } } } } });
            });
        } catch (error) {
            if (error instanceof Error && error.message === 'TICKET_VERSION_CONFLICT') {
                const current = await prisma.ticket.findUnique({ where: { id }, select: { id: true, key: true, version: true, status: true, priority: true, queueId: true, categoryId: true, updatedAt: true } });
                return NextResponse.json({ error: 'Ticket changed since it was loaded. Refresh and review the latest values.', currentTicket: current, currentVersion: current?.version }, { status: 409 });
            }
            if (error instanceof Error && error.message === 'ACCESS_REMOVED') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            if (error instanceof TemplateResolutionError) return NextResponse.json({ error: error.message }, { status: error.status });
            throw error;
        }

        if (changes.status === 'RESOLVED') fireWebhook('ticket.resolved', { ticketId: id, key: updatedTicket.key, title: updatedTicket.title });
        void auditLog({ userId: session.user.id, action: 'ticket.updated', entity: 'ticket', entityId: id, metadata: { changes, tagIds: uniqueTagIds, expectedVersion, resultingVersion: updatedTicket.version, sla: slaAudit } });
        const privacy = await loadPrivacyContext(session.user);
        return NextResponse.json(assertApiResponseSafe(redactTicketPeople(projectTicketFormForRole(updatedTicket, session.user.role), privacy)));
    } catch (error) {
        logger.error('Failed to update ticket', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// DELETE /api/tickets/[id] — history-preserving withdrawal.
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const { id } = await params;
        const expectedVersion = Number(req.nextUrl.searchParams.get('expectedVersion'));
        if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return NextResponse.json({ error: 'A valid expectedVersion is required' }, { status: 400 });
        const ticket = await prisma.ticket.findUnique({ where: { id }, include: { _count: { select: { assignments: true } } } });
        if (!ticket) return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        if (!canDeleteTicket(session.user.id, session.user.role, { requesterId: ticket.requesterId, assignmentCount: ticket._count.assignments })) {
            if (ticket.requesterId === session.user.id && ticket._count.assignments > 0) return NextResponse.json({ error: 'Cannot withdraw a ticket that has been assigned. Contact an agent.' }, { status: 400 });
            return NextResponse.json({ error: 'Only the ticket requester or a Super Admin can withdraw this ticket' }, { status: 403 });
        }
        if (ticket.status === 'WITHDRAWN') return NextResponse.json({ error: 'Ticket is already withdrawn' }, { status: 409 });
        if (ticket.version !== expectedVersion) return NextResponse.json({ error: 'Ticket changed since it was loaded. Refresh before withdrawing it.', currentVersion: ticket.version }, { status: 409 });

        const withdrawnAt = new Date();
        try {
            await prisma.$transaction(async (tx) => {
                const changed = await tx.ticket.updateMany({ where: { id, version: expectedVersion }, data: { status: 'WITHDRAWN', resolvedAt: null, closedAt: withdrawnAt, version: { increment: 1 } } });
                if (changed.count !== 1) throw new Error('TICKET_VERSION_CONFLICT');
                await tx.timelineEvent.create({ data: { ticketId: id, userId: session.user.id, type: 'STATUS_CHANGE', content: `Ticket withdrawn from ${ticket.status}`, metadata: { from: ticket.status, to: 'WITHDRAWN', historyPreserved: true } } });
            });
        } catch (error) {
            if (error instanceof Error && error.message === 'TICKET_VERSION_CONFLICT') {
                const current = await prisma.ticket.findUnique({ where: { id }, select: { version: true } });
                return NextResponse.json({ error: 'Ticket changed since it was loaded. Refresh before withdrawing it.', currentVersion: current?.version }, { status: 409 });
            }
            throw error;
        }
        void auditLog({ userId: session.user.id, action: 'ticket.withdrawn', entity: 'ticket', entityId: id, metadata: { key: ticket.key, previousStatus: ticket.status, historyPreserved: true } });
        return NextResponse.json({ success: true, withdrawn: true });
    } catch (error) {
        logger.error('Failed to withdraw ticket', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
