'use client';

import { useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown, ListFilter } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface ColumnSort {
    direction?: 'asc' | 'desc';
    onChange: (direction: 'asc' | 'desc') => void;
    date?: boolean;
}

export function ariaSort(direction?: 'asc' | 'desc') {
    return direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined;
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** A column heading. Its name orders the list, and reverses the order when pressed again; the icon beside it opens the filter. */
export function ColumnMenu({ label, active = false, sort, children, className, wide = false, onOpenChange }: {
    label: string;
    /** Whether this column filters the list. */
    active?: boolean;
    sort?: ColumnSort;
    /** The filter of the column, if it has one. */
    children?: ReactNode | ((close: () => void) => ReactNode);
    className?: string;
    /** The filter decides how wide its window is. */
    wide?: boolean;
    onOpenChange?: (open: boolean) => void;
}) {
    const { t } = useLanguage();
    const [open, setOpen] = useState(false);
    const content = useRef<HTMLDivElement>(null);
    const change = (next: boolean) => { setOpen(next); onOpenChange?.(next); };
    const title = t('Filter by {column}', { column: label });
    // Recent dates come first, names and levels start at the beginning.
    const next = sort?.direction ? (sort.direction === 'asc' ? 'desc' : 'asc') : sort?.date ? 'desc' : 'asc';
    const SortIcon = sort?.direction === 'asc' ? ArrowUp : ArrowDown;

    return (
        <span className="inline-flex items-center whitespace-nowrap">
            {sort ? (
                <button type="button" aria-label={t('Sort {column}', { column: label })} title={t(orderLabel(next, sort.date))} onClick={() => sort.onChange(next)}
                    className={cn('inline-flex min-h-9 items-center gap-1 rounded px-2 hover:bg-muted hover:text-foreground', sort.direction && 'text-foreground', FOCUS, className)}>
                    {label}
                    {sort.direction ? <SortIcon className="h-4 w-4" aria-hidden="true" /> : children ? null : <ChevronsUpDown className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />}
                </button>
            ) : <span className={cn('px-2', className)}>{label}</span>}
            {children ? (
                <Popover open={open} onOpenChange={change}>
                    <PopoverTrigger asChild>
                        <button type="button" aria-label={active ? t('{filter} (filter applied)', { filter: title }) : title} title={title}
                            className={cn('-ml-1 inline-flex h-9 w-7 items-center justify-center rounded hover:bg-muted hover:text-foreground', open && 'bg-muted text-foreground', active && 'bg-primary/10 text-primary hover:text-primary', FOCUS)}>
                            <ListFilter className="h-4 w-4" aria-hidden="true" />
                        </button>
                    </PopoverTrigger>
                    <PopoverContent ref={content} align="start" collisionPadding={8} aria-label={title} className={cn('max-w-[calc(100vw-1rem)]', wide && 'w-auto')}
                        onOpenAutoFocus={(event) => {
                            const input = content.current?.querySelector<HTMLInputElement>('input:not([type=hidden]):not([type=checkbox])');
                            if (input) { event.preventDefault(); input.focus(); }
                        }}>
                        {typeof children === 'function' ? children(() => change(false)) : children}
                    </PopoverContent>
                </Popover>
            ) : null}
        </span>
    );
}

export function orderLabel(direction: 'asc' | 'desc', date = false) {
    return date
        ? direction === 'asc' ? 'Oldest first' : 'Newest first'
        : direction === 'asc' ? 'Sort ascending' : 'Sort descending';
}
