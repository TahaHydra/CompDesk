import { createRequire } from 'node:module';
import type { AnyNode, Element } from 'domhandler';
import {
    cleanRichDocument, formattedVersion, normalizeRichDocument, richTextToPlainText, safeLinkHref,
    type RichBlock, type RichDocument, type RichInline, type RichListItem, type RichMark,
} from '@/lib/rich-text';
import { sanitizeHtml } from '@/lib/utils';
import { glpiHtml, plain } from './text';

// The parser html-to-text is built on, so both read the same broken HTML in the same way.
const { parseDocument } = createRequire(import.meta.url)('htmlparser2') as typeof import('htmlparser2');

type Marks = readonly RichMark[];

const SKIPPED = new Set(['img', 'script', 'style', 'iframe', 'object', 'template', 'head', 'title']);
const MARK_TAGS: Record<string, 'bold' | 'italic' | 'underline' | 'strike'> = {
    b: 'bold', strong: 'bold', i: 'italic', em: 'italic', u: 'underline', ins: 'underline', s: 'strike', strike: 'strike', del: 'strike',
};
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'address', 'center', 'figure', 'figcaption',
    'form', 'fieldset', 'legend', 'dl', 'dt', 'dd', 'details', 'summary', 'pre', 'hr', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'li']);

const isElement = (node: AnyNode): node is Element => 'name' in node && 'attribs' in node;
const elements = (node: Element) => node.children.filter(isElement);

function styles(element: Element): Map<string, string> {
    return new Map((element.attribs.style ?? '').split(';').flatMap((rule) => {
        const colon = rule.indexOf(':');
        return colon < 0 ? [] : [[rule.slice(0, colon).trim().toLowerCase(), rule.slice(colon + 1).replace(/!important/i, '').trim().toLowerCase()] as const];
    }));
}

/** A background other than the white of the page, which many editors write on every block. */
function isTinted(element: Element): boolean {
    const style = styles(element);
    const background = style.get('background-color') ?? style.get('background') ?? element.attribs.bgcolor?.trim().toLowerCase() ?? '';
    const color = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\([^)]*\)|^[a-z]+$/.exec(background)?.[0];
    if (!color || ['white', 'transparent', 'none', 'inherit', 'initial', 'unset', 'auto'].includes(color)) return false;
    let channels: number[];
    if (color.startsWith('#')) {
        const hex = color.length <= 5 ? [...color.slice(1)].map((digit) => digit + digit).join('') : color.slice(1);
        channels = (hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16));
        if (channels.length === 4 && channels[3] === 0) return false;
    } else if (color.startsWith('rgb')) {
        channels = (color.match(/[\d.]+/g) ?? []).map(Number);
        if (channels.length === 4 && channels[3] === 0) return false;
    } else return true;
    return channels.slice(0, 3).some((channel) => channel < 250);
}

function marksOf(element: Element, marks: Marks): Marks {
    const added: RichMark[] = [];
    const tag = MARK_TAGS[element.name];
    if (tag) added.push({ type: tag });
    if (element.name === 'a') {
        const href = safeLinkHref(element.attribs.href);
        if (href) added.push({ type: 'link', attrs: { href } });
    }
    // GLPI's editor underlines with a style.
    const style = styles(element);
    if (/^(?:bold|bolder|[6-9]00)$/.test(style.get('font-weight') ?? '')) added.push({ type: 'bold' });
    if (style.get('font-style') === 'italic') added.push({ type: 'italic' });
    const decoration = `${style.get('text-decoration') ?? ''} ${style.get('text-decoration-line') ?? ''}`;
    if (decoration.includes('underline') && element.name !== 'a') added.push({ type: 'underline' });
    if (decoration.includes('line-through')) added.push({ type: 'strike' });
    const fresh = added.filter((mark, index) => !marks.some((held) => held.type === mark.type) && added.findIndex((other) => other.type === mark.type) === index);
    return fresh.length ? [...marks, ...fresh] : marks;
}

/** Gathers text into paragraphs and folds white space the way a browser does. */
class Blocks {
    readonly done: RichBlock[] = [];
    private line: RichInline[] = [];

    text(value: string, marks: Marks, keepLines: boolean) {
        if (keepLines) {
            value.replace(/\r\n?/g, '\n').split('\n').forEach((part, index) => { if (index) this.lineBreak(); this.push(part, marks); });
            return;
        }
        const last = this.line.at(-1);
        const folded = value.replace(/[ \t\r\n\f]+/g, ' ');
        this.push(!last || last.type === 'hardBreak' || / $/.test(last.text) ? folded.replace(/^ /, '') : folded, marks);
    }

    lineBreak() { this.line.push({ type: 'hardBreak' }); }

    private push(value: string, marks: Marks) {
        const text = value.replace(/\u00a0/g, ' ');
        if (!text) return;
        const last = this.line.at(-1);
        if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(marks)) last.text += text;
        else this.line.push(marks.length ? { type: 'text', text, marks: [...marks] } : { type: 'text', text });
    }

    /** Ends the current paragraph. Blank space around it is layout, not text. */
    end(): this {
        const blank = (part: RichInline | undefined) => part !== undefined && (part.type === 'hardBreak' || !part.text.trim());
        while (blank(this.line[0])) this.line.shift();
        while (blank(this.line.at(-1))) this.line.pop();
        if (this.line.length) this.done.push({ type: 'paragraph', content: this.line });
        this.line = [];
        return this;
    }

    add(...blocks: RichBlock[]) { this.end().done.push(...blocks); }
}

function read(nodes: readonly AnyNode[], marks: Marks, into = new Blocks(), keepLines = false): Blocks {
    for (const node of nodes) {
        if (node.type === 'text') { into.text((node as unknown as { data: string }).data, marks, keepLines); continue; }
        if (!isElement(node) || SKIPPED.has(node.name)) continue;
        const { name, children } = node;
        const inner = marksOf(node, marks);
        if (name === 'br') into.lineBreak();
        else if (name === 'ul' || name === 'ol') into.add(...list(node, inner));
        else if (/^h[1-6]$/.test(name)) into.add(...heading(children, inner, name <= 'h2' ? 2 : 3));
        else if (name === 'blockquote') into.add(...quote(read(children, inner).end().done));
        else if (name === 'table') into.add(...tinted(node, table(node, inner)));
        else if (name === 'div' && isTinted(node)) into.add(...quote(read(children, inner).end().done));
        else if (BLOCKS.has(name)) read(children, inner, into.end(), keepLines || name === 'pre').end();
        else read(children, inner, into, keepLines);
    }
    return into;
}

const quote = (content: RichBlock[]): RichBlock[] => content.length ? [{ type: 'blockquote', content }] : [];
const tinted = (element: Element, content: RichBlock[]) => isTinted(element) ? quote(content) : content;

function heading(children: readonly AnyNode[], marks: Marks, level: 2 | 3): RichBlock[] {
    return read(children, marks).end().done.map((block) => block.type === 'paragraph' ? { type: 'heading', attrs: { level }, content: block.content } : block);
}

function list(element: Element, marks: Marks): RichBlock[] {
    const items: RichListItem[] = [];
    for (const child of element.children) {
        const content = read(isElement(child) && child.name === 'li' ? child.children : [child], isElement(child) ? marksOf(child, marks) : marks).end().done;
        if (!content.length) continue;
        // Word and Outlook put a nested list beside its item instead of inside it.
        const beside = isElement(child) && child.name !== 'li' && items.length;
        if (beside) items[items.length - 1].content.push(...content);
        // An item starts with a paragraph; the editor cannot open another kind of item.
        else items.push({ type: 'listItem', content: content[0].type === 'paragraph' ? content : [{ type: 'paragraph' }, ...content] });
    }
    if (!items.length) return [];
    const start = Number(element.attribs.start);
    if (element.name === 'ul') return [{ type: 'bulletList', content: items }];
    return [{ type: 'orderedList', ...Number.isInteger(start) && start > 1 ? { attrs: { start } } : {}, content: items }];
}

function rowsOf(element: Element): Element[] {
    return elements(element).flatMap((child) => child.name === 'tr' ? [child] : ['thead', 'tbody', 'tfoot'].includes(child.name) ? rowsOf(child) : []);
}

/** The text of a cell on one line. */
function flat(blocks: readonly RichBlock[]): RichInline[] {
    const space: RichInline = { type: 'text', text: ' ' };
    const parts = blocks.flatMap((block): RichInline[][] => {
        switch (block.type) {
            case 'paragraph': case 'heading': return [(block.content ?? []).map((part) => part.type === 'hardBreak' ? space : part)];
            case 'blockquote': return [flat(block.content)];
            case 'bulletList': case 'orderedList': return block.content.map((item) => flat(item.content));
            default: return [];
        }
    }).filter((part) => part.length);
    return parts.flatMap((part, index) => index ? [space, ...part] : part);
}

/** Neighbouring pieces of text with the same formatting, as one. */
function joined(parts: RichInline[]): RichInline[] {
    return parts.reduce<RichInline[]>((done, part) => {
        const last = done.at(-1);
        if (last?.type === 'text' && part.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(part.marks ?? [])) done[done.length - 1] = { ...last, text: last.text + part.text };
        else done.push(part);
        return done;
    }, []);
}

function table(element: Element, marks: Marks): RichBlock[] {
    const caption = elements(element).filter((child) => child.name === 'caption').flatMap((child) => read(child.children, marks).end().done);
    const rows = rowsOf(element).map((row) => elements(row).filter((cell) => cell.name === 'td' || cell.name === 'th')
        .map((cell) => read(cell.children, marksOf(cell, marks)).end().done).filter((cell) => cell.length));
    // E-mails use a table with one column to lay out a page. Its text is not a row of values.
    if (rows.every((cells) => cells.length <= 1)) return [...caption, ...rows.flat(2)];
    return [...caption, ...rows.filter((cells) => cells.length).map((cells): RichBlock => ({
        type: 'paragraph', content: joined(cells.flatMap((cell, index) => index ? [{ type: 'text' as const, text: ' · ' }, ...flat(cell)] : flat(cell))),
    }))];
}

const isFormatted = (blocks: readonly RichBlock[]): boolean => blocks.some((block) => block.type !== 'paragraph'
    || Boolean(block.content?.some((part) => part.type === 'text' && part.marks?.length)));

/** Whether every letter of `before` is still in `after`. It may hold more, such as a table caption that the plain text leaves out. */
function keepsLetters(before: string, after: string): boolean {
    const held = new Map<string, number>();
    for (const letter of after.normalize('NFC').match(/\p{L}/gu) ?? []) held.set(letter, (held.get(letter) ?? 0) + 1);
    return (before.normalize('NFC').match(/\p{L}/gu) ?? []).every((letter) => {
        const left = (held.get(letter) ?? 0) - 1;
        held.set(letter, left);
        return left >= 0;
    });
}

/**
 * A GLPI text as a formatted message with the plain text that belongs to it, or null when there is
 * nothing to gain or anything in doubt: no formatting, too complex, or not every letter of today's
 * plain text kept. The caller then stores that plain text.
 */
export function glpiRichText(value: unknown): { document: RichDocument; text: string } | null {
    try {
        const html = glpiHtml(value);
        if (!html) return null;
        const blocks = read(parseDocument(html, { decodeEntities: true }).children, []).end().done;
        if (!isFormatted(blocks)) return null;
        const document = cleanRichDocument(normalizeRichDocument({ type: 'doc', content: blocks }, { allowImages: false }), sanitizeHtml);
        const text = richTextToPlainText(document);
        return keepsLetters(plain(value), text) && formattedVersion(document, text) ? { document, text } : null;
    } catch {
        return null;
    }
}
