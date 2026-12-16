import { getSchema } from '@tiptap/core';
import { history, redo, undo } from '@tiptap/pm/history';
import { Fragment, Slice, type Node } from '@tiptap/pm/model';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { dismissPasteNotice, isLargePaste, LARGE_PASTE, leaveQuote, NOTICE_EDITS, pasteAsQuote, pasteQuoteKey, pasteQuotePlugin, unquotePaste } from '@/components/rich-text/paste-quote';
import { normalizeRichDocument, richTextToPlainText } from '@/lib/rich-text';

const schema = getSchema([StarterKit.configure({ heading: { levels: [2, 3] } })]);
const p = (text = '') => schema.node('paragraph', null, text ? schema.text(text) : undefined);
const quote = (...content: Node[]) => schema.node('blockquote', null, content);
const doc = (...content: Node[]) => schema.node('doc', null, content);
const email = (lines = 12) => Array.from({ length: lines }, (_, index) => p(`Line ${index + 1} of the e-mail`));
/** Like ProseMirror: the first and the last paragraph of a paste are open, so they could join the text around them. */
const pasteOf = (...content: Node[]) => new Slice(Fragment.from(content), 1, 1);

function open(document: Node, cursor = document.content.size - 1) {
    let state = EditorState.create({ doc: document, plugins: [history(), pasteQuotePlugin()] });
    const view = { get state() { return state; }, dispatch: (tr: Transaction) => { state = state.apply(tr); } };
    const at = (position: number, end = position) => view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, position, end)));
    at(cursor);
    const type = (text: string) => view.dispatch(state.tr.insertText(text));
    const notice = () => pasteQuoteKey.getState(state)?.at != null;
    return { view, at, type, notice, undo: () => undo(state, view.dispatch), redo: () => redo(state, view.dispatch), json: () => state.doc.toJSON(), text: () => richTextToPlainText(normalizeRichDocument(state.doc.toJSON())) };
}

describe('what counts as a large paste', () => {
    it('starts at the number of written lines', () => {
        expect(isLargePaste(Fragment.from(email(LARGE_PASTE.lines - 1)))).toBe(false);
        expect(isLargePaste(Fragment.from(email(LARGE_PASTE.lines)))).toBe(true);
        // Line breaks inside one paragraph are lines too; blank lines are not.
        const breaks = Array.from({ length: LARGE_PASTE.lines }, (_, index) => [schema.text(`Line ${index}`), schema.node('hardBreak')]).flat();
        expect(isLargePaste(Fragment.from(schema.node('paragraph', null, breaks)))).toBe(true);
        expect(isLargePaste(Fragment.from([p('one'), ...Array.from({ length: 20 }, () => p()), p('two')]))).toBe(false);
    });

    it('or at the number of characters', () => {
        expect(isLargePaste(Fragment.from(p('x'.repeat(LARGE_PASTE.characters - 1))))).toBe(false);
        expect(isLargePaste(Fragment.from(p('x'.repeat(LARGE_PASTE.characters))))).toBe(true);
    });
});

describe('pasting', () => {
    it('puts a long e-mail in a quote and lets the person go on writing after it', () => {
        const editor = open(doc(p('Please look at this.'), p()));
        expect(pasteAsQuote(editor.view, pasteOf(...email()), false)).toBe(true);
        expect(editor.json()).toEqual(doc(p('Please look at this.'), quote(...email()), p()).toJSON());
        expect(editor.notice()).toBe(true);
        editor.type('Thank you');
        expect(editor.json()).toEqual(doc(p('Please look at this.'), quote(...email()), p('Thank you')).toJSON());
    });

    it('leaves a small paste, and Ctrl+Shift+V, to the editor', () => {
        const editor = open(doc(p()));
        const before = editor.json();
        expect(pasteAsQuote(editor.view, pasteOf(p('One sentence.')), false)).toBe(false);
        expect(pasteAsQuote(editor.view, new Slice(Fragment.from(schema.text('https://example.com/a/link')), 0, 0), false)).toBe(false);
        expect(pasteAsQuote(editor.view, pasteOf(...email(40)), true)).toBe(false);
        expect(editor.json()).toEqual(before);
    });

    it('never puts a quote in a quote', () => {
        const inside = open(doc(quote(p('Already quoted'))), 5);
        expect(pasteAsQuote(inside.view, pasteOf(...email()), false)).toBe(false);
        const deeper = open(doc(quote(schema.node('bulletList', null, schema.node('listItem', null, p('Item'))))), 6);
        expect(pasteAsQuote(deeper.view, pasteOf(...email()), false)).toBe(false);
        const single = open(doc(p()));
        expect(pasteAsQuote(single.view, new Slice(Fragment.from([quote(...email()), p()]), 0, 0), false)).toBe(false);
        // A thread that only contains a quote is still material from elsewhere.
        expect(pasteAsQuote(single.view, new Slice(Fragment.from([p('Anna wrote:'), quote(...email())]), 0, 0), false)).toBe(true);
    });

    it('keeps the words around the cursor out of the quote', () => {
        const editor = open(doc(p('Before after')), 8);
        pasteAsQuote(editor.view, pasteOf(...email()), false);
        expect(editor.json()).toEqual(doc(p('Before '), quote(...email()), p('after')).toJSON());
        const replaced = open(doc(p('Keep REPLACE keep')));
        replaced.at(6, 13);
        pasteAsQuote(replaced.view, pasteOf(...email()), false);
        expect(replaced.json()).toEqual(doc(p('Keep '), quote(...email()), p(' keep')).toJSON());
    });

    it('keeps bold, links and lists inside the quote, and the text unchanged for e-mails and search', () => {
        const bold = schema.node('paragraph', null, schema.text('Important', [schema.mark('bold'), schema.mark('link', { href: 'https://example.com/' })]));
        const list = schema.node('bulletList', null, email(9).map((line) => schema.node('listItem', null, line)));
        const editor = open(doc(p()));
        expect(pasteAsQuote(editor.view, new Slice(Fragment.from([bold, list]), 0, 0), false)).toBe(true);
        expect(editor.view.state.doc.child(0).content.toJSON()).toEqual(Fragment.from([bold, list]).toJSON());
        expect(editor.text().split('\n')).toEqual(['> Important', ...email(9).map((line) => `> • ${line.textContent}`)]);
    });

    it('works in a list item, and does nothing in code', () => {
        const item = open(doc(schema.node('bulletList', null, schema.node('listItem', null, p('Item')))), 7);
        expect(pasteAsQuote(item.view, pasteOf(...email()), false)).toBe(true);
        item.view.state.doc.check();
        const code = open(doc(schema.node('codeBlock', null, schema.text('x = 1'))), 3);
        expect(pasteAsQuote(code.view, pasteOf(...email()), false)).toBe(false);
    });

    it('does not wrap what would become too deep to send', () => {
        let nested = quote(...email());
        for (let level = 0; level < 9; level++) nested = quote(p(`Level ${level}`), nested);
        const editor = open(doc(p()));
        const before = editor.json();
        expect(pasteAsQuote(editor.view, new Slice(Fragment.from([p('Thread'), nested]), 0, 0), false)).toBe(false);
        expect(editor.json()).toEqual(before);
    });
});

describe('going back to normal text', () => {
    const start = () => {
        const editor = open(doc(p('My request')));
        editor.type('.');
        pasteAsQuote(editor.view, pasteOf(...email()), false);
        return editor;
    };
    const asText = doc(p('My request.'), ...email()).toJSON();

    it('undoes the quote first and the paste second', () => {
        const editor = start();
        const quoted = editor.json();
        editor.undo();
        expect(editor.json()).toEqual(asText);
        expect(editor.notice()).toBe(false);
        editor.undo();
        expect(editor.json()).toEqual(doc(p('My request.')).toJSON());
        editor.redo();
        editor.redo();
        expect(editor.json()).toEqual(quoted);
    });

    it('restores exactly what was pasted with the button', () => {
        const editor = start();
        expect(unquotePaste(editor.view)).toBe(true);
        expect(editor.json()).toEqual(asText);
        expect(editor.notice()).toBe(false);
        expect(unquotePaste(editor.view)).toBe(false);
    });

    it('unwraps that paste only, and keeps what was written since', () => {
        const editor = open(doc(quote(p('Older quote')), p()));
        pasteAsQuote(editor.view, pasteOf(...email()), false);
        editor.type('Thanks');
        editor.view.dispatch(editor.view.state.tr.insertText('An ', 2));
        unquotePaste(editor.view);
        expect(editor.json()).toEqual(doc(quote(p('An Older quote')), ...email(), p('Thanks')).toJSON());
    });

    it('takes a whole quote apart with the Quote button, however many paragraphs it has', () => {
        const editor = open(doc(p('Mine'), quote(p('One'), p('Two'), p('Three'))), 16);
        expect(leaveQuote(editor.view)).toBe(true);
        expect(editor.json()).toEqual(doc(p('Mine'), p('One'), p('Two'), p('Three')).toJSON());
        expect(leaveQuote(editor.view)).toBe(false);
        const nested = open(doc(quote(p('Outer'), quote(p('Inner')))), 11);
        leaveQuote(nested.view);
        expect(nested.json()).toEqual(doc(quote(p('Outer'), p('Inner'))).toJSON());
    });
});

test('the notice leaves when dismissed, or after some more writing', () => {
    const editor = open(doc(p()));
    pasteAsQuote(editor.view, pasteOf(...email()), false);
    for (let key = 1; key < NOTICE_EDITS; key++) editor.type('a');
    expect(editor.notice()).toBe(true);
    editor.type('a');
    expect(editor.notice()).toBe(false);

    const other = open(doc(p()));
    pasteAsQuote(other.view, pasteOf(...email()), false);
    dismissPasteNotice(other.view);
    expect(other.notice()).toBe(false);
    expect(other.view.state.doc.child(0).type.name).toBe('blockquote');
    // Dismissing is not a step to undo.
    other.undo();
    expect(other.json()).toEqual(doc(...email()).toJSON());
});
