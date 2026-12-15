'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import type { LogSortDirection } from '@/lib/log-filters';
import { logAriaSort, LogDateColumnFilter, LogSelectColumnFilter, LogTextColumnFilter } from './log-column-filter';

type AuditLog = {
    id: string;
    action: string;
    entity: string;
    entityId: string | null;
    ipAddress: string | null;
    metadata: unknown;
    createdAt: string;
    user: { id: string; name: string; email: string } | null;
};

type AuditLogResponse = {
    logs: AuditLog[];
    pagination: { total: number; page: number; limit: number; totalPages: number };
};

const emptyFilters = { search: '', action: '', actionGroup: '', entity: '', actor: '', ipAddress: '', dateFrom: '', dateTo: '' };
const columns = [
    { key: 'action', label: 'Action' },
    { key: 'actor', label: 'User', placeholder: 'Name or email' },
    { key: 'entity', label: 'Entity' },
    { key: 'ipAddress', label: 'IP address' },
] as const;
type SortColumn = 'date' | (typeof columns)[number]['key'];
const suggestionsUrl = '/api/audit-logs?options=true';

function actionGroup(action: string) {
    const dot = action.indexOf('.');
    return dot > 0 ? action.slice(0, dot) : '';
}

export function AuditActivity() {
    const { language, t } = useLanguage();
    const [page, setPage] = useState(1);
    const [search, setSearch] = useRememberedState<string>('logs-search', '');
    const [filters, setFilters] = useRememberedState('logs', emptyFilters);
    const [sort, setSort] = useState<{ column: SortColumn; direction: LogSortDirection }>();
    const date = new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', {
        dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC',
    });

    const { data, isLoading, error } = useQuery<AuditLogResponse>({
        queryKey: ['audit-logs', page, filters, sort],
        queryFn: async ({ signal }) => {
            const params = new URLSearchParams({ page: String(page), limit: '50' });
            if (sort) {
                params.set('sort', sort.column);
                params.set('direction', sort.direction);
            }
            for (const [key, value] of Object.entries(filters)) {
                if (value) params.set(key, value);
            }
            const response = await fetch(`/api/audit-logs?${params}`, { signal });
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                throw new Error(body?.error || 'Unable to load audit logs');
            }
            return response.json();
        },
    });

    const updateFilters = (change: Partial<typeof emptyFilters>) => {
        setPage(1);
        setFilters((current) => ({ ...current, ...change }));
    };

    const clearFilters = () => {
        setPage(1);
        setSearch('');
        setFilters(emptyFilters);
    };

    const sortFor = (column: SortColumn) => ({
        direction: sort?.column === column ? sort.direction : undefined,
        date: column === 'date',
        onChange: (direction?: LogSortDirection) => {
            setPage(1);
            setSort(direction ? { column, direction } : undefined);
        },
    });

    const selectAction = (value: string) => {
        updateFilters({
            actionGroup: value.startsWith('group:') ? value.slice(6) : '',
            action: value.startsWith('group:') ? '' : value.replace(/^action:/, ''),
        });
    };

    return (
        <div className="space-y-4">
            <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
                event.preventDefault();
                updateFilters({ search: search.trim() });
            }}>
                <Label htmlFor="audit-search" className="sr-only">{t('Search')}</Label>
                <Input type="search" id="audit-search" className="w-full sm:max-w-sm" value={search} maxLength={200}
                    placeholder={t('Name, email, action, or IP address')}
                    onChange={(event) => setSearch(event.target.value)} />
                <Button type="submit" size="sm" variant="outline">{t('Search')}</Button>
                {Object.values(filters).some(Boolean) && (
                    <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>{t('Clear filters')}</Button>
                )}
            </form>

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
                    <CardTitle className="text-lg">
                        {data ? t('Activity ({count})', { count: data.pagination.total }) : t('Activity')}
                    </CardTitle>
                    <nav aria-label={t('Activity pagination')} className="flex flex-wrap items-center gap-2">
                        <span className="text-sm text-muted-foreground">
                            {data ? t('Page {page} of {pages}', { page, pages: Math.max(data.pagination.totalPages, 1) }) : t('Page {page}', { page })}
                        </span>
                        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
                            <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />{t('Previous')}
                        </Button>
                        <Button variant="outline" size="sm" disabled={!data || page >= data.pagination.totalPages} onClick={() => setPage((value) => value + 1)}>
                            {t('Next')}<ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
                        </Button>
                    </nav>
                </CardHeader>
                <CardContent className="overflow-x-auto p-0">
                    <table className="w-full text-sm">
                        <thead className="border-y bg-muted/40 text-left text-muted-foreground">
                            <tr>
                                <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('date').direction ?? (!sort ? 'desc' : undefined))}>
                                    <LogDateColumnFilter label={t('Date (UTC)')} from={filters.dateFrom} to={filters.dateTo}
                                        sort={sortFor('date')} onChange={(dateFrom, dateTo) => updateFilters({ dateFrom, dateTo })} />
                                </th>
                                {columns.map(({ key, label, ...field }) => (
                                    <th key={key} scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor(key).direction)}>
                                        {key === 'action' ? (
                                            <LogSelectColumnFilter label={t(label)} allLabel={t('All actions')} allowCustom sort={sortFor(key)}
                                                value={filters.actionGroup ? `group:${filters.actionGroup}` : filters.action ? `action:${filters.action}` : ''}
                                                source={{ url: suggestionsUrl, toOptions: ({ actions = [] }) => {
                                                    const groups = [...new Set(actions.map(actionGroup).filter(Boolean))];
                                                    return [
                                                        ...groups.map((group) => ({ value: `group:${group}`, label: t('All {group} actions', { group }), group })),
                                                        ...actions.map((action) => ({ value: `action:${action}`, label: action, group: actionGroup(action) })),
                                                    ];
                                                } }}
                                                onChange={selectAction} />
                                        ) : key === 'entity' ? (
                                            <LogSelectColumnFilter label={t(label)} allLabel={t('All entities')} allowCustom value={filters.entity} sort={sortFor(key)}
                                                source={{ url: suggestionsUrl, toOptions: ({ entities = [] }) => entities.map((entity) => ({ value: entity, label: entity })) }}
                                                onChange={(entity) => updateFilters({ entity })} />
                                        ) : (
                                            <LogTextColumnFilter label={t(label)} value={filters[key]} sort={sortFor(key)}
                                                placeholder={'placeholder' in field ? t(field.placeholder) : undefined}
                                                onChange={(value) => updateFilters({ [key]: value })} />
                                        )}
                                    </th>
                                ))}
                                <th scope="col" className="px-4 py-3 font-medium">{t('Details')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y">
                            {(isLoading || error || !data?.logs.length) && (
                                <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">
                                    {error ? <span role="alert" className="text-destructive">{t(error.message)}</span>
                                        : <span role="status">{t(isLoading ? 'Loading…' : 'No audit activity found.')}</span>}
                                </td></tr>
                            )}
                            {!error && data?.logs.map((log) => (
                                <tr key={log.id} className="hover:bg-muted/20">
                                    <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                                        <time dateTime={log.createdAt}>{date.format(new Date(log.createdAt))}</time>
                                    </td>
                                    <td className="px-4 py-3"><Badge variant="secondary">{log.action}</Badge></td>
                                    <td className="px-4 py-3">
                                        {log.user ? (
                                            <div>
                                                <div className="font-medium">{log.user.name}</div>
                                                <div className="text-xs text-muted-foreground">{log.user.email}</div>
                                            </div>
                                        ) : <span className="text-muted-foreground">{t('System / anonymous')}</span>}
                                    </td>
                                    <td className="px-4 py-3">
                                        <div>{log.entity}</div>
                                        {log.entityId && <div className="max-w-48 truncate text-xs text-muted-foreground">{log.entityId}</div>}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{log.ipAddress || '—'}</td>
                                    <td className="max-w-sm px-4 py-3 text-xs text-muted-foreground">
                                        {log.metadata ? (
                                            <details>
                                                <summary className="cursor-pointer select-none text-primary">{t('View')}</summary>
                                                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-mono">{JSON.stringify(log.metadata, null, 2)}</pre>
                                            </details>
                                        ) : '—'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </CardContent>
            </Card>
        </div>
    );
}
