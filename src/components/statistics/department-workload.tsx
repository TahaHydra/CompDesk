import Link from 'next/link';
import { ArrowUpRight, Clock, Inbox, Ticket, TrendingUp } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { activeTotal, periodParams, ticketListHref, type DepartmentReport, type Period, type Workload } from '@/lib/statistics';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { Metric } from './metric';

const pending = (row: Workload) => row.active.PENDING_AGENT + row.active.PENDING_USER;
const active = (row: Workload) => activeTotal(row.active);
const unassigned = (row: Workload) => row.unassigned;
const escalated = (row: Workload) => row.escalated;

const COLUMNS = [
    { label: 'Active tickets', get: active, status: 'active' },
    { label: 'New and open', get: (row: Workload) => row.active.NEW + row.active.OPEN, status: 'NEW,OPEN' },
    { label: 'Pending', get: pending, status: 'pending' },
    { label: 'Unassigned', get: unassigned, status: 'active', unassigned: true },
    { label: 'Escalated', get: escalated },
] as const;

export function DepartmentWorkload({ data, period }: { data: DepartmentReport; period: Period }) {
    const { t, language } = useLanguage();
    const { mode } = useStatusMode();
    const heading = (label: string) => label === 'New and open' && mode === 'standard' ? t('New and in progress') : t(label);
    const number = new Intl.NumberFormat(language).format;
    const rows = [...data.departments].sort((a, b) => active(b) - active(a));
    const sum = (getValue: (row: Workload) => number) => number(rows.reduce((total, row) => total + getValue(row), 0));
    const peak = rows.length ? active(rows[0]) : 0;

    return (
        <>
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                <Metric icon={Ticket} title={t('Active tickets')} value={sum(active)} note={t('Across all dates')} />
                <Metric icon={Inbox} title={t('Unassigned')} value={sum(unassigned)} note={t('Active without an assignee')} />
                <Metric icon={Clock} title={t('Pending')} value={sum(pending)} note={t('Waiting for a reply')} />
                <Metric icon={TrendingUp} title={t('Escalated')} value={sum(escalated)} note={t('Active after escalation')} />
            </div>
            <Card>
                <CardHeader>
                    <CardTitle className="text-lg">{t('Department workload')}</CardTitle>
                    <p className="text-sm text-muted-foreground">{t('Select a department for its trends or a linked count to view those tickets.')}</p>
                </CardHeader>
                <CardContent className="px-0 pb-2">
                    <table className="block w-full text-sm lg:table">
                        <thead className="hidden border-b bg-muted/35 text-xs font-semibold uppercase tracking-wide text-muted-foreground lg:table-header-group">
                            <tr>
                                <th scope="col" className="px-5 py-3 text-left">{t('Department')}</th>
                                {COLUMNS.map(({ label }) => <th key={label} scope="col" className="px-4 py-3 text-right">{heading(label)}</th>)}
                            </tr>
                        </thead>
                        <tbody className="block divide-y lg:table-row-group">
                            {rows.map((row) => (
                                <tr key={row.id} className="grid grid-cols-2 gap-x-4 gap-y-3 px-5 py-4 hover:bg-muted/25 lg:table-row">
                                    <th scope="row" className="col-span-2 text-left font-semibold lg:w-1/3 lg:max-w-64 lg:px-5 lg:py-4">
                                        <Link href={'/statistics?' + periodParams(period) + '&queueId=' + encodeURIComponent(row.id)}
                                            className="inline-flex max-w-full items-center gap-1 break-words text-primary hover:underline">
                                            <span className="min-w-0 [overflow-wrap:anywhere]">{row.name}</span>
                                            <ArrowUpRight className="h-4 w-4 shrink-0" />
                                        </Link>
                                        <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                                            <div className="h-full rounded-full bg-primary" style={{ width: (peak ? active(row) / peak * 100 : 0) + '%' }} />
                                        </div>
                                    </th>
                                    {COLUMNS.map((column) => {
                                        const count = number(column.get(row));
                                        return (
                                            <td key={column.label} className="tabular-nums lg:px-4 lg:py-4 lg:text-right">
                                                <span className="block text-xs text-muted-foreground lg:hidden">{heading(column.label)}</span>
                                                {'status' in column ? (
                                                    <Link href={ticketListHref(data.view, column.status, row.id, 'unassigned' in column)}
                                                        aria-label={[row.name, heading(column.label), count].join(', ')}
                                                        className="inline-block py-1 font-semibold text-primary underline decoration-primary/30 underline-offset-4 hover:decoration-primary">
                                                        {count}
                                                    </Link>
                                                ) : count}
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </CardContent>
            </Card>
        </>
    );
}
