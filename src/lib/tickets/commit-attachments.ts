import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { mkdir, readFile, rename, stat } from 'fs/promises';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { privateAttachmentLocation, resolveTemporaryAttachmentPath } from '@/lib/attachment-storage';
import { attachmentLimits, isAttachmentDownloadable } from '@/lib/attachment-security';
import type { UploadedFieldFile } from '@/lib/ticket-form/types';
import { TicketFormValidationError } from '@/lib/ticket-form/validation';
import logger from '@/lib/logger';

export interface PreparedAttachment {
    id: string;
    file: UploadedFieldFile;
    sourcePath: string;
    destinationPath: string;
    reference: string;
    sha256: string;
    scanStatus: 'NOT_CONFIGURED' | 'CLEAN' | 'INFECTED' | 'ERROR';
    scannedAt: Date | null;
}

function safeTempSource(url: string, userId: string): { absolutePath: string; filename: string } | null {
    const match = /^temporary\/[a-zA-Z0-9-]+\/([a-zA-Z0-9-]+\.[a-zA-Z0-9]+)$/.exec(url);
    if (!match) return null;
    const absolutePath = resolveTemporaryAttachmentPath(url, userId);
    return absolutePath ? { absolutePath, filename: match[1] } : null;
}

export async function prepareUploadedFiles(
    ticketId: string,
    files: Array<{ path: string } | { id: string }>,
    userId: string
): Promise<PreparedAttachment[]> {
    const limits = attachmentLimits();
    if (files.length > limits.maxFilesPerTicket) {
        throw new TicketFormValidationError({ attachments: { message: 'A ticket may contain at most {count} attachments', values: { count: limits.maxFilesPerTicket } } });
    }
    const prepared: PreparedAttachment[] = [];
    let totalBytes = 0;
    for (const file of files) {
        const temporary = await prisma.temporaryAttachment.findUnique({ where: file });
        if (!temporary || temporary.userId !== userId || temporary.blobRemovedAt || temporary.expiresAt <= new Date()) {
            throw new TicketFormValidationError({ attachments: 'An uploaded file reference is invalid or expired' });
        }
        const source = safeTempSource(temporary.path, userId);
        if (!source) throw new TicketFormValidationError({ attachments: 'An uploaded file reference is invalid or expired' });
        if (!isAttachmentDownloadable(temporary.scanStatus)) {
            throw new TicketFormValidationError({ attachments: { message: 'Uploaded file {name} did not pass malware scanning', values: { name: temporary.filename } } });
        }
        const [info, buffer] = await Promise.all([
            stat(source.absolutePath).catch(() => null),
            readFile(source.absolutePath).catch(() => null),
        ]);
        if (!info?.isFile() || !buffer || info.size !== temporary.size) {
            throw new TicketFormValidationError({ attachments: { message: 'Uploaded file {name} is missing or invalid', values: { name: temporary.filename } } });
        }
        const checksum = createHash('sha256').update(buffer).digest('hex');
        if (checksum !== temporary.sha256) {
            throw new TicketFormValidationError({ attachments: { message: 'Uploaded file {name} failed its integrity check', values: { name: temporary.filename } } });
        }
        totalBytes += temporary.size;
        if (totalBytes > limits.maxBytesPerTicket) {
            throw new TicketFormValidationError({ attachments: 'The combined attachment size exceeds the ticket limit' });
        }
        const location = privateAttachmentLocation(ticketId, source.filename);
        prepared.push({
            // Keep the server-issued UUID so inline references resolve in this transaction.
            id: temporary.id,
            file: {
                url: temporary.path,
                filename: temporary.filename,
                mimetype: temporary.detectedMimetype,
                size: temporary.size,
            },
            sourcePath: source.absolutePath,
            destinationPath: location.absolutePath,
            reference: location.reference,
            sha256: temporary.sha256,
            scanStatus: temporary.scanStatus,
            scannedAt: temporary.scannedAt,
        });
    }
    return prepared;
}

export async function restoreMovedFiles(files: PreparedAttachment[]): Promise<void> {
    for (const file of [...files].reverse()) {
        try {
            await mkdir(dirname(file.sourcePath), { recursive: true });
            await rename(file.destinationPath, file.sourcePath);
        } catch (error) {
            logger.error('Failed to restore a temporary attachment after rollback', {
                error,
                sourcePath: file.sourcePath,
                destinationPath: file.destinationPath,
            });
        }
    }
}

/** Claim each upload once. Both the ticket and the reply flows roll back moves if their transaction fails. */
export async function commitAttachments(
    tx: Prisma.TransactionClient,
    { ticketId, uploaderId, isInternal }: { ticketId: string; uploaderId: string; isInternal: boolean },
    files: PreparedAttachment[],
    movedFiles: PreparedAttachment[],
) {
    if (!files.length) return;
    const limits = attachmentLimits();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1449756210)`;
    const claimed = await tx.temporaryAttachment.deleteMany({
        where: { id: { in: files.map((item) => item.id) }, userId: uploaderId, expiresAt: { gt: new Date() }, blobRemovedAt: null },
    });
    if (claimed.count !== files.length) {
        throw new TicketFormValidationError({ attachments: 'An uploaded file reference is invalid or expired' });
    }
    const ticketUsage = await tx.attachment.aggregate({
        where: { ticketId, deletedAt: null },
        _count: { _all: true },
        _sum: { size: true },
    });
    const incomingBytes = files.reduce((total, item) => total + item.file.size, 0);
    if (ticketUsage._count._all + files.length > limits.maxFilesPerTicket) {
        throw new TicketFormValidationError({ attachments: 'Attachment file limit reached for this ticket' });
    }
    if ((ticketUsage._sum.size ?? 0) + incomingBytes > limits.maxBytesPerTicket) {
        throw new TicketFormValidationError({ attachments: 'Attachment storage limit reached for this ticket' });
    }
    const globalUsage = await tx.attachment.aggregate({ where: { blobRemovedAt: null }, _sum: { size: true } });
    if ((globalUsage._sum.size ?? 0) + incomingBytes > limits.globalMaxBytes) {
        throw new TicketFormValidationError({ attachments: 'Global attachment storage limit reached' });
    }
    for (const file of files) {
        await mkdir(dirname(file.destinationPath), { recursive: true, mode: 0o700 });
        await rename(file.sourcePath, file.destinationPath);
        movedFiles.push(file);
    }
    await tx.attachment.createMany({
        data: files.map((item) => ({
            id: item.id,
            ticketId,
            uploaderId,
            isInternal,
            filename: item.file.filename,
            mimetype: item.file.mimetype,
            detectedMimetype: item.file.mimetype,
            size: item.file.size,
            path: item.reference,
            sha256: item.sha256,
            scanStatus: item.scanStatus,
            scannedAt: item.scannedAt,
        })),
    });
}
