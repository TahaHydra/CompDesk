import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ListPagination } from '@/components/ui/list-pagination';
import { activeTotal, MAX_COMPARISON, durationLabel, type AgentPage, type AgentPerformance, type PerformanceReport } from '@/lib/statistics';
import { cn } from '@/lib/utils';

const measures = {
    active: 'Active tickets',
    answered: 'Tickets answered',
    replies: 'Public replies',
    resolved: 'Tickets resolved',
    responseSeconds: 'Median first reply',
    resolutionSeconds: 'Median resolution time',
} as const;
type Measure = keyof typeof measures;
type SortKey = Measure | 'name';
const keys = Object.keys(measures) as Measure[];

function value(agent: AgentPerformance, key: Measure) {
    return key === 'active' ? activeTotal(agent.active) : agent[key];
}

export type AgentPaging = { page: AgentPage; setPage: Dispatch<SetStateAction<AgentPage>>; busy: boolean };

export function AgentComparison({ data, page, setPage, busy }: { data: PerformanceReport } & AgentPaging) {
    const { t, language } = useLanguage();
    const [search, setSearch] = useState(page.q);
    const [selection, setSelection] = useState<string[]>([]);
    const onlySelected = page.selected.length > 0;
    const ascending = page.direction === 'asc';
    const date = new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
    const number = new Intl.NumberFormat(language).format;
    const rows = data.agents;
    const total = data.pagination?.total ?? 0;
    useEffect(() => {
        if (onlySelected && !selection.length) {
            setPage((old) => ({ ...old, page: 1, selected: [] }));
            return;
        }
        if (search.trim() === page.q) return;
        const timer = setTimeout(() => setPage((old) => ({ ...old, page: 1, q: search.trim() })), 250);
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
            <th key={key} scope="col" className="px-3 py-3 font-medium"
                aria-sort={!current ? 'none' : ascending ? 'ascending' : 'descending'}>
                <button type="button" className={cn('inline-flex items-center gap-1 hover:text-primary', current && 'text-primary')}
                    onClick={() => setPage({ ...page, page: 1, sort: key,
                        direction: (current ? !ascending : key === 'name' || key.endsWith('Seconds')) ? 'asc' : 'desc' })}>
                    {t(key === 'name' ? 'Agent' : measures[key])}
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </button>
            </th>
        );
    }

    return (
        <Card>
            <CardHeader className="gap-3">
                <div>
                    <CardTitle className="text-lg">{t('Compare agents')} · {number(total)}</CardTitle>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {date.formatRange(new Date(data.start), new Date(data.end))} · UTC · {t('Active work covers all dates.')}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Input className="sm:max-w-64" type="search" aria-label={t('Search agents')} placeholder={t('Search agents')}
                        value={search} maxLength={100} disabled={onlySelected} onChange={(event) => setSearch(event.target.value)} />
                    <Button variant="outline" aria-pressed={onlySelected} disabled={!selection.length}
                        onClick={() => { setPage({ ...page, page: 1, q: '', selected: onlySelected ? [] : selection }); setSearch(''); }}>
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
                    <thead className="hidden border-b bg-muted/35 text-xs text-muted-foreground lg:table-header-group">
                        <tr>{header('name')}{keys.map(header)}</tr>
                    </thead>
                    <tbody className="block divide-y lg:table-row-group">
                        {rows.map((agent) => (
                            <tr key={agent.id} className={cn('grid grid-cols-2 gap-3 p-5 hover:bg-muted/25 lg:table-row', selection.includes(agent.id) && 'bg-primary/5')}>
                                <th scope="row" className="col-span-2 text-left font-semibold lg:w-1/5 lg:max-w-60 lg:px-4 lg:py-4">
                                    <label className="flex cursor-pointer items-center gap-2">
                                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={selection.includes(agent.id)}
                                            disabled={busy || (selection.length >= MAX_COMPARISON && !selection.includes(agent.id))}
                                            onChange={(event) => {
                                                const next = event.target.checked ? [...selection, agent.id] : selection.filter((id) => id !== agent.id);
                                                setSelection(next);
                                                if (onlySelected) setPage({ ...page, page: Math.min(page.page, Math.max(1, Math.ceil(next.length / page.limit))), selected: next });
                                            }} />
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
                                            <span className="font-semibold">{sample === null ? number(count ?? 0) : durationLabel(count, language)}</span>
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
