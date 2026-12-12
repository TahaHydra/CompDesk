'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PERIODS, type DepartmentReport, type Overview } from '@/lib/statistics';
import { cn } from '@/lib/utils';
import { TicketOverview } from './ticket-overview';
import { DepartmentWorkload } from './department-workload';

const scopeLabels = {
    USER: 'Only tickets you requested.',
    AGENT: 'Tickets in departments where you are an agent.',
    ADMIN: 'Tickets in departments you administer or work in as an agent.',
    SUPER_ADMIN: 'Tickets across all departments.',
};

type Statistics = Overview | DepartmentReport;

export function StatisticsPage({ report }: { report: Statistics['report'] }) {
    const { t } = useLanguage();
    const { data: session } = useSession();
    const role = session?.user.role;
    const router = useRouter();
    const params = useSearchParams();
    const days = PERIODS.find((period) => String(period) === params.get('days')) ?? 30;
    const queueId = params.get('queueId') || undefined;
    const overview = report === 'overview';
    const filters = new URLSearchParams({ days: String(days) });
    if (queueId) filters.set('queueId', queueId);
    const query = overview ? filters.toString() : 'report=departments';
    const { data, error, isFetching, refetch } = useQuery<Statistics>({
        queryKey: ['statistics', session?.user.id, role, query],
        enabled: Boolean(session?.user.id && role),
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
        router.replace('/statistics?' + filters, { scroll: false });
    }

    return (
        <div className="space-y-6">
            <PageHeader title={t('Statistics')} description={role ? t(scopeLabels[role]) : undefined}>
                {role && role !== 'USER' && (
                    <nav aria-label={t('Statistics')} className="inline-flex rounded-lg bg-muted p-1 text-sm font-medium">
                        {(['overview', 'departments'] as const).map((page) => (
                            <Link key={page} href={(page === 'overview' ? '/statistics?' : '/statistics/departments?') + filters}
                                aria-current={report === page ? 'page' : undefined}
                                className={cn('rounded-md px-3 py-1.5', report === page ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                                {t(page === 'overview' ? 'Overview' : 'Departments')}
                            </Link>
                        ))}
                    </nav>
                )}
                <Button variant="outline" size="icon" aria-label={t('Refresh')} title={t('Refresh')} disabled={isFetching} onClick={() => void refetch()}>
                    <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
                </Button>
            </PageHeader>

            {overview && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex rounded-lg border bg-card p-1" role="group" aria-label={t('Reporting period')}>
                        {PERIODS.map((period) => (
                            <Button key={period} size="sm" variant={days === period ? 'default' : 'ghost'} asChild>
                                <Link scroll={false} replace href={'/statistics?' + new URLSearchParams({ ...Object.fromEntries(filters), days: String(period) })}
                                    aria-current={days === period ? 'true' : undefined}>
                                    {t('{count} days', { count: period })}
                                </Link>
                            </Button>
                        ))}
                    </div>
                    {!error && data?.report === 'overview' && data.departments.length > 0 && (
                        <Select value={queueId ?? 'all'} onValueChange={selectDepartment}>
                            <SelectTrigger aria-label={t('Department')} className="sm:w-64"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">{t('All visible departments')}</SelectItem>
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
                    {queueId && <Button asChild variant="ghost"><Link href="/statistics">{t('Clear filters')}</Link></Button>}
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
                <p className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">{t('No departments available')}</p>
            ) : data.report === 'overview' ? (
                <TicketOverview key={query} data={data} queueId={queueId} />
            ) : (
                <DepartmentWorkload data={data} days={days} />
            )}
        </div>
    );
}
