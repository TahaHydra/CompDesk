import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { isAttachmentRefusal, loadReadableAttachment } from '@/lib/attachment-access';
import { cachedImagePreview, PreviewError, previewKind, tablePreview, textPreview } from '@/lib/attachment-preview';
import logger from '@/lib/logger';

// Every request repeats the download checks: a revoked grant, a removed or quarantined file
// stops the preview at once. Nothing is cached in shared or browser caches.
const PRIVATE_HEADERS = {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
};

// GET /api/upload/[id]/preview?size=thumb|large — a WebP image, or JSON for text and CSV files.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const attachment = await loadReadableAttachment(session.user, (await params).id);
        if (isAttachmentRefusal(attachment)) return NextResponse.json({ error: attachment.error }, { status: attachment.status, headers: PRIVATE_HEADERS });

        const kind = previewKind(attachment.detectedMimetype);
        if (kind === 'image') {
            const size = req.nextUrl.searchParams.get('size') === 'large' ? 'large' : 'thumb';
            const image = await cachedImagePreview(attachment, size);
            return new NextResponse(new Uint8Array(image), {
                headers: { ...PRIVATE_HEADERS, 'Content-Type': 'image/webp', 'Content-Length': String(image.byteLength), 'Content-Disposition': 'inline; filename="preview.webp"' },
            });
        }
        if (kind === 'text') return NextResponse.json(await textPreview(attachment.filePath), { headers: PRIVATE_HEADERS });
        if (kind === 'table') return NextResponse.json(await tablePreview(attachment.filePath), { headers: PRIVATE_HEADERS });
        return NextResponse.json({ error: 'This file type cannot be previewed. Download it instead.' }, { status: 415, headers: PRIVATE_HEADERS });
    } catch (error) {
        if (error instanceof PreviewError) return NextResponse.json({ error: error.message }, { status: error.status, headers: PRIVATE_HEADERS });
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return NextResponse.json({ error: 'Attachment file is missing' }, { status: 404, headers: PRIVATE_HEADERS });
        logger.error('Failed to preview attachment', { error: error instanceof Error ? error.message : 'Unknown preview error' });
        return NextResponse.json({ error: 'The preview could not be created' }, { status: 500, headers: PRIVATE_HEADERS });
    }
}
