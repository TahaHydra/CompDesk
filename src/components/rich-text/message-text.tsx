'use client';

import { type ReactNode } from 'react';
import { useLanguage } from '@/components/providers/language-provider';
import { Foldable } from '@/components/rich-text/foldable';
import { RichContent, type InlineImage } from '@/components/rich-text/rich-content';
import { MESSAGE_FOLD, singleBlankLines } from '@/lib/reading';
import { formattedVersion } from '@/lib/rich-text';
import { parseTicketContent } from '@/lib/ticket-content';

/** A text without formatting, with the image references that earlier versions wrote in it. */
export function PlainText({ text }: { text: string }) {
    const { t } = useLanguage();
    return <div className="space-y-2 text-sm leading-relaxed">{parseTicketContent(text).map((part, index) => {
        // eslint-disable-next-line @next/next/no-img-element -- authenticated attachment, not a static asset
        if (part.kind === 'inline-image') return <div key={index} className="my-2"><img src={part.url} alt={part.alt} className="max-h-96 max-w-full rounded-lg border shadow-sm" />{part.alt ? <p className="mt-1 text-xs text-muted-foreground">{part.alt}</p> : null}</div>;
        if (part.kind === 'external-image-link') return <p key={index} className="rounded border bg-muted/30 p-2 text-xs">{t('Remote image blocked.')} <a href={part.url} target="_blank" rel="noopener noreferrer" className="underline">{t('Open link')}</a>{part.alt ? `: ${part.alt}` : ''}</p>;
        if (part.kind === 'blocked-image') return <p key={index} className="rounded border bg-muted/30 p-2 text-xs text-muted-foreground">{t('Unsafe image reference blocked')}{part.alt ? `: ${part.alt}` : ''}.</p>;
        const value = singleBlankLines(part.value);
        return value ? <p key={index} className="whitespace-pre-wrap break-words">{value}</p> : null;
    })}</div>;
}

/** Lines of about 75 characters, and a long text folded. */
function Readable({ children }: { children: ReactNode }) {
    const { t } = useLanguage();
    return <Foldable fold={MESSAGE_FOLD} more={t('Show more')} less={t('Show less')} className="max-w-reading text-sm leading-relaxed">{children}</Foldable>;
}

/** A description or a message: its formatted version while it says the same as the stored text, otherwise that text. */
export function MessageText({ text, rich, images, onOpenImage }: {
    text: string;
    rich?: unknown;
    images?: Map<string, InlineImage>;
    onOpenImage?: (id: string) => void;
}) {
    const document = formattedVersion(rich, text);
    return <Readable>{document ? <RichContent document={document} images={images} onOpenImage={onOpenImage} /> : <PlainText text={text} />}</Readable>;
}
