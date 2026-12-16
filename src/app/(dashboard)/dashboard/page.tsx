'use client';

import { useRef } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ArrowRight, ArrowUpRight, CheckCircle2, Clock, Flame, Hourglass, Link as LinkIcon, Plus, Ticket, TrendingUp, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/layout/page-header';
import { useBranding } from '@/components/providers/branding-provider';
import { useLanguage } from '@/components/providers/language-provider';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { TicketFiltersButton } from '@/components/tickets/ticket-filters';
import { TicketTable } from '@/components/tickets/ticket-table';
import { useTicketList } from '@/components/tickets/use-ticket-list';
import type { DashboardLink } from '@/lib/dashboard-links';
import { broadestView, ticketColumns, writeTicketFilters } from '@/lib/ticket-list';
import { cn } from '@/lib/utils';

interface DashboardData {
    /** `open` counts new tickets and tickets in progress together. */
    stats: { total: number; new: number; open: number; pending: number; resolved: number; urgent: number };
    customLinks: DashboardLink[];
}

interface StatCard {
    label: string;
    value: number;
    icon: LucideIcon;
    className: string;
    /** The tickets this number counts; none for the total. */
    statuses: string[];
    priorities?: string[];
}

const linkClass = 'group inline-flex min-h-11 max-w-full items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-sm font-medium shadow-sm transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
const sameValues = (left: string[], right: string[]) => left.length === right.length && left.every((value) => right.includes(value));

export default function DashboardPage() {
    const branding = useBranding();
    const { t } = useLanguage();
    const { mode } = useStatusMode();
    const tickets = useRef<HTMLDivElement>(null);
    const { data, isLoading, error, refetch } = useQuery<DashboardData>({
        queryKey: ['dashboard-stats'],
        queryFn: async () => {
            const response = await fetch('/api/dashboard/stats');
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to fetch dashboard');
            if (!payload.stats || !['total', 'new', 'open', 'pending', 'resolved', 'urgent'].every((key) => typeof payload.stats[key] === 'number') || !Array.isArray(payload.customLinks)) throw new Error('The server returned an invalid dashboard');
            return payload;
        },
    });
    const list = useTicketList({
        path: '/dashboard',
        defaultOrder: { column: 'updatedAt', direction: 'desc' },
        defaultView: broadestView,
        defaultLimit: 10,
    });

    if (error && !data) return <div role="alert" className="rounded-lg border p-6">{t(error.message)}<Button className="ml-3" onClick={() => void refetch()}>{t('Try again')}</Button></div>;

    const stats = data?.stats ?? { total: 0, new: 0, open: 0, pending: 0, resolved: 0, urgent: 0 };
    const customLinks = data?.customLinks ?? [];
    const columns = ticketColumns(list.role);
    const standard = mode === 'standard';
    const statCards: StatCard[] = [
        { label: t('Total Tickets'), value: stats.total, icon: Ticket, className: 'text-primary', statuses: [] },
        ...(standard ? [
            { label: t('New tickets'), value: stats.new, icon: AlertCircle, className: 'text-sky-700 dark:text-sky-300', statuses: ['NEW'] },
            { label: t('In progress'), value: stats.open - stats.new, icon: Hourglass, className: 'text-violet-700 dark:text-violet-300', statuses: ['OPEN'] },
        ] : [
            { label: t('Open'), value: stats.open, icon: AlertCircle, className: 'text-sky-700 dark:text-sky-300', statuses: ['NEW', 'OPEN'] },
        ]),
        { label: t('Pending'), value: stats.pending, icon: Clock, className: 'text-amber-700 dark:text-amber-300', statuses: ['PENDING_USER', 'PENDING_AGENT'] },
        { label: t('Resolved'), value: stats.resolved, icon: CheckCircle2, className: 'text-emerald-700 dark:text-emerald-300', statuses: ['RESOLVED', 'CLOSED'] },
        ...(standard ? [] : [{ label: t('Urgent'), value: stats.urgent, icon: Flame, className: 'text-rose-700 dark:text-rose-300', statuses: ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT'], priorities: ['URGENT'] }]),
    ];
    // A card is lit only while the table shows exactly the tickets it counts.
    const { statuses, priorities } = list.filters;
    const shown = list.filterCount <= 2 && list.filterCount === Number(statuses.length > 0) + Number(priorities.length > 0)
        ? statCards.find((card) => sameValues(card.statuses, statuses) && sameValues(card.priorities ?? [], priorities))
        : undefined;
    const show = (card: StatCard) => {
        list.reset(card === shown ? {} : { statuses: card.statuses, priorities: card.priorities ?? [] });
        // On a phone the table can be below the screen, and a tap would seem to do nothing.
        const table = tickets.current;
        if (table && table.getBoundingClientRect().top > window.innerHeight * 0.75) {
            table.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        }
    };
    const fullList = writeTicketFilters({ ...list.filters, view: list.view, page: 1, limit: null });

    return (
        <div className="space-y-8">
            {error ? <div role="alert" className="rounded-lg border p-4">{t(error.message)}<Button className="ml-3" onClick={() => void refetch()}>{t('Try again')}</Button></div> : null}
            <PageHeader eyebrow={t('Overview')} title={t('Dashboard')} description={t('A snapshot of activity across {name}', { name: branding.shortApplicationName })}>
                <Button asChild><Link href="/tickets/new"><Plus className="mr-2 h-4 w-4" />{t('New Ticket')}</Link></Button>
            </PageHeader>

            <div role="group" aria-label={t('Show the tickets of one status')} className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
                {statCards.map((card, index) => (
                    <button key={card.label} type="button" aria-pressed={card === shown} aria-controls="dashboard-tickets" onClick={() => show(card)}
                        className={cn('animate-rise rounded-xl border bg-card p-4 text-left text-card-foreground shadow-sm max-lg:first:col-span-2 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:p-5', card === shown && 'border-primary bg-primary/5 hover:border-primary')}
                        style={{ '--i': index } as React.CSSProperties}>
                        <span className="flex items-center justify-between gap-2">
                            <span className="min-w-0">
                                <span className="block truncate text-xs font-medium text-muted-foreground sm:text-sm">{card.label}</span>{' '}
                                <span className={cn('mt-1 block text-2xl font-bold tabular-nums sm:text-3xl', card.className)}>{isLoading ? <span className="inline-block h-7 w-10 animate-pulse rounded bg-muted align-middle" /> : card.value}</span>
                            </span>
                            <span className="shrink-0 rounded-lg border bg-muted/40 p-2.5 lg:max-xl:hidden"><card.icon className={cn('h-5 w-5', card.className)} aria-hidden="true" /></span>
                        </span>
                    </button>
                ))}
            </div>

            {customLinks.length ? (
                <section className="space-y-2.5">
                    <h2 className="text-sm font-medium text-muted-foreground">{t('Quick Links')}</h2>
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-3">
                        {customLinks.map((link) => {
                            const content = (
                                <>
                                    {link.iconUrl ? <Image src={link.iconUrl} alt="" width={24} height={24} className="h-6 w-6 shrink-0 object-contain" unoptimized /> : <LinkIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                                    <span className="min-w-0 break-words">{link.title}</span>
                                </>
                            );
                            if (link.type === 'ticket_form') {
                                const params = new URLSearchParams({ queueId: link.queueId });
                                if (link.categoryId) params.set('categoryId', link.categoryId);
                                return <Link href={`/tickets/new?${params}`} key={`ticket_form:${link.queueId}:${link.categoryId ?? ''}`} className={linkClass}>{content}</Link>;
                            }
                            return <a href={link.url} target="_blank" rel="noopener noreferrer" key={`external:${link.url}`} className={linkClass}>{content}<ArrowUpRight className="hidden h-3.5 w-3.5 shrink-0 sm:block text-muted-foreground transition-colors group-hover:text-primary" aria-hidden="true" /></a>;
                        })}
                    </div>
                </section>
            ) : null}

            <Card id="dashboard-tickets" ref={tickets} className="scroll-mt-4 overflow-hidden border shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3 sm:px-4">
                    <CardTitle className="flex items-center gap-2 text-lg"><TrendingUp className="h-5 w-5 text-primary" aria-hidden="true" />{shown?.statuses.length ? shown.label : t('Recent Activity')}</CardTitle>
                    <div className="flex items-center gap-1">
                        <TicketFiltersButton list={list} columns={columns} />
                        <Button asChild variant="ghost" size="sm" className="text-primary"><Link href={`/tickets?${fullList}`}>{t('View all')}<ArrowRight className="ml-1 h-3.5 w-3.5" /></Link></Button>
                    </div>
                </div>
                <TicketTable list={list} columns={columns} empty={(
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                        <div className="mb-4 rounded-full border bg-muted/40 p-4"><Ticket className="h-7 w-7 text-muted-foreground" /></div>
                        <p className="text-lg font-medium">{t('No tickets yet')}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{t('Create your first ticket to get started')}</p>
                        <Button asChild size="sm" className="mt-4"><Link href="/tickets/new"><Plus className="mr-2 h-3.5 w-3.5" />{t('Create Ticket')}</Link></Button>
                    </div>
                )} />
            </Card>
        </div>
    );
}
