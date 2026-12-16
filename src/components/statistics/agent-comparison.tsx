import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, ListFilter, Search } from 'lucide-react';
import { initials } from '@/components/people/person-name';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ListPagination } from '@/components/ui/list-pagination';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
    ACTIVITY_FILTERS, AGENT_MEASURES as measures, activeTotal, MAX_COMPARISON, durationLabel,
    type AgentActivity, type AgentPage, type AgentPerformance, type PerformanceReport,
} from '@/lib/statistics';
import { cn } from '@/lib/utils';
import { AgentExportMenu } from './agent-export-menu';

type Measure = keyof typeof measures;
type SortKey = Measure | 'name';
const keys = Object.keys(measures) as Measure[];

function value(agent: AgentPerformance, key: Measure) {
    return key === 'active' ? activeTotal(agent.active) : agent[key];
}

export type AgentPaging = { page: AgentPage; setPage: Dispatch<SetStateAction<AgentPage>>; busy: boolean; query: string };

export function AgentComparison({ data, page, setPage, busy, query }: { data: PerformanceReport } & AgentPaging) {
    const { t, language } = useLanguage();
    const [search, setSearch] = useState(page.q);
    const [selection, setSelection] = useState<string[]>([]);
    const onlySelected = page.selected.length > 0;
    const ascending = page.direction === 'asc';
    const date = new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
    const number = new Intl.NumberFormat(language).format;
    const rows = data.agents;
    const total = data.pagination?.total ?? 0;
    const maxActive = data.pagination?.maxActive ?? 0;
    useEffect(() => {
        if (onlySelected && !selection.length) {
            setPage((old) => ({ ...old, page: 1, selected: [] }));
            return;
        }
        if (search.trim() === page.q) return;
        // Each search recomputes the report, so wait until typing pauses.
        const timer = setTimeout(() => setPage((old) => ({ ...old, page: 1, q: search.trim() })), 400);
        return () => clearTimeout(timer);
    }, [search, page.q, onlySelected, selection.length, setPage]);

    useEffect(() => {
        const pages = Math.max(1, Math.ceil(total / page.limit));
        if (!busy && page.page > pages) setPage((old) => ({ ...old, page: pages }));
    }, [page.page, page.limit, total, busy, setPage]);

    function header(key: SortKey) {
        const current = page.sort === key;
        const Icon = !current ? ArrowUpDown : ascending ? ArrowUp : ArrowDown;
        return (
            <th key={key} scope="col" className={cn('px-3 py-3 font-semibold', key === 'name' && 'pl-6 text-left')}
                aria-sort={!current ? 'none' : ascending ? 'ascending' : 'descending'}>
                <button type="button" className={cn('inline-flex items-center gap-1 rounded-sm uppercase tracking-wide hover:text-primary', current && 'text-primary')}
                    onClick={() => setPage({ ...page, page: 1, sort: key,
                        direction: (current ? !ascending : key === 'name' || key.endsWith('Seconds')) ? 'asc' : 'desc' })}>
                    {t(key === 'name' ? 'Agent' : measures[key])}
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', !current && 'opacity-60')} aria-hidden />
                </button>
            </th>
        );
    }

    return (
        <Card>
            <CardHeader className="gap-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <CardTitle className="flex items-center gap-2">
                            {t('Compare agents')}
                            <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-sm font-medium tabular-nums text-primary">{number(total)}</span>
                        </CardTitle>
                        <p className="mt-1 text-sm text-muted-foreground">
                            {date.formatRange(new Date(data.start), new Date(data.end))} · {t('Active work covers all dates.')}
                        </p>
                    </div>
                    <AgentExportMenu query={query} total={total} selection={selection} onlySelected={onlySelected}
                        disabled={busy || search.trim() !== page.q} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-full sm:w-64">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                        <Input className="pl-9" type="search" aria-label={t('Search agents')} placeholder={t('Search agents')}
                            value={search} maxLength={100} disabled={onlySelected} onChange={(event) => setSearch(event.target.value)} />
                    </div>
                    <Select value={page.activity ?? 'all'} disabled={onlySelected}
                        onValueChange={(activity: AgentActivity) => setPage({ ...page, page: 1, activity })}>
                        <SelectTrigger aria-label={t('Filter by activity')} className="gap-2 sm:w-auto sm:min-w-48">
                            <ListFilter className="h-4 w-4 text-muted-foreground" aria-hidden />
                            <span className="mr-auto"><SelectValue /></span>
                        </SelectTrigger>
                        <SelectContent>
                            {Object.entries(ACTIVITY_FILTERS).map(([key, label]) => <SelectItem key={key} value={key}>{t(label)}</SelectItem>)}
                        </SelectContent>
                    </Select>
                    <Button variant="outline" aria-pressed={onlySelected} disabled={!selection.length}
                        onClick={() => { setPage({ ...page, page: 1, q: '', activity: 'all', selected: onlySelected ? [] : selection }); setSearch(''); }}>
                        {onlySelected ? t('Show all agents') : t('Compare selected ({count})', { count: selection.length })}
                    </Button>
                    {selection.length > 0 && (
                        <Button variant="ghost" onClick={() => { setSelection([]); setPage({ ...page, page: 1, selected: [] }); }}>{t('Clear selection')}</Button>
                    )}
                </div>
                {selection.length === MAX_COMPARISON && <p className="text-sm text-muted-foreground">{t('Compare up to {count} agents at a time.', { count: MAX_COMPARISON })}</p>}
            </CardHeader>
            <CardContent className="px-0 pb-2" aria-busy={busy}>
                <table className="block w-full text-sm lg:table">
                    <thead className="hidden border-y bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground lg:table-header-group">
                        <tr>{header('name')}{keys.map(header)}</tr>
                    </thead>
                    <tbody className="block divide-y lg:table-row-group">
                        {rows.map((agent) => (
                            <tr key={agent.id} className={cn('grid grid-cols-2 gap-3 p-5 transition-colors lg:table-row',
                                selection.includes(agent.id) ? 'bg-primary/5 shadow-[inset_3px_0_0_hsl(var(--primary))]' : 'hover:bg-muted/40')}>
                                <th scope="row" className="col-span-2 text-left font-semibold lg:w-[23%] lg:max-w-72 lg:py-4 lg:pl-6 lg:pr-3">
                                    <label className="flex cursor-pointer items-center gap-3">
                                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={selection.includes(agent.id)}
                                            disabled={busy || (selection.length >= MAX_COMPARISON && !selection.includes(agent.id))}
                                            onChange={(event) => {
                                                const next = event.target.checked ? [...selection, agent.id] : selection.filter((id) => id !== agent.id);
                                                setSelection(next);
                                                if (onlySelected) setPage({ ...page, page: Math.min(page.page, Math.max(1, Math.ceil(next.length / page.limit))), selected: next });
                                            }} />
                                        <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full border bg-muted text-xs font-medium text-muted-foreground">
                                            {initials(agent.name)}
                                        </span>
                                        <span className="min-w-0 [overflow-wrap:anywhere]">
                                            {agent.name}
                                            {agent.hint && <span className="block font-mono text-xs font-normal text-muted-foreground">#{agent.hint}</span>}
                                        </span>
                                    </label>
                                </th>
                                {keys.map((key) => {
                                    const count = value(agent, key);
                                    const sample = key === 'responseSeconds' ? agent.responses : key === 'resolutionSeconds' ? agent.resolutions : null;
                                    return (
                                        <td key={key} className="tabular-nums lg:px-3 lg:py-4 lg:text-center">
                                            <span className="block text-xs text-muted-foreground lg:hidden">{t(measures[key])}</span>
                                            {key === 'active' ? (
                                                <span className="inline-flex items-center gap-2 font-semibold"
                                                    title={t('Highest active count in these results · {count}', { count: number(maxActive) })}>
                                                    <span aria-hidden className="h-1.5 w-12 overflow-hidden rounded-full bg-muted">
                                                        <span className="block h-full rounded-full bg-indigo-500 dark:bg-indigo-400"
                                                            style={{ width: maxActive ? (count ?? 0) / maxActive * 100 + '%' : '0%' }} />
                                                    </span>
                                                    <span className={count ? 'text-indigo-700 dark:text-indigo-300' : 'text-muted-foreground'}>{number(count ?? 0)}</span>
                                                </span>
                                            ) : key === 'resolved' && !!count ? (
                                                <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-500/10 px-2 py-0.5 font-semibold text-teal-700 dark:text-teal-300">
                                                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />{number(count)}
                                                </span>
                                            ) : (
                                                <span className={cn('font-medium', (count === null || (!count && sample === null)) && 'text-muted-foreground')}>
                                                    {sample === null ? number(count ?? 0) : durationLabel(count, language)}
                                                </span>
                                            )}
                                            {sample !== null && <span className="block text-xs text-muted-foreground">
                                                {sample ? t('Sample size · {count}', { count: number(sample) }) : t('No recorded times')}
                                            </span>}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
                {!rows.length && <p className="p-6 text-center text-sm text-muted-foreground">{t('No matches')}</p>}
                <div className="border-t px-5 pb-2 pt-4 empty:hidden sm:px-6">
                    <ListPagination page={page.page} limit={page.limit} total={total} busy={busy}
                        onChange={(next, limit) => setPage({ ...page, page: next, limit })} />
                </div>
            </CardContent>
        </Card>
    );
}
