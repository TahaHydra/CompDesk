import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageProvider } from '@/components/providers/language-provider';
import { PlainText } from '@/components/rich-text/message-text';
import { foldedHeight, MESSAGE_FOLD, singleBlankLines } from '@/lib/reading';

const line = 22.75;

test('a message is folded above 16 lines, and then shows 12', () => {
    expect(foldedHeight({ height: 16 * line, images: 0, lineHeight: line }, MESSAGE_FOLD)).toBeNull();
    expect(foldedHeight({ height: 17 * line, images: 0, lineHeight: line }, MESSAGE_FOLD)).toBe(Math.round(12 * line));
    expect(foldedHeight({ height: 900, images: 0, lineHeight: 0 }, MESSAGE_FOLD)).toBeNull();
});

test('a screenshot does not count as text', () => {
    expect(foldedHeight({ height: 320 + 5 * line, images: 320, lineHeight: line }, MESSAGE_FOLD)).toBeNull();
});

test('several blank lines are shown as one, without touching the words or single blank lines', () => {
    expect(singleBlankLines('one\n\n\n\ntwo\n\nthree\nfour')).toBe('one\n\ntwo\n\nthree\nfour');
    expect(singleBlankLines('\n \n  one\r\n \r\n\t\r\n  two  \n\n')).toBe('  one\n\n  two  ');
    expect(singleBlankLines('')).toBe('');
});

test('plain text keeps its line breaks and loses double gaps on screen only', () => {
    const stored = 'Hello\n\n\n\nFrom: someone@example.com\n<b>not markup</b>';
    const html = renderToStaticMarkup(React.createElement(LanguageProvider, null, React.createElement(PlainText, { text: stored })));
    expect(html).toContain('Hello\n\nFrom: someone@example.com\n&lt;b&gt;not markup&lt;/b&gt;');
    expect(html).toContain('whitespace-pre-wrap');
});
