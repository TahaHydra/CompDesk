import type { Prisma } from '@prisma/client';
import { previewKind } from '@/lib/attachment-preview-kind';
import { normalizeRichDocument, richMessageContent, richTextImageIds, RichTextError, type RichDocument } from '@/lib/rich-text';
import { sanitizeHtml } from '@/lib/utils';

export const MAX_MESSAGE_CHARACTERS = 10000;

/**
 * Validates a formatted message before it is saved and returns the plain text to store as its
 * content. Inline images must be attachments of the same ticket that are not removed and can be
 * previewed, and a public message cannot show an internal attachment.
 */
export async function prepareRichMessage(
    raw: unknown,
    { ticketId, isInternal, db }: { ticketId: string | null; isInternal: boolean; db: Pick<Prisma.TransactionClient, 'attachment'> },
): Promise<{ content: string; rich: RichDocument }> {
    const rich = normalizeRichDocument(raw, { allowImages: ticketId !== null });
    const content = richMessageContent(rich, sanitizeHtml);
    if (!content) throw new RichTextError('Comment cannot be empty');
    if (content.length > MAX_MESSAGE_CHARACTERS) throw new RichTextError('The message is too long or too complex.');
    const imageIds = richTextImageIds(rich);
    if (imageIds.length && ticketId) {
        const attachments = await db.attachment.findMany({ where: { id: { in: imageIds }, ticketId, deletedAt: null }, select: { id: true, isInternal: true, detectedMimetype: true } });
        if (attachments.length !== imageIds.length || attachments.some((attachment) => previewKind(attachment.detectedMimetype) !== 'image')) {
            throw new RichTextError('An image in the message is not an attachment of this ticket.');
        }
        if (!isInternal && attachments.some((attachment) => attachment.isInternal)) {
            throw new RichTextError('A public reply cannot show an internal attachment.');
        }
    }
    return { content, rich };
}
