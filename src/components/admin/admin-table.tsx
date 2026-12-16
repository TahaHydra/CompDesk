'use client';

import type { ReactNode } from 'react';
import { MoreHorizontal, Search } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { Button } from '@/components/ui/button';
import { ariaSort, ColumnMenu } from '@/components/ui/column-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { TableScroll } from '@/components/ui/table-scroll';
import { cn } from '@/lib/utils';

export { matchesSearch } from '@/lib/search-text';

export interface AdminColumn<Row> {
    id: string;
    label: string;
    render: (row: Row) => ReactNode;
    /** Orders the list by this value; a column without one cannot be ordered. */
    order?: (row: Row) => string | number;
    date?: boolean;
    /** The value explains itself, like a badge, so a phone does not repeat the heading before it. */
    plain?: boolean;
    /** Extra classes of the heading and the cells, such as the width from which the column shows. */
    className?: string;
}

/**
 * One row per item, like the category list. The first column names the item. Below `md` every row
 * becomes a card: the name and its menu, then the other values on wrapped lines.
 */
export function AdminTable<Row extends { id: string; name: string }>({ name, rows, columns, actions, selection }: {
    /** Remembers the order of this table while the tab is open. */
    name: string;
    rows: readonly Row[];
    columns: ReadonlyArray<AdminColumn<Row>>;
    /** Items of the row menu; none for a row that this person cannot change. */
    actions: (row: Row) => ReactNode;
    /** Adds a checkbox to each row. */
    selection?: { ids: readonly string[]; onChange: (ids: string[]) => void; disabled?: (row: Row) => boolean };
}) {
    const { t, language } = useLanguage();
    const [order, setOrder] = useRememberedState<{ column: string; direction: 'asc' | 'desc' }>(`${name}-order`, { column: '', direction: 'asc' });
    const value = columns.find((column) => column.id === order.column)?.order;
    const { compare } = new Intl.Collator(language, { numeric: true, sensitivity: 'base' });
    const sorted = value ? [...rows].sort((left, right) => {
        const [first, second] = [value(left), value(right)];
        return (order.direction === 'asc' ? 1 : -1) * (typeof first === 'number' && typeof second === 'number' ? first - second : compare(String(first), String(second)));
    }) : rows;
    const selectable = selection ? rows.filter((row) => !selection.disabled?.(row)).map((row) => row.id) : [];

    return (
        <div className="overflow-hidden rounded-lg border bg-card shadow-sm">
            <TableScroll><table className="w-full text-sm max-md:block">
                <thead className="max-md:hidden">
                    <tr className="border-b bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                        {selection ? (
                            <th className="w-10 pl-4">
                                <input type="checkbox" className="h-4 w-4 align-middle accent-primary" aria-label={t('Select this page')} disabled={!selectable.length}
                                    checked={selectable.length > 0 && selectable.every((id) => selection.ids.includes(id))} onChange={(event) => selection.onChange(event.target.checked ? selectable : [])} />
                            </th>
                        ) : null}
                        {columns.map((column) => {
                            const direction = value && order.column === column.id ? order.direction : undefined;
                            return (
                                <th key={column.id} scope="col" aria-sort={ariaSort(direction)} className={cn('text-left font-semibold', column.order ? 'px-2 py-1' : 'px-4 py-2', column.className)}>
                                    {column.order ? (
                                        <ColumnMenu label={column.label} className="uppercase tracking-wide"
                                            sort={{ direction, date: column.date, onChange: (next) => setOrder(next ? { column: column.id, direction: next } : { column: '', direction: 'asc' }) }} />
                                    ) : column.label}
                                </th>
                            );
                        })}
                        {/* Opaque, so that columns pass under it, with the same tint as the other headings. */}
                        <th className="w-14 md:sticky md:right-0 md:bg-card md:bg-[linear-gradient(hsl(var(--muted)/0.4),hsl(var(--muted)/0.4))]"><span className="sr-only">{t('Actions')}</span></th>
                    </tr>
                </thead>
                <tbody className="divide-y max-md:block">
                    {sorted.map((row) => (
                        <tr key={row.id} className="transition-colors hover:bg-muted/30 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-4 max-md:gap-y-1.5 max-md:px-4 max-md:py-3">
                            {selection ? (
                                <td className="pl-4 max-md:p-0">
                                    <input type="checkbox" className="h-4 w-4 align-middle accent-primary" aria-label={t('Select {name}', { name: row.name })} disabled={selection.disabled?.(row)}
                                        checked={selection.ids.includes(row.id)} onChange={(event) => selection.onChange(event.target.checked ? [...selection.ids, row.id] : selection.ids.filter((id) => id !== row.id))} />
                                </td>
                            ) : null}
                            {columns.map((column, index) => (
                                <td key={column.id} className={cn('px-4 py-2 align-middle', index ? 'max-md:order-3 max-md:p-0 max-md:text-xs' : cn('max-md:order-1 max-md:min-w-0 max-md:shrink max-md:grow max-md:p-0 md:max-w-80', selection ? 'max-md:basis-[calc(100%-7rem)]' : 'max-md:basis-[calc(100%-4rem)]'), column.className)}>
                                    {index && !column.plain ? <span className="text-muted-foreground md:hidden">{t('{label}:', { label: column.label })} </span> : null}
                                    {column.render(row)}
                                </td>
                            ))}
                            {/* Stays in reach when the table scrolls sideways. */}
                            <td className="px-2 py-1 text-right max-md:order-2 max-md:p-0 md:sticky md:right-0 md:bg-card">
                                {actions(row) ? <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button type="button" variant="ghost" size="icon" aria-label={t('Actions for {name}', { name: row.name })}><MoreHorizontal className="h-4 w-4" /></Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-56">{actions(row)}</DropdownMenuContent>
                                </DropdownMenu> : null}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table></TableScroll>
        </div>
    );
}

/** The first cell of a row: the name opens the item, the description stays on one line. */
export function AdminNameCell({ name, description, editLabel, muted, badge, onEdit }: {
    name: string;
    description?: string | null;
    editLabel: string;
    muted?: boolean;
    badge?: ReactNode;
    onEdit: () => void;
}) {
    const { t } = useLanguage();
    return (
        <div className="min-w-0">
            <div className="flex items-center gap-2">
                <button type="button" onClick={onEdit}
                    className={cn('min-w-0 truncate rounded-sm text-left font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', muted && 'text-muted-foreground')}>
                    <span className="sr-only">{t('{label}:', { label: editLabel })} </span>{name}
                </button>
                {badge}
            </div>
            {description ? <p className="truncate text-xs text-muted-foreground" title={description}>{description}</p> : null}
        </div>
    );
}

export function AdminSearch({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
    return (
        <div className="relative min-w-0 flex-1 sm:min-w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" value={value} maxLength={100} onChange={(event) => onChange(event.target.value)} aria-label={label} placeholder={label} className="pl-9" />
        </div>
    );
}
