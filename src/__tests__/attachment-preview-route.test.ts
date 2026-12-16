import { mkdtempSync } from 'node:fs';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const storage = mkdtempSync(path.join(os.tmpdir(), 'compdesk-preview-route-'));
process.env.ATTACHMENT_STORAGE_DIR = storage;

const mockAuth = jest.fn();
const mockFindAttachment = jest.fn();
const mockCanAccess = jest.fn();
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: { attachment: { findUnique: mockFindAttachment } } }));
jest.mock('@/lib/permissions', () => ({ canAccessTicket: (...args: unknown[]) => mockCanAccess(...args) }));
const mockWarn = jest.fn();
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args) } }));
const mockRateLimit = jest.fn();
jest.mock('@/lib/database-rate-limit', () => ({ consumeDatabaseRateLimit: (...args: unknown[]) => mockRateLimit(...args) }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/upload/[id]/preview/route';

const TICKET = '550e8400-e29b-41d4-a716-446655440000';
const IMAGE = '550e8400-e29b-41d4-a716-446655440001';
const ticket = { id: TICKET, requesterId: 'requester', queueId: 'q', categoryId: null, formSchemaSnapshot: null, submittedFormValues: {} };
const attachment = (overrides: object = {}) => ({
    id: IMAGE, ticketId: TICKET, isInternal: false, filename: 'screen.png', size: 100, detectedMimetype: 'image/png', scanStatus: 'NOT_CONFIGURED',
    deletedAt: null, path: `private/${TICKET}/image.png`, ticket, ...overrides,
});
const preview = (size = 'thumb') => GET(new NextRequest(`http://localhost/api/upload/${IMAGE}/preview?size=${size}`), { params: Promise.resolve({ id: IMAGE }) });

beforeAll(async () => {
    await mkdir(path.join(storage, TICKET), { recursive: true });
    await writeFile(path.join(storage, TICKET, 'image.png'), await sharp({ create: { width: 900, height: 600, channels: 3, background: '#cc3333' } }).png().toBuffer());
    await writeFile(path.join(storage, TICKET, 'notes.txt'), 'Line one\nLine two');
    await writeFile(path.join(storage, TICKET, 'report.pdf'), '%PDF-1.7');
});
afterAll(async () => { await rm(storage, { recursive: true, force: true }); });
beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: 'agent', role: 'AGENT' } });
    mockCanAccess.mockResolvedValue(true);
    mockFindAttachment.mockResolvedValue(attachment());
    mockRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
});

describe('attachment preview endpoint', () => {
    it('serves a private, sandboxed WebP preview and caches it beside the ticket files', async () => {
        const response = await preview();
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/webp');
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
        expect((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width).toBe(320);
        await expect(access(path.join(storage, TICKET, '.previews', `${IMAGE}-thumb.webp`))).resolves.toBeUndefined();
    });

    it('limits new renders per person, not cached ones, and drops a preview made while the file was removed', async () => {
        await rm(path.join(storage, TICKET, '.previews'), { recursive: true, force: true });
        mockRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
        expect((await preview('large')).status).toBe(429);
        mockRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
        expect((await preview('large')).status).toBe(200);
        mockRateLimit.mockClear();
        expect((await preview('large')).status).toBe(200);
        expect(mockRateLimit).not.toHaveBeenCalled();

        await rm(path.join(storage, TICKET, '.previews'), { recursive: true, force: true });
        mockFindAttachment.mockResolvedValueOnce(attachment()).mockResolvedValueOnce(attachment({ deletedAt: new Date() }));
        expect((await preview()).status).toBe(410);
        await expect(access(path.join(storage, TICKET, '.previews', `${IMAGE}-thumb.webp`))).rejects.toThrow();
    });

    it('repeats every download check on each request', async () => {
        mockAuth.mockResolvedValue(null);
        expect((await preview()).status).toBe(401);

        mockAuth.mockResolvedValue({ user: { id: 'agent', role: 'AGENT' } });
        mockCanAccess.mockResolvedValue(false); // a category or organization grant was removed
        expect((await preview()).status).toBe(403);
        mockCanAccess.mockResolvedValue(true);

        mockAuth.mockResolvedValue({ user: { id: 'requester', role: 'USER' } });
        mockFindAttachment.mockResolvedValue(attachment({ isInternal: true }));
        expect((await preview()).status).toBe(403);

        mockAuth.mockResolvedValue({ user: { id: 'agent', role: 'AGENT' } });
        mockFindAttachment.mockResolvedValue(attachment({ deletedAt: new Date() }));
        expect((await preview()).status).toBe(410);
        mockFindAttachment.mockResolvedValue(attachment({ scanStatus: 'INFECTED' }));
        expect((await preview()).status).toBe(423);
        mockFindAttachment.mockResolvedValue(null);
        expect((await preview()).status).toBe(404);
    });

    it.each([
        ['image/png', 'image.png', { deletedAt: new Date() }, true, 410],
        ['image/png', 'image.png', { scanStatus: 'INFECTED' }, true, 423],
        ['image/png', 'image.png', {}, false, 403],
        ['text/plain', 'notes.txt', { deletedAt: new Date() }, true, 410],
        ['text/csv', 'notes.txt', { scanStatus: 'INFECTED' }, true, 423],
        ['text/csv', 'notes.txt', {}, false, 403],
    ])('does not send a %s preview of %s once it changed to %j (access: %s)', async (detectedMimetype, file, change, allowed, status) => {
        const before = attachment({ detectedMimetype, path: `private/${TICKET}/${file}` });
        mockFindAttachment.mockResolvedValueOnce(before).mockResolvedValueOnce({ ...before, ...change });
        mockCanAccess.mockResolvedValueOnce(true).mockResolvedValueOnce(allowed);
        expect((await preview()).status).toBe(status);
    });

    it('still shows a preview that cannot be kept, and says so in the log', async () => {
        const previews = path.join(storage, TICKET, '.previews');
        await rm(previews, { recursive: true, force: true });
        await writeFile(previews, 'a file where the folder should be');
        try {
            expect((await preview()).status).toBe(200);
            expect(mockWarn).toHaveBeenCalledTimes(1);
        } finally { await rm(previews, { force: true }); }
    });

    it('returns text as data and refuses types it does not preview', async () => {
        mockFindAttachment.mockResolvedValue(attachment({ detectedMimetype: 'text/plain', path: `private/${TICKET}/notes.txt` }));
        const text = await preview();
        expect(text.headers.get('content-type')).toContain('application/json');
        expect(await text.json()).toEqual({ kind: 'text', text: 'Line one\nLine two', truncated: false });

        mockFindAttachment.mockResolvedValue(attachment({ detectedMimetype: 'application/pdf', path: `private/${TICKET}/report.pdf` }));
        expect((await preview()).status).toBe(415);
    });
});
