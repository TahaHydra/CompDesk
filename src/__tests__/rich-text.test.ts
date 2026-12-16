import {
    cleanRichDocument, formattedVersion, FONT_SIZES, HIGHLIGHT_COLORS, normalizeRichDocument, plainTextToRichDocument, readRichDocument, richMessageContent,
    richTextImageIds, richTextToPlainText, RichTextError, safeLinkHref, TEXT_COLORS,
} from '@/lib/rich-text';
import { sanitizeHtml } from '@/lib/utils';

const IMAGE = '550e8400-e29b-41d4-a716-446655440000';
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const paragraph = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (value: string, marks?: unknown[]) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });

describe('formatted messages', () => {
    it('keeps the supported formatting', () => {
        const input = doc(
            { type: 'heading', attrs: { level: 2 }, content: [text('Summary')] },
            paragraph(text('Bold', [{ type: 'bold' }]), text(' red', [{ type: 'textStyle', attrs: { color: TEXT_COLORS.red, fontSize: FONT_SIZES.large } }]), text(' marked', [{ type: 'highlight', attrs: { color: HIGHLIGHT_COLORS.yellow } }])),
            { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph(text('One'))] }, { type: 'listItem', content: [paragraph(text('Two'))] }] },
            { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [paragraph(text('Third'))] }] },
            { type: 'blockquote', content: [paragraph(text('Quoted'))] },
            { type: 'codeBlock', attrs: { language: 'js' }, content: [text('let a = 1;\nlet b = 2;')] },
            { type: 'horizontalRule' },
            { type: 'image', attrs: { attachmentId: IMAGE.toUpperCase(), alt: 'Error dialog' } },
        );
        const normalized = normalizeRichDocument(input);
        expect(normalized.content[1]).toEqual(paragraph(
            text('Bold', [{ type: 'bold' }]),
            text(' red', [{ type: 'textStyle', attrs: { color: TEXT_COLORS.red, fontSize: FONT_SIZES.large } }]),
            text(' marked', [{ type: 'highlight', attrs: { color: HIGHLIGHT_COLORS.yellow } }]),
        ));
        expect(normalized.content[5]).toEqual({ type: 'codeBlock', content: [text('let a = 1;\nlet b = 2;')] });
        expect(richTextImageIds(normalized)).toEqual([IMAGE]);
        expect(richTextToPlainText(normalized)).toBe([
            'Summary', 'Bold red marked', '• One', '• Two', '3. Third', '> Quoted', 'let a = 1;', 'let b = 2;', '---', '[Image: Error dialog]',
        ].join('\n'));
    });

    it('drops formatting it does not offer and keeps the text', () => {
        const normalized = normalizeRichDocument(doc(paragraph(
            text('script link', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
            text(' data', [{ type: 'link', attrs: { href: 'data:text/html,<script>alert(1)</script>' } }]),
            text(' color', [{ type: 'textStyle', attrs: { color: 'red; background:url(https://tracker.example/x)' } }]),
            text(' size', [{ type: 'textStyle', attrs: { fontSize: '400px' } }]),
            text(' glow', [{ type: 'highlight', attrs: { color: 'expression(alert(1))' } }]),
            text(' unknown', [{ type: 'superscript' }, { type: 'bold' }, { type: 'bold' }]),
        )));
        expect(normalized).toEqual(doc(paragraph(text('script link'), text(' data'), text(' color'), text(' size'), text(' glow'), text(' unknown', [{ type: 'bold' }]))));
    });

    it('refuses content that is not part of the format', () => {
        for (const node of [{ type: 'iframe', attrs: { src: 'https://example.com' } }, { type: 'html', content: '<img src=x onerror=alert(1)>' }, 'text', null]) {
            expect(() => normalizeRichDocument(doc(node))).toThrow(RichTextError);
        }
        expect(() => normalizeRichDocument({ type: 'paragraph' })).toThrow(RichTextError);
        expect(() => normalizeRichDocument(doc({ type: 'image', attrs: { attachmentId: '../../etc/passwd' } }))).toThrow(RichTextError);
        expect(() => normalizeRichDocument(doc({ type: 'image', attrs: { attachmentId: IMAGE } }), { allowImages: false })).toThrow('Images cannot be placed in this text');
        expect(readRichDocument(doc({ type: 'iframe' }))).toBeNull();
    });

    it('bounds size and nesting', () => {
        let nested: unknown = paragraph(text('deep'));
        for (let level = 0; level < 20; level += 1) nested = { type: 'blockquote', content: [nested] };
        expect(() => normalizeRichDocument(doc(nested))).toThrow('nested too deeply');
        expect(() => normalizeRichDocument(doc(...Array.from({ length: 6000 }, () => ({ type: 'horizontalRule' }))))).toThrow('too long or too complex');
        expect(() => normalizeRichDocument(doc(paragraph(text('x'.repeat(300 * 1024)))))).toThrow('too long or too complex');
    });

    it('accepts only web and mail links', () => {
        expect(safeLinkHref('https://learn.microsoft.com/entra')).toBe('https://learn.microsoft.com/entra');
        expect(safeLinkHref('mailto:support@example.com')).toBe('mailto:support@example.com');
        for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'vbscript:x', 'file:///etc/passwd', '//evil.example', '/relative', 'https://user:pass@example.com', 'mailto:a@b.c?body=x', `https://${'a'.repeat(3000)}.example`]) {
            expect(safeLinkHref(href)).toBeNull();
        }
    });

    it('shows exactly the text that is stored, even when markup is typed', () => {
        // Markup is removed from every piece of text, exactly like a plain reply.
        const document = cleanRichDocument(normalizeRichDocument(doc(paragraph(text('Use <b>bold</b> & a < b')))), sanitizeHtml);
        expect(richMessageContent(document)).toBe('Use bold & a < b');
        // An unclosed comment must not hide the rest from emails and search while the page shows it.
        const hidden = cleanRichDocument(normalizeRichDocument(doc(paragraph(text('Please reset my VPN <!--')), paragraph(text('x'.repeat(50000))))), sanitizeHtml);
        expect(richMessageContent(hidden)).toBe(`Please reset my VPN\n${'x'.repeat(50000)}`);
        expect(formattedVersion(hidden, richMessageContent(hidden))).not.toBeNull();
        // A stored document is shown only when it says exactly what the stored text says.
        const raw = normalizeRichDocument(doc(paragraph(text('Visible <!--')), paragraph(text('hidden'))));
        expect(formattedVersion(raw, sanitizeHtml(richTextToPlainText(raw)))).toBeNull();
        expect(richTextToPlainText(plainTextToRichDocument('First\n\nThird'))).toBe('First\n\nThird');
    });
});
