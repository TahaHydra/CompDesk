'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, Eye, File as FileIcon, FileText, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLanguage } from '@/components/providers/language-provider';
import { previewKind } from '@/lib/attachment-preview-kind';

export interface TicketAttachment {
    id: string;
    isInternal: boolean;
    filename: string;
    mimetype: string;
    size: number;
    scanStatus: string;
    deletedAt: string | null;
    path: string | null;
    canDelete?: boolean;
}

export function formatFileSize(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const previewUrl = (id: string, size?: 'thumb' | 'large') => `/api/upload/${encodeURIComponent(id)}/preview${size ? `?size=${size}` : ''}`;

/** Attachments that can be opened in the viewer: images, text and CSV that are neither removed nor quarantined. */
export function previewableAttachments(attachments: TicketAttachment[]): TicketAttachment[] {
    return attachments.filter((attachment) => attachment.path && !attachment.deletedAt && previewKind(attachment.mimetype));
}

function TextPreview({ attachment }: { attachment: TicketAttachment }) {
    const { t } = useLanguage();
    const preview = useQuery({
        queryKey: ['attachment-preview', attachment.id],
        gcTime: 0,
        queryFn: async () => {
            const response = await fetch(previewUrl(attachment.id), { cache: 'no-store' });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'The preview could not be created');
            return payload as { kind: 'text'; text: string; truncated: boolean } | { kind: 'table'; rows: string[][]; truncated: boolean };
        },
    });
    if (preview.isLoading) return <p role="status" className="py-10 text-center text-sm text-muted-foreground">{t('Loading preview…')}</p>;
    if (preview.error || !preview.data) return <p role="alert" className="py-10 text-center text-sm text-destructive">{t((preview.error as Error | null)?.message ?? 'The preview could not be created')}</p>;
    const truncated = preview.data.truncated ? <p className="mt-2 text-xs text-muted-foreground">{t('Only the beginning of the file is shown. Download it to see everything.')}</p> : null;
    if (preview.data.kind === 'text') {
        return <><pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 font-mono text-xs">{preview.data.text}</pre>{truncated}</>;
    }
    const [header, ...rows] = preview.data.rows;
    return (
        <>
            <div className="max-h-[65vh] overflow-auto rounded-md border">
                <table className="w-full border-collapse text-xs">
                    {header ? <thead className="sticky top-0 bg-muted"><tr>{header.map((cell, index) => <th key={index} scope="col" className="border-b px-2 py-1.5 text-left font-semibold">{cell}</th>)}</tr></thead> : null}
                    <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="odd:bg-muted/20">{row.map((cell, index) => <td key={index} className="border-b px-2 py-1 align-top">{cell}</td>)}</tr>)}</tbody>
                </table>
            </div>
            {truncated}
        </>
    );
}

/** Full-screen viewer for images, text and CSV. Arrow keys move between previewable attachments. */
export function AttachmentViewer({ attachments, openId, onOpenChange }: { attachments: TicketAttachment[]; openId: string | null; onOpenChange: (id: string | null) => void }) {
    const { t } = useLanguage();
    const items = previewableAttachments(attachments);
    const index = items.findIndex((attachment) => attachment.id === openId);
    const current = index >= 0 ? items[index] : null;
    const move = (step: number) => { if (items.length > 1) onOpenChange(items[(index + step + items.length) % items.length].id); };

    useEffect(() => {
        if (!current) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'ArrowRight') move(1);
            if (event.key === 'ArrowLeft') move(-1);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    return (
        <Dialog open={Boolean(current)} onOpenChange={(open) => { if (!open) onOpenChange(null); }}>
            <DialogContent className="flex max-h-[95vh] max-w-5xl flex-col gap-3">
                {current ? (
                    <>
                        <DialogHeader>
                            <DialogTitle className="truncate pr-8">{current.filename}</DialogTitle>
                            <DialogDescription>{formatFileSize(current.size)}{items.length > 1 ? ` · ${t('{current} of {total}', { current: index + 1, total: items.length })}` : ''}{current.isInternal ? ` · ${t('Internal')}` : ''}</DialogDescription>
                        </DialogHeader>
                        {/* Nothing is laid over the file: navigation lives in the bar below. */}
                        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
                            {previewKind(current.mimetype) === 'image'
                                // eslint-disable-next-line @next/next/no-img-element -- authenticated preview, not a static asset
                                ? <img key={current.id} src={previewUrl(current.id, 'large')} alt={current.filename} className="max-h-[72vh] max-w-full rounded-md object-contain" />
                                : <div className="w-full"><TextPreview attachment={current} /></div>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                            {items.length > 1 ? (
                                <div className="flex items-center gap-1">
                                    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => move(-1)} aria-label={t('Previous attachment')}><ChevronLeft className="h-4 w-4" aria-hidden="true" />{t('Previous')}</Button>
                                    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => move(1)} aria-label={t('Next attachment')}>{t('Next')}<ChevronRight className="h-4 w-4" aria-hidden="true" /></Button>
                                    <span className="ml-1 hidden text-xs text-muted-foreground sm:inline">{t('Arrow keys also work')}</span>
                                </div>
                            ) : null}
                            <span className="ml-auto" />
                            <Button asChild variant="outline" size="sm" className="gap-1.5"><a href={current.path ?? undefined} download={current.filename}><Download className="h-3.5 w-3.5" />{t('Download')}</a></Button>
                        </div>
                    </>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}

/** The ticket's attachments: thumbnails for images, a preview button for text and CSV, downloads for everything. */
export function TicketAttachments({ attachments, onOpen, onDelete }: { attachments: TicketAttachment[]; onOpen: (id: string) => void; onDelete: (id: string) => void }) {
    const { t } = useLanguage();
    const active = attachments.filter((attachment) => !attachment.deletedAt && attachment.path);
    const removed = attachments.filter((attachment) => attachment.deletedAt);
    const images = active.filter((attachment) => previewKind(attachment.mimetype) === 'image');
    const files = active.filter((attachment) => previewKind(attachment.mimetype) !== 'image');
    const [broken, setBroken] = useState<Set<string>>(new Set());

    const removeButton = (attachment: TicketAttachment, className = 'h-8 w-8') => attachment.canDelete ? (
        <ConfirmDestructiveAction
            title={t('Remove attachment?')}
            description={<>{t('The file')} <strong>{attachment.filename}</strong> {t('will be deleted from CompDesk. Only its name, size and who removed it are kept; copies may remain in your backups.')}</>}
            onConfirm={() => onDelete(attachment.id)}
            trigger={<Button size="icon" variant="ghost" className={`${className} text-destructive`} aria-label={t('Remove {name}', { name: attachment.filename })}><Trash2 className="h-3.5 w-3.5" /></Button>}
        />
    ) : null;
    const internal = (attachment: TicketAttachment) => attachment.isInternal ? <Badge variant="outline" className="ml-1 text-amber-700">{t('Internal')}</Badge> : null;

    return (
        <div className="space-y-3">
            {images.length ? (
                <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {images.map((attachment) => (
                        <li key={attachment.id} className="group overflow-hidden rounded-lg border bg-muted/30">
                            <button type="button" onClick={() => onOpen(attachment.id)} className="block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t('Open {name}', { name: attachment.filename })}>
                                {broken.has(attachment.id)
                                    ? <span className="flex h-28 w-full items-center justify-center text-muted-foreground"><FileIcon className="h-8 w-8" aria-hidden="true" /></span>
                                    // eslint-disable-next-line @next/next/no-img-element -- authenticated preview, not a static asset
                                    : <img src={previewUrl(attachment.id, 'thumb')} alt="" loading="lazy" className="h-28 w-full object-cover transition-transform group-hover:scale-[1.02]"
                                        onError={() => setBroken((current) => new Set(current).add(attachment.id))} />}
                            </button>
                            <div className="flex items-center gap-1 px-2 py-1">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs font-medium" title={attachment.filename}>{attachment.filename}</p>
                                    <p className="text-[11px] text-muted-foreground">{formatFileSize(attachment.size)}{internal(attachment)}</p>
                                </div>
                                <Button asChild size="icon" variant="ghost" className="h-7 w-7"><a href={attachment.path ?? undefined} download={attachment.filename} aria-label={t('Download {name}', { name: attachment.filename })}><Download className="h-3.5 w-3.5" /></a></Button>
                                {removeButton(attachment, 'h-7 w-7')}
                            </div>
                        </li>
                    ))}
                </ul>
            ) : null}
            {files.map((attachment) => {
                const kind = previewKind(attachment.mimetype);
                return (
                    <div key={attachment.id} className="flex items-center gap-3 rounded-lg border bg-muted/30 p-2">
                        {kind ? <FileText className="h-8 w-8 shrink-0 p-1 text-muted-foreground" aria-hidden="true" /> : <FileIcon className="h-8 w-8 shrink-0 p-1 text-muted-foreground" aria-hidden="true" />}
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{attachment.filename}{internal(attachment)}</p>
                            <p className="text-xs text-muted-foreground">{formatFileSize(attachment.size)} · {t(attachment.scanStatus === 'CLEAN' ? 'Malware scan passed' : 'Malware scanner not configured')}</p>
                        </div>
                        {kind ? <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => onOpen(attachment.id)} aria-label={t('Preview {name}', { name: attachment.filename })}><Eye className="h-3.5 w-3.5" /></Button> : null}
                        <Button asChild size="icon" variant="ghost" className="h-8 w-8"><a href={attachment.path ?? undefined} download={attachment.filename} aria-label={t('Download {name}', { name: attachment.filename })}><Download className="h-3.5 w-3.5" /></a></Button>
                        {removeButton(attachment)}
                    </div>
                );
            })}
            {removed.map((attachment) => (
                <div key={attachment.id} className="flex items-center gap-3 rounded-lg border border-dashed p-2 text-muted-foreground">
                    <FileIcon className="h-8 w-8 shrink-0 p-1" aria-hidden="true" />
                    <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{attachment.filename}</p>
                        <p className="text-xs">{t('File removed')}</p>
                    </div>
                </div>
            ))}
        </div>
    );
}
