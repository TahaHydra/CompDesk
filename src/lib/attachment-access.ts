import type { Attachment, Role } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { canAccessTicket } from '@/lib/permissions';
import { resolveStoredAttachmentPath } from '@/lib/attachment-storage';
import { isAttachmentDownloadable } from '@/lib/attachment-security';
import { ticketAttachmentVisibleToRole } from '@/lib/ticket-form/privacy';

export type ReadableAttachment = Attachment & { filePath: string };
export type AttachmentRefusal = { error: string; status: number };

/**
 * The single check behind downloads and previews: the viewer may open the ticket now (department,
 * category and organization grants, requester rule), may see this attachment (internal files and
 * staff-only form fields), and the file is neither removed nor quarantined.
 */
export async function loadReadableAttachment(user: { id: string; role: Role }, id: string): Promise<ReadableAttachment | AttachmentRefusal> {
    const attachment = await prisma.attachment.findUnique({
        where: { id },
        include: { ticket: { select: { id: true, requesterId: true, queueId: true, categoryId: true, formSchemaSnapshot: true, submittedFormValues: true } } },
    });
    if (!attachment) return { error: 'Attachment not found', status: 404 };
    if (!ticketAttachmentVisibleToRole(attachment.ticket, attachment, user.role)) return { error: 'Forbidden', status: 403 };
    if (!(await canAccessTicket(user.id, user.role, attachment.ticket))) return { error: 'Forbidden', status: 403 };
    if (attachment.deletedAt) return { error: 'Attachment was removed', status: 410 };
    if (!isAttachmentDownloadable(attachment.scanStatus)) return { error: 'Attachment is quarantined and unavailable', status: 423 };
    const filePath = resolveStoredAttachmentPath(attachment.path, attachment.ticketId);
    if (!filePath) return { error: 'Attachment path is invalid', status: 404 };
    const { ticket: _ticket, ...rest } = attachment;
    void _ticket;
    return { ...rest, filePath };
}

export const isAttachmentRefusal = (value: ReadableAttachment | AttachmentRefusal): value is AttachmentRefusal => 'error' in value && 'status' in value && !('filePath' in value);
