'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { matchesSearch } from '@/lib/search-text';
import { cn } from '@/lib/utils';

export interface Choice {
    value: string;
    label: string;
    /** Heading above the choices that share it. Choices of one group follow each other. */
    group?: string;
    disabled?: boolean;
    /** What to draw in place of the label, such as a badge. */
    content?: ReactNode;
}

/** From this many choices on, reading the list takes longer than typing part of a name. */
const SEARCH_FROM = 16;

/** One choice from a list. A long list opens with a search box. */
export function ChoiceSelect({ id, value, options, onChange, placeholder, disabled, className, ...aria }: {
    id?: string;
    value: string;
    options: readonly Choice[];
    onChange: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
    className?: string;
    'aria-label'?: string;
    'aria-invalid'?: boolean;
    'aria-describedby'?: string;
}) {
    if (options.length >= SEARCH_FROM) {
        return <SearchableSelect id={id} value={value} options={options} onChange={onChange} placeholder={placeholder} disabled={disabled} className={className} {...aria} />;
    }
    const groups: Array<{ name?: string; options: Choice[] }> = [];
    for (const option of options) {
        const last = groups.at(-1);
        if (last && last.name === option.group) last.options.push(option);
        else groups.push({ name: option.group, options: [option] });
    }
    return (
        <Select value={value} disabled={disabled} onValueChange={onChange}>
            <SelectTrigger id={id} className={className} {...aria}><SelectValue placeholder={placeholder} /></SelectTrigger>
            <SelectContent>
                {groups.map((group, index) => (
                    <SelectGroup key={index}>
                        {group.name ? <SelectLabel>{group.name}</SelectLabel> : null}
                        {group.options.map((option) => <SelectItem key={option.value} value={option.value} textValue={option.label} disabled={option.disabled}>{option.content ?? option.label}</SelectItem>)}
                    </SelectGroup>
                ))}
            </SelectContent>
        </Select>
    );
}

function SearchableSelect({ id, value, options, onChange, placeholder, disabled, className, ...aria }: Parameters<typeof ChoiceSelect>[0]) {
    const { t } = useLanguage();
    const listId = useId();
    const list = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [active, setActive] = useState(0);
    const shown = options.filter((option) => matchesSearch(search, option.label, option.group ? `${option.group} ${option.label}` : null));
    const chosen = options.find((option) => option.value === value);

    const move = (index: number) => {
        const next = Math.max(0, Math.min(shown.length - 1, index));
        setActive(next);
        list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    const change = (next: boolean) => {
        setOpen(next);
        setSearch('');
        setActive(Math.max(0, options.findIndex((option) => option.value === value)));
    };
    const choose = (option: Choice | undefined) => {
        if (!option || option.disabled) return;
        onChange(option.value);
        change(false);
    };

    return (
        // Modal, so that the list also scrolls when it opens from a dialog.
        <Popover modal open={open} onOpenChange={change}>
            <PopoverTrigger asChild>
                <button type="button" id={id} role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} disabled={disabled} {...aria}
                    className={cn('flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-sm ring-offset-background focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-10', className)}>
                    <span className={cn('min-w-0 truncate', !chosen && 'text-muted-foreground')}>{chosen ? chosen.content ?? chosen.label : placeholder}</span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" collisionPadding={8} className="w-[max(16rem,var(--radix-popover-trigger-width))] max-w-[calc(100vw-1rem)] p-0"
                onOpenAutoFocus={() => requestAnimationFrame(() => list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'center' }))}>
                <div className="relative border-b p-2">
                    <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input type="search" value={search} maxLength={100} className="pl-8" placeholder={t('Search…')} aria-label={t('Search…')}
                        aria-controls={listId} aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
                        onChange={(event) => { setSearch(event.target.value); setActive(0); }}
                        onKeyDown={(event) => {
                            if (event.key === 'ArrowDown') move(active + 1);
                            else if (event.key === 'ArrowUp') move(active - 1);
                            else if (event.key === 'Enter') choose(shown[active]);
                            else return;
                            event.preventDefault();
                        }} />
                </div>
                <div ref={list} id={listId} role="listbox" aria-label={aria['aria-label'] ?? placeholder ?? t('Choices')} className="max-h-[min(18rem,45vh)] overflow-y-auto overscroll-contain p-1">
                    {shown.map((option, index) => (
                        <div key={option.value} role="presentation">
                            {option.group && option.group !== shown[index - 1]?.group ? <p role="presentation" className="px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">{option.group}</p> : null}
                            <div id={`${listId}-${index}`} data-index={index} role="option" aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
                                onMouseMove={() => { if (active !== index) setActive(index); }} onClick={() => choose(option)}
                                className={cn('flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm md:py-1.5', index === active && 'bg-accent text-accent-foreground', option.disabled && 'cursor-not-allowed opacity-50')}>
                                <Check className={cn('h-4 w-4 shrink-0', option.value !== value && 'opacity-0')} aria-hidden="true" />
                                <span className="min-w-0 break-words">{option.content ?? option.label}</span>
                            </div>
                        </div>
                    ))}
                    {shown.length ? null : <p role="presentation" className="px-3 py-6 text-center text-sm text-muted-foreground">{t('No matches')}</p>}
                </div>
            </PopoverContent>
        </Popover>
    );
}
