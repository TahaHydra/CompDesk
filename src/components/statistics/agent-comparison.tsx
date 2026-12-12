import { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { activeTotal, agentNameHints, durationLabel, type AgentPerformance, type PerformanceReport } from '@/lib/statistics';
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

export function AgentComparison({ data }: { data: PerformanceReport }) {
    const { t, language } = useLanguage();
    const [search, setSearch] = useState('');
    const [selection, setSelection] = useState<string[]>([]);
    const [onlySelected, setOnlySelected] = useState(false);
    const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: 'name', ascending: true });
    const date = new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
    const number = new Intl.NumberFormat(language).format;
    const hints = agentNameHints(data.agents);
    const matches = data.agents.filter((agent) => onlySelected
        ? selection.includes(agent.id)
        : agent.name.toLocaleLowerCase(language).includes(search.trim().toLocaleLowerCase(language)));
    const rows = matches.sort((a, b) => {
        const direction = sort.ascending ? 1 : -1;
        if (sort.key === 'name') return direction * a.name.localeCompare(b.name, language);
        const left = value(a, sort.key);
        const right = value(b, sort.key);
        if (left === null || right === null) return Number(left === null) - Number(right === null);
        return (left - right) * direction;
    });

    function header(key: SortKey) {
        const current = sort.key === key;
        const Icon = !current ? ArrowUpDown : sort.ascending ? ArrowUp : ArrowDown;
        return (
            <th key={key} scope="col" className="px-3 py-3 font-medium"
                aria-sort={!current ? 'none' : sort.ascending ? 'ascending' : 'descending'}>
                <button type="button" className={cn('inline-flex items-center gap-1 hover:text-primary', current && 'text-primary')}
                    onClick={() => setSort({ key, ascending: current ? !sort.ascending : key === 'name' || key.endsWith('Seconds') })}>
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
                    <CardTitle className="text-lg">{t('Compare agents')}</CardTitle>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {date.formatRange(new Date(data.start), new Date(data.end))} · UTC · {t('Active work covers all dates.')}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Input className="sm:max-w-64" type="search" aria-label={t('Search agents')} placeholder={t('Search agents')}
                        value={onlySelected ? '' : search} disabled={onlySelected} onChange={(event) => setSearch(event.target.value)} />
                    <Button variant="outline" aria-pressed={onlySelected} disabled={!selection.length}
                        onClick={() => { setOnlySelected(!onlySelected); setSearch(''); }}>
                        {onlySelected ? t('Show all agents') : t('Compare selected ({count})', { count: selection.length })}
                    </Button>
                    {selection.length > 0 && (
                        <Button variant="ghost" onClick={() => { setSelection([]); setOnlySelected(false); }}>{t('Clear selection')}</Button>
                    )}
                </div>
            </CardHeader>
            <CardContent className="px-0 pb-2">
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
                                            onChange={(event) => {
                                                const next = event.target.checked ? [...selection, agent.id] : selection.filter((id) => id !== agent.id);
                                                setSelection(next);
                                                if (!next.length) setOnlySelected(false);
                                            }} />
                                        <span className="min-w-0 [overflow-wrap:anywhere]">
                                            {agent.name}
                                            {hints.has(agent.id) && <span className="block font-mono text-xs font-normal text-muted-foreground">#{hints.get(agent.id)}</span>}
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
            </CardContent>
        </Card>
    );
}
