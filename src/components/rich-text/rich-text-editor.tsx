'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { Extension, mergeAttributes, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Color, FontSize, TextStyle } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import { Placeholder } from '@tiptap/extensions';
import {
    Bold, Code2, Highlighter, Italic, Link2, List, ListOrdered, Minus, Palette, Quote, Redo2, RemoveFormatting,
    Strikethrough, Type, Underline as UnderlineIcon, Undo2, Unlink, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useLanguage } from '@/components/providers/language-provider';
import { FONT_SIZES, HIGHLIGHT_COLORS, readRichDocument, richTextToPlainText, safeLinkHref, TEXT_COLORS, type RichDocument } from '@/lib/rich-text';
import { dismissPasteNotice, leaveQuote, pasteQuoteKey, pasteQuotePlugin, unquotePaste } from '@/components/rich-text/paste-quote';
import { cn } from '@/lib/utils';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Only load a local draft preview or the authenticated preview of an attachment.
 * A pasted image's src is never trusted or saved.
 */
const AttachmentImage = Node.create<{ previewUrl?: (id: string) => string | undefined }>({
    name: 'image',
    group: 'block',
    atom: true,
    draggable: true,
    addAttributes() {
        return {
            attachmentId: { default: null, parseHTML: (element) => element.getAttribute('data-attachment-id'), renderHTML: (attributes) => ({ 'data-attachment-id': attributes.attachmentId }) },
            alt: { default: '', parseHTML: (element) => (element.getAttribute('alt') ?? '').slice(0, 200), renderHTML: (attributes) => ({ alt: attributes.alt }) },
        };
    },
    parseHTML() {
        return [{ tag: 'img[data-attachment-id]', getAttrs: (element) => UUID.test((element as HTMLElement).getAttribute('data-attachment-id') ?? '') ? null : false }];
    },
    renderHTML({ HTMLAttributes }) {
        const id = String(HTMLAttributes['data-attachment-id'] ?? '');
        const draft = this.options.previewUrl?.(id);
        const src = draft?.startsWith('blob:') ? draft : UUID.test(id) ? `/api/upload/${id}/preview?size=large` : '';
        return ['img', mergeAttributes(HTMLAttributes, { src, class: 'max-h-64 max-w-full rounded-md border' })];
    },
});

export interface RichTextEditorHandle {
    clear: () => void;
    insertText: (text: string) => void;
    focus: () => void;
}

export interface RichTextEditorProps {
    initialContent?: RichDocument | null;
    placeholder: string;
    ariaLabel: string;
    id?: string;
    ariaDescribedBy?: string;
    ariaInvalid?: boolean;
    disabled?: boolean;
    tone?: 'default' | 'internal';
    minHeight?: string;
    /** Called with the cleaned document and its plain text; null while the editor is empty. */
    onChange: (document: RichDocument | null, plainText: string) => void;
    /** Ctrl+Enter (Cmd+Enter on a Mac). */
    onSubmit?: () => void;
    /** Pasted or dropped files. Return images to show inline, leaving other files as attachments. */
    onFiles?: (files: File[]) => Promise<Array<{ id: string; filename: string }> | void>;
    previewUrl?: (id: string) => string | undefined;
    controller?: RefObject<RichTextEditorHandle | null>;
    /** Shown on the left of the bottom bar, after the format toggle (attach, saved replies…). */
    tools?: ReactNode;
    /** Shown on the right of the bottom bar (send button). */
    actions?: ReactNode;
}

const FORMAT_KEY = 'compdesk-editor-format';

/** Keeps only presets and safe links, so what is typed is exactly what the server accepts. */
function stripPastedStyles(html: string): string {
    return html.replace(/\s(style|class|color|bgcolor|face|size)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

/** In a quote, the whole quote becomes normal text; elsewhere, the selected paragraphs become one. */
function toggleQuote(editor: Editor) {
    if (!leaveQuote(editor.view)) return editor.chain().focus().toggleBlockquote().run();
    editor.view.focus();
    return true;
}

function ToolbarButton({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <Button type="button" variant="ghost" size="icon" className={cn('h-8 w-8 shrink-0', active && 'bg-accent text-accent-foreground')}
            aria-label={label} title={label} aria-pressed={active === undefined ? undefined : active} disabled={disabled}
            onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
            {children}
        </Button>
    );
}

function Swatches({ colors, label, onPick, onClear, clearLabel }: { colors: Record<string, string>; label: (name: string) => string; onPick: (color: string) => void; onClear: () => void; clearLabel: string }) {
    return (
        <div className="space-y-2">
            <div className="grid grid-cols-4 gap-1.5">
                {Object.entries(colors).map(([name, color]) => (
                    <button key={name} type="button" className="h-7 w-7 rounded-md border shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        style={{ backgroundColor: color }} aria-label={label(name)} title={label(name)} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(color)} />
                ))}
            </div>
            <Button type="button" variant="ghost" size="sm" className="h-7 w-full text-xs" onMouseDown={(event) => event.preventDefault()} onClick={onClear}>{clearLabel}</Button>
        </div>
    );
}

function Toolbar({ editor, disabled }: { editor: Editor; disabled?: boolean }) {
    const { t } = useLanguage();
    const [link, setLink] = useState('');
    const [linkOpen, setLinkOpen] = useState(false);
    const [linkError, setLinkError] = useState(false);
    const state = useEditorState({
        editor,
        selector: ({ editor: current }) => ({
            bold: current.isActive('bold'), italic: current.isActive('italic'), underline: current.isActive('underline'), strike: current.isActive('strike'),
            bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList'), quote: current.isActive('blockquote'), code: current.isActive('codeBlock'),
            link: current.isActive('link'), heading2: current.isActive('heading', { level: 2 }), heading3: current.isActive('heading', { level: 3 }),
            fontSize: current.getAttributes('textStyle').fontSize as string | undefined,
            canUndo: current.can().undo(), canRedo: current.can().redo(),
        }),
    });
    const chain = () => editor.chain().focus();
    const colorNames: Record<string, string> = {
        red: t('Red'), orange: t('Orange'), amber: t('Amber'), green: t('Green'), teal: t('Teal'), blue: t('Blue'), purple: t('Purple'), gray: t('Gray'),
        yellow: t('Yellow'), pink: t('Pink'),
    };
    const colorName = (name: string) => colorNames[name] ?? name;
    const sizeLabel = state.heading2 ? t('Heading') : state.heading3 ? t('Subheading') : state.fontSize === FONT_SIZES.small ? t('Small') : state.fontSize === FONT_SIZES.large ? t('Large') : t('Normal');
    const setSize = (size: 'small' | 'normal' | 'large' | 'heading' | 'subheading') => {
        if (size === 'heading') return chain().setHeading({ level: 2 }).run();
        if (size === 'subheading') return chain().setHeading({ level: 3 }).run();
        const base = chain().setParagraph();
        return size === 'normal' ? base.unsetFontSize().run() : base.setFontSize(FONT_SIZES[size]).run();
    };
    const saveLink = () => {
        const href = safeLinkHref(link.includes(':') ? link : `https://${link}`);
        if (!href) { setLinkError(true); return; }
        chain().extendMarkRange('link').setLink({ href }).run();
        setLinkOpen(false);
    };

    return (
        <div role="toolbar" aria-label={t('Formatting')} className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1">
            <Popover>
                <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" className="gap-1 px-2 text-xs" disabled={disabled} aria-label={t('Text size: {size}', { size: sizeLabel })} onMouseDown={(event) => event.preventDefault()}>
                        <Type className="h-3.5 w-3.5" aria-hidden="true" />{sizeLabel}
                    </Button>
                </PopoverTrigger>
                <PopoverContent className="w-44 p-1" align="start">
                    {([['heading', t('Heading')], ['subheading', t('Subheading')], ['large', t('Large')], ['normal', t('Normal')], ['small', t('Small')]] as const).map(([size, label]) => (
                        <Button key={size} type="button" variant="ghost" size="sm" className="w-full justify-start" onMouseDown={(event) => event.preventDefault()} onClick={() => setSize(size)}>{label}</Button>
                    ))}
                </PopoverContent>
            </Popover>
            <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
            <ToolbarButton label={t('Bold (Ctrl+B)')} active={state.bold} disabled={disabled} onClick={() => chain().toggleBold().run()}><Bold className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Italic (Ctrl+I)')} active={state.italic} disabled={disabled} onClick={() => chain().toggleItalic().run()}><Italic className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Underline (Ctrl+U)')} active={state.underline} disabled={disabled} onClick={() => chain().toggleUnderline().run()}><UnderlineIcon className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Strikethrough')} active={state.strike} disabled={disabled} onClick={() => chain().toggleStrike().run()}><Strikethrough className="h-4 w-4" /></ToolbarButton>
            <Popover>
                <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={disabled} aria-label={t('Text color')} title={t('Text color')} onMouseDown={(event) => event.preventDefault()}><Palette className="h-4 w-4" /></Button>
                </PopoverTrigger>
                <PopoverContent className="w-44 p-2" align="start">
                    <Swatches colors={TEXT_COLORS} label={colorName} clearLabel={t('Automatic')} onPick={(color) => chain().setColor(color).run()} onClear={() => chain().unsetColor().run()} />
                </PopoverContent>
            </Popover>
            <Popover>
                <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={disabled} aria-label={t('Highlight')} title={t('Highlight')} onMouseDown={(event) => event.preventDefault()}><Highlighter className="h-4 w-4" /></Button>
                </PopoverTrigger>
                <PopoverContent className="w-44 p-2" align="start">
                    <Swatches colors={HIGHLIGHT_COLORS} label={colorName} clearLabel={t('No highlight')} onPick={(color) => chain().setHighlight({ color }).run()} onClear={() => chain().unsetHighlight().run()} />
                </PopoverContent>
            </Popover>
            <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
            <ToolbarButton label={t('Bulleted list')} active={state.bullet} disabled={disabled} onClick={() => chain().toggleBulletList().run()}><List className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Numbered list')} active={state.ordered} disabled={disabled} onClick={() => chain().toggleOrderedList().run()}><ListOrdered className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Quote')} active={state.quote} disabled={disabled} onClick={() => toggleQuote(editor)}><Quote className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Code block')} active={state.code} disabled={disabled} onClick={() => chain().toggleCodeBlock().run()}><Code2 className="h-4 w-4" /></ToolbarButton>
            <ToolbarButton label={t('Divider')} disabled={disabled} onClick={() => chain().setHorizontalRule().run()}><Minus className="h-4 w-4" /></ToolbarButton>
            <Popover open={linkOpen} onOpenChange={(open) => { setLinkOpen(open); if (open) { setLink((editor.getAttributes('link').href as string | undefined) ?? ''); setLinkError(false); } }}>
                <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" className={cn('h-8 w-8', state.link && 'bg-accent text-accent-foreground')} disabled={disabled} aria-label={t('Link')} title={t('Link')} onMouseDown={(event) => event.preventDefault()}><Link2 className="h-4 w-4" /></Button>
                </PopoverTrigger>
                <PopoverContent className="w-72 space-y-2 p-3" align="start">
                    <form onSubmit={(event) => { event.preventDefault(); saveLink(); }} className="space-y-2">
                        <Input autoFocus value={link} onChange={(event) => { setLink(event.target.value); setLinkError(false); }} placeholder="https://" aria-label={t('Link address')} aria-invalid={linkError} />
                        {linkError ? <p className="text-xs text-destructive">{t('Enter a web address (https://…) or an email address (mailto:…).')}</p> : null}
                        <div className="flex justify-end gap-2">
                            {state.link ? <Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => { chain().extendMarkRange('link').unsetLink().run(); setLinkOpen(false); }}><Unlink className="h-3.5 w-3.5" />{t('Remove link')}</Button> : null}
                            <Button type="submit" size="sm">{t('Apply')}</Button>
                        </div>
                    </form>
                </PopoverContent>
            </Popover>
            <ToolbarButton label={t('Clear formatting')} disabled={disabled} onClick={() => chain().unsetAllMarks().clearNodes().run()}><RemoveFormatting className="h-4 w-4" /></ToolbarButton>
            <span className="ml-auto flex">
                <ToolbarButton label={t('Undo')} disabled={disabled || !state.canUndo} onClick={() => chain().undo().run()}><Undo2 className="h-4 w-4" /></ToolbarButton>
                <ToolbarButton label={t('Redo')} disabled={disabled || !state.canRedo} onClick={() => chain().redo().run()}><Redo2 className="h-4 w-4" /></ToolbarButton>
            </span>
        </div>
    );
}

export default function RichTextEditor({
    initialContent, placeholder, ariaLabel, id, ariaDescribedBy, ariaInvalid, disabled, tone = 'default', minHeight = '5rem',
    onChange, onSubmit, onFiles, previewUrl, controller, tools, actions,
}: RichTextEditorProps) {
    const { t } = useLanguage();
    const [showFormat, setShowFormat] = useState(false);
    const callbacks = useRef({ onChange, onSubmit, onFiles });
    callbacks.current = { onChange, onSubmit, onFiles };

    useEffect(() => { setShowFormat(window.localStorage.getItem(FORMAT_KEY) === 'true'); }, []);

    const editor = useEditor({
        immediatelyRender: false,
        extensions: [
            StarterKit.configure({
                heading: { levels: [2, 3] },
                link: {
                    openOnClick: false,
                    autolink: true,
                    defaultProtocol: 'https',
                    isAllowedUri: (url) => safeLinkHref(url) !== null,
                    HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
                },
            }),
            TextStyle, Color, FontSize,
            Highlight.configure({ multicolor: true }),
            AttachmentImage.configure({ previewUrl }),
            Placeholder.configure({ placeholder }),
            Extension.create({
                name: 'submitShortcut',
                // Ahead of the built-in line break, which also listens to Ctrl+Enter.
                priority: 1000,
                addKeyboardShortcuts: () => ({ 'Mod-Enter': () => { callbacks.current.onSubmit?.(); return true; } }),
            }),
            Extension.create({
                name: 'pasteQuote',
                priority: 1000,
                addKeyboardShortcuts() { return { 'Mod-Shift-b': () => toggleQuote(this.editor) }; },
                addProseMirrorPlugins: () => [pasteQuotePlugin()],
            }),
        ],
        content: initialContent ?? undefined,
        editable: !disabled,
        editorProps: {
            attributes: {
                ...(id ? { id } : {}),
                role: 'textbox',
                'aria-multiline': 'true',
                'aria-label': ariaLabel,
                ...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {}),
                ...(ariaInvalid ? { 'aria-invalid': 'true' } : {}),
                class: 'rich-editor max-w-none px-3 py-2 text-sm leading-relaxed focus:outline-none',
                style: `min-height:${minHeight}`,
            },
            transformPastedHTML: stripPastedStyles,
            handlePaste: (_view, event) => {
                const files = Array.from(event.clipboardData?.files ?? []);
                if (!files.length || !callbacks.current.onFiles) return false;
                event.preventDefault();
                void insertFiles(files);
                return true;
            },
            handleDrop: (_view, event, _slice, moved) => {
                const files = moved ? [] : Array.from((event as DragEvent).dataTransfer?.files ?? []);
                if (!files.length || !callbacks.current.onFiles) return false;
                event.preventDefault();
                void insertFiles(files);
                return true;
            },
        },
        onUpdate: ({ editor: current }) => report(current),
    });

    const pasteQuoted = useEditorState({ editor, selector: ({ editor: current }) => current ? pasteQuoteKey.getState(current.state)?.at != null : false });

    function report(current: Editor) {
        if (current.isEmpty) { callbacks.current.onChange(null, ''); return; }
        const document = readRichDocument(current.getJSON());
        callbacks.current.onChange(document, document ? richTextToPlainText(document) : current.getText());
    }

    async function insertFiles(files: File[]) {
        if (!editor?.isEditable) return;
        const images = await callbacks.current.onFiles?.(files);
        if (!images || editor.isDestroyed) return;
        for (const image of images) editor.chain().focus().insertContent({ type: 'image', attrs: { attachmentId: image.id, alt: image.filename } }).run();
    }

    useEffect(() => { editor?.setEditable(!disabled); }, [editor, disabled]);

    useEffect(() => {
        if (!controller || !editor) return;
        controller.current = {
            clear: () => { editor.commands.clearContent(true); },
            insertText: (text) => {
                const paragraphs = text.split(/\r?\n/).map((line) => line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' });
                editor.chain().focus().insertContent(paragraphs.length === 1 ? paragraphs[0].content ?? [] : paragraphs).run();
            },
            focus: () => { editor.commands.focus(); },
        };
        return () => { controller.current = null; };
    }, [controller, editor]);

    const toggleFormat = () => setShowFormat((current) => {
        window.localStorage.setItem(FORMAT_KEY, String(!current));
        return !current;
    });

    return (
        <div className={cn('rounded-lg border bg-background shadow-sm transition-colors focus-within:ring-2 focus-within:ring-offset-1',
            tone === 'internal' ? 'border-amber-300 bg-amber-50/40 focus-within:ring-amber-400 dark:bg-amber-950/10' : 'focus-within:ring-ring',
            ariaInvalid && 'border-destructive', disabled && 'opacity-70')}>
            {showFormat && editor ? <Toolbar editor={editor} disabled={disabled} /> : null}
            {editor ? <EditorContent editor={editor} /> : <div className="px-3 py-2 text-sm text-muted-foreground" style={{ minHeight }}>{placeholder}</div>}
            {/* Always there, so that a screen reader announces what appears in it. */}
            <div role="status">
                {editor && pasteQuoted && !disabled ? (
                    <div className="flex flex-wrap items-center gap-x-2 border-t bg-muted/40 py-1 pl-3 pr-1 text-xs text-muted-foreground">
                        <span className="min-w-0 flex-1 basis-40">{t('Pasted content shown as a quote')}</span>
                        <Button type="button" variant="ghost" size="sm" className="text-xs text-primary hover:text-primary" onMouseDown={(event) => event.preventDefault()} onClick={() => { unquotePaste(editor.view); editor.view.focus(); }}>{t('Plain text')}</Button>
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t('Dismiss')} title={t('Dismiss')} onMouseDown={(event) => event.preventDefault()} onClick={() => { dismissPasteNotice(editor.view); editor.view.focus(); }}><X className="h-4 w-4" aria-hidden="true" /></Button>
                    </div>
                ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1 border-t px-1.5 py-1">
                <Button type="button" variant="ghost" size="sm" className={cn('h-8 gap-1 px-2 text-xs', showFormat && 'bg-accent text-accent-foreground')}
                    aria-pressed={showFormat} aria-label={t('Show formatting options')} title={t('Format')} onClick={toggleFormat} disabled={disabled}>
                    <Type className="h-3.5 w-3.5" aria-hidden="true" />{t('Format')}
                </Button>
                {tools}
                <span className="ml-auto flex items-center gap-2">
                    {onSubmit ? <span className="hidden text-xs text-muted-foreground sm:inline">{t('Ctrl+Enter to send')}</span> : null}
                    {actions}
                </span>
            </div>
        </div>
    );
}
