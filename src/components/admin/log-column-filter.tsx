'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ListFilter } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { LogSortDirection } from '@/lib/log-filters';
import { cn } from '@/lib/utils';

export type LogColumnSort = {
    direction?: LogSortDirection;
    onChange: (direction?: LogSortDirection) => void;
    date?: boolean;
};

export function logAriaSort(direction?: LogSortDirection) {
    return direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined;
}

export function LogColumnFilter({ label, active, sort, onApply, onClear, children }: {
    label: string;
    active: boolean;
    sort?: LogColumnSort;
    onApply: (fields: FormData) => string | void;
    onClear: () => void;
    children: ReactNode;
}) {
    const { t } = useLanguage();
    const [open, setOpen] = useState(false);
    const [error, setError] = useState('');
    const content = useRef<HTMLDivElement>(null);
    const title = t('Filter by {column}', { column: label });
    const Icon = sort?.direction === 'asc' ? ArrowUp : sort?.direction === 'desc' ? ArrowDown : ListFilter;

    return (
        <Popover open={open} onOpenChange={(next) => { setOpen(next); setError(''); }}>
            <PopoverTrigger asChild>
                <button type="button" aria-label={active ? t('{filter} (filter applied)', { filter: title }) : title}
                    className={cn('inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded px-2 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', active && 'bg-primary/10 text-primary')}>
                    {label}<Icon className="h-4 w-4" aria-hidden="true" />
                </button>
            </PopoverTrigger>
            <PopoverContent ref={content} align="start" aria-label={title} className="max-w-[calc(100vw-2rem)]"
                onOpenAutoFocus={(event) => {
                    const input = content.current?.querySelector<HTMLInputElement>('input:not([type=hidden])');
                    if (input) { event.preventDefault(); input.focus(); }
                }}>
                {sort && (
                    <div className="mb-3 grid gap-1 border-b pb-3" role="group" aria-label={t('Sort {column}', { column: label })}>
                        {(['asc', 'desc'] as const).map((direction) => {
                            const SortIcon = direction === 'asc' ? ArrowUp : ArrowDown;
                            const label = sort.date
                                ? direction === 'asc' ? 'Oldest first' : 'Newest first'
                                : direction === 'asc' ? 'Sort ascending' : 'Sort descending';
                            return (
                                <Button key={direction} type="button" size="sm" variant={sort.direction === direction ? 'secondary' : 'ghost'}
                                    className="justify-start gap-2" aria-pressed={sort.direction === direction}
                                    onClick={() => { sort.onChange(direction); setOpen(false); }}>
                                    <SortIcon className="h-4 w-4" aria-hidden="true" />{t(label)}
                                </Button>
                            );
                        })}
                        {sort.direction && (
                            <Button type="button" size="sm" variant="ghost" className="justify-start"
                                onClick={() => { sort.onChange(); setOpen(false); }}>{t('Reset sort')}</Button>
                        )}
                    </div>
                )}
                <form className="space-y-3" onSubmit={(event) => {
                    event.preventDefault();
                    const issue = onApply(new FormData(event.currentTarget));
                    if (issue) setError(t(issue));
                    else setOpen(false);
                }}>
                    {children}
                    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
                    <div className="flex justify-end gap-2">
                        {active && <Button type="button" size="sm" variant="ghost" onClick={() => { onClear(); setOpen(false); }}>{t('Clear')}</Button>}
                        <Button type="submit" size="sm">{t('Apply filter')}</Button>
                    </div>
                </form>
            </PopoverContent>
        </Popover>
    );
}

export function LogTextColumnFilter({ label, placeholder, value, sort, onChange }: {
    label: string;
    placeholder?: string;
    value: string;
    sort?: LogColumnSort;
    onChange: (value: string) => void;
}) {
    const id = useId();
    return (
        <LogColumnFilter label={label} active={Boolean(value)} sort={sort}
            onApply={(fields) => onChange(String(fields.get('value') ?? '').trim())}
            onClear={() => onChange('')}>
            <div className="space-y-1.5">
                <Label htmlFor={id}>{label}</Label>
                <Input id={id} name="value" defaultValue={value} placeholder={placeholder} maxLength={200} />
            </div>
        </LogColumnFilter>
    );
}

type LogOption = { value: string; label: string; group?: string };
type LogChoiceSource = { url: string; toOptions: (result: Record<string, string[]>) => LogOption[] };

function LogChoiceFields({ label, value, allLabel, options = [], source, allowCustom }: {
    label: string;
    value: string;
    allLabel: string;
    options?: ReadonlyArray<LogOption>;
    source?: LogChoiceSource;
    allowCustom?: boolean;
}) {
    const id = useId();
    const { t } = useLanguage();
    const [search, setSearch] = useState('');
    const [selection, setSelection] = useState<string | null>(value);
    const url = source?.url;
    const suggestions = useQuery<Record<string, string[]>>({
        queryKey: ['log-filter-options', url],
        queryFn: async ({ signal }) => {
            if (!url) return {};
            const response = await fetch(url, { signal });
            if (!response.ok) throw new Error('Suggestions unavailable');
            return response.json();
        },
        enabled: Boolean(url),
        staleTime: 5 * 60_000,
    });
    const choices = source ? source.toOptions(suggestions.data ?? {}) : options;
    const term = search.trim();
    const lowerTerm = term.toLocaleLowerCase();
    const grouped = new Map<string, LogOption[]>();
    for (const option of choices) {
        if (![option.value, option.label, option.group].some((text) => text?.toLocaleLowerCase().includes(lowerTerm))) continue;
        const group = option.group ?? '';
        const items = grouped.get(group);
        if (items) items.push(option);
        else grouped.set(group, [option]);
    }
    const exactChoice = choices.find((option) => option.label.toLocaleLowerCase() === lowerTerm || option.value.toLocaleLowerCase() === lowerTerm);
    const selected = selection ?? exactChoice?.value ?? (allowCustom ? term : null);
    const renderOption = (option: LogOption) => (
        <label key={option.value} className={cn('flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted', selected === option.value && 'bg-primary/10 text-primary')}>
            <input type="radio" name={id + '-choice'} className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                checked={selected === option.value} onChange={() => setSelection(option.value)} />
            <span className="min-w-0 break-words">{option.label}</span>
        </label>
    );
    return (
        <div className="space-y-1.5">
            <Label htmlFor={id}>{t('Search {column} options', { column: label })}</Label>
            <Input type="search" id={id} value={search} maxLength={200} onChange={(event) => { setSearch(event.target.value); setSelection(null); }} />
            {selected !== null && <input type="hidden" name="value" value={selected} />}
            <fieldset className="min-w-0 max-h-44 overflow-y-auto rounded-md border p-1">
                <legend className="sr-only">{label}</legend>
                {!term && renderOption({ value: '', label: allLabel })}
                {Array.from(grouped, ([group, items]) => (
                    <div key={group}>
                        {group && <p className="truncate px-2 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground">{group}</p>}
                        {items.map(renderOption)}
                    </div>
                ))}
                {allowCustom && term && !exactChoice && renderOption({ value: term, label: t('Use “{value}”', { value: term }) })}
                {source && suggestions.isPending && <p className="px-2 py-1 text-xs text-muted-foreground" role="status">{t('Loading…')}</p>}
                {source && suggestions.isError && <p className="px-2 py-1 text-xs text-muted-foreground" role="status">{t('Suggestions unavailable')}</p>}
                {!allowCustom && term && !grouped.size && <p className="px-2 py-1 text-xs text-muted-foreground">{t('No matching options')}</p>}
            </fieldset>
        </div>
    );
}

export function LogSelectColumnFilter({ sort, onChange, ...fields }: Parameters<typeof LogChoiceFields>[0] & {
    sort?: LogColumnSort;
    onChange: (value: string) => void;
}) {
    return (
        <LogColumnFilter label={fields.label} active={Boolean(fields.value)} sort={sort}
            onApply={(form) => {
                const value = form.get('value');
                if (typeof value !== 'string') return 'Choose an option from the list';
                onChange(value);
            }}
            onClear={() => onChange('')}>
            <LogChoiceFields {...fields} />
        </LogColumnFilter>
    );
}

export function LogDateColumnFilter({ label, from, to, sort, onChange }: {
    label: string;
    from: string;
    to: string;
    sort?: LogColumnSort;
    onChange: (from: string, to: string) => void;
}) {
    const id = useId();
    const { t } = useLanguage();
    return (
        <LogColumnFilter label={label} active={Boolean(from || to)} sort={sort}
            onClear={() => onChange('', '')}
            onApply={(fields) => {
                const start = String(fields.get('from') ?? '');
                const end = String(fields.get('to') ?? '');
                if (start && end && start > end) return 'End date must be on or after start date';
                onChange(start, end);
            }}>
            <div className="space-y-1.5">
                <Label htmlFor={id + '-from'}>{t('From date (UTC)')}</Label>
                <Input id={id + '-from'} name="from" type="date" defaultValue={from} />
            </div>
            <div className="space-y-1.5">
                <Label htmlFor={id + '-to'}>{t('To date (UTC)')}</Label>
                <Input id={id + '-to'} name="to" type="date" defaultValue={to} />
            </div>
        </LogColumnFilter>
    );
}
