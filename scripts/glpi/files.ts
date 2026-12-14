import { constants } from 'node:fs';
import { open, link, lstat, mkdir, realpath, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { attachmentLimits, AttachmentValidationError, inspectAttachment } from '@/lib/attachment-security';
import { attachmentStorageRoot, privateAttachmentLocation, resolveStoredAttachmentPath } from '@/lib/attachment-storage';
import type { GlpiDocument } from './mapping';

const mimeByExtension = new Map([
    ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.gif', 'image/gif'], ['.webp', 'image/webp'],
    ['.bmp', 'image/bmp'], ['.pdf', 'application/pdf'], ['.doc', 'application/msword'], ['.xls', 'application/vnd.ms-excel'],
    ['.ppt', 'application/vnd.ms-powerpoint'], ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['.zip', 'application/zip'], ['.rar', 'application/vnd.rar'], ['.7z', 'application/x-7z-compressed'],
    ['.txt', 'text/plain'], ['.csv', 'text/csv'],
]);

export type AttachmentOutcome = { reason: string } | {
    data: Prisma.AttachmentCreateManyInput;
    write: () => Promise<void>;
};

function isWithin(root: string, file: string) {
    const relative = path.relative(root, file);
    return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function missing(error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function storedGlpiFileState(reference: string, ticketId: string, size: number, sha256: string | null) {
    const file = resolveStoredAttachmentPath(reference, ticketId);
    if (!file || !sha256 || !reference.startsWith('private/')) return 'unavailable';
    try {
        const info = await lstat(file);
        if (!info.isFile() || !isWithin(await realpath(attachmentStorageRoot()), await realpath(file))) return 'unavailable';
        if (info.size !== size) return 'corrupt';
        const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
            const hash = createHash('sha256');
            for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
            return hash.digest('hex') === sha256 ? 'present' : 'corrupt';
        } finally {
            await handle.close();
        }
    } catch (error) {
        return missing(error) ? 'missing' : 'unavailable';
    }
}

async function boundedRead(file: string, maxBytes: number) {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.size === 0 || info.size > maxBytes) return null;
        const buffer = Buffer.alloc(info.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== info.size) return null;
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

export async function inspectGlpiFile(root: string | undefined, document: GlpiDocument, ticketId: string): Promise<AttachmentOutcome> {
    if (document.isUnavailable) return { reason: 'Missing, deleted or blacklisted GLPI document' };
    if (!document.relativePath) return { reason: 'GLPI document has no local file' };
    if (!root) return { reason: 'GLPI files directory was not supplied' };
    const relative = document.relativePath.replaceAll('\\', '/');
    const requested = path.resolve(root, relative);
    if (/^(?:\/|[a-z]:)/i.test(relative) || relative.split('/').includes('..') || !isWithin(root, requested)) {
        return { reason: 'Unsafe GLPI file path' };
    }
    let buffer: Buffer | null;
    try {
        const file = await realpath(requested);
        if (!isWithin(root, file)) return { reason: 'Unsafe GLPI file path' };
        buffer = await boundedRead(file, attachmentLimits().maxFileBytes);
    } catch (error) {
        if (missing(error)) return { reason: 'File is missing from the GLPI files directory' };
        return { reason: 'GLPI file could not be read' };
    }
    if (!buffer) return { reason: 'File is empty, changed while reading or exceeds the CompDesk upload size limit' };
    if (document.sha1 && createHash('sha1').update(buffer).digest('hex') !== document.sha1.toLowerCase()) {
        return { reason: 'File does not match the SHA-1 recorded by GLPI' };
    }
    try {
        const mime = mimeByExtension.get(path.extname(document.filename).toLowerCase()) ?? document.mime;
        const inspection = await inspectAttachment(document.filename.replaceAll('\\', '/'), mime, buffer);
        const location = privateAttachmentLocation(ticketId, `${document.id}${inspection.extension}`);
        return {
            data: {
                id: document.id, ticketId, uploaderId: document.uploaderId, isInternal: document.isInternal,
                filename: inspection.filename, mimetype: inspection.declaredMimetype, detectedMimetype: inspection.detectedMimetype,
                sha256: inspection.sha256, path: location.reference, size: buffer.length, scanStatus: inspection.status,
                scannedAt: inspection.scannedAt, createdAt: document.createdAt,
            },
            write: () => writeFile(location, buffer, inspection.sha256),
        };
    } catch (error) {
        if (error instanceof AttachmentValidationError) return { reason: error.message };
        throw error;
    }
}

async function writeFile(location: ReturnType<typeof privateAttachmentLocation>, buffer: Buffer, sha256: string) {
    const { root, directory, absolutePath } = location;
    await mkdir(root, { recursive: true, mode: 0o700 });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!isWithin(await realpath(root), await realpath(directory)) || (await lstat(directory)).isSymbolicLink()) {
        throw new Error('CompDesk attachment directory resolves outside private storage.');
    }
    const temporary = path.join(directory, `.${randomUUID()}.import.tmp`);
    const handle = await open(temporary, 'wx', 0o600);
    try {
        try {
            await handle.writeFile(buffer);
            await handle.sync();
        } finally {
            await handle.close();
        }
        try {
            await link(temporary, absolutePath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            const existing = (await lstat(absolutePath)).isSymbolicLink() ? null : await boundedRead(absolutePath, buffer.length);
            if (!existing || createHash('sha256').update(existing).digest('hex') !== sha256) {
                throw new Error('A different file already occupies a migration attachment path. Review private storage before retrying.');
            }
        }
    } finally {
        await unlink(temporary);
    }
}

async function canonicalDestination(directory: string): Promise<string> {
    try {
        return await realpath(directory);
    } catch (error) {
        const parent = path.dirname(directory);
        if (!missing(error) || parent === directory) throw error;
        const entry = await lstat(directory).catch((failure: unknown) => {
            if (!missing(failure)) throw failure;
            return undefined;
        });
        if (entry?.isSymbolicLink()) throw new Error('The CompDesk attachment directory has a broken symlink.');
        return path.join(await canonicalDestination(parent), path.basename(directory));
    }
}

export async function verifyFileRoots(source: string | undefined) {
    const configured = attachmentStorageRoot();
    if (!source) return;
    const destination = await canonicalDestination(configured);
    if (!path.relative(source, destination) || isWithin(source, destination) || isWithin(destination, source)) {
        throw new Error('Use separate directories for GLPI files and CompDesk attachment storage.');
    }
}
