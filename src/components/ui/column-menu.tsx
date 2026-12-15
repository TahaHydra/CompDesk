'use client';

import { useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown, ListFilter } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface ColumnSort {
    direction?: 'asc' | 'desc';
    onChange: (direction?: 'asc' | 'desc') => void;
    date?: boolean;
}

export function ariaSort(direction?: 'asc' | 'desc') {
    return direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined;
}

/** A column heading that opens its order and, when it has one, its filter. */
export function ColumnMenu({ label, active = false, sort, children, className, onOpenChange }: {
    label: string;
    /** Whether this column filters the list. */
    active?: boolean;
    sort?: ColumnSort;
    children?: ReactNode | ((close: () => void) => ReactNode);
    className?: string;
    onOpenChange?: (open: boolean) => void;
}) {
    const { t } = useLanguage();
    const [open, setOpen] = useState(false);
    const content = useRef<HTMLDivElement>(null);
    const change = (next: boolean) => { setOpen(next); onOpenChange?.(next); };
    const close = () => change(false);
    const title = t(children ? 'Filter by {column}' : 'Sort {column}', { column: label });
    const SortIcon = sort?.direction === 'asc' ? ArrowUp : ArrowDown;

    return (
        <Popover open={open} onOpenChange={change}>
            <PopoverTrigger asChild>
                <button type="button" aria-label={active ? t('{filter} (filter applied)', { filter: title }) : title}
                    className={cn('inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded px-2 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', (active || sort?.direction) && 'text-foreground', active && 'bg-primary/10 text-primary', className)}>
                    {label}
                    {sort?.direction ? <SortIcon className="h-4 w-4" aria-hidden="true" /> : null}
                    {children && (active || !sort?.direction) ? <ListFilter className="h-4 w-4" aria-hidden="true" /> : null}
                    {!children && !sort?.direction ? <ChevronsUpDown className="h-4 w-4" aria-hidden="true" /> : null}
                </button>
            </PopoverTrigger>
            <PopoverContent ref={content} align="start" collisionPadding={8} aria-label={title} className="max-w-[calc(100vw-1rem)]"
                onOpenAutoFocus={(event) => {
                    const input = content.current?.querySelector<HTMLInputElement>('input:not([type=hidden]):not([type=checkbox])');
                    if (input) { event.preventDefault(); input.focus(); }
                }}>
                {sort ? (
                    <div className={cn('grid gap-1', children && 'mb-3 border-b pb-3')} role="group" aria-label={t('Sort {column}', { column: label })}>
                        {(['asc', 'desc'] as const).map((direction) => {
                            const Icon = direction === 'asc' ? ArrowUp : ArrowDown;
                            return (
                                <Button key={direction} type="button" size="sm" variant={sort.direction === direction ? 'secondary' : 'ghost'}
                                    className="justify-start gap-2" aria-pressed={sort.direction === direction}
                                    onClick={() => { sort.onChange(direction); close(); }}>
                                    <Icon className="h-4 w-4" aria-hidden="true" />{t(orderLabel(direction, sort.date))}
                                </Button>
                            );
                        })}
                        {sort.direction ? <Button type="button" size="sm" variant="ghost" className="justify-start" onClick={() => { sort.onChange(); close(); }}>{t('Reset sort')}</Button> : null}
                    </div>
                ) : null}
                {typeof children === 'function' ? children(close) : children}
            </PopoverContent>
        </Popover>
    );
}

export function orderLabel(direction: 'asc' | 'desc', date = false) {
    return date
        ? direction === 'asc' ? 'Oldest first' : 'Newest first'
        : direction === 'asc' ? 'Sort ascending' : 'Sort descending';
}
