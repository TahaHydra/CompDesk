'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { addDays, addMonths, dateLocale, dayRangePresets, localDay, monthWeeks } from '@/lib/dates';
import { cn } from '@/lib/utils';

/**
 * Chooses a first and a last day in one calendar, like a flight search. Days are `YYYY-MM-DD` and both
 * ends are included. Nothing is applied until the second day is chosen; choosing one day twice means that day.
 */
export function DateRangeCalendar({ from, to, onChange, today = localDay(), future = false }: {
    from: string;
    to: string;
    onChange: (from: string, to: string) => void;
    today?: string;
    /** Whether days after today can be chosen. */
    future?: boolean;
}) {
    const { t, language } = useLanguage();
    const [start, setStart] = useState('');
    const [hovered, setHovered] = useState('');
    // Two months side by side, the later one last; a phone shows only that one.
    const [month, setMonth] = useState((to || from || today).slice(0, 7));
    const [focused, setFocused] = useState(to || from || today);
    const moveFocus = useRef(false);
    const months = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!moveFocus.current) return;
        const day = months.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`);
        // Not drawn, or in the month a phone hides: show its month, which runs this again.
        if (!day || day.offsetParent === null) { setMonth(focused.slice(0, 7)); return; }
        moveFocus.current = false;
        day.focus();
    }, [focused, month]);

    const [first, last] = start ? [start, hovered || start].sort() : [from, to];
    const choose = (day: string) => {
        setFocused(day);
        if (!start) { setStart(day); setHovered(''); return; }
        const [earlier, later] = [start, day].sort();
        setStart('');
        onChange(earlier, later);
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        const current = (event.target as HTMLElement).dataset.day;
        if (!current) return;
        const weekday = (new Date(`${current}T00:00:00Z`).getUTCDay() + 6) % 7;
        const moves: Record<string, () => string> = {
            ArrowLeft: () => addDays(current, -1), ArrowRight: () => addDays(current, 1), ArrowUp: () => addDays(current, -7), ArrowDown: () => addDays(current, 7),
            Home: () => addDays(current, -weekday), End: () => addDays(current, 6 - weekday), PageUp: () => addMonths(current, -1), PageDown: () => addMonths(current, 1),
        };
        const target = moves[event.key]?.();
        if (!target) return;
        event.preventDefault();
        const day = !future && target > today ? today : target;
        if (day === current) return;
        moveFocus.current = true;
        setFocused(day);
        if (start) setHovered(day);
    };
    const format = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(dateLocale(language), { ...options, timeZone: 'UTC' });
    const shown = [addMonths(`${month}-01`, -1).slice(0, 7), month];
    // One day takes part in the tab order; the arrow keys reach the others.
    const tabbable = shown.includes(focused.slice(0, 7)) ? focused : `${month}-01`;

    return (
        <div className="flex gap-3 max-sm:flex-col sm:gap-4">
            <div className="flex gap-1 max-sm:flex-wrap sm:w-36 sm:shrink-0 sm:flex-col sm:border-r sm:pr-4" role="group" aria-label={t('Common periods')}>
                {dayRangePresets(today).map((preset) => {
                    const active = !start && preset.from === from && preset.to === to;
                    return <Button key={preset.label} type="button" size="sm" variant={active ? 'secondary' : 'ghost'} aria-pressed={active} className="justify-start px-2 font-normal" onClick={() => { setStart(''); onChange(preset.from, preset.to); }}>{t(preset.label)}</Button>;
                })}
            </div>
            <div className="relative">
                <Button type="button" variant="ghost" size="icon" className="absolute left-0 top-0 h-8 w-8" aria-label={t('Previous month')} onClick={() => setMonth(addMonths(`${month}-01`, -1).slice(0, 7))}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" size="icon" className="absolute right-0 top-0 h-8 w-8" aria-label={t('Next month')} disabled={!future && month >= today.slice(0, 7)} onClick={() => setMonth(addMonths(`${month}-01`, 1).slice(0, 7))}><ChevronRight className="h-4 w-4" aria-hidden="true" /></Button>
                <div ref={months} className="flex gap-6" onKeyDown={onKeyDown} onPointerLeave={() => setHovered('')}>
                    {shown.map((value, index) => {
                        const weeks = monthWeeks(value);
                        const name = format(`${value}-01`, { month: 'long', year: 'numeric' });
                        return (
                            <div key={value} className={cn('max-sm:w-full', index === 0 && 'max-sm:hidden')}>
                                <p className="flex h-8 items-center justify-center text-sm font-semibold"><span className="block first-letter:uppercase">{name}</span></p>
                                <table className="mt-1 border-separate border-spacing-x-0 border-spacing-y-0.5 text-sm max-sm:w-full" aria-label={name}>
                                    <thead>
                                        <tr>{weeks[0].map((day) => <th key={day} scope="col" className="h-8 w-9 text-xs font-medium text-muted-foreground" abbr={format(day, { weekday: 'long' })}>{format(day, { weekday: 'narrow' })}</th>)}</tr>
                                    </thead>
                                    <tbody>
                                        {weeks.map((week) => (
                                            <tr key={week[0]}>
                                                {week.map((day) => {
                                                    if (!day.startsWith(value)) return <td key={day} />;
                                                    const end = day === first || day === last;
                                                    const inside = Boolean(first && last && day >= first && day <= last);
                                                    return (
                                                        <td key={day} className={cn('p-0', inside && first !== last && 'bg-primary/10', day === first && 'rounded-l-md', day === last && 'rounded-r-md')}>
                                                            <button type="button" data-day={day} disabled={!future && day > today} tabIndex={day === tabbable ? 0 : -1}
                                                                aria-label={format(day, { dateStyle: 'full' })} aria-pressed={end || inside} aria-current={day === today ? 'date' : undefined}
                                                                onClick={() => choose(day)} onPointerEnter={() => { if (start) setHovered(day); }}
                                                                className={cn('flex h-9 w-9 items-center justify-center rounded-md max-sm:w-full tabular-nums transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:text-muted-foreground/50',
                                                                    day === today && !end && 'font-semibold text-primary ring-1 ring-inset ring-primary/40', end && 'bg-primary font-semibold text-primary-foreground hover:bg-primary')}>
                                                                {Number(day.slice(8))}
                                                            </button>
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        );
                    })}
                </div>
                <p role="status" className="mt-2 text-center text-xs text-muted-foreground">{t(start ? 'Now choose the last day' : 'Choose the first day')}</p>
            </div>
        </div>
    );
}
