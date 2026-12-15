// Formatted messages, shared by the editor, the API and the renderer.
//
// A message is a small structured document (the JSON the editor produces), never HTML. The server
// validates it here, keeps only known nodes, marks and preset values, and stores it beside a plain
// text version. Search, emails, exports, notifications and the external API keep using that plain
// text, so nothing that existed before has to understand the format. The browser renders the
// document with React elements, so no submitted markup is ever interpreted.

import { sanitizeHtml } from '@/lib/utils';

export const RICH_TEXT_FORMAT = 'rich-v1';

/** Preset colors. Anything else, such as a color pasted from another program, is dropped. */
export const TEXT_COLORS = {
    red: '#dc2626', orange: '#ea580c', amber: '#b45309', green: '#16a34a',
    teal: '#0d9488', blue: '#2563eb', purple: '#7c3aed', gray: '#6b7280',
} as const;
export const HIGHLIGHT_COLORS = {
    yellow: '#fef08a', green: '#bbf7d0', blue: '#bfdbfe', pink: '#fbcfe8', orange: '#fed7aa',
} as const;
export const FONT_SIZES = { small: '0.875em', large: '1.25em' } as const;

const TEXT_COLOR_VALUES = new Set<string>(Object.values(TEXT_COLORS));
const HIGHLIGHT_VALUES = new Set<string>(Object.values(HIGHLIGHT_COLORS));
const FONT_SIZE_VALUES = new Set<string>(Object.values(FONT_SIZES));

export const RICH_TEXT_LIMITS = { maxNodes: 5000, maxDepth: 12, maxJsonBytes: 256 * 1024, maxHrefLength: 2048, maxAltLength: 200 } as const;

export type RichMark =
    | { type: 'bold' | 'italic' | 'underline' | 'strike' | 'code' }
    | { type: 'link'; attrs: { href: string } }
    | { type: 'textStyle'; attrs: { color?: string; fontSize?: string } }
    | { type: 'highlight'; attrs: { color: string } };

export type RichInline = { type: 'text'; text: string; marks?: RichMark[] } | { type: 'hardBreak' };

export type RichBlock =
    | { type: 'paragraph'; content?: RichInline[] }
    | { type: 'heading'; attrs: { level: 2 | 3 }; content?: RichInline[] }
    | { type: 'bulletList'; content: RichListItem[] }
    | { type: 'orderedList'; attrs?: { start: number }; content: RichListItem[] }
    | { type: 'blockquote'; content: RichBlock[] }
    | { type: 'codeBlock'; content?: Array<{ type: 'text'; text: string }> }
    | { type: 'horizontalRule' }
    | { type: 'image'; attrs: { attachmentId: string; alt: string } };

export type RichListItem = { type: 'listItem'; content: RichBlock[] };
export interface RichDocument { type: 'doc'; content: RichBlock[] }

export class RichTextError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Only web and mail links. Anything that a browser would run or treat specially (javascript:,
 * data:, vbscript:, file:, protocol-relative or relative URLs) is refused.
 */
export function safeLinkHref(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const href = value.trim();
    if (!href || href.length > RICH_TEXT_LIMITS.maxHrefLength || /[\u0000-\u001f\u007f\s]/.test(href)) return null;
    let url: URL;
    try { url = new URL(href); } catch { return null; }
    // A single address only: no ?cc=, ?bcc= or ?body= that would add recipients or text.
    if (url.protocol === 'mailto:') return /^mailto:[^@\s/?&#:]+@[^@\s/?&#:]+$/i.test(href) ? href : null;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.toString();
}

interface Budget { nodes: number }

function walk<T>(budget: Budget, depth: number, read: () => T): T {
    budget.nodes += 1;
    if (budget.nodes > RICH_TEXT_LIMITS.maxNodes) throw new RichTextError('The message is too long or too complex.');
    if (depth > RICH_TEXT_LIMITS.maxDepth) throw new RichTextError('The message is nested too deeply.');
    return read();
}

function normalizeMarks(raw: unknown): RichMark[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const marks: RichMark[] = [];
    const seen = new Set<string>();
    for (const mark of raw) {
        if (!isRecord(mark) || typeof mark.type !== 'string' || seen.has(mark.type)) continue;
        const attrs = isRecord(mark.attrs) ? mark.attrs : {};
        let normalized: RichMark | null = null;
        switch (mark.type) {
            case 'bold': case 'italic': case 'underline': case 'strike': case 'code':
                normalized = { type: mark.type };
                break;
            case 'link': {
                const href = safeLinkHref(attrs.href);
                if (href) normalized = { type: 'link', attrs: { href } };
                break;
            }
            case 'textStyle': {
                const color = typeof attrs.color === 'string' && TEXT_COLOR_VALUES.has(attrs.color.toLowerCase()) ? attrs.color.toLowerCase() : undefined;
                const fontSize = typeof attrs.fontSize === 'string' && FONT_SIZE_VALUES.has(attrs.fontSize) ? attrs.fontSize : undefined;
                if (color || fontSize) normalized = { type: 'textStyle', attrs: { ...(color ? { color } : {}), ...(fontSize ? { fontSize } : {}) } };
                break;
            }
            case 'highlight': {
                const color = typeof attrs.color === 'string' ? attrs.color.toLowerCase() : HIGHLIGHT_COLORS.yellow;
                if (HIGHLIGHT_VALUES.has(color)) normalized = { type: 'highlight', attrs: { color } };
                break;
            }
            // Unknown marks are formatting the server does not offer: the text stays, the mark goes.
        }
        if (normalized) { marks.push(normalized); seen.add(mark.type); }
    }
    return marks.length ? marks : undefined;
}

function normalizeInline(raw: unknown, budget: Budget, depth: number): RichInline[] | undefined {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) throw new RichTextError('The message is not a valid formatted document.');
    const inline: RichInline[] = [];
    for (const node of raw) walk(budget, depth, () => {
        if (!isRecord(node)) throw new RichTextError('The message is not a valid formatted document.');
        if (node.type === 'hardBreak') { inline.push({ type: 'hardBreak' }); return; }
        if (node.type !== 'text' || typeof node.text !== 'string') throw new RichTextError('The message contains content that is not allowed.');
        const text = node.text.replace(/\u0000/g, '');
        if (!text) return;
        const marks = normalizeMarks(node.marks);
        inline.push(marks ? { type: 'text', text, marks } : { type: 'text', text });
    });
    return inline.length ? inline : undefined;
}

function normalizeBlocks(raw: unknown, budget: Budget, depth: number, allowImages: boolean): RichBlock[] {
    if (!Array.isArray(raw)) throw new RichTextError('The message is not a valid formatted document.');
    return raw.map((node) => walk(budget, depth, () => normalizeBlock(node, budget, depth, allowImages)));
}

function normalizeListItems(raw: unknown, budget: Budget, depth: number, allowImages: boolean): RichListItem[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new RichTextError('The message is not a valid formatted document.');
    return raw.map((item) => walk(budget, depth, () => {
        if (!isRecord(item) || item.type !== 'listItem') throw new RichTextError('The message is not a valid formatted document.');
        const content = normalizeBlocks(item.content, budget, depth + 1, allowImages);
        return { type: 'listItem' as const, content: content.length ? content : [{ type: 'paragraph' as const }] };
    }));
}

function normalizeBlock(node: unknown, budget: Budget, depth: number, allowImages: boolean): RichBlock {
    if (!isRecord(node) || typeof node.type !== 'string') throw new RichTextError('The message is not a valid formatted document.');
    const attrs = isRecord(node.attrs) ? node.attrs : {};
    switch (node.type) {
        case 'paragraph': {
            const content = normalizeInline(node.content, budget, depth + 1);
            return content ? { type: 'paragraph', content } : { type: 'paragraph' };
        }
        case 'heading': {
            const level = attrs.level === 3 ? 3 : 2;
            const content = normalizeInline(node.content, budget, depth + 1);
            return content ? { type: 'heading', attrs: { level }, content } : { type: 'heading', attrs: { level } };
        }
        case 'bulletList':
            return { type: 'bulletList', content: normalizeListItems(node.content, budget, depth + 1, allowImages) };
        case 'orderedList': {
            const start = Number.isInteger(attrs.start) && (attrs.start as number) >= 0 && (attrs.start as number) < 100000 ? attrs.start as number : 1;
            const content = normalizeListItems(node.content, budget, depth + 1, allowImages);
            return start === 1 ? { type: 'orderedList', content } : { type: 'orderedList', attrs: { start }, content };
        }
        case 'blockquote': {
            const content = normalizeBlocks(node.content, budget, depth + 1, allowImages);
            return { type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] };
        }
        case 'codeBlock': {
            // Code keeps its text only: no marks, no language attribute.
            const text = (normalizeInline(node.content, budget, depth + 1) ?? [])
                .map((part) => part.type === 'text' ? part.text : '\n').join('');
            return text ? { type: 'codeBlock', content: [{ type: 'text', text }] } : { type: 'codeBlock' };
        }
        case 'horizontalRule':
            return { type: 'horizontalRule' };
        case 'image': {
            if (!allowImages) throw new RichTextError('Images cannot be placed in this text. Add them as attachments.');
            if (typeof attrs.attachmentId !== 'string' || !UUID.test(attrs.attachmentId)) throw new RichTextError('An image in the message is not an attachment of this ticket.');
            const alt = typeof attrs.alt === 'string' ? attrs.alt.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, RICH_TEXT_LIMITS.maxAltLength) : '';
            return { type: 'image', attrs: { attachmentId: attrs.attachmentId.toLowerCase(), alt } };
        }
        default:
            throw new RichTextError('The message contains content that is not allowed.');
    }
}

/**
 * Validates a formatted document and returns a clean copy with only known content. Throws
 * RichTextError for anything structurally wrong or too large. Unsupported formatting, such as a
 * color outside the presets or an unsafe link, is dropped while its text is kept.
 */
export function normalizeRichDocument(raw: unknown, { allowImages = true }: { allowImages?: boolean } = {}): RichDocument {
    if (!isRecord(raw) || raw.type !== 'doc') throw new RichTextError('The message is not a valid formatted document.');
    let size = 0;
    try { size = JSON.stringify(raw).length; } catch { throw new RichTextError('The message is not a valid formatted document.'); }
    if (size > RICH_TEXT_LIMITS.maxJsonBytes) throw new RichTextError('The message is too long or too complex.');
    return { type: 'doc', content: normalizeBlocks(raw.content ?? [], { nodes: 0 }, 1, allowImages) };
}

/** {@link normalizeRichDocument} for display: an invalid document gives null so the plain text is shown instead. */
export function readRichDocument(raw: unknown): RichDocument | null {
    try { return normalizeRichDocument(raw); } catch { return null; }
}

function inlineText(content: RichInline[] | undefined): string {
    return (content ?? []).map((part) => part.type === 'text' ? part.text : '\n').join('');
}

function blockText(block: RichBlock, indent = ''): string[] {
    switch (block.type) {
        case 'paragraph': case 'heading':
            return inlineText(block.content).split('\n').map((line) => indent + line);
        case 'codeBlock':
            return (block.content?.[0]?.text ?? '').split('\n').map((line) => indent + line);
        case 'horizontalRule':
            return [`${indent}---`];
        case 'image':
            return [`${indent}[${block.attrs.alt ? `Image: ${block.attrs.alt}` : 'Image'}]`];
        case 'blockquote':
            return block.content.flatMap((child) => blockText(child)).map((line) => `${indent}> ${line}`);
        case 'bulletList': case 'orderedList': {
            const start = block.type === 'orderedList' ? block.attrs?.start ?? 1 : 0;
            return block.content.flatMap((item, index) => {
                const marker = block.type === 'orderedList' ? `${start + index}. ` : '• ';
                const lines = item.content.flatMap((child) => blockText(child));
                return lines.map((line, lineIndex) => `${indent}${lineIndex === 0 ? marker : ' '.repeat(marker.length)}${line}`);
            });
        }
    }
}

/** The plain-text version stored as the message's content: what search, emails and exports see. */
export function richTextToPlainText(document: RichDocument): string {
    return document.content.flatMap((block) => blockText(block)).join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Attachment ids shown inline, in order of appearance. */
export function richTextImageIds(document: RichDocument): string[] {
    const ids: string[] = [];
    const visit = (blocks: RichBlock[]) => {
        for (const block of blocks) {
            if (block.type === 'image') ids.push(block.attrs.attachmentId);
            else if (block.type === 'blockquote') visit(block.content);
            else if (block.type === 'bulletList' || block.type === 'orderedList') block.content.forEach((item) => visit(item.content));
        }
    };
    visit(document.content);
    return [...new Set(ids)];
}

/** Turns plain text, such as an older message or a saved reply, into paragraphs for the editor. */
export function plainTextToRichDocument(text: string): RichDocument {
    return { type: 'doc', content: text.split(/\r?\n/).map((line) => line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' }) };
}

/**
 * Cleans every piece of text like a typed plain message (markup such as <b> or <!-- removed), so the
 * formatted version never shows text that the stored plain version, used by emails, search and the
 * API, does not contain. Text left empty disappears.
 */
export function cleanRichDocument(document: RichDocument, clean: (text: string) => string): RichDocument {
    const inline = (content: RichInline[] | undefined): RichInline[] | undefined => {
        const cleaned = (content ?? []).flatMap((part): RichInline[] => {
            if (part.type !== 'text') return [part];
            const text = clean(part.text);
            return text ? [{ ...part, text }] : [];
        });
        return cleaned.length ? cleaned : undefined;
    };
    const block = (node: RichBlock): RichBlock => {
        switch (node.type) {
            case 'paragraph': { const content = inline(node.content); return content ? { ...node, content } : { type: 'paragraph' }; }
            case 'heading': { const content = inline(node.content); return content ? { ...node, content } : { type: 'heading', attrs: node.attrs }; }
            case 'codeBlock': { const text = clean(node.content?.[0]?.text ?? ''); return text ? { type: 'codeBlock', content: [{ type: 'text', text }] } : { type: 'codeBlock' }; }
            case 'blockquote': return { ...node, content: node.content.map(block) };
            case 'bulletList': case 'orderedList': return { ...node, content: node.content.map((item) => ({ ...item, content: item.content.map(block) })) };
            default: return node;
        }
    };
    return { type: 'doc', content: document.content.map(block) };
}

/** The content column for a formatted message: its plain text. Use on a document cleaned by {@link cleanRichDocument}. */
export function richMessageContent(document: RichDocument): string {
    return richTextToPlainText(document);
}

/** Returns the stored formatted version when it still matches the stored plain text, otherwise null so the plain text is shown. */
export function formattedVersion(raw: unknown, content: string | null | undefined): RichDocument | null {
    if (!content) return null;
    const document = readRichDocument(raw);
    if (!document) return null;
    // Shown only when it says exactly what the stored text says; otherwise (moderation, an older
    // client's plain edit, text the cleaner would change) the plain text is shown.
    return richTextToPlainText(document) === content.trim() && sanitizeHtml(content) === content ? document : null;
}
