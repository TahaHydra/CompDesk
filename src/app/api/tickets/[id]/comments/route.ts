import { NextRequest, NextResponse } from 'next/server';
import type { Prisma, Role } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { createCommentSchema } from '@/lib/validations';
import { sanitizeHtml, isAgentOrAbove } from '@/lib/utils';
import { enqueueTicketEmails } from '@/lib/email-queue';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { canDeleteTimelineEntry, canEditTimelineEntry, canModerateTicketConversation } from '@/lib/ticket-moderation';
import { ticketNotificationRecipients } from '@/lib/tickets/notification-recipients';
import { RICH_TEXT_FORMAT, RichTextError } from '@/lib/rich-text';
import { prepareRichMessage } from '@/lib/rich-text-server';
import { canReply, ticketAccess, ticketRole } from '@/lib/teams';
import { getFeatureFlag } from '@/lib/feature-flags';
import { requestSourceIp } from '@/lib/request-ip';
import { TicketFormValidationError } from '@/lib/ticket-form/validation';
import { commitAttachments, prepareUploadedFiles, restoreMovedFiles, type PreparedAttachment } from '@/lib/tickets/commit-attachments';

/** Stored content and metadata of a message: plain text only, or a validated formatted document beside its plain text. */
async function messageBody(ticket: { id: string; formSchemaSnapshot?: unknown; submittedFormValues?: unknown }, isInternal: boolean, authorRole: Role, content: unknown, rich: unknown, db: Pick<Prisma.TransactionClient, 'attachment'> = prisma) {
    if (rich === undefined) {
        if (typeof content !== 'string' || !content.trim()) throw new RichTextError('Comment cannot be empty');
        return { content: sanitizeHtml(content.trim()), rich: null };
    }
    const prepared = await prepareRichMessage(rich, { ticket, isInternal, authorRole, db });
    return { content: prepared.content, rich: { format: RICH_TEXT_FORMAT, rich: prepared.rich } };
}

// POST /api/tickets/[id]/comments
export async function POST(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const body = await req.json();
        const parsed = createCommentSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 });
        }

        const { content, rich, isInternal, temporaryAttachmentIds = [] } = parsed.data;

        // Only agents/admins can create internal notes
        if (isInternal && !isAgentOrAbove(session.user.role)) {
            return NextResponse.json({ error: 'Only agents can create internal notes' }, { status: 403 });
        }

        const ticket = await prisma.ticket.findUnique({
            where: { id },
            include: {
                requester: { select: { id: true, email: true } },
                assignments: { include: { user: { select: { id: true, email: true } } } },
            },
        });
        if (!ticket) {
            return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        }

        const access = await ticketAccess(session.user, ticket);
        const role = ticketRole(session.user.role, access);
        if (!canReply(access) || isInternal && role === 'USER') {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        if (temporaryAttachmentIds.length && !(await getFeatureFlag('feature_attachments_enabled'))) {
            return NextResponse.json({ error: 'Attachments are disabled' }, { status: 403 });
        }
        const files = temporaryAttachmentIds.length
            ? await prepareUploadedFiles(id, temporaryAttachmentIds.map((id) => ({ id })), session.user.id)
            : [];
        const movedFiles: PreparedAttachment[] = [];
        // Inline images in a new upload can only be checked inside the transaction that creates them.
        const prepared = files.length ? null : await messageBody(ticket, isInternal, role, content, rich);
        const isFirstPublicStaffResponse = !ticket.firstPublicResponseAt && isAgentOrAbove(role) && !isInternal;
        const event = await prisma.$transaction(async (tx) => {
            const currentTicket = files.length ? await tx.ticket.findUnique({ where: { id } }) : ticket;
            if (!currentTicket) return null;
            const currentAccess = files.length || access === 'reply' ? await ticketAccess(session.user, currentTicket, tx) : access;
            if (currentAccess !== access) return null;
            if (currentAccess === 'reply') {
                // A colleague who answers follows the ticket.
                await tx.ticketWatcher.createMany({ data: [{ ticketId: id, userId: session.user.id }], skipDuplicates: true });
            }
            await commitAttachments(tx, { ticketId: id, uploaderId: session.user.id, isInternal }, files, movedFiles);
            const message = prepared ?? await messageBody(currentTicket, isInternal, role, content, rich, tx);
            const created = await tx.timelineEvent.create({
                data: {
                    ticketId: id,
                    userId: session.user.id,
                    type: isInternal ? 'INTERNAL_NOTE' : 'COMMENT',
                    content: message.content,
                    ...(message.rich ? { metadata: message.rich as unknown as Prisma.InputJsonValue } : {}),
                },
                include: {
                    user: { select: { id: true, name: true, image: true } },
                },
            });
            if (isFirstPublicStaffResponse) {
                await tx.ticket.updateMany({
                    where: { id, firstPublicResponseAt: null },
                    data: { firstPublicResponseAt: new Date(), version: { increment: 1 } },
                });
            }
            // Internal notes reach only the assigned staff and the staff who follow the ticket, never its requester.
            const recipientIds = await ticketNotificationRecipients(id, session.user.id, tx, isInternal ? 'internal' : 'public');
            await enqueueTicketEmails(tx, id, { event: isInternal ? 'INTERNAL_NOTE' : 'PUBLIC_COMMENT', recipientIds, timelineIds: [created.id] });
            return created;
        }, { maxWait: 5_000, timeout: 15_000 }).catch(async (error) => {
            await restoreMovedFiles(movedFiles);
            throw error;
        });
        if (!event) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

        for (const item of files) {
            void auditLog({
                userId: session.user.id,
                action: 'attachment.uploaded',
                entity: 'attachment',
                entityId: item.id,
                metadata: { ticketId: id, filename: item.file.filename, size: item.file.size, scanStatus: item.scanStatus, isInternal },
                ipAddress: requestSourceIp(req),
                userAgent: req.headers.get('user-agent') || undefined,
            });
        }
        return NextResponse.json(event, { status: 201 });
    } catch (error) {
        if (error instanceof TicketFormValidationError) return NextResponse.json({ error: error.errors.attachments }, { status: 400 });
        if (error instanceof RichTextError) return NextResponse.json({ error: error.message }, { status: 400 });
        logger.error('Failed to create comment', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// PATCH /api/tickets/[id]/comments — edit a timeline entry
export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const body = await req.json();
        const { eventId, content, rich } = body ?? {};

        if (typeof eventId !== 'string' || !eventId || (rich === undefined && (typeof content !== 'string' || content.trim().length === 0))) {
            return NextResponse.json({ error: 'eventId and content are required' }, { status: 400 });
        }
        if (typeof content === 'string' && content.length > 10000) return NextResponse.json({ error: 'Validation failed' }, { status: 400 });

        const event = await prisma.timelineEvent.findUnique({ where: { id: eventId }, include: { user: { select: { role: true } } } });
        if (!event || event.ticketId !== id) {
            return NextResponse.json({ error: 'Timeline entry not found' }, { status: 404 });
        }
        if (event.type !== 'COMMENT' && event.type !== 'INTERNAL_NOTE') {
            return NextResponse.json({ error: 'System timeline events are immutable' }, { status: 409 });
        }
        if (event.deletedAt) {
            return NextResponse.json({ error: 'Deleted timeline entries are immutable' }, { status: 409 });
        }

        const ticket = await prisma.ticket.findUnique({
            where: { id },
            include: {
                requester: { select: { id: true, email: true } },
                assignments: { include: { user: { select: { id: true, email: true } } } },
            },
        });
        if (!ticket) {
            return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        }

        const access = await ticketAccess(session.user, ticket);
        if (!canReply(access)) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const actor = { id: session.user.id, role: ticketRole(session.user.role, access) };
        const entry = { ...event, authorRole: event.user?.role ?? null };
        const canModerate = await canModerateTicketConversation(actor, ticket);
        if (!canEditTimelineEntry(actor, entry, canModerate)) {
            // Allowed at creation time means only the 24-hour edit window has closed.
            if (canEditTimelineEntry(actor, entry, canModerate, new Date(event.createdAt).getTime())) {
                return NextResponse.json({ error: 'Comments can only be edited within 24 hours' }, { status: 400 });
            }
            return NextResponse.json({ error: 'You can only edit your own comments' }, { status: 403 });
        }

        const oldContent = event.content;
        const message = await messageBody(ticket, event.type === 'INTERNAL_NOTE', actor.role, content, rich);
        // An edit without formatting drops the earlier formatted version, so the two never disagree.
        const previous = { ...((event.metadata as Record<string, unknown>) ?? {}) };
        delete previous.format;
        delete previous.rich;

        const updated = await prisma.timelineEvent.update({
            where: { id: eventId },
            data: {
                content: message.content,
                metadata: {
                    ...previous,
                    ...(message.rich ?? {}),
                    edited: true,
                    editedAt: new Date().toISOString(),
                } as unknown as Prisma.InputJsonValue,
            },
            include: {
                user: { select: { id: true, name: true, image: true } },
            },
        });

        auditLog({
            userId: session.user.id,
            action: 'timeline_event.edited',
            entity: 'timelineEvent',
            entityId: eventId,
            metadata: { ticketId: id, type: event.type, oldContent: oldContent?.substring(0, 200) },
        });

        return NextResponse.json(updated);
    } catch (error) {
        if (error instanceof RichTextError) return NextResponse.json({ error: error.message }, { status: 400 });
        logger.error('Failed to edit comment', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// DELETE /api/tickets/[id]/comments — delete a timeline entry
export async function DELETE(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await auth();
        if (!session?.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const { searchParams } = new URL(req.url);
        const eventId = searchParams.get('eventId');

        if (!eventId) {
            return NextResponse.json({ error: 'eventId is required' }, { status: 400 });
        }

        const event = await prisma.timelineEvent.findUnique({ where: { id: eventId }, include: { user: { select: { role: true } } } });
        if (!event || event.ticketId !== id) {
            return NextResponse.json({ error: 'Timeline entry not found' }, { status: 404 });
        }
        if (event.type !== 'COMMENT' && event.type !== 'INTERNAL_NOTE') {
            return NextResponse.json({ error: 'System timeline events are immutable' }, { status: 409 });
        }
        if (event.deletedAt) {
            return NextResponse.json({ error: 'Timeline entry is already deleted' }, { status: 409 });
        }

        const ticket = await prisma.ticket.findUnique({
            where: { id },
            include: {
                requester: { select: { id: true, email: true } },
                assignments: { include: { user: { select: { id: true, email: true } } } },
            },
        });
        if (!ticket) {
            return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        }

        const access = await ticketAccess(session.user, ticket);
        if (!canReply(access)) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const actor = { id: session.user.id, role: ticketRole(session.user.role, access) };
        const canModerate = await canModerateTicketConversation(actor, ticket);
        if (!canDeleteTimelineEntry(actor, { ...event, authorRole: event.user?.role ?? null }, canModerate)) {
            return NextResponse.json({ error: 'You can only delete your own comments' }, { status: 403 });
        }

        const deletedAt = new Date();
        const metadata = { ...((event.metadata as Record<string, unknown>) ?? {}), deleted: true, deletedAt: deletedAt.toISOString() };
        // Guard against a concurrent delete: only the first request tombstones the entry.
        const tombstoned = await prisma.timelineEvent.updateMany({
            where: { id: eventId, deletedAt: null },
            data: { deletedAt, deletedById: session.user.id, deleteReason: 'user_requested', metadata },
        });
        if (tombstoned.count === 0) {
            return NextResponse.json({ error: 'Timeline entry is already deleted' }, { status: 409 });
        }

        void auditLog({
            userId: session.user.id,
            action: 'timeline_event.tombstoned',
            entity: 'timelineEvent',
            entityId: eventId,
            metadata: { ticketId: id, type: event.type, contentLength: event.content?.length ?? 0, historyPreserved: true },
        });

        return NextResponse.json({ success: true, tombstoned: true });
    } catch (error) {
        logger.error('Failed to delete comment', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
