'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Mail, RefreshCw, Search } from 'lucide-react';
import type { EmailActivityItem, EmailActivityPage } from '@/app/api/email-activity/route';
import { FilterInput } from '@/components/tickets/ticket-filters';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { TableScroll } from '@/components/ui/table-scroll';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { emailEventLabels, emailProviderLabels, emailReasonLabels, emailStateLabels } from '@/lib/email-log-labels';
import { formatDateMinute, startOfDay } from '@/lib/dates';
import type { LogSortDirection } from '@/lib/log-filters';
import { logAriaSort, LogDateColumnFilter, LogSelectColumnFilter } from './log-column-filter';

const stateColors: Partial<Record<EmailActivityItem['state'], string>> = {
    SENDING: 'border-sky-600/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
    RETRYING: 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    ACCEPTED: 'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
    FAILED: 'border-destructive/30 bg-destructive/10 text-destructive',
    UNCERTAIN: 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
};
const historyStates = ['ACCEPTED', 'FAILED', 'SKIPPED', 'UNCERTAIN'] as const;
const queueStates = ['QUEUED', 'SENDING', 'RETRYING'] as const;
const providers = Object.entries(emailProviderLabels).map(([value, label]) => ({ value, label }));
const emptyFilters = { search: '', event: '', ticket: '', state: '', provider: '', dateFrom: '', dateTo: '' };
type View = 'queue' | 'history';
type SortColumn = 'date' | 'event' | 'ticket' | 'state' | 'provider';
type Sort = { column: SortColumn; direction: LogSortDirection };

export function EmailActivity() {
    const { language, t } = useLanguage();
    const [view, setView] = useRememberedState<View>('emails-view', 'history');
    const [page, setPage] = useState(1);
    const [filters, setFilters] = useRememberedState('emails', { history: emptyFilters, queue: emptyFilters });
    const [sorting, setSorting] = useState<Partial<Record<View, Sort>>>({});
    const appliedFilters = filters[view];
    const sort = sorting[view];
    const updateFilters = (change: Partial<typeof emptyFilters>) => {
        setPage(1);
        setFilters((current) => ({ ...current, [view]: { ...current[view], ...change } }));
    };
    const activity = useQuery<EmailActivityPage>({
        queryKey: ['email-activity', view, page, appliedFilters, sort],
        queryFn: async ({ signal }) => {
            const params = new URLSearchParams({ view, page: String(page) });
            if (sort) {
                params.set('sort', sort.column);
                params.set('direction', sort.direction);
            }
            const { dateFrom, dateTo, ...others } = appliedFilters;
            const from = dateFrom && startOfDay(dateFrom);
            const before = dateTo && startOfDay(dateTo, 1);
            if (from) params.set('createdFrom', from);
            if (before) params.set('createdBefore', before);
            for (const [key, value] of Object.entries(others)) {
                if (value) params.set(key, value);
            }
            const response = await fetch(`/api/email-activity?${params}`, { signal });
            if (!response.ok) throw new Error('Email activity unavailable');
            return response.json();
        },
        refetchInterval: view === 'queue' && page === 1 ? 10_000 : false,
    });

    const sortFor = (column: SortColumn) => ({
        direction: sort?.column === column ? sort.direction : !sort && column === 'date' ? view === 'history' ? 'desc' as const : 'asc' as const : undefined,
        date: column === 'date',
        onChange: (direction: LogSortDirection) => {
            setPage(1);
            setSorting((current) => ({ ...current, [view]: { column, direction } }));
        },
    });

    return (
        <Tabs value={view} onValueChange={(value) => { setView(value === 'history' ? 'history' : 'queue'); setPage(1); }}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <TabsList aria-label={t('Email log view')}>
                    <TabsTrigger value="history">{t('Delivery history')}</TabsTrigger>
                    <TabsTrigger value="queue">{t('Queue')}</TabsTrigger>
                </TabsList>
                <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" disabled={activity.isFetching} onClick={() => void activity.refetch()}>
                        <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />{t('Refresh')}
                    </Button>
                </div>
            </div>
            <TabsContent value={view} className="space-y-3">
                <p className="text-sm text-muted-foreground">{t(view === 'queue'
                    ? 'Messages are processed in scheduled order.'
                    : 'Provider acceptance confirms submission. Check your mail provider for mailbox delivery.')}</p>
                <Card className="overflow-hidden">
                    <div className="flex items-center gap-2 border-b p-3">
                        <div className="relative min-w-0 flex-1 sm:max-w-80">
                            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                            <FilterInput key={view} aria-label={t('Search the email log')} title={t('Ticket, event, status, provider, or reason')} placeholder={t('Search…')} maxLength={200} value={appliedFilters.search} onChange={(search) => updateFilters({ search })} className="pl-9" />
                        </div>
                        {Object.values(appliedFilters).some(Boolean) ? <Button variant="ghost" onClick={() => updateFilters(emptyFilters)}>{t('Clear filters')}</Button> : null}
                    </div>
                    <TableScroll>
                        <table className="w-full text-sm">
                            <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                                <tr>
                                    <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('event').direction)}><LogSelectColumnFilter
                                        label={t('Event')} allLabel={t('All events')} value={appliedFilters.event} sort={sortFor('event')}
                                        options={Object.entries(emailEventLabels).map(([value, label]) => ({ value, label: t(label) }))}
                                        onChange={(event) => updateFilters({ event })} /></th>
                                    <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('ticket').direction)}><LogSelectColumnFilter
                                        label={t('Ticket')} allLabel={t('All tickets')} value={appliedFilters.ticket} allowCustom sort={sortFor('ticket')}
                                        source={{ url: '/api/email-activity?options=tickets', toOptions: ({ tickets = [] }) => tickets.map((ticket) => ({ value: ticket, label: ticket })) }}
                                        onChange={(ticket) => updateFilters({ ticket })} /></th>
                                    <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('state').direction)}><LogSelectColumnFilter
                                        label={t('Status')} allLabel={t('All statuses')} value={appliedFilters.state} sort={sortFor('state')}
                                        options={(view === 'history' ? historyStates : queueStates).map((value) => ({ value, label: t(emailStateLabels[value]) }))}
                                        onChange={(state) => updateFilters({ state })} /></th>
                                    <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('provider').direction)}><LogSelectColumnFilter
                                        label={t('Provider')} allLabel={t('All providers')} value={appliedFilters.provider} options={providers} sort={sortFor('provider')}
                                        onChange={(provider) => updateFilters({ provider })} /></th>
                                    <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('date').direction)}><LogDateColumnFilter
                                        label={t(view === 'history' ? 'Date' : 'Next attempt')}
                                        from={appliedFilters.dateFrom} to={appliedFilters.dateTo}
                                        sort={sortFor('date')} onChange={(dateFrom, dateTo) => updateFilters({ dateFrom, dateTo })} /></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y">
                                {!activity.isError && activity.data?.items.map((item) => {
                                    const time = item.finishedAt ?? item.nextAttemptAt;
                                    const timeLabel = item.finishedAt ? 'Completed' : item.state === 'SENDING' ? 'Scheduled' : 'Next attempt';
                                    return (
                                        <tr key={item.id} className="align-top hover:bg-muted/20">
                                            <td className="px-4 py-3 font-medium">{t(emailEventLabels[item.event])}</td>
                                            <td className="whitespace-nowrap px-4 py-3">
                                                {item.ticket ? (
                                                    <Link className="inline-block break-all rounded-sm text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`/tickets/${item.ticket.id}`}>
                                                        {item.ticket.key}
                                                    </Link>
                                                ) : '—'}
                                            </td>
                                            <td className="space-y-1 px-4 py-3">
                                                <Badge variant="outline" className={stateColors[item.state]}>{t(emailStateLabels[item.state])}</Badge>
                                                {item.reason && <p className="text-xs text-muted-foreground">{t(emailReasonLabels[item.reason] ?? 'Delivery status unavailable')}</p>}
                                            </td>
                                            <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                                                {providers.find(({ value }) => value === item.provider)?.label ?? '—'}
                                            </td>
                                            <td className="space-y-1 whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                                                <p>{t(timeLabel)} · <time dateTime={time}>{formatDateMinute(time, language)}</time></p>
                                                <p>{t('Attempts: {count}', { count: item.attempts })}</p>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </TableScroll>
                    {activity.isError ? (
                        <div role="alert" className="flex flex-wrap items-center justify-center gap-3 p-8 text-sm text-destructive">
                            <p>{t('Email activity unavailable')}</p>
                            <Button variant="outline" onClick={() => void activity.refetch()}>{t('Try again')}</Button>
                        </div>
                    ) : activity.isPending ? <p role="status" className="p-8 text-center text-sm text-muted-foreground">{t('Loading…')}</p>
                        : !activity.data.items.length ? (
                            <EmptyState icon={Mail} className="rounded-none border-0">
                                {t(view === 'queue' && !Object.values(appliedFilters).some(Boolean) ? 'The email queue is empty.' : 'No email deliveries match this view.')}
                            </EmptyState>
                        ) : null}
                    {page > 1 || activity.data?.hasMore ? (
                        <nav aria-label={t('Email activity pagination')} className="flex items-center justify-end gap-2 border-t p-3 text-sm text-muted-foreground">
                            <span role="status">{t('Page {page}', { page })}</span>
                            <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>{t('Previous')}</Button>
                            <Button variant="outline" size="sm" disabled={!activity.data?.hasMore} onClick={() => setPage(page + 1)}>{t('Next')}</Button>
                        </nav>
                    ) : null}
                </Card>
            </TabsContent>
        </Tabs>
    );
}
