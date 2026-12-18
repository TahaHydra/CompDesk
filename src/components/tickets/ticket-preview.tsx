'use client';

import { useEffect, useRef, useState, type PointerEvent, type ReactElement } from 'react';
import Link from 'next/link';
import { Arrow } from '@radix-ui/react-popover';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, MessageSquare, Ticket, UserCheck, X } from 'lucide-react';
import { initials } from '@/components/people/person-name';
import { useLanguage } from '@/components/providers/language-provider';
import { PriorityBadge, StatusBadge } from '@/components/tickets/ticket-badges';
import type { ListedTicket } from '@/components/tickets/use-ticket-list';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatDateMinute } from '@/lib/dates';
import { parseTicketContent } from '@/lib/ticket-content';
import { ticketAnswers } from '@/lib/ticket-form/answers';

const OPEN_DELAY = 320;
const CLOSE_DELAY = 220;

/** Keep the title a normal link. A tap previews it, and Enter or a mouse click still opens it directly. */
export function TicketPreview({ ticketId, children }: { ticketId: string; children: ReactElement }) {
    const { t } = useLanguage();
    const [open, setOpen] = useState(false);
    const timer = useRef<number | undefined>(undefined);
    const touch = useRef(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const cancel = () => window.clearTimeout(timer.current);
    useEffect(() => cancel, []);

    const show = () => { cancel(); setOpen(true); };
    const close = () => {
        cancel();
        if (panel.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
        setOpen(false);
    };
    const leave = (event: PointerEvent) => {
        if (event.pointerType !== 'mouse') return;
        cancel();
        timer.current = window.setTimeout(() => {
            if (!panel.current?.contains(document.activeElement)) setOpen(false);
        }, CLOSE_DELAY);
    };

    return (
        <Popover open={open} onOpenChange={(next) => { if (!next) close(); }}>
            <PopoverTrigger asChild ref={trigger} aria-keyshortcuts="ArrowDown"
                onPointerEnter={(event) => {
                    if (event.pointerType !== 'mouse') return;
                    cancel();
                    timer.current = window.setTimeout(show, OPEN_DELAY);
                }}
                onPointerLeave={leave}
                onPointerDown={(event) => { touch.current = event.pointerType === 'touch'; }}
                onClick={(event) => {
                    cancel();
                    if (touch.current && event.detail > 0) {
                        event.preventDefault();
                        show();
                    }
                }}
                onFocus={(event) => { if (!open && event.currentTarget.matches(':focus-visible')) show(); }}
                onKeyDown={(event) => {
                    if (open && event.key === 'ArrowDown') {
                        event.preventDefault();
                        panel.current?.focus();
                    }
                }}>
                {children}
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={12} collisionPadding={10} aria-label={t('Ticket preview')} ref={panel}
                className="w-[min(26rem,calc(100vw-1.25rem))] rounded-xl p-0 text-sm shadow-lg before:absolute before:inset-x-0 before:h-5 data-[side=bottom]:before:-top-5 data-[side=top]:before:-bottom-5"
                onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}
                onPointerEnter={cancel} onPointerLeave={leave}>
                <Arrow width={16} height={8} className="fill-popover stroke-border" />
                <div className="flex max-h-[calc(var(--radix-popover-content-available-height)-2px)] flex-col overflow-hidden rounded-xl">
                    <Button type="button" size="icon" variant="ghost" aria-label={t('Close')} className="absolute right-1 top-1 h-8 w-8 text-muted-foreground" onClick={close}>
                        <X className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    {open ? <PreviewDetails ticketId={ticketId} /> : null}
                </div>
            </PopoverContent>
        </Popover>
    );
}

interface TicketDetails extends Pick<ListedTicket, 'key' | 'title' | 'status' | 'priority' | 'requester' | 'createdAt'> {
    historicalForm?: Parameters<typeof ticketAnswers>[0];
    description: string | null;
    assignments: { user: { name: string | null } }[];
    timeline: { type: string; deletedAt: string | null; user?: { name: string | null }; content: string | null; createdAt: string }[];
}

function excerpt(text: string) {
    return parseTicketContent(text).map((part) => part.kind === 'text' ? part.value : part.alt).join(' ').trim();
}

function PreviewDetails({ ticketId }: { ticketId: string }) {
    const { language, t } = useLanguage();
    const { data, isPending } = useQuery({
        queryKey: ['ticket-preview', ticketId],
        // Ask again on every opening. Both field visibility and access may have changed.
        staleTime: 0,
        gcTime: 0,
        retry: false,
        queryFn: async ({ signal }) => {
            const response = await fetch(`/api/tickets/${ticketId}`, { cache: 'no-store', signal });
            if (!response.ok) throw new Error('Ticket preview unavailable.');
            const ticket: TicketDetails = await response.json();
            const reply = ticket.timeline.findLast((event) => event.type === 'COMMENT' && !event.deletedAt);
            return {
                key: ticket.key, title: ticket.title, status: ticket.status, priority: ticket.priority,
                requester: ticket.requester?.name, createdAt: ticket.createdAt, description: excerpt(ticket.description ?? ''),
                details: ticketAnswers(ticket.historicalForm, language, t).details,
                assignees: ticket.assignments.map(({ user }) => user.name).filter(Boolean).join(', '),
                reply: reply && { author: reply.user?.name, createdAt: reply.createdAt, text: excerpt(reply.content ?? '') },
            };
        },
    });

    return (
        <>
            {isPending ? (
                <div className="min-h-12 space-y-3 overflow-hidden p-4" role="status">
                    <span className="sr-only">{t('Loading…')}</span>
                    <div className="h-5 w-2/3 animate-pulse rounded bg-muted" />
                    <div className="h-16 animate-pulse rounded bg-muted" />
                </div>
            ) : !data ? <p role="status" className="p-4 pr-12 text-muted-foreground">{t('Ticket preview unavailable.')}</p> : (
                <>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2 pr-12 pt-3 text-xs">
                        <span className="flex items-center gap-1 font-mono text-primary dark:text-[color:var(--primary-readable)]"><Ticket className="h-3.5 w-3.5" aria-hidden="true" />{data.key}</span>
                        <StatusBadge value={data.status} className="px-2" />
                        <PriorityBadge value={data.priority} className="px-2" />
                    </div>
                    <div className="space-y-3 overflow-y-auto overscroll-contain px-4 pb-4 [overflow-wrap:anywhere] max-sm:space-y-2" tabIndex={0}>
                        <h2 className="line-clamp-3 text-base font-semibold leading-snug">{data.title}</h2>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="flex min-w-0 items-center gap-2 font-medium">
                                <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary dark:text-foreground">{initials(data.requester)}</span>
                                <span className="sr-only">{t('Requested by')}</span>{data.requester || t('Unnamed user')}
                            </span>
                            <time className="text-muted-foreground" dateTime={data.createdAt}>{formatDateMinute(data.createdAt, language)}</time>
                        </div>
                        <p className="line-clamp-5 whitespace-pre-line">{data.description || t('No description provided')}</p>
                        {data.details.length > 0 && (
                            <dl aria-label={t('Details')} className="space-y-1.5 rounded-lg bg-muted/50 px-3 py-2 text-xs">
                                {data.details.map(({ id, label, text }) => (
                                    <div key={id} className="grid grid-cols-[2fr_3fr] gap-2">
                                        <dt className="text-muted-foreground">{label}</dt>
                                        <dd className="line-clamp-2 font-medium" title={text}>{text}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                        {data.reply ? (
                            <div className="space-y-2 border-t pt-3">
                                <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
                                    <span className="flex items-center gap-1.5 font-medium">
                                        <MessageSquare className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                                        {t('Reply from {name}', { name: data.reply.author || t('Unnamed user') })}
                                    </span>
                                    <time dateTime={data.reply.createdAt}>{formatDateMinute(data.reply.createdAt, language)}</time>
                                </div>
                                <p className="line-clamp-3">{data.reply.text || t('Attachment')}</p>
                            </div>
                        ) : null}
                    </div>
                </>
            )}
            <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-muted/40 px-4 py-2.5 max-[400px]:flex-col max-[400px]:items-stretch">
                {data ? (
                    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        <UserCheck aria-hidden="true" className="h-4 w-4 shrink-0" />
                        <span className="sr-only">{t('Assignees')}</span>
                        <span className="truncate">{data.assignees || t('Unassigned')}</span>
                    </span>
                ) : null}
                <Button asChild size="sm" className="shrink-0 gap-1.5 text-xs">
                    <Link href={`/tickets/${ticketId}`}>{t('Open ticket')}<ArrowUpRight aria-hidden="true" className="h-4 w-4" /></Link>
                </Button>
            </div>
        </>
    );
}
