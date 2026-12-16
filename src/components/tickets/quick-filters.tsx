'use client';

import { AlertTriangle, CalendarDays, CircleDot, Clock, UserPlus, type LucideIcon } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import type { TicketList } from '@/components/tickets/use-ticket-list';
import { dayRangePresets, localDay } from '@/lib/dates';
import type { TicketFilters } from '@/lib/ticket-list';
import { cn } from '@/lib/utils';

interface QuickFilter {
    label: string;
    icon: LucideIcon;
    patch: Partial<TicketFilters>;
    cleared: Partial<TicketFilters>;
    staffOnly?: boolean;
}

const same = (left: unknown, right: unknown) => Array.isArray(left) && Array.isArray(right)
    ? left.length === right.length && left.every((value) => right.includes(value))
    : left === right;

/** The filters used every day, one press each. They set the same filters as the headings, so they add up with them. */
export function TicketQuickFilters({ list }: { list: TicketList }) {
    const { t } = useLanguage();
    const { from, to } = dayRangePresets(localDay()).find((preset) => preset.label === 'Last 7 days')!;
    const filters: QuickFilter[] = [
        { label: t('Unresolved'), icon: CircleDot, patch: { statuses: ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT'] }, cleared: { statuses: [] } },
        { label: t('To assign'), icon: UserPlus, patch: { assigneeId: 'unassigned' }, cleared: { assigneeId: 'all' }, staffOnly: true },
        { label: t('Pending'), icon: Clock, patch: { statuses: ['PENDING_USER', 'PENDING_AGENT'] }, cleared: { statuses: [] } },
        { label: t('Urgent or high'), icon: AlertTriangle, patch: { priorities: ['HIGH', 'URGENT'] }, cleared: { priorities: [] } },
        { label: t('Last 7 days'), icon: CalendarDays, patch: { from, to }, cleared: { from: '', to: '' } },
    ];
    return (
        <div role="group" aria-label={t('Quick filters')} className="flex gap-2 overflow-x-auto border-b px-3 py-2.5 [scrollbar-width:none]">
            {filters.filter((filter) => !filter.staffOnly || list.role !== 'USER').map(({ label, icon: Icon, patch, cleared }) => {
                const active = (Object.keys(patch) as Array<keyof TicketFilters>).every((key) => same(list.filters[key], patch[key]));
                return (
                    <button key={label} type="button" aria-pressed={active} onClick={() => list.change(active ? cleared : patch)}
                        className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                            active ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:border-primary/40 hover:text-foreground')}>
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />{label}
                    </button>
                );
            })}
        </div>
    );
}
