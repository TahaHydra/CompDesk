'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createBrowserUuid } from '@/lib/browser-uuid';
import { PREVIEW_IMAGE_FORMATS } from '@/lib/attachment-preview-kind';
import { richTextImageIds, type RichDocument } from '@/lib/rich-text';

type DraftFile = { id: string; file: File };
type DraftImage = DraftFile & { url: string };
type Upload = { temporaryId: string; expiresAt: string };

/** A draft owns its files across editor remounts when switching between public and internal. */
export function useReplyAttachments() {
    const [files, setFiles] = useState<DraftFile[]>([]);
    const images = useRef(new Map<string, DraftImage>());
    const uploads = useRef(new WeakMap<File, Upload>());

    const releaseImages = useCallback(() => {
        for (const image of images.current.values()) URL.revokeObjectURL(image.url);
        images.current.clear();
    }, []);
    useEffect(() => releaseImages, [releaseImages]);

    function attach(selected: File[]) {
        const added = selected.map((file) => ({ id: createBrowserUuid(), file }));
        setFiles((current) => [...current, ...added]);
    }

    async function pasteOrDrop(selected: File[]) {
        const inline = [];
        const other = [];
        for (const original of selected) {
            const format = PREVIEW_IMAGE_FORMATS.get(original.type);
            if (!format) {
                other.push(original);
                continue;
            }
            const file = original.name && original.name !== 'image.png' ? original
                : new File([original], `screenshot-${Date.now()}.${format === 'jpeg' ? 'jpg' : format}`, { type: original.type });
            const id = createBrowserUuid();
            images.current.set(id, { id, file, url: URL.createObjectURL(file) });
            inline.push({ id, filename: file.name });
        }
        if (other.length) attach(other);
        return inline;
    }

    async function upload(file: File) {
        // A failed send may be retried in either mode. A temporary file has no ticket or visibility yet.
        const existing = uploads.current.get(file);
        if (existing && Date.parse(existing.expiresAt) > Date.now()) return existing.temporaryId;
        const data = new FormData();
        data.append('file', file);
        const response = await fetch('/api/upload', { method: 'POST', body: data });
        const result: Upload & { error?: string } = await response.json();
        if (!response.ok || !result.temporaryId) throw new Error(result.error || 'Upload failed');
        uploads.current.set(file, result);
        return result.temporaryId;
    }

    async function messageBody(content: string, rich: RichDocument | null, isInternal: boolean) {
        // Deleted inline images remain available for Undo, but only images still in the message are sent.
        const selected = [...files];
        for (const id of rich ? richTextImageIds(rich) : []) {
            const image = images.current.get(id);
            if (image) selected.push(image);
        }
        const ids = new Map<string, string>();
        for (const { id, file } of selected) ids.set(id, await upload(file));
        return JSON.stringify({
            content,
            rich: rich ?? undefined,
            isInternal,
            temporaryAttachmentIds: ids.size ? [...ids.values()] : undefined,
        }, (key, value) => key === 'attachmentId' ? ids.get(value) ?? value : value);
    }

    return {
        files, attach, pasteOrDrop, messageBody,
        previewUrl: (id: string) => images.current.get(id)?.url,
        remove: (id: string) => setFiles((current) => current.filter((entry) => entry.id !== id)),
        clear: () => { setFiles([]); releaseImages(); uploads.current = new WeakMap(); },
    };
}
