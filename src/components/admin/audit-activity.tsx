'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FileText, Search } from 'lucide-react';
import { FilterInput } from '@/components/tickets/ticket-filters';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ListPagination } from '@/components/ui/list-pagination';
import { TableScroll } from '@/components/ui/table-scroll';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { auditActionLabels, auditEntityLabels, auditGroupLabels } from '@/lib/audit-log-labels';
import { formatDateMinute, startOfDay } from '@/lib/dates';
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
    const [limit, setLimit] = useState(50);
    const [filters, setFilters] = useRememberedState('logs', emptyFilters);
    const [sort, setSort] = useState<{ column: SortColumn; direction: LogSortDirection }>();
    const actionText = (action: string) => t(auditActionLabels[action] ?? action);
    const groupText = (group: string) => t(auditGroupLabels[group] ?? group);
    const entityText = (entity: string) => t(auditEntityLabels[entity] ?? entity);

    const { data, isLoading, error } = useQuery<AuditLogResponse>({
        queryKey: ['audit-logs', page, limit, filters, sort],
        queryFn: async ({ signal }) => {
            const params = new URLSearchParams({ page: String(page), limit: String(limit) });
            if (sort) {
                params.set('sort', sort.column);
                params.set('direction', sort.direction);
            }
            const { dateFrom, dateTo, ...others } = filters;
            const from = dateFrom && startOfDay(dateFrom);
            const before = dateTo && startOfDay(dateTo, 1);
            if (from) params.set('createdFrom', from);
            if (before) params.set('createdBefore', before);
            for (const [key, value] of Object.entries(others)) {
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
        setFilters(emptyFilters);
    };

    const sortFor = (column: SortColumn) => ({
        direction: sort?.column === column ? sort.direction : !sort && column === 'date' ? 'desc' as const : undefined,
        date: column === 'date',
        onChange: (direction: LogSortDirection) => {
            setPage(1);
            setSort({ column, direction });
        },
    });

    const selectAction = (value: string) => {
        updateFilters({
            actionGroup: value.startsWith('group:') ? value.slice(6) : '',
            action: value.startsWith('group:') ? '' : value.replace(/^action:/, ''),
        });
    };

    const filtered = Object.values(filters).some(Boolean);

    return (
        <Card className="overflow-hidden">
            <div className="flex items-center gap-2 border-b p-3">
                <div className="relative min-w-0 flex-1 sm:max-w-80">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <FilterInput aria-label={t('Search the activity log')} title={t('Name, email, action, or IP address')} placeholder={t('Search…')} maxLength={200} value={filters.search} onChange={(search) => updateFilters({ search })} className="pl-9" />
                </div>
                {filtered ? <Button type="button" variant="ghost" onClick={clearFilters}>{t('Clear filters')}</Button> : null}
                {data ? <p role="status" className="ml-auto shrink-0 text-sm text-muted-foreground max-sm:sr-only">{t(data.pagination.total === 1 ? '{count} entry' : '{count} entries', { count: data.pagination.total })}</p> : null}
            </div>
            <TableScroll>
                <table className="w-full text-sm">
                    <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                            <th scope="col" className="px-2 py-1" aria-sort={logAriaSort(sortFor('date').direction)}>
                                <LogDateColumnFilter label={t('Date')} from={filters.dateFrom} to={filters.dateTo}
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
                                                    ...groups.map((group) => ({ value: `group:${group}`, label: t('Everything in {group}', { group: groupText(group) }), group: groupText(group) })),
                                                    ...actions.map((action) => ({ value: `action:${action}`, label: actionText(action), group: groupText(actionGroup(action)) })),
                                                ];
                                            } }}
                                            onChange={selectAction} />
                                    ) : key === 'entity' ? (
                                        <LogSelectColumnFilter label={t(label)} allLabel={t('All items')} allowCustom value={filters.entity} sort={sortFor(key)}
                                            source={{ url: suggestionsUrl, toOptions: ({ entities = [] }) => entities.map((entity) => ({ value: entity, label: entityText(entity) })) }}
                                            onChange={(entity) => updateFilters({ entity })} />
                                    ) : (
                                        <LogTextColumnFilter label={t(label)} value={filters[key]} sort={sortFor(key)}
                                            placeholder={'placeholder' in field ? t(field.placeholder) : undefined}
                                            onChange={(value) => updateFilters({ [key]: value })} />
                                    )}
                                </th>
                            ))}
                            <th scope="col" className="px-4 py-1 font-semibold">{t('Details')}</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y">
                        {error ? null : data?.logs.map((log) => (
                            <tr key={log.id} className="align-top hover:bg-muted/30">
                                <td className="whitespace-nowrap px-4 py-3 tabular-nums text-muted-foreground"><time dateTime={log.createdAt}>{formatDateMinute(log.createdAt, language)}</time></td>
                                <td className="min-w-44 px-4 py-3 font-medium">{actionText(log.action)}</td>
                                <td className="px-4 py-3">
                                    {log.user ? (
                                        <>
                                            <p>{log.user.name}</p>
                                            <p className="text-xs text-muted-foreground">{log.user.email}</p>
                                        </>
                                    ) : <span className="text-muted-foreground">{t('System / anonymous')}</span>}
                                </td>
                                <td className="px-4 py-3 text-muted-foreground">{entityText(log.entity)}</td>
                                <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{log.ipAddress && log.ipAddress !== 'unknown' ? log.ipAddress : '—'}</td>
                                <td className="max-w-sm px-4 py-3 text-xs text-muted-foreground">
                                    <details>
                                        <summary className="cursor-pointer select-none whitespace-nowrap text-sm text-primary">{t('View')}</summary>
                                        {/* The exact values, for support and for scripts. */}
                                        <dl className="mt-2 space-y-1">
                                            <div><dt className="inline">{t('{label}:', { label: t('Action key') })}</dt> <dd className="inline break-all font-mono">{log.action}</dd></div>
                                            {log.entityId ? <div><dt className="inline">{t('{label}:', { label: t('Identifier') })}</dt> <dd className="inline break-all font-mono">{log.entityId}</dd></div> : null}
                                        </dl>
                                        {log.metadata ? <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-mono">{JSON.stringify(log.metadata, null, 2)}</pre> : null}
                                    </details>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </TableScroll>
            {error ? <p role="alert" className="p-8 text-center text-sm text-destructive">{t(error.message)}</p>
                : isLoading ? <p role="status" className="p-8 text-center text-sm text-muted-foreground">{t('Loading…')}</p>
                    : !data?.logs.length ? <EmptyState icon={FileText} className="rounded-none border-0">{t('No audit activity found.')}</EmptyState> : null}
            <div className="border-t p-3 empty:hidden">
                <ListPagination page={page} limit={limit} total={data?.pagination.total ?? 0} busy={isLoading} onChange={(next, size) => { setPage(next); setLimit(size); }} />
            </div>
        </Card>
    );
}
