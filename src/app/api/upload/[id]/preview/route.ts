import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { type AttachmentRefusal, isAttachmentRefusal, loadReadableAttachment } from '@/lib/attachment-access';
import { cachedImagePreview, hasCachedPreview, PreviewError, previewKind, removeCachedPreviews, tablePreview, textPreview } from '@/lib/attachment-preview';
import { consumeDatabaseRateLimit } from '@/lib/database-rate-limit';
import { requestSourceIp } from '@/lib/request-ip';
import logger from '@/lib/logger';

// Every request repeats the download checks: a revoked grant, a removed or quarantined file
// stops the preview at once. Nothing is cached in shared or browser caches.
const PRIVATE_HEADERS = {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
};

const refuse = ({ error, status }: AttachmentRefusal) => NextResponse.json({ error }, { status, headers: PRIVATE_HEADERS });

// GET /api/upload/[id]/preview?size=thumb|large — a WebP image, or JSON for text and CSV files.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const attachment = await loadReadableAttachment(session.user, (await params).id);
        if (isAttachmentRefusal(attachment)) return refuse(attachment);

        // Making a preview takes time: what was allowed before may be removed, quarantined or out of reach now.
        const refusedSince = async () => {
            const current = await loadReadableAttachment(session.user, attachment.id);
            return isAttachmentRefusal(current) ? current : null;
        };

        const kind = previewKind(attachment.detectedMimetype);
        if (kind === 'image') {
            const size = req.nextUrl.searchParams.get('size') === 'large' ? 'large' : 'thumb';
            // Serving a cached preview is cheap; decoding a new one is limited per person.
            if (!await hasCachedPreview(attachment, size)) {
                const limit = await consumeDatabaseRateLimit('attachment-preview', `${session.user.id}:${requestSourceIp(req)}`, 120, 10 * 60 * 1000);
                if (!limit.allowed) {
                    return NextResponse.json({ error: 'Too many previews were requested. Try again later.' }, { status: 429, headers: { ...PRIVATE_HEADERS, 'Retry-After': String(limit.retryAfterSeconds) } });
                }
            }
            const image = await cachedImagePreview(attachment, size);
            const refusal = await refusedSince();
            if (refusal) {
                // Kept only for a file that others may still open.
                if (refusal.status !== 403) await removeCachedPreviews(attachment.ticketId, attachment.id);
                return refuse(refusal);
            }
            return new NextResponse(new Uint8Array(image), {
                headers: { ...PRIVATE_HEADERS, 'Content-Type': 'image/webp', 'Content-Length': String(image.byteLength), 'Content-Disposition': 'inline; filename="preview.webp"' },
            });
        }
        if (kind === 'text' || kind === 'table') {
            const content = await (kind === 'text' ? textPreview : tablePreview)(attachment.filePath);
            const refusal = await refusedSince();
            return refusal ? refuse(refusal) : NextResponse.json(content, { headers: PRIVATE_HEADERS });
        }
        return NextResponse.json({ error: 'This file type cannot be previewed. Download it instead.' }, { status: 415, headers: PRIVATE_HEADERS });
    } catch (error) {
        if (error instanceof PreviewError) return NextResponse.json({ error: error.message }, { status: error.status, headers: PRIVATE_HEADERS });
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return NextResponse.json({ error: 'Attachment file is missing' }, { status: 404, headers: PRIVATE_HEADERS });
        logger.error('Failed to preview attachment', { error: error instanceof Error ? error.message : 'Unknown preview error' });
        return NextResponse.json({ error: 'The preview could not be created' }, { status: 500, headers: PRIVATE_HEADERS });
    }
}
