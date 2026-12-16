'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Filter } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface ColumnSort {
    direction?: 'asc' | 'desc';
    /** Null removes the explicit sort so the list can use its own default. */
    onChange: (direction: 'asc' | 'desc' | null) => void;
    date?: boolean;
    descendingFirst?: boolean;
}

export function ariaSort(direction?: 'asc' | 'desc') {
    return direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined;
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** The filter opens independently. Pressing the label cycles through both directions and the default order. */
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
    const first = sort?.date || sort?.descendingFirst ? 'desc' : 'asc';
    const reverse = first === 'asc' ? 'desc' : 'asc';
    const next = !sort?.direction ? first : sort.direction === first ? reverse : null;

    return (
        <span className="inline-flex items-center whitespace-nowrap">
            {children ? (
                <Popover open={open} onOpenChange={change}>
                    <PopoverTrigger asChild>
                        <button type="button" aria-label={active ? t('{filter} (filter applied)', { filter: title }) : title} title={title}
                            className={cn('inline-flex h-9 w-[30px] shrink-0 items-center justify-center rounded hover:bg-muted hover:text-foreground', open && 'bg-muted text-foreground', FOCUS)}>
                            <span className={cn('inline-flex h-6 w-6 items-center justify-center rounded-md', active && 'bg-primary/10 text-primary')}>
                                <Filter className={cn('h-[13px] w-[13px]', active && 'fill-current')} aria-hidden="true" />
                            </span>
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
            {sort ? (
                <button type="button" aria-label={t('Sort {column}', { column: label })} title={next ? t(orderLabel(next, sort.date)) : t('Default order')} onClick={() => sort.onChange(next)}
                    className={cn('inline-flex min-h-9 items-center gap-1 rounded hover:bg-muted', children ? 'px-1' : 'px-2', sort.direction ? 'text-primary' : 'hover:text-foreground', FOCUS, className)}>
                    {label}
                    <span className="h-2.5 w-2.5 shrink-0" aria-hidden="true">
                        {sort.direction && (
                            <svg viewBox="0 0 12 12" className={cn('h-full w-full fill-current', sort.direction === 'desc' && 'rotate-180')}>
                                <path d="M1 8.5 6 3l5 5.5Z" />
                            </svg>
                        )}
                    </span>
                </button>
            ) : <span className={cn('px-2', className)}>{label}</span>}
        </span>
    );
}

export function orderLabel(direction: 'asc' | 'desc', date = false) {
    return date
        ? direction === 'asc' ? 'Oldest first' : 'Newest first'
        : direction === 'asc' ? 'Sort ascending' : 'Sort descending';
}
