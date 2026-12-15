import type { Prisma, Role } from '@prisma/client';
import { isAttachmentDownloadable } from '@/lib/attachment-security';
import { ticketAttachmentVisibleToRole } from '@/lib/ticket-form/privacy';
import { previewKind } from '@/lib/attachment-preview-kind';
import { cleanRichDocument, normalizeRichDocument, richMessageContent, richTextImageIds, RichTextError, type RichDocument } from '@/lib/rich-text';
import { sanitizeHtml } from '@/lib/utils';

export const MAX_MESSAGE_CHARACTERS = 10000;

const STAFF: Role[] = ['AGENT', 'ADMIN', 'SUPER_ADMIN'];
const UNAVAILABLE_IMAGE = 'An image in the message is not available to everyone who can read it.';

type MessageTicket = { id: string; formSchemaSnapshot?: unknown; submittedFormValues?: unknown };

/**
 * Validates a formatted message before it is saved and returns the plain text to store as its
 * content. Inline images must be image attachments of the same ticket, not removed or quarantined,
 * that every reader can open: requesters and staff for a public message, the author's role and
 * above for an internal note. One message for every refusal, so it reveals nothing about the file.
 */
export async function prepareRichMessage(
    raw: unknown,
    { ticket, isInternal, authorRole, db }: { ticket: MessageTicket | null; isInternal: boolean; authorRole: Role; db: Pick<Prisma.TransactionClient, 'attachment'> },
): Promise<{ content: string; rich: RichDocument }> {
    const ticketId = ticket?.id ?? null;
    const rich = cleanRichDocument(normalizeRichDocument(raw, { allowImages: ticketId !== null }), sanitizeHtml);
    const content = richMessageContent(rich);
    // Markup split across two pieces of text could still be read as markup once joined.
    if (sanitizeHtml(content) !== content) throw new RichTextError('The message contains markup that cannot be kept. Remove it and try again.');
    if (!content) throw new RichTextError('Comment cannot be empty');
    if (content.length > MAX_MESSAGE_CHARACTERS) throw new RichTextError('The message is too long or too complex.');
    const imageIds = richTextImageIds(rich);
    if (imageIds.length && ticket) {
        const attachments = await db.attachment.findMany({
            where: { id: { in: imageIds }, ticketId: ticket.id, deletedAt: null },
            select: { id: true, isInternal: true, detectedMimetype: true, scanStatus: true, path: true, filename: true, size: true },
        });
        const readers: Role[] = isInternal ? STAFF.filter((role) => STAFF.indexOf(role) >= STAFF.indexOf(authorRole)) : ['USER', ...STAFF];
        const available = attachments.length === imageIds.length && attachments.every((attachment) =>
            previewKind(attachment.detectedMimetype) === 'image'
            && isAttachmentDownloadable(attachment.scanStatus)
            && readers.every((role) => ticketAttachmentVisibleToRole(ticket, attachment, role)));
        if (!available) throw new RichTextError(UNAVAILABLE_IMAGE);
    }
    return { content, rich };
}
