'use client';

import dynamic from 'next/dynamic';
import type { RichTextEditorProps } from './rich-text-editor';

export type { RichTextEditorHandle, RichTextEditorProps } from './rich-text-editor';

// The editor is loaded only on pages that show it, so lists and dashboards stay light.
export const RichTextEditor = dynamic<RichTextEditorProps>(() => import('./rich-text-editor'), {
    ssr: false,
    loading: () => <div className="h-28 animate-pulse rounded-lg border bg-muted/30" aria-hidden="true" />,
});
