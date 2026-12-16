'use client';

import type { CSSProperties, ReactNode } from 'react';
import { ImageOff } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Foldable } from '@/components/rich-text/foldable';
import { QUOTE_FOLD } from '@/lib/reading';
import {
    FONT_SIZES, HIGHLIGHT_COLORS, safeLinkHref, TEXT_COLORS,
    type RichBlock, type RichDocument, type RichInline, type RichMark,
} from '@/lib/rich-text';

// Renders a formatted message with React elements only: no HTML string is ever inserted, every
// style comes from a fixed preset, and every link is checked again here, so a document that slipped
// past the server still cannot run anything.

const COLOR_VALUES = new Set<string>(Object.values(TEXT_COLORS));
const HIGHLIGHT_VALUES = new Set<string>(Object.values(HIGHLIGHT_COLORS));
const SIZE_VALUES = new Set<string>(Object.values(FONT_SIZES));

export interface InlineImage { id: string; filename: string }

interface Context { images: Map<string, InlineImage>; onOpenImage?: (id: string) => void; unavailable: string }

export { formattedVersion } from '@/lib/rich-text';

function applyMark(mark: RichMark, child: ReactNode, key: number): ReactNode {
    switch (mark.type) {
        case 'bold': return <strong key={key}>{child}</strong>;
        case 'italic': return <em key={key}>{child}</em>;
        case 'underline': return <u key={key}>{child}</u>;
        case 'strike': return <s key={key}>{child}</s>;
        case 'code': return <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{child}</code>;
        case 'link': {
            const href = safeLinkHref(mark.attrs.href);
            return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline underline-offset-2 break-words">{child}</a> : child;
        }
        case 'textStyle': {
            const style: CSSProperties = {};
            if (mark.attrs.color && COLOR_VALUES.has(mark.attrs.color)) style.color = mark.attrs.color;
            if (mark.attrs.fontSize && SIZE_VALUES.has(mark.attrs.fontSize)) style.fontSize = mark.attrs.fontSize;
            return <span key={key} style={style}>{child}</span>;
        }
        case 'highlight':
            return HIGHLIGHT_VALUES.has(mark.attrs.color)
                ? <mark key={key} style={{ backgroundColor: mark.attrs.color }} className="rounded-sm px-0.5 text-inherit dark:text-neutral-900">{child}</mark>
                : child;
    }
}

/**
 * Material from elsewhere, such as a pasted e-mail. The tint is a thin veil of the text color, so a
 * quote inside a quote is one step darker in both themes without counting levels.
 */
function Quote({ children }: { children: ReactNode }) {
    return <blockquote className="space-y-1 rounded-r-md border-l-4 border-primary/50 bg-foreground/5 px-3 py-2 text-xs leading-relaxed text-foreground/90">{children}</blockquote>;
}

function renderInline(content: RichInline[] | undefined): ReactNode[] {
    return (content ?? []).map((part, index) => {
        if (part.type === 'hardBreak') return <br key={index} />;
        // Marks wrap the text from the inside out; React escapes the text itself.
        return <span key={index}>{(part.marks ?? []).reduceRight<ReactNode>((child, mark, markIndex) => applyMark(mark, child, markIndex), part.text)}</span>;
    });
}

function renderBlock(block: RichBlock, key: number, context: Context): ReactNode {
    switch (block.type) {
        case 'paragraph':
            return <p key={key} className="min-h-[1.25em] whitespace-pre-wrap break-words">{renderInline(block.content)}</p>;
        case 'heading':
            return block.attrs.level === 2
                ? <h3 key={key} className="mt-2 text-base font-semibold">{renderInline(block.content)}</h3>
                : <h4 key={key} className="mt-1 text-sm font-semibold">{renderInline(block.content)}</h4>;
        case 'bulletList':
            return <ul key={key} className="list-disc space-y-0.5 pl-5">{block.content.map((item, index) => <li key={index}>{item.content.map((child, childIndex) => renderBlock(child, childIndex, context))}</li>)}</ul>;
        case 'orderedList':
            return <ol key={key} start={block.attrs?.start ?? 1} className="list-decimal space-y-0.5 pl-5">{block.content.map((item, index) => <li key={index}>{item.content.map((child, childIndex) => renderBlock(child, childIndex, context))}</li>)}</ol>;
        case 'blockquote':
            return <Quote key={key}>{block.content.map((child, index) => renderBlock(child, index, context))}</Quote>;
        case 'codeBlock':
            return <pre key={key} className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs"><code>{block.content?.[0]?.text ?? ''}</code></pre>;
        case 'horizontalRule':
            return <hr key={key} className="my-2" />;
        case 'image': {
            // Only attachments of this ticket that the viewer can see; anything else shows a placeholder.
            const image = context.images.get(block.attrs.attachmentId);
            if (!image) return <p key={key} className="flex items-center gap-1.5 rounded border border-dashed p-2 text-xs text-muted-foreground"><ImageOff className="h-3.5 w-3.5" aria-hidden="true" />{context.unavailable}</p>;
            const label = block.attrs.alt || image.filename;
            return (
                <button key={key} type="button" onClick={() => context.onOpenImage?.(image.id)} className="my-1 block max-w-full overflow-hidden rounded-lg border bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={label}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- authenticated preview, not a static asset */}
                    <img src={`/api/upload/${encodeURIComponent(image.id)}/preview?size=large`} alt={label} loading="lazy" className="max-h-80 w-auto max-w-full object-contain" />
                </button>
            );
        }
    }
}

export function RichContent({ document, images = new Map(), onOpenImage, className }: { document: RichDocument; images?: Map<string, InlineImage>; onOpenImage?: (id: string) => void; className?: string }) {
    const { t } = useLanguage();
    const context: Context = { images, onOpenImage, unavailable: t('Image unavailable') };
    return (
        <div className={className ?? 'space-y-1.5 text-sm leading-relaxed'}>
            {document.content.map((block, index) => block.type === 'blockquote' ? (
                <Quote key={index}>
                    <Foldable fold={QUOTE_FOLD} more={t('Show all quoted content')} less={t('Hide quoted content')}>
                        <div className="space-y-1">{block.content.map((child, childIndex) => renderBlock(child, childIndex, context))}</div>
                    </Foldable>
                </Quote>
            ) : renderBlock(block, index, context))}
        </div>
    );
}
