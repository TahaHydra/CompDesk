/** When a text is folded, and how much of it stays visible. The gap between the two avoids hiding only a line or two. */
export interface Fold { above: number; shown: number }
export const MESSAGE_FOLD: Fold = { above: 16, shown: 12 };
export const QUOTE_FOLD: Fold = { above: 6, shown: 4 };

/**
 * The height, in pixels, to which a text is cut, or null when it is short enough to show whole. Only
 * the text counts: one screenshot is taller than many lines, and folding it would hide what it shows.
 */
export function foldedHeight({ height, images, lineHeight }: { height: number; images: number; lineHeight: number }, fold: Fold): number | null {
    // One pixel, because browsers round the height of a line.
    return lineHeight > 0 && height - images > fold.above * lineHeight + 1 ? Math.round(fold.shown * lineHeight) : null;
}

/** For display only: several blank lines in a row leave one, and blank lines around the text leave none. */
export function singleBlankLines(text: string): string {
    return text.replace(/\r\n?/g, '\n').replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n').replace(/^(?:[^\S\n]*\n)+|(?:\n[^\S\n]*)+$/g, '');
}
