import { access, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { privateAttachmentLocation } from '@/lib/attachment-storage';
import { PREVIEW_IMAGE_FORMATS } from '@/lib/attachment-preview-kind';
import logger from '@/lib/logger';

// Previews are derived from the private original, which is never modified. Images are decoded,
// resized and re-encoded as WebP without metadata, so what reaches the browser is a fresh image
// made by CompDesk, not the uploaded bytes. Text and CSV are returned as data that React escapes.
// Office documents, PDF, archives, SVG and HTML are never previewed: they stay downloads.

export { previewKind, type PreviewKind } from '@/lib/attachment-preview-kind';
export type ImagePreviewSize = 'thumb' | 'large';

const IMAGE_TYPES = PREVIEW_IMAGE_FORMATS;
const IMAGE_SIZES: Record<ImagePreviewSize, number> = { thumb: 320, large: 1600 };

export const PREVIEW_LIMITS = {
    /** Decoded pixels; a small file that expands into a huge image is refused before it is decoded. */
    maxInputPixels: 40_000_000,
    maxSourceBytes: 25 * 1024 * 1024,
    processingSeconds: 15,
    concurrentImages: 2,
    /** Requests waiting for an image slot; beyond this the server answers 503 instead of queueing memory. */
    waitingImages: 16,
    /** An image that failed is not decoded again for this long. */
    failureMemoryMs: 10 * 60 * 1000,
    textBytes: 256 * 1024,
    tableRows: 200,
    tableColumns: 30,
    cellCharacters: 500,
} as const;

export class PreviewError extends Error {
    constructor(message: string, public status = 415) { super(message); }
}


// A few images at a time, so a burst of requests cannot exhaust the server's memory. A finished
// request hands its slot straight to the next one, so no newcomer can slip in between.
let running = 0;
const waiting: Array<() => void> = [];
async function withImageSlot<T>(work: () => Promise<T>): Promise<T> {
    if (running >= PREVIEW_LIMITS.concurrentImages) {
        if (waiting.length >= PREVIEW_LIMITS.waitingImages) throw new PreviewError('Previews are busy. Try again in a moment.', 503);
        await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
        running += 1;
    }
    try { return await work(); } finally {
        const next = waiting.shift();
        if (next) next(); else running -= 1;
    }
}

const failures = new Map<string, number>();
function rememberFailure(key: string) {
    if (failures.size > 1000) failures.clear();
    failures.set(key, Date.now() + PREVIEW_LIMITS.failureMemoryMs);
}

/** Renders a WebP preview of an image, at most `size` pixels on its longest side. */
export async function renderImagePreview(source: Buffer, size: ImagePreviewSize, expectedType: string): Promise<Buffer> {
    if (source.byteLength > PREVIEW_LIMITS.maxSourceBytes) throw new PreviewError('This image is too large to preview. Download it instead.', 413);
    {
        const options = { limitInputPixels: PREVIEW_LIMITS.maxInputPixels, failOn: 'error' as const, animated: false, sequentialRead: true };
        let format: string | undefined;
        try { format = (await sharp(source, options).metadata()).format; } catch { throw new PreviewError('This image cannot be previewed. Download it instead.'); }
        // The decoder must agree with the type checked at upload: an SVG or anything else renamed as a PNG is refused.
        if (!format || format !== IMAGE_TYPES.get(expectedType)) throw new PreviewError('This image cannot be previewed. Download it instead.');
        try {
            return await sharp(source, options)
                .timeout({ seconds: PREVIEW_LIMITS.processingSeconds })
                .rotate()
                .resize({ width: IMAGE_SIZES[size], height: IMAGE_SIZES[size], fit: 'inside', withoutEnlargement: true })
                .webp({ quality: size === 'thumb' ? 70 : 82 })
                .toBuffer();
        } catch {
            throw new PreviewError('This image cannot be previewed. Download it instead.');
        }
    }
}

/** Cached previews live beside the ticket's private files, so removing the ticket's files removes them too. */
function previewPath(ticketId: string, attachmentId: string, size: ImagePreviewSize): string {
    const { directory } = privateAttachmentLocation(ticketId, 'preview.webp');
    return path.join(directory, '.previews', `${attachmentId}-${size}.webp`);
}

type PreviewSource = { id: string; ticketId: string; detectedMimetype: string; filePath: string };

/** Whether a preview is already on disk, so serving it costs no decoding. */
export async function hasCachedPreview(attachment: PreviewSource, size: ImagePreviewSize): Promise<boolean> {
    return access(previewPath(attachment.ticketId, attachment.id, size)).then(() => true, () => false);
}

export async function cachedImagePreview(attachment: PreviewSource, size: ImagePreviewSize): Promise<Buffer> {
    const cached = previewPath(attachment.ticketId, attachment.id, size);
    const hit = await readFile(cached).catch(() => null);
    if (hit) return hit;
    const key = `${attachment.id}:${size}`;
    if ((failures.get(key) ?? 0) > Date.now()) throw new PreviewError('This image cannot be previewed. Download it instead.');
    // The slot is taken before the file is read, so waiting requests hold no image in memory.
    return withImageSlot(async () => {
        const rendered = await readFile(cached).catch(() => null);
        if (rendered) return rendered;
        const info = await stat(attachment.filePath).catch(() => null);
        if (!info) throw new PreviewError('Attachment file is missing', 404);
        if (info.size > PREVIEW_LIMITS.maxSourceBytes) { rememberFailure(key); throw new PreviewError('This image is too large to preview. Download it instead.', 413); }
        let preview: Buffer;
        try { preview = await renderImagePreview(await readFile(attachment.filePath), size, attachment.detectedMimetype); }
        catch (error) { rememberFailure(key); throw error; }
        await storePreview(cached, preview);
        return preview;
    });
}

/** A preview that cannot be kept, on a full disk for example, is still shown; it is only made again next time. */
async function storePreview(cached: string, preview: Buffer): Promise<void> {
    // Written under a temporary name first, so a concurrent reader never sees half a file.
    const temporary = `${cached}.${process.pid}.${Date.now()}.tmp`;
    try {
        await mkdir(path.dirname(cached), { recursive: true, mode: 0o700 });
        await writeFile(temporary, preview, { mode: 0o600 });
        await rename(temporary, cached);
    } catch (error) {
        logger.warn('An attachment preview could not be kept', { error: error instanceof Error ? error.message : 'Unknown error' });
        await rm(temporary, { force: true }).catch(() => undefined);
    }
}

/** Removes the cached previews of an attachment that was removed. */
export async function removeCachedPreviews(ticketId: string, attachmentId: string): Promise<void> {
    // Best effort: a preview left behind is never served, because every request checks the attachment first.
    try {
        await Promise.all((['thumb', 'large'] as const).map((size) => rm(previewPath(ticketId, attachmentId, size), { force: true })));
    } catch { /* nothing to undo */ }
}

async function readStart(filePath: string, bytes: number): Promise<{ data: Buffer; truncated: boolean }> {
    const handle = await open(filePath, 'r');
    try {
        const { size } = await handle.stat();
        const length = Math.min(size, bytes);
        const data = Buffer.alloc(length);
        await handle.read(data, 0, length, 0);
        return { data, truncated: size > bytes };
    } finally {
        await handle.close();
    }
}

function decodeText(data: Buffer, truncated: boolean): string {
    let text = new TextDecoder('utf-8', { fatal: false }).decode(data);
    // A cut in the middle of a character shows as one replacement character at the end; drop it.
    if (truncated) text = text.replace(/�$/, '');
    return text.replace(/^﻿/, '').replace(/\u0000/g, '');
}

export async function textPreview(filePath: string): Promise<{ kind: 'text'; text: string; truncated: boolean }> {
    const { data, truncated } = await readStart(filePath, PREVIEW_LIMITS.textBytes);
    return { kind: 'text', text: decodeText(data, truncated), truncated };
}

/** Count separators in the first record, ignoring punctuation and line breaks inside quotes. */
function csvDelimiter(text: string) {
    const counts = new Map([[',', 0], [';', 0], ['\t', 0]]);
    let quoted = false;
    for (const character of text) {
        // A doubled quote toggles twice, leaving the surrounding field quoted.
        if (character === '"') quoted = !quoted;
        if (quoted) continue;
        if (character === '\r' || character === '\n') break;
        const count = counts.get(character);
        if (count !== undefined) counts.set(character, count + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

/** Splits CSV text into rows, with quoted fields. Values are only ever displayed: formulas are never evaluated. */
export function parseCsv(text: string): { rows: string[][]; truncated: boolean } {
    const delimiter = csvDelimiter(text);
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    let truncated = false;
    const pushCell = () => {
        const clipped = cell.length > PREVIEW_LIMITS.cellCharacters;
        if (clipped) truncated = true;
        if (row.length < PREVIEW_LIMITS.tableColumns) row.push(clipped ? `${cell.slice(0, PREVIEW_LIMITS.cellCharacters)}…` : cell);
        else truncated = true;
        cell = '';
    };
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (quoted) {
            if (character === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
            else if (character === '"') quoted = false;
            else cell += character;
            continue;
        }
        if (character === '"' && cell === '') quoted = true;
        else if (character === delimiter) pushCell();
        else if (character === '\n' || character === '\r') {
            if (character === '\r' && text[index + 1] === '\n') index += 1;
            pushCell();
            rows.push(row);
            row = [];
            if (rows.length >= PREVIEW_LIMITS.tableRows) { truncated ||= index < text.length - 1; break; }
        } else cell += character;
    }
    if (rows.length < PREVIEW_LIMITS.tableRows && text && !/[\r\n]$/.test(text)) { pushCell(); rows.push(row); }
    return { rows, truncated };
}

export async function tablePreview(filePath: string): Promise<{ kind: 'table'; rows: string[][]; truncated: boolean }> {
    const { data, truncated } = await readStart(filePath, PREVIEW_LIMITS.textBytes);
    const parsed = parseCsv(decodeText(data, truncated));
    return { kind: 'table', rows: parsed.rows, truncated: truncated || parsed.truncated };
}

/** Removes every cached preview of a ticket, for when all of its files are purged. */
export async function removeTicketPreviews(ticketId: string): Promise<void> {
    try {
        const { directory } = privateAttachmentLocation(ticketId, 'preview.webp');
        await rm(path.join(directory, '.previews'), { recursive: true, force: true });
    } catch { /* best effort, see removeCachedPreviews */ }
}
