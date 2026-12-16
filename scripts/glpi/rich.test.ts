import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formattedVersion, normalizeRichDocument, richTextToPlainText, type RichBlock } from '../../src/lib/rich-text';
import { buildMigration } from './mapping';
import { glpiRichText } from './rich';
import type { SourceRow, SourceTable } from './source';
import { plain } from './text';

const p = (...parts: Array<string | [string, ...object[]]>): RichBlock => ({ type: 'paragraph', content: parts.map(part => typeof part === 'string'
    ? { type: 'text', text: part } : { type: 'text', text: part[0], marks: part.slice(1) as never }) });
const bold = { type: 'bold' }, italic = { type: 'italic' }, underline = { type: 'underline' }, strike = { type: 'strike' };

/** Converts, and checks what must hold for every result: it is valid, it belongs to its plain text, and the reader will show it. */
function convert(html: string): RichBlock[] {
    const result = glpiRichText(html);
    assert.ok(result, `not converted: ${html.slice(0, 80)}`);
    assert.deepEqual(normalizeRichDocument(result.document), result.document);
    assert.equal(result.text, richTextToPlainText(result.document));
    assert.deepEqual(formattedVersion(JSON.parse(JSON.stringify(result.document)), result.text), result.document);
    return result.document.content;
}

test('bold, italic, underline and strike, as tags or as the styles GLPI writes', () => {
    assert.deepEqual(convert('<p>One <strong>two <em>three</em></strong> <u>four</u> <del>five</del></p>'),
        [p('One ', ['two ', bold], ['three', bold, italic], ' ', ['four', underline], ' ', ['five', strike])]);
    assert.deepEqual(convert('<p><span style="text-decoration: underline;">a</span><span style="font-weight:700">b</span><b><strong>c</strong></b></p>'),
        [p(['a', underline], ['bc', bold])]);
});

test('paragraphs, line breaks and white space read as in a browser', () => {
    assert.deepEqual(convert('<p>Hello,<br>\n  second&nbsp;line</p>\n<p>&nbsp;</p><div>Third\n   <b>line</b></div>'), [
        { type: 'paragraph', content: [{ type: 'text', text: 'Hello,' }, { type: 'hardBreak' }, { type: 'text', text: 'second line' }] },
        p('Third ', ['line', bold]),
    ]);
    assert.deepEqual(convert('<pre>a\n  <b>b</b></pre>'), [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: '  ' }, { type: 'text', text: 'b', marks: [bold] as never }] }]);
});

test('bullet and numbered lists, nested either way', () => {
    const item = (...content: RichBlock[]) => ({ type: 'listItem' as const, content });
    const nested: RichBlock[] = [{ type: 'bulletList', content: [item(p('One'), { type: 'orderedList', attrs: { start: 3 }, content: [item(p('Deep'))] }), item(p('Two'))] }];
    assert.deepEqual(convert('<ul><li>One<ol start="3"><li>Deep</li></ol></li><li><p>Two</p></li></ul>'), nested);
    assert.deepEqual(convert('<ul><li>One</li><ol start="3"><li>Deep</li></ol><li>Two</li><li> </li></ul>'), nested);
    assert.equal(glpiRichText('<ol><li>First</li><li>Second</li></ol>')?.text, '1. First\n2. Second');
});

test('headings keep two levels', () => {
    assert.deepEqual(convert('<h1>Big</h1><h4>Small</h4>').map(block => block.type === 'heading' && block.attrs.level), [2, 3]);
});

test('links keep only safe addresses, and always their text', () => {
    assert.deepEqual(convert('<p><a href="https://example.com/a?b=1&amp;c=2">site</a> <a href="mailto:help@example.com">mail</a></p>'),
        [p(['site', { type: 'link', attrs: { href: 'https://example.com/a?b=1&c=2' } }], ' ', ['mail', { type: 'link', attrs: { href: 'mailto:help@example.com' } }])]);
    for (const href of ['javascript:alert(1)', ' java\nscript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '//evil.example', '/front/ticket.php?id=1', 'https://user:pass@example.com/', 'mailto:a@b.c?bcc=d@e.f']) {
        assert.deepEqual(convert(`<p><b>x</b> <a href="${href}" onclick="alert(1)">click</a></p>`), [p(['x', bold], ' click')], href);
    }
});

test('quotes, nested quotes and tinted boxes become quotes; white ones do not', () => {
    const quote = (...content: RichBlock[]): RichBlock => ({ type: 'blockquote', content });
    assert.deepEqual(convert('<p>Mine</p><blockquote><p>Theirs</p><blockquote>Older</blockquote></blockquote>'), [p('Mine'), quote(p('Theirs'), quote(p('Older')))]);
    for (const tint of ['style="padding:4px; background-color: #f1f1f1;"', 'style="background: rgb(230, 240, 250)"', 'style="background:LightYellow !important"', 'style="background-color:#eee"']) {
        assert.deepEqual(convert(`<div ${tint}><p>Boxed</p></div><p>After</p>`), [quote(p('Boxed')), p('After')], tint);
    }
    assert.deepEqual(convert('<table bgcolor="#eeeeee"><tr><td>Boxed</td></tr></table>'), [quote(p('Boxed'))]);
    for (const white of ['#fff', '#FFFFFF', 'white', 'transparent', 'rgb(255, 255, 255)', 'rgba(0,0,0,0)', 'url(x.png)', 'none']) {
        assert.equal(glpiRichText(`<div style="background-color: ${white}"><p>Page</p></div>`), null, white);
    }
});

test('a table gives one line per row, and a layout table keeps its paragraphs', () => {
    const rows = '<table><caption>Stock</caption><thead><tr><th>Item</th><th>Count</th></tr></thead><tbody><tr><td><p>Screen</p><p><b>24"</b></p></td><td>3</td></tr><tr><td></td><td>only</td></tr></tbody></table>';
    assert.deepEqual(convert(rows), [p('Stock'), p('Item · Count'), p('Screen ', ['24"', bold], ' · 3'), p('only')]);
    assert.deepEqual(convert('<table><tr><td><p>Dear all,</p><ul><li>One</li></ul></td></tr><tr><td>Regards</td></tr></table>').map(block => block.type), ['paragraph', 'bulletList', 'paragraph']);
});

test('images, scripts and everything unknown go, and their surrounding text stays', () => {
    assert.deepEqual(convert('<p><b>Before</b><img src="/front/document.send.php?docid=4" alt="shot"> after<script>alert(1)</script><custom-tag>!</custom-tag></p>'), [p(['Before', bold], ' after!')]);
});

test('malformed HTML is read like a browser, and never throws', () => {
    assert.deepEqual(convert('<p>One <b>two<p>three</b></p></div></table>'), [p('One ', ['two', bold]), p(['three', bold])]);
    for (const broken of ['<', '<b', '<b>open', '</p></p>', '<ul><li>', '<table><td><b>x', '<div style="background-color:#eee">', '<blockquote></blockquote>', '<a href=>x</a>', '<b>\u0000</b>', '<p style="color:red', '&#x110000;<b>x</b>']) {
        const result = glpiRichText(broken);
        if (result) assert.ok(formattedVersion(result.document, result.text), broken);
    }
    assert.equal(glpiRichText(`${'<div style="background:#eee">'.repeat(40)}deep${'</div>'.repeat(40)}`), null);
    assert.equal(glpiRichText('<div>'.repeat(60_000) + '<b>x</b>'), null);
    assert.equal(glpiRichText(`<b>x</b>${'<p>line</p>'.repeat(6000)}`), null);
});

test('text without formatting, and anything in doubt, stays exactly as it is imported today', () => {
    for (const value of [null, '', 'Plain text', 'a < b & c', '<p>Only</p><p>paragraphs</p>', 'line<br>break']) assert.equal(glpiRichText(value), null);
    // Visible markup would be removed by CompDesk's own cleaning, and words would be lost.
    const shown = '<p><b>Type</b> &lt;script&gt;hello&lt;/script&gt; here</p>';
    assert.equal(glpiRichText(shown), null);
    assert.match(plain(shown), /<script>hello<\/script>/);
});

test('GLPI 10 values stored with entities are converted too', () => {
    assert.deepEqual(convert('&#60;p&#62;Hello &#60;strong&#62;you&#60;/strong&#62;&#60;/p&#62;'), [p('Hello ', ['you', bold])]);
});

test('the importer stores the formatted version beside its plain text, for descriptions and follow-ups', () => {
    const ticket = (id: number, content: string): SourceRow => ({ id, entities_id: 0, name: `T${id}`, content, status: 2, date: new Date('2024-01-01T10:00:00Z'), date_creation: new Date('2024-01-01T10:00:00Z') });
    const data = new Map<SourceTable, SourceRow[]>([
        ['users', [{ id: 2, name: 'anna', realname: 'Anna', is_active: 1 }]], ['entities', [{ id: 0, name: 'Root', entities_id: 0 }]],
        ['tickets', [ticket(1, '<p>Please <b>help</b></p>'), ticket(2, '<p>No formatting</p>')]],
        ['itilfollowups', [
            { id: 5, itemtype: 'Ticket', items_id: 1, users_id: 2, is_private: 0, content: '<ul><li>Done</li></ul>', date: new Date('2024-01-02T10:00:00Z') },
            { id: 6, itemtype: 'Ticket', items_id: 1, users_id: 2, is_private: 0, content: 'Thanks', date: new Date('2024-01-03T10:00:00Z') },
        ]],
    ]);
    const [first, second] = buildMigration(data, 'acme', new Map()).tickets;
    assert.equal(first.data.description, 'Please help');
    assert.ok(formattedVersion(first.data.descriptionRich, first.data.description));
    assert.equal(second.data.description, 'No formatting');
    assert.equal('descriptionRich' in second.data, false);
    const replies = first.timeline.filter(event => event.type === 'COMMENT');
    const metadata = replies.map(event => event.metadata as Record<string, unknown>);
    assert.deepEqual(replies.map(event => event.content), ['• Done', 'Thanks']);
    assert.ok(formattedVersion(metadata[0].rich, replies[0].content));
    assert.equal(metadata[0].source, 'glpi');
    assert.equal('rich' in metadata[1], false);
});
