'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, Ticket } from 'lucide-react';
import { PersonName } from '@/components/people/person-name';
import { useLanguage } from '@/components/providers/language-provider';
import { TagChip } from '@/components/tags/tag-chip';
import { AssigneeSummary } from '@/components/tickets/assignee-summary';
import { PriorityBadge, StatusBadge } from '@/components/tickets/ticket-badges';
import { TicketPreview } from '@/components/tickets/ticket-preview';
import { COLUMN_LABELS, columnFilter, isDateColumn } from '@/components/tickets/ticket-filters';
import type { ListedTicket, TicketList } from '@/components/tickets/use-ticket-list';
import { Button } from '@/components/ui/button';
import { ariaSort, ColumnMenu } from '@/components/ui/column-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TableScroll } from '@/components/ui/table-scroll';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { formatDateMinute } from '@/lib/dates';
import { PAGE_SIZES, type TicketSort } from '@/lib/ticket-list';
import { cn } from '@/lib/utils';

/**
 * Where a column shows. Below `md` a row becomes a card: the title on its own line, then the
 * reference, the status, the priority, the requester and the date, wrapping as needed.
 */
const ON_ITS_OWN_LINE = 'max-md:order-first max-md:basis-full';
const LAYOUT: Record<TicketSort, string> = {
    title: ON_ITS_OWN_LINE,
    key: 'max-md:order-1',
    status: 'max-md:order-2',
    priority: 'max-md:order-3',
    requester: 'max-md:order-4 md:hidden min-[1150px]:table-cell',
    createdAt: 'max-md:order-5 max-md:ml-auto',
    department: 'hidden 2xl:table-cell',
    assignee: 'hidden xl:table-cell',
    updatedAt: 'hidden 2xl:table-cell',
};

function TicketCell({ column, ticket, children }: { column: TicketSort; ticket: ListedTicket; children?: ReactNode }) {
    const { t, language } = useLanguage();
    switch (column) {
        case 'key':
            return (
                <td className={cn('whitespace-nowrap px-3 py-3 font-mono text-xs text-muted-foreground max-md:p-0', LAYOUT.key)}>
                    {ticket.key}{ticket.slaBreached ? <AlertTriangle className="ml-1 inline h-3 w-3 text-destructive" role="img" aria-label={t('SLA Breached')} /> : null}
                </td>
            );
        case 'title':
            return (
                <td className={cn('px-3 py-3 font-medium max-md:p-0 md:w-full md:min-w-48 md:max-w-0', LAYOUT.title)}>
                    <TicketPreview ticketId={ticket.id}>
                        <Link href={`/tickets/${ticket.id}`} className="w-fit max-w-full rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-md:line-clamp-2 md:block md:truncate">{ticket.title}</Link>
                    </TicketPreview>
                    {children}
                </td>
            );
        case 'department':
            return <td className={cn('px-3 py-3 text-muted-foreground', LAYOUT.department)}>{ticket.queue?.name ?? '—'}</td>;
        case 'requester':
            return <td className={cn('px-3 py-3 text-muted-foreground max-md:p-0 max-md:text-xs', LAYOUT.requester)}><PersonName person={ticket.requester} ticketId={ticket.id} /></td>;
        case 'assignee':
            return <td className={cn('px-3 py-3', LAYOUT.assignee)}><AssigneeSummary assignees={ticket.assignees ?? []} ticketId={ticket.id} /></td>;
        case 'status':
            return <td className={cn('px-3 py-3 max-md:p-0', LAYOUT.status)}><StatusBadge value={ticket.status} /></td>;
        case 'priority':
            // A form can hide the priority from this person; a card then keeps no room for it.
            return <td className={cn('px-3 py-3 max-md:p-0 max-md:empty:hidden', LAYOUT.priority)}>{ticket.priority ? <PriorityBadge value={ticket.priority} /> : null}</td>;
        default:
            return (
                <td className={cn('whitespace-nowrap px-3 py-3 text-xs tabular-nums text-muted-foreground max-md:p-0', LAYOUT[column])}>
                    <time dateTime={ticket[column]}>{formatDateMinute(ticket[column], language)}</time>
                </td>
            );
    }
}

/** A list of tickets whose headings order and filter it in place. */
export function TicketTable({ list, columns, departments = false, empty }: {
    list: TicketList;
    columns: readonly TicketSort[];
    /** Names the department under each title. */
    departments?: boolean;
    empty?: ReactNode;
}) {
    const { t } = useLanguage();
    const { tickets, result, pagination, filterCount } = list;
    const { order } = list.filters;
    // Keep the range paired with the displayed rows while the next page loads.
    const { page, total, pages } = pagination;
    const first = tickets.length ? (page - 1) * (pagination.limit ?? list.limit) + 1 : 0;
    const last = tickets.length ? first + tickets.length - 1 : 0;
    const paginated = total > PAGE_SIZES[0];
    const failure = result.error ? t(result.error.message) : '';

    if (result.isError && !result.data) {
        return <div role="alert" className="p-8 text-center text-sm text-destructive">{failure}<Button className="ml-3" variant="outline" onClick={() => void result.refetch()}>{t('Try again')}</Button></div>;
    }
    if (!result.data) {
        return <div role="status" className="space-y-2 p-4"><span className="sr-only">{t('Loading tickets…')}</span>{Array.from({ length: 5 }).map((_, index) => <div key={index} className="h-11 animate-pulse rounded-lg bg-muted/60" />)}</div>;
    }
    return (
        <>
            {result.isError ? <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">{failure}</p> : null}
            <TableScroll className={cn('transition-opacity', result.isPlaceholderData && 'opacity-60')} busy={result.isPlaceholderData}>
                <table className="w-full text-sm max-md:block">
                    {/* The headings stay when nothing matches, so a filter can be taken off where it was set. */}
                    <thead className="max-md:hidden">
                        <tr className="border-b bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                            {columns.map((column) => {
                                const direction = order?.column === column ? order.direction : undefined;
                                const filter = columnFilter(column, list.role);
                                const active = Boolean(filter?.active(list.filters));
                                return (
                                    <th key={column} scope="col" aria-sort={ariaSort(direction)} className={cn('px-1 py-1 text-left font-semibold', LAYOUT[column])}>
                                        <ColumnMenu label={t(COLUMN_LABELS[column])} active={active} wide={isDateColumn(column)} className="uppercase tracking-wide"
                                            sort={{ direction, date: isDateColumn(column), onChange: (next) => list.change({ order: next ? { column, direction: next } : null }) }}>
                                            {filter ? (close) => (
                                                <div className="space-y-2">
                                                    {filter.Menu ? <filter.Menu list={list} close={close} /> : <filter.Field list={list} />}
                                                    {active ? <Button type="button" size="sm" variant="ghost" className="w-full" onClick={() => { list.change(filter.cleared); close(); }}>{t('Clear this filter')}</Button> : null}
                                                </div>
                                            ) : undefined}
                                        </ColumnMenu>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody className="divide-y max-md:block">
                        {tickets.map((ticket) => (
                            <tr key={ticket.id} className="transition-colors hover:bg-muted/30 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1.5 max-md:px-4 max-md:py-3">
                                {columns.map((column) => (
                                    <TicketCell key={column} column={column} ticket={ticket}>
                                        {departments && ticket.queue ? <p className="truncate text-xs font-normal text-muted-foreground">{ticket.queue.name}</p> : null}
                                        <TicketTagChips tags={ticket.tags ?? []} />
                                    </TicketCell>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </TableScroll>
            {tickets.length ? null : empty && !filterCount ? empty : (
                <EmptyState icon={Ticket} className="rounded-none border-0"
                    action={filterCount ? <Button variant="outline" onClick={() => list.reset({ view: list.filters.view })}>{t('Reset filters')}</Button> : null}>
                    {t(filterCount ? 'No tickets matching your filters' : 'No tickets found')}
                </EmptyState>
            )}
            <nav aria-label={t('Pagination')} className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5 text-sm text-muted-foreground">
                <span role="status" className="tabular-nums">
                    {total > 1 ? t('{first}–{last} of {total} tickets', { first, last, total }) : t(total === 1 ? '{count} ticket total' : '{count} tickets total', { count: total })}
                </span>
                {paginated && (
                    <div className="flex items-center gap-2">
                        <Select value={String(list.limit)} onValueChange={(value) => list.setLimit(Number(value))}>
                            <SelectTrigger aria-label={t('Page size')} className="w-20"><SelectValue>{list.limit}</SelectValue></SelectTrigger>
                            <SelectContent>{PAGE_SIZES.map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent>
                        </Select>
                        <span className="max-sm:hidden">{t('per page')}</span>
                    </div>
                )}
                {pages > 1 && (
                    <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-between">
                        <span className="text-xs">{t('Page {page} of {pages}', { page, pages })}</span>
                        <Button variant="outline" size="sm" disabled={result.isPlaceholderData || page <= 1} onClick={() => list.change({ page: page - 1 })}>{t('Previous')}</Button>
                        <Button variant="outline" size="sm" disabled={result.isPlaceholderData || page >= pages} onClick={() => list.change({ page: page + 1 })}>{t('Next')}</Button>
                    </div>
                )}
            </nav>
        </>
    );
}

/** Up to three tags under a title; the rest are listed on hover so the row height stays predictable. */
function TicketTagChips({ tags }: { tags: NonNullable<ListedTicket['tags']> }) {
    const { t } = useLanguage();
    if (!tags.length) return null;
    const shown = tags.slice(0, 3);
    const hidden = tags.slice(3);
    const keptHint = t('Kept from an earlier department or category');
    return (
        <div className="mt-1 flex flex-wrap items-center gap-1 font-normal">
            {shown.map((tag) => <TagChip key={tag.id} tag={tag} size="sm" unavailable={tag.available === false} hint={tag.available === false ? keptHint : undefined} />)}
            {hidden.length ? (
                <TooltipProvider delayDuration={150}>
                    <Tooltip>
                        <TooltipTrigger asChild><span tabIndex={0} className="rounded-full px-1.5 text-xs leading-5 text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">+{hidden.length}</span></TooltipTrigger>
                        <TooltipContent>{hidden.map((tag) => tag.name).join(', ')}</TooltipContent>
                    </Tooltip>
                </TooltipProvider>
            ) : null}
        </div>
    );
}
