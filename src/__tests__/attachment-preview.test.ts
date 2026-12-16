import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { parseCsv, PREVIEW_LIMITS, PreviewError, previewKind, renderImagePreview, tablePreview, textPreview } from '@/lib/attachment-preview';

/** A PNG whose header claims the given size, without the pixels: what a decompression bomb looks like. */
function pngHeader(width: number, height: number): Buffer {
    const chunk = (type: string, data: Buffer) => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
    header[8] = 8; header[9] = 2; // 8-bit RGB
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.alloc(64))), chunk('IEND', Buffer.alloc(0))]);
}

describe('attachment previews', () => {
    let directory: string;
    beforeAll(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'compdesk-preview-')); });
    afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

    it('previews only images, text and CSV', () => {
        expect(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'text/plain', 'text/csv'].map(previewKind)).toEqual(['image', 'image', 'image', 'image', 'text', 'table']);
        for (const type of ['image/svg+xml', 'image/bmp', 'text/html', 'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip']) {
            expect(previewKind(type)).toBeNull();
        }
    });

    it('re-encodes images as small WebP files without their metadata', async () => {
        const photo = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#3366cc' } })
            .jpeg().withExif({ IFD0: { Artist: 'Private name', Copyright: 'secret' } }).toBuffer();
        const thumb = await renderImagePreview(photo, 'thumb', 'image/jpeg');
        const info = await sharp(thumb).metadata();
        expect(info.format).toBe('webp');
        expect(Math.max(info.width ?? 0, info.height ?? 0)).toBe(320);
        expect(info.exif).toBeUndefined();
        expect(thumb.includes(Buffer.from('Private name'))).toBe(false);
        const large = await sharp(await renderImagePreview(photo, 'large', 'image/jpeg')).metadata();
        expect(large.width).toBe(1600);
    });

    it('refuses images whose real format differs from the checked type', async () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
        await expect(renderImagePreview(svg, 'thumb', 'image/png')).rejects.toBeInstanceOf(PreviewError);
        const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).png().toBuffer();
        await expect(renderImagePreview(png, 'thumb', 'image/jpeg')).rejects.toBeInstanceOf(PreviewError);
    });

    it('refuses an image that would expand to too many pixels, before decoding it', async () => {
        const bomb = pngHeader(50_000, 50_000);
        expect(bomb.byteLength).toBeLessThan(200);
        expect(50_000 * 50_000).toBeGreaterThan(PREVIEW_LIMITS.maxInputPixels);
        await expect(renderImagePreview(bomb, 'thumb', 'image/png')).rejects.toBeInstanceOf(PreviewError);
    });

    it('shows text as text, limited to its beginning', async () => {
        const file = path.join(directory, 'log.txt');
        await writeFile(file, `﻿<script>alert(1)</script>\n${'x'.repeat(PREVIEW_LIMITS.textBytes)}`);
        const preview = await textPreview(file);
        expect(preview.truncated).toBe(true);
        expect(preview.text.startsWith('<script>')).toBe(true);
        expect(Buffer.byteLength(preview.text)).toBeLessThanOrEqual(PREVIEW_LIMITS.textBytes);
    });

    it('detects the separator outside quoted headers and preserves empty fields', () => {
        expect(parseCsv('"Name, office";Note\r\n"Lee, Paris";ok').rows).toEqual([['Name, office', 'Note'], ['Lee, Paris', 'ok']]);
        expect(parseCsv('"a; b; c"\tOffice\n""\tParis').rows).toEqual([['a; b; c', 'Office'], ['', 'Paris']]);
        expect(parseCsv('Name\n""').rows).toEqual([['Name'], ['']]);
    });

    it('reports clipped cells and columns even when the last row ends in a newline', () => {
        expect(parseCsv('x'.repeat(PREVIEW_LIMITS.cellCharacters + 1)).truncated).toBe(true);
        const row = 'x,'.repeat(PREVIEW_LIMITS.tableColumns) + 'x\n';
        expect(parseCsv(row.repeat(PREVIEW_LIMITS.tableRows)).truncated).toBe(true);
        expect(parseCsv('x\n'.repeat(PREVIEW_LIMITS.tableRows)).truncated).toBe(false);
    });

    it('reads CSV with quotes and either separator, and never evaluates formulas', async () => {
        expect(parseCsv('Name;Note\n"Dupont, Jean";"He said ""hi"""\r\nX;=HYPERLINK("https://evil.example")').rows).toEqual([
            ['Name', 'Note'], ['Dupont, Jean', 'He said "hi"'], ['X', '=HYPERLINK("https://evil.example")'],
        ]);
        const many = Array.from({ length: 500 }, (_, index) => `${index},${'c,'.repeat(60)}end`).join('\n');
        const file = path.join(directory, 'big.csv');
        await writeFile(file, many);
        const table = await tablePreview(file);
        expect(table.rows).toHaveLength(PREVIEW_LIMITS.tableRows);
        expect(Math.max(...table.rows.map((row) => row.length))).toBe(PREVIEW_LIMITS.tableColumns);
        expect(table.truncated).toBe(true);
    });
});
