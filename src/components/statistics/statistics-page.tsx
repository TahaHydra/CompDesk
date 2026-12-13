'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FIRST_AGENT_PAGE, FIRST_REPORT_YEAR, PERIODS, periodParams, reportPeriod, type DepartmentReport, type Overview, type PerformanceReport } from '@/lib/statistics';
import { cn } from '@/lib/utils';
import { TicketOverview } from './ticket-overview';
import { DepartmentWorkload } from './department-workload';
import { Performance } from './performance';

const scopeLabels = {
    USER: 'Only tickets you requested.',
    AGENT: 'Tickets in departments where you are an agent.',
    ADMIN: 'Tickets in departments you administer or work in as an agent.',
    SUPER_ADMIN: 'Tickets across all departments.',
};

type Statistics = Overview | DepartmentReport | PerformanceReport;
const pages = {
    overview: { path: '/statistics', label: 'Overview' },
    departments: { path: '/statistics/departments', label: 'Departments' },
    personal: { path: '/statistics/personal', label: 'My performance' },
    agents: { path: '/statistics/agents', label: 'Compare agents' },
};

export function StatisticsPage({ report }: { report: Statistics['report'] }) {
    const { data: session } = useSession();
    const params = useSearchParams();
    // Keep results during paging only within this viewer, access scope and period.
    const scope = JSON.stringify([session?.user.id, session?.user.role, session?.user.groupIds, report, params.toString()]);
    return <Report key={scope} report={report} />;
}

function Report({ report }: { report: Statistics['report'] }) {
    const { t } = useLanguage();
    const { data: session } = useSession();
    const role = session?.user.role;
    const router = useRouter();
    const params = useSearchParams();
    const period = reportPeriod(params) ?? 30;
    const thisYear = new Date().getUTCFullYear();
    const [page, setPage] = useState(FIRST_AGENT_PAGE);
    const queueId = params.get('queueId') || undefined;
    const manager = role === 'ADMIN' || role === 'SUPER_ADMIN';
    const tabs: Statistics['report'][] = ['overview', 'departments', 'personal'];
    if (manager) tabs.push('agents');
    const description = report === 'personal' ? 'Your public replies, resolutions and current assignments.'
        : report === 'agents' ? (role === 'SUPER_ADMIN' ? 'Staff performance across all departments.' : 'Agent performance in departments you manage.')
            : role ? scopeLabels[role] : undefined;
    const filters = periodParams(period);
    if (queueId) filters.set('queueId', queueId);
    const api = report === 'departments' ? new URLSearchParams() : new URLSearchParams(filters);
    api.set('report', report);
    if (report === 'agents') {
        api.set('page', String(page.page));
        api.set('limit', String(page.limit));
        api.set('sort', page.sort);
        api.set('direction', page.direction);
        if (page.activity && page.activity !== 'all') api.set('activity', page.activity);
        if (page.q) api.set('q', page.q);
        if (page.selected.length) api.set('selected', page.selected.join(','));
    }
    const query = api.toString();
    const path = pages[report].path;
    const { data, error, isFetching, refetch } = useQuery<Statistics>({
        queryKey: ['statistics', session?.user.id, role, session?.user.groupIds, query],
        enabled: Boolean(session?.user.id && role),
        placeholderData: report === 'agents' ? keepPreviousData : undefined,
        gcTime: 0,
        staleTime: 0,
        retry: false,
        queryFn: async ({ signal }) => {
            const response = await fetch('/api/statistics?' + query, { signal, cache: 'no-store' });
            if (!response.ok) throw new Error('Unable to load statistics');
            const result = await response.json();
            if (result?.report !== report || !Array.isArray(result.departments)) throw new Error('Invalid statistics');
            return result;
        },
    });

    function selectDepartment(id: string) {
        if (id === 'all') filters.delete('queueId');
        else filters.set('queueId', id);
        router.replace(path + '?' + filters, { scroll: false });
    }

    function periodHref(next: typeof period) {
        const target = periodParams(next);
        if (queueId) target.set('queueId', queueId);
        return path + '?' + target;
    }

    return (
        <div className="space-y-6">
            <PageHeader className="flex-row items-start" title={t('Statistics')} description={description ? t(description) : undefined}>
                <Button variant="outline" size="icon" aria-label={t('Refresh')} title={t('Refresh')} disabled={isFetching} onClick={() => void refetch()}>
                    <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
                </Button>
            </PageHeader>

            {role && role !== 'USER' && (
                <nav aria-label={t('Statistics')} className={cn('grid rounded-lg bg-muted p-1 text-sm font-medium sm:inline-flex sm:flex-wrap', manager ? 'grid-cols-2' : 'grid-cols-3')}>
                    {tabs.map((tab) => {
                        // A department visible in the inbox may be outside management scope.
                        const target = new URLSearchParams(filters);
                        if (tab === 'agents' && report !== 'agents' && role === 'ADMIN') target.delete('queueId');
                        return (
                            <Link key={tab} href={pages[tab].path + '?' + target} aria-current={report === tab ? 'page' : undefined}
                                className={cn('flex min-w-0 items-center justify-center rounded-md px-1 py-2 text-center text-xs [overflow-wrap:anywhere] sm:px-3 sm:text-sm',
                                    report === tab ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                                {t(pages[tab].label)}
                            </Link>
                        );
                    })}
                </nav>
            )}

            {report !== 'departments' && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Reporting period')}>
                        <div className="inline-flex flex-wrap rounded-lg border bg-card p-1">
                        {PERIODS.map((days) => (
                            <Button key={days} size="sm" variant={days === period ? 'default' : 'ghost'} asChild>
                                <Link scroll={false} replace href={periodHref(days)}
                                    aria-current={days === period ? 'true' : undefined}>
                                    {t('{count} days', { count: days })}
                                </Link>
                            </Button>
                        ))}
                        </div>
                        <Select value={typeof period === 'number' ? '' : String(period.year)}
                            onValueChange={(year) => router.replace(periodHref({ year: Number(year) }), { scroll: false })}>
                            <SelectTrigger aria-label={t('Calendar year')} className="w-44">
                                <SelectValue placeholder={t('Calendar year')} />
                            </SelectTrigger>
                            <SelectContent>
                                {Array.from({ length: thisYear - FIRST_REPORT_YEAR + 1 }, (_, index) => thisYear - index).map((year) => (
                                    <SelectItem key={year} value={String(year)}>{year}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    {!error && data && data.departments.length > 0 && (
                        <Select value={queueId ?? 'all'} onValueChange={selectDepartment}>
                            <SelectTrigger aria-label={t('Department')} className="sm:w-80"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">{t(report === 'agents' && role === 'ADMIN' ? 'All managed departments' : 'All visible departments')}</SelectItem>
                                {data.departments.map((dept) => <SelectItem key={dept.id} value={dept.id}>{dept.name}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    )}
                </div>
            )}

            {error ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border p-5 text-sm">
                    {t('Unable to load statistics')}
                    <Button variant="outline" onClick={() => void refetch()}>{t('Try again')}</Button>
                    {queueId && <Button asChild variant="ghost"><Link href={path}>{t('Clear filters')}</Link></Button>}
                </div>
            ) : !data ? (
                <div role="status" className="space-y-5">
                    <span className="sr-only">{t('Loading…')}</span>
                    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                        {Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-32 animate-pulse rounded-xl bg-muted" />)}
                    </div>
                    <div className="h-80 animate-pulse rounded-xl bg-muted" />
                </div>
            ) : role !== 'USER' && !data.departments.length ? (
                <p className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
                    {t(report === 'agents' && role === 'ADMIN' ? 'You do not manage any departments.' : 'No departments available')}
                </p>
            ) : data.report === 'overview' ? (
                <TicketOverview key={query} data={data} queueId={queueId} />
            ) : data.report === 'departments' ? (
                <DepartmentWorkload data={data} period={period} />
            ) : (
                <Performance data={data} queueId={queueId} paging={{ page, setPage, busy: isFetching, query }} />
            )}
        </div>
    );
}
