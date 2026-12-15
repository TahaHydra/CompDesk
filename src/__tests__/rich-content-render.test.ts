import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { translate } from '@/lib/i18n';

jest.mock('@/components/providers/language-provider', () => ({ useLanguage: () => ({ language: 'en', t: (key: string) => translate('en', key) }) }));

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
