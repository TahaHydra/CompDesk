'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { EmailActivityItem, EmailActivityPage } from '@/app/api/email-activity/route';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { emailEventLabels, emailProviderLabels, emailReasonLabels, emailStateLabels } from '@/lib/email-log-labels';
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
    const [search, setSearch] = useRememberedState('emails-search', { history: '', queue: '' });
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
            for (const [key, value] of Object.entries(appliedFilters)) {
                if (value) params.set(key, value);
            }
            const response = await fetch(`/api/email-activity?${params}`, { signal });
            if (!response.ok) throw new Error('Email activity unavailable');
            return response.json();
        },
        refetchInterval: view === 'queue' && page === 1 ? 10_000 : false,
    });
    const date = new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
    });

    const sortFor = (column: SortColumn) => ({
        direction: sort?.column === column ? sort.direction : undefined,
        date: column === 'date',
        onChange: (direction?: LogSortDirection) => {
            setPage(1);
            setSorting((current) => ({ ...current, [view]: direction ? { column, direction } : undefined }));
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
                    {Object.values(appliedFilters).some(Boolean) && (
                        <Button variant="ghost" size="sm" onClick={() => {
                            setSearch((current) => ({ ...current, [view]: '' }));
                            updateFilters(emptyFilters);
                        }}>{t('Clear filters')}</Button>
                    )}
                    <Button variant="outline" size="sm" disabled={activity.isFetching} onClick={() => void activity.refetch()}>
                        <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />{t('Refresh')}
                    </Button>
                </div>
            </div>
            <TabsContent value={view} className="space-y-3">
                <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
                    event.preventDefault();
                    updateFilters({ search: search[view].trim() });
                }}>
                    <Label htmlFor="email-log-search" className="sr-only">{t('Search')}</Label>
                    <Input type="search" id="email-log-search" className="w-full sm:max-w-sm" value={search[view]} maxLength={200}
                        placeholder={t('Ticket, event, status, provider, or reason')}
                        onChange={(event) => setSearch((current) => ({ ...current, [view]: event.target.value }))} />
                    <Button type="submit" size="sm" variant="outline">{t('Search')}</Button>
                </form>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm text-muted-foreground">{t(view === 'queue'
                        ? 'Messages are processed in scheduled order.'
                        : 'Provider acceptance confirms submission. Check your mail provider for mailbox delivery.')}</p>
                    <nav aria-label={t('Email activity pagination')} className="flex flex-wrap items-center gap-2">
                        <span className="text-sm text-muted-foreground">{t('Page {page}', { page })}</span>
                        <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />{t('Previous')}</Button>
                        <Button variant="outline" size="sm" disabled={!activity.data?.hasMore} onClick={() => setPage(page + 1)}>{t('Next')}<ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" /></Button>
                    </nav>
                </div>
                <Card className="border shadow-sm">
                    <CardContent className="overflow-x-auto p-0">
                        <table className="w-full text-sm">
                            <thead className="border-b bg-muted/40 text-left text-muted-foreground">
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
                                    <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('date').direction ?? (!sort ? (view === 'history' ? 'desc' : 'asc') : undefined))}><LogDateColumnFilter
                                        label={t(view === 'history' ? 'Date (UTC)' : 'Next attempt (UTC)')}
                                        from={appliedFilters.dateFrom} to={appliedFilters.dateTo}
                                        sort={sortFor('date')} onChange={(dateFrom, dateTo) => updateFilters({ dateFrom, dateTo })} /></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y">
                                {(activity.isError || !activity.data?.items.length) && (
                                    <tr><td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                                        {activity.isError ? (
                                            <div role="alert" className="flex flex-wrap items-center justify-center gap-3">
                                                <p>{t('Email activity unavailable')}</p>
                                                <Button variant="outline" size="sm" onClick={() => void activity.refetch()}>{t('Try again')}</Button>
                                            </div>
                                        ) : <span role="status">{t(activity.isPending ? 'Loading…'
                                            : view === 'queue' && !Object.values(appliedFilters).some(Boolean)
                                                ? 'The email queue is empty.' : 'No email deliveries match this view.')}</span>}
                                    </td></tr>
                                )}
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
                                                <p>{t(timeLabel)} · <time dateTime={time}>{date.format(new Date(time))}</time></p>
                                                <p>{t('Attempts: {count}', { count: item.attempts })}</p>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </CardContent>
                </Card>
            </TabsContent>
        </Tabs>
    );
}
