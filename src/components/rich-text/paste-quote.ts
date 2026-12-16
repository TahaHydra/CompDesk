import { closeHistory } from '@tiptap/pm/history';
import { Fragment, NodeRange, type Node, type Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { liftTarget } from '@tiptap/pm/transform';
import { readRichDocument } from '@/lib/rich-text';

/** From this size on, pasted text is taken for material from elsewhere and becomes a quote. Either is enough. */
export const LARGE_PASTE = { lines: 8, characters: 600 } as const;
/** The notice leaves once the person has clearly gone on writing. One edit is about one key press. */
export const NOTICE_EDITS = 30;

interface PasteQuote {
    /** Where the quote made for the last paste starts, while the notice about it is shown. */
    at: number | null;
    /** An empty paragraph was added after it, so that writing can go on outside the quote. */
    added: boolean;
    edits: number;
}
interface View { readonly state: EditorState; dispatch: (tr: Transaction) => void }

const NONE: PasteQuote = { at: null, added: false, edits: 0 };
export const pasteQuoteKey = new PluginKey<PasteQuote>('pasteQuote');

/** The pasted content as whole blocks, or null when it only makes sense inside something else. */
function pastedBlocks(slice: Slice, state: EditorState): Fragment | null {
    const { paragraph, blockquote } = state.schema.nodes;
    const blocks: Node[] = [];
    let inline: Node[] = [];
    const flush = () => { if (inline.length) blocks.push(paragraph.create(null, inline)); inline = []; };
    slice.content.forEach((node) => { if (node.isInline) inline.push(node); else { flush(); blocks.push(node); } });
    flush();
    const content = Fragment.from(blocks);
    try { blocks.forEach((node) => node.check()); } catch { return null; }
    return blocks.length && blockquote.validContent(content) ? content : null;
}

const isBlank = (node: Node) => node.isTextblock && !node.textContent.trim();

export function isLargePaste(content: Fragment): boolean {
    let lines = 0;
    let characters = 0;
    content.descendants((node) => {
        if (!node.isTextblock) return true;
        const text = node.textBetween(0, node.content.size, '\n', '\n');
        lines += text.split('\n').filter((line) => line.trim()).length;
        characters += text.length;
        return false;
    });
    return lines >= LARGE_PASTE.lines || characters >= LARGE_PASTE.characters;
}

function isSingleQuote(content: Fragment): boolean {
    const filled: Node[] = [];
    content.forEach((node) => { if (!isBlank(node)) filled.push(node); });
    return filled.length === 1 && filled[0].type.name === 'blockquote';
}

/** The innermost quote that holds the whole selection. */
function enclosingQuote(state: EditorState): number | null {
    const { $from, $to } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type.name === 'blockquote' && $to.pos <= $from.end(depth)) return $from.before(depth);
    }
    return null;
}

/**
 * Puts the pasted blocks in paragraphs of their own. A small paste joins the sentence around it; a
 * large one must not, or the writer's own words would end up in the quote.
 */
function insertBlocks(state: EditorState, content: Fragment): { tr: Transaction; from: number; to: number } | null {
    const tr = state.tr;
    if (!state.selection.empty) tr.deleteSelection();
    const { $from } = tr.selection;
    const { parent } = $from;
    const quote = state.schema.nodes.blockquote;
    if (!parent.isTextblock || parent.type.spec.code) return null;
    const container = $from.node(-1);
    const index = $from.index(-1);
    let from: number;
    if (!parent.content.size && container.canReplaceWith(index, index + 1, quote)) {
        from = $from.before();
        tr.replaceWith(from, $from.after(), content);
    } else {
        if (!$from.parentOffset) from = $from.before();
        else if ($from.parentOffset === parent.content.size) from = $from.after();
        else { tr.split($from.pos); from = $from.pos + 1; }
        const $at = tr.doc.resolve(from);
        if (!$at.parent.canReplaceWith($at.index(), $at.index(), quote)) return null;
        tr.insert(from, content);
    }
    const to = from + content.size;
    tr.setSelection(Selection.near(tr.doc.resolve(to), -1));
    return { tr, from, to };
}

function wrapBlocks(state: EditorState, from: number, to: number): Transaction {
    const { paragraph, blockquote } = state.schema.nodes;
    const $from = state.doc.resolve(from);
    const tr = state.tr.wrap(new NodeRange($from, state.doc.resolve(to), $from.depth), [{ type: blockquote }]);
    const end = to + 2;
    // Writing goes on after the quote, as the person's own text.
    const added = !tr.doc.resolve(end).nodeAfter?.isTextblock;
    if (added) tr.insert(end, paragraph.create());
    return tr.setSelection(TextSelection.create(tr.doc, end + 1)).setMeta(pasteQuoteKey, { at: from, added, edits: 0 } satisfies PasteQuote);
}

/** Inserts a large paste as a quote, in two steps of the history: the paste, then the quote. Returns false to paste as usual. */
export function pasteAsQuote(view: View, slice: Slice, asPlainText: boolean): boolean {
    const { state } = view;
    if (asPlainText || enclosingQuote(state) !== null) return false;
    const content = pastedBlocks(slice, state);
    if (!content || !isLargePaste(content) || isSingleQuote(content)) return false;
    const paste = insertBlocks(state, content);
    if (!paste) return false;
    // A long e-mail thread can be nested as deeply as a message may be; one more level would be refused when sending.
    const pasted = state.apply(paste.tr);
    if (!readRichDocument(wrapBlocks(pasted, paste.from, paste.to).doc.toJSON())) return false;
    view.dispatch(closeHistory(paste.tr).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
    view.dispatch(closeHistory(wrapBlocks(view.state, paste.from, paste.to)).scrollIntoView());
    return true;
}

function unwrap(state: EditorState, at: number): Transaction | null {
    const quote = state.doc.nodeAt(at);
    if (quote?.type.name !== 'blockquote') return null;
    const $start = state.doc.resolve(at + 1);
    const range = new NodeRange($start, state.doc.resolve(at + quote.nodeSize - 1), $start.depth);
    const target = liftTarget(range);
    return target === null ? null : closeHistory(state.tr).lift(range, target);
}

/** Turns the quote made for the last paste back into normal text, and nothing else. */
export function unquotePaste(view: View): boolean {
    const { at, added } = pasteQuoteKey.getState(view.state) ?? NONE;
    if (at === null) return false;
    const size = view.state.doc.nodeAt(at)?.nodeSize ?? 0;
    const tr = unwrap(view.state, at);
    if (!tr) return false;
    const after = at + size - 2;
    const next = tr.doc.nodeAt(after);
    // The paragraph that was only there to leave the quote goes with it, unless something was written in it.
    if (added && next?.type.name === 'paragraph' && !next.content.size && after + next.nodeSize === tr.doc.content.size) {
        tr.delete(after, after + next.nodeSize).setSelection(Selection.near(tr.doc.resolve(after), -1));
    }
    view.dispatch(tr.setMeta(pasteQuoteKey, NONE));
    return true;
}

/** The Quote button: the whole quote around the cursor becomes normal text, however many paragraphs it has. Returns false outside a quote. */
export function leaveQuote(view: View): boolean {
    const at = enclosingQuote(view.state);
    const tr = at === null ? null : unwrap(view.state, at);
    if (!tr) return false;
    view.dispatch(tr);
    return true;
}

export const dismissPasteNotice = (view: View) => view.dispatch(view.state.tr.setMeta(pasteQuoteKey, NONE).setMeta('addToHistory', false));

export function pasteQuotePlugin(): Plugin<PasteQuote> {
    // Ctrl+Shift+V (Cmd+Shift+V) means "this is my own text". The paste event itself does not say which keys were pressed.
    let plainAt = -Infinity;
    return new Plugin<PasteQuote>({
        key: pasteQuoteKey,
        state: {
            init: () => NONE,
            apply(tr, previous) {
                const set = tr.getMeta(pasteQuoteKey) as PasteQuote | undefined;
                if (set) return set;
                if (previous.at === null || !tr.docChanged) return previous;
                const { pos, deletedAfter } = tr.mapping.mapResult(previous.at, 1);
                const edits = previous.edits + 1;
                if (deletedAfter || edits >= NOTICE_EDITS || tr.doc.nodeAt(pos)?.type.name !== 'blockquote') return NONE;
                return { ...previous, at: pos, edits };
            },
        },
        props: {
            handleDOMEvents: {
                keydown: (_view, event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') plainAt = event.shiftKey ? event.timeStamp : -Infinity;
                    return false;
                },
            },
            handlePaste: (view, event, slice) => {
                const asPlainText = event.timeStamp - plainAt < 1000;
                plainAt = -Infinity;
                return pasteAsQuote(view, slice, asPlainText);
            },
        },
    });
}
