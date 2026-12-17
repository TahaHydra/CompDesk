'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, SlidersHorizontal, X } from 'lucide-react';
import { DepartmentSelect } from '@/components/department-options';
import { useLanguage } from '@/components/providers/language-provider';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { TagChip } from '@/components/tags/tag-chip';
import { TagPicker, type TagPickerOption } from '@/components/tags/tag-picker';
import { PriorityBadge, StatusBadge } from '@/components/tickets/ticket-badges';
import type { TicketList } from '@/components/tickets/use-ticket-list';
import { UserSearchCombobox } from '@/components/tickets/user-search-combobox';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { orderLabel } from '@/components/ui/column-menu';
import { DateRangeCalendar } from '@/components/ui/date-range-calendar';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatCalendarDay } from '@/lib/dates';
import { describeTagScope, isTagAvailable, type NamedTagScope } from '@/lib/tag-scope';
import type { SortDirection, TicketFilters, TicketSort } from '@/lib/ticket-list';
import { PRIORITIES } from '@/lib/ticket-levels';
import { STATUS_CHOICES } from '@/lib/ticket-statuses';
import { cn } from '@/lib/utils';

export const COLUMN_LABELS: Record<TicketSort, string> = {
    key: 'ID', title: 'Title', department: 'Department', requester: 'Requester', assignee: 'Assignee',
    status: 'Status', priority: 'Priority', createdAt: 'Created', updatedAt: 'Updated',
};
export const isDateColumn = (column: TicketSort) => column === 'createdAt' || column === 'updatedAt';

interface Option { id: string; name: string }
interface FilterTag extends Option { color?: string; allDepartments?: boolean; scopes?: NamedTagScope[] }
interface FieldProps { list: TicketList }

async function loadOptions<T>(url: string, failure: string): Promise<T[]> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(failure);
    const payload = await response.json();
    if (!Array.isArray(payload)) throw new Error('The server returned an invalid list');
    return payload;
}

/** A text filter. The list follows a moment after typing stops, or at once on Enter or when leaving the field. */
export function FilterInput({ value, onChange, ...props }: Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange'> & { value: string; onChange: (value: string) => void }) {
    const [draft, setDraft] = useState(value);
    const applied = useRef(value);
    const latest = useRef(onChange);
    useEffect(() => { latest.current = onChange; }, [onChange]);
    const apply = (text: string) => {
        if (text.trim() === applied.current) return;
        applied.current = text.trim();
        latest.current(applied.current);
    };
    // Follows a reset or a link, but never overwrites what is being typed.
    useEffect(() => {
        if (value === applied.current) return;
        applied.current = value;
        setDraft(value);
    }, [value]);
    useEffect(() => {
        const timer = window.setTimeout(() => apply(draft), 250);
        return () => window.clearTimeout(timer);
    }, [draft]);
    return (
        <Input type="search" maxLength={100} {...props} value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => apply(draft)}
            onKeyDown={(event) => { if (event.key === 'Enter') apply(draft); }} />
    );
}

function Choices({ label, options, selected, onChange }: {
    label: string;
    /** One choice may stand for several stored values. */
    options: Array<{ values: readonly string[]; badge: ReactNode }>;
    selected: string[];
    onChange: (values: string[]) => void;
}) {
    return (
        <fieldset className="grid gap-0.5">
            <legend className="sr-only">{label}</legend>
            {options.map(({ values, badge }) => {
                const checked = values.some((value) => selected.includes(value));
                return (
                    <label key={values[0]} className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded px-2 hover:bg-muted">
                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={checked}
                            onChange={() => onChange(checked ? selected.filter((value) => !values.includes(value)) : [...selected, ...values])} />
                        {badge}
                    </label>
                );
            })}
        </fieldset>
    );
}

function StatusField({ list }: FieldProps) {
    const { t } = useLanguage();
    const { mode } = useStatusMode();
    const options = STATUS_CHOICES[mode].map((status) => ({
        values: mode === 'standard' && status === 'PENDING_USER' ? ['PENDING_USER', 'PENDING_AGENT'] : [status],
        badge: <StatusBadge value={status} />,
    }));
    return <Choices label={t('Status')} options={options} selected={list.filters.statuses} onChange={(statuses) => list.change({ statuses })} />;
}

function PriorityField({ list }: FieldProps) {
    const { t } = useLanguage();
    const options = [...PRIORITIES].reverse().map((value) => ({ values: [value], badge: <PriorityBadge value={value} /> }));
    return <Choices label={t('Priority')} options={options} selected={list.filters.priorities} onChange={(priorities) => list.change({ priorities })} />;
}

function ReferenceField({ list }: FieldProps) {
    const { t } = useLanguage();
    return <FilterInput aria-label={t('Ticket reference')} placeholder={list.tickets[0] ? t('e.g. {example}', { example: list.tickets[0].key }) : undefined} value={list.filters.reference} onChange={(reference) => list.change({ reference })} />;
}

function TitleField({ list }: FieldProps) {
    const { t } = useLanguage();
    return <FilterInput aria-label={t('Title contains')} placeholder={t('Title contains')} value={list.filters.title} onChange={(title) => list.change({ title })} />;
}

function DepartmentField({ list }: FieldProps) {
    const { t } = useLanguage();
    const { queueId, categoryId } = list.filters;
    const own = list.view === 'queue' ? '' : '&includeOwn=true';
    const departments = useQuery<Option[]>({ queryKey: ['queues', 'accessible', own], queryFn: () => loadOptions(`/api/queues?accessible=true${own}`, 'Failed to load departments') });
    const categories = useQuery<Option[]>({ queryKey: ['categories', 'ticket-filters', queueId, own], enabled: queueId !== 'all', queryFn: () => loadOptions(`/api/categories?queueId=${encodeURIComponent(queueId)}${own}`, 'Failed to load categories') });
    // A link may name a department that can no longer be chosen.
    const unlisted = queueId !== 'all' && departments.data && !departments.data.some((department) => department.id === queueId);
    const error = departments.error ?? categories.error;
    return (
        <div className="space-y-2">
            <DepartmentSelect aria-label={t('Department')} value={queueId} departments={departments.data ?? []} onChange={(value) => list.change({ queueId: value, categoryId: 'all' })}
                before={[
                    { value: 'all', label: t('All departments') },
                    ...(unlisted ? [{ value: queueId, label: list.tickets.find((ticket) => ticket.queue?.id === queueId)?.queue?.name ?? t('Unavailable department'), disabled: true }] : []),
                ]} />
            {queueId !== 'all' ? (
                <ChoiceSelect aria-label={t('Category')} value={categoryId} onChange={(value) => list.change({ categoryId: value })}
                    options={[{ value: 'all', label: t('All categories') }, ...(categories.data ?? []).map((category) => ({ value: category.id, label: category.name }))]} />
            ) : null}
            {error ? <p role="alert" className="text-xs text-destructive">{t(error.message)}</p> : null}
        </div>
    );
}

function RequesterField({ list }: FieldProps) {
    const { queueId, requesterId } = list.filters;
    const shown = list.tickets.find((ticket) => ticket.requester?.id === requesterId)?.requester;
    return <UserSearchCombobox kind="requester" queueId={queueId === 'all' ? undefined : queueId} value={requesterId} selectedUser={shown} allowAny onValueChange={(value) => list.change({ requesterId: value })} />;
}

function AssigneeField({ list }: FieldProps) {
    const { queueId, assigneeId } = list.filters;
    const shown = list.tickets.flatMap((ticket) => ticket.assignees ?? []).find((person) => person.id === assigneeId);
    return <UserSearchCombobox kind="assignee" queueId={queueId === 'all' ? undefined : queueId} value={assigneeId} selectedUser={shown} allowAny allowUnassigned onValueChange={(value) => list.change({ assigneeId: value })} />;
}

function DateField({ list }: FieldProps) {
    const { t, language } = useLanguage();
    const [open, setOpen] = useState(false);
    const { from, to } = list.filters;
    const [first, last] = [from, to].map((day) => formatCalendarDay(day, language));
    // A link may hold only one end.
    const text = from && to ? from === to ? first : `${first} – ${last}` : from ? t('Since {date}', { date: first }) : to ? t('Until {date}', { date: last }) : t('All dates');
    return (
        <div className="relative">
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <Button type="button" variant="outline" aria-label={`${t('Created')}: ${text}`} className={cn('w-full justify-start gap-2 px-3 font-normal', from || to ? 'pr-10' : '')}>
                        <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="truncate">{text}</span>
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="end" collisionPadding={8} aria-label={t('Created')} className="w-auto max-w-[calc(100vw-1rem)]"><DateMenu list={list} close={() => setOpen(false)} /></PopoverContent>
            </Popover>
            {from || to ? <Button type="button" variant="ghost" size="icon" className="absolute right-0 top-0" aria-label={t('Clear dates')} onClick={() => list.change({ from: '', to: '' })}><X className="h-4 w-4" aria-hidden="true" /></Button> : null}
        </div>
    );
}

function DateMenu({ list, close }: FieldProps & { close: () => void }) {
    const { from, to } = list.filters;
    return <DateRangeCalendar from={from} to={to} onChange={(first, last) => { list.change({ from: first, to: last }); close(); }} />;
}

function TagField({ list }: FieldProps) {
    const { t } = useLanguage();
    const { queueId, categoryId, tagIds } = list.filters;
    const { data = [] } = useQuery<FilterTag[]>({ queryKey: ['tags', 'ticket-filters'], queryFn: () => loadOptions('/api/tags', 'Failed to load tags') });
    // Staff receive where each tag applies, so the choice follows the chosen department and category.
    const fitting = queueId === 'all' ? data : data.filter((tag) => !tag.scopes || tag.allDepartments || (categoryId === 'all'
        ? tag.scopes.some((scope) => scope.queueId === queueId)
        : isTagAvailable({ allDepartments: false, scopes: tag.scopes }, queueId, categoryId)));
    // Selected tags outside the current department stay listed so they can be seen and removed.
    const selected = tagIds.flatMap((id) => data.find((tag) => tag.id === id) ?? []);
    const options: TagPickerOption[] = [...fitting, ...selected.filter((tag) => !fitting.includes(tag))]
        .map((tag) => ({ id: tag.id, name: tag.name, color: tag.color, hint: tag.scopes ? t(describeTagScope({ allDepartments: Boolean(tag.allDepartments), scopes: tag.scopes })) : undefined }));
    return (
        <div className="flex flex-wrap items-center gap-2">
            <TagPicker options={options} selected={tagIds} onChange={(next) => list.change({ tagIds: next })} label={t('Tags')} emptyText={t(queueId === 'all' ? 'No tags yet' : 'No tags are available in this department')} />
            {selected.map((tag) => <TagChip key={tag.id} tag={tag} removeLabel={t('Remove tag {name}', { name: tag.name })} onRemove={() => list.change({ tagIds: tagIds.filter((id) => id !== tag.id) })} />)}
        </div>
    );
}

interface ColumnFilter {
    /** Requesters only see their own tickets, so filters about people and departments are for staff. */
    staffOnly?: boolean;
    active: (filters: TicketFilters) => boolean;
    cleared: Partial<TicketFilters>;
    Field: (props: FieldProps) => ReactNode;
    /** What the heading opens, when it is not the field itself. */
    Menu?: (props: FieldProps & { close: () => void }) => ReactNode;
}

/** The filter behind each column heading. The same fields make up the Filters window. */
const COLUMN_FILTERS: Partial<Record<TicketSort, ColumnFilter>> = {
    status: { active: (filters) => filters.statuses.length > 0, cleared: { statuses: [] }, Field: StatusField },
    priority: { active: (filters) => filters.priorities.length > 0, cleared: { priorities: [] }, Field: PriorityField },
    key: { active: (filters) => Boolean(filters.reference), cleared: { reference: '' }, Field: ReferenceField },
    title: { active: (filters) => Boolean(filters.title), cleared: { title: '' }, Field: TitleField },
    department: { staffOnly: true, active: (filters) => filters.queueId !== 'all' || filters.categoryId !== 'all', cleared: { queueId: 'all', categoryId: 'all' }, Field: DepartmentField },
    requester: { staffOnly: true, active: (filters) => filters.requesterId !== 'all', cleared: { requesterId: 'all' }, Field: RequesterField },
    assignee: { staffOnly: true, active: (filters) => filters.assigneeId !== 'all', cleared: { assigneeId: 'all' }, Field: AssigneeField },
    createdAt: { active: (filters) => Boolean(filters.from || filters.to), cleared: { from: '', to: '' }, Field: DateField, Menu: DateMenu },
};

export function columnFilter(column: TicketSort, role: string | undefined) {
    const filter = COLUMN_FILTERS[column];
    return filter && (!filter.staffOnly || role !== 'USER') ? filter : undefined;
}

/** Every filter in one window. On a phone, where a ticket is a card without headings, it also holds the order. */
export function TicketFiltersButton({ list, columns }: FieldProps & { columns: readonly TicketSort[] }) {
    const { t } = useLanguage();
    const id = useId();
    const [open, setOpen] = useState(false);
    const { filterCount } = list;
    const { order } = list.filters;
    const reset = () => list.reset({ view: list.filters.view });
    const fields = (Object.keys(COLUMN_FILTERS) as TicketSort[]).flatMap((column) => {
        const filter = columnFilter(column, list.role);
        return filter ? [{ column, Field: filter.Field }] : [];
    });
    return (
        <div className="flex shrink-0 items-center gap-1">
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger asChild>
                    <Button variant="outline" className="shrink-0 gap-2">
                        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />{t('Filters')}
                        {filterCount ? <span className="rounded-full bg-primary px-1.5 text-xs font-semibold leading-5 text-primary-foreground">{filterCount}</span> : null}
                    </Button>
                </DialogTrigger>
                <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{t('Filters')}</DialogTitle>
                        <DialogDescription>{t('The list follows each change, and stays filtered when you open a ticket and come back.')}</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-5 sm:grid-cols-2">
                        {/* From `md` up, the column headings order the list. */}
                        <div className="min-w-0 space-y-1.5 sm:col-span-2 md:hidden">
                            <Label htmlFor={`${id}-order`}>{t('Order by')}</Label>
                            <div className="grid grid-cols-2 gap-2">
                                <Select value={order?.column ?? 'default'} onValueChange={(value) => {
                                    const column = columns.find((item) => item === value);
                                    list.change({ order: column ? { column, direction: isDateColumn(column) ? 'desc' : 'asc' } : null });
                                }}>
                                    <SelectTrigger id={`${id}-order`} className={order ? undefined : 'col-span-2'}><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="default">{t('Default order')}</SelectItem>
                                        {columns.map((column) => <SelectItem key={column} value={column}>{t(COLUMN_LABELS[column])}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                                {order && (
                                    <Select value={order.direction} onValueChange={(value) => list.change({ order: { ...order, direction: value as SortDirection } })}>
                                        <SelectTrigger aria-label={t('Order direction')}><SelectValue /></SelectTrigger>
                                        <SelectContent>{(['asc', 'desc'] as const).map((direction) => <SelectItem key={direction} value={direction}>{t(orderLabel(direction, isDateColumn(order.column)))}</SelectItem>)}</SelectContent>
                                    </Select>
                                )}
                            </div>
                        </div>
                        {fields.map(({ column, Field }) => (
                            <div key={column} className="min-w-0 space-y-1.5">
                                <p className="text-sm font-medium">{t(COLUMN_LABELS[column])}</p>
                                <Field list={list} />
                            </div>
                        ))}
                        <div className="min-w-0 space-y-1.5 sm:col-span-2">
                            <p className="text-sm font-medium">{t('Tags (matches any selected tag)')}</p>
                            <TagField list={list} />
                        </div>
                    </div>
                    <DialogFooter className="gap-2">
                        {filterCount ? <Button variant="ghost" onClick={reset}>{t('Reset filters')}</Button> : null}
                        <Button onClick={() => setOpen(false)}>{t(list.pagination.total === 1 ? 'Show {count} ticket' : 'Show {count} tickets', { count: list.pagination.total })}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {filterCount ? <Button variant="ghost" className="shrink-0 gap-1 px-2" onClick={reset}><X className="h-4 w-4" aria-hidden="true" /><span className="max-xl:sr-only">{t('Reset filters')}</span></Button> : null}
        </div>
    );
}
