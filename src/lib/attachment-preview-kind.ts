// Which attachments can be previewed. Shared by the server and the browser; see attachment-preview.ts.

export type PreviewKind = 'image' | 'text' | 'table';

/** Detected types whose preview is a re-encoded image. BMP, SVG and anything else stay downloads. */
export const PREVIEW_IMAGE_FORMATS = new Map([['image/png', 'png'], ['image/jpeg', 'jpeg'], ['image/webp', 'webp'], ['image/gif', 'gif']]);

export function previewKind(detectedMimetype: string | null | undefined): PreviewKind | null {
    if (!detectedMimetype) return null;
    if (PREVIEW_IMAGE_FORMATS.has(detectedMimetype)) return 'image';
    if (detectedMimetype === 'text/plain') return 'text';
    if (detectedMimetype === 'text/csv') return 'table';
    return null;
}
