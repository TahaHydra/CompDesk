import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { translate } from '@/lib/i18n';

jest.mock('@/components/providers/language-provider', () => ({ useLanguage: () => ({ language: 'en', t: (key: string) => translate('en', key) }) }));

import { foldedHeight, QUOTE_FOLD } from '@/lib/reading';
import { formattedVersion, RichContent } from '@/components/rich-text/rich-content';
import type { RichDocument } from '@/lib/rich-text';

const VISIBLE = '550e8400-e29b-41d4-a716-446655440000';
const HIDDEN = '550e8400-e29b-41d4-a716-446655440001';
const render = (document: RichDocument) => renderToStaticMarkup(React.createElement(RichContent, {
    document, images: new Map([[VISIBLE, { id: VISIBLE, filename: 'screenshot.png' }]]),
}));

describe('formatted message rendering', () => {
    it('never turns submitted text or attributes into markup, even without server validation', () => {
        // Deliberately not normalized: the renderer must stay safe on its own.
        const hostile = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [
                    { type: 'text', text: '<script>alert(1)</script><img src=x onerror=alert(2)>' },
                    { type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: 'javascript:alert(3)' } }] },
                    { type: 'text', text: 'styled', marks: [{ type: 'textStyle', attrs: { color: 'red;background:url(https://tracker.example/p)', fontSize: '1em;position:fixed' } }] },
                    { type: 'text', text: 'marked', marks: [{ type: 'highlight', attrs: { color: 'url(https://tracker.example/q)' } }] },
                ] },
                { type: 'image', attrs: { attachmentId: HIDDEN, alt: 'other ticket' } },
                { type: 'image', attrs: { attachmentId: VISIBLE, alt: '" onerror="alert(4)' } },
            ],
        } as unknown as RichDocument;
        const html = render(hostile);
        expect(html).not.toMatch(/<script|<img src=x|javascript:|url\(|position:fixed|onerror="alert/);
        expect(html).toContain('&lt;script&gt;');
        // Only attachments the viewer can see are loaded, through the authenticated preview.
        expect(html).toContain(`/api/upload/${VISIBLE}/preview?size=large`);
        expect(html).not.toContain(HIDDEN);
        expect(html).toContain('Image unavailable');
    });

    it('renders the presets and safe links', () => {
        const html = render({ type: 'doc', content: [{ type: 'paragraph', content: [
            { type: 'text', text: 'docs', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://learn.microsoft.com/' } }] },
            { type: 'text', text: 'red', marks: [{ type: 'textStyle', attrs: { color: '#dc2626' } }] },
        ] }] });
        expect(html).toContain('<strong><a href="https://learn.microsoft.com/" target="_blank" rel="noopener noreferrer nofollow"');
        expect(html).toContain('style="color:#dc2626"');
    });

    it('falls back to the plain text when the formatting no longer matches it', () => {
        const rich = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original' }] }] };
        expect(formattedVersion(rich, 'Original')).not.toBeNull();
        expect(formattedVersion(rich, '[Deleted comment]')).toBeNull();
        expect(formattedVersion({ type: 'doc', content: [{ type: 'iframe' }] }, 'Original')).toBeNull();
        expect(formattedVersion(undefined, 'Original')).toBeNull();
    });
});

describe('quotes', () => {
    const paragraph = (text: string) => ({ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] });

    it('draws a quote apart from the writer’s own words, and a quote inside it one step more tinted', () => {
        const html = render({ type: 'doc', content: [paragraph('My request'), { type: 'blockquote', content: [paragraph('From: someone'), { type: 'blockquote', content: [paragraph('Older')] }] }] });
        const quotes = html.match(/<blockquote class="[^"]+"/g) ?? [];
        expect(quotes).toHaveLength(2);
        // The tint is translucent, so the inner one adds to the outer one.
        for (const quote of quotes) expect(quote).toContain('bg-foreground/5');
        expect(html).not.toContain('text-muted-foreground"><p');
        expect(html.indexOf('My request')).toBeLessThan(html.indexOf('<blockquote'));
    });

    it('is folded above 6 lines, and short ones never are', () => {
        expect(foldedHeight({ height: 6 * 19.5, images: 0, lineHeight: 19.5 }, QUOTE_FOLD)).toBeNull();
        expect(foldedHeight({ height: 7 * 19.5, images: 0, lineHeight: 19.5 }, QUOTE_FOLD)).toBe(78);
    });

    it('keeps the whole quote in the page, folded or not', () => {
        const html = render({ type: 'doc', content: [{ type: 'blockquote', content: Array.from({ length: 40 }, (_, index) => paragraph(`Line ${index + 1}.`)) }] });
        expect(html).toContain('Line 40.');
    });
});
