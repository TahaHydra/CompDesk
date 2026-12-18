'use client';

import { ArrowDown, ArrowUp, ChevronsUp, Equal, type LucideIcon } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { useLevelColors } from '@/components/providers/level-colors-provider';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { Badge } from '@/components/ui/badge';
import { statusAccent } from '@/components/tickets/status-accent';
import { formatTicketValue, getStatusBadgeClass } from '@/lib/ticket-display';
import { isPriority, isSeverity, type LevelTone, type PriorityLevel } from '@/lib/ticket-levels';
import type { StatusMode } from '@/lib/ticket-statuses';
import { statusTone, type StatusColors } from '@/lib/ticket-status-colors';
import { cn } from '@/lib/utils';

const PRIORITY_ICONS: Record<PriorityLevel, LucideIcon> = { LOW: ArrowDown, NORMAL: Equal, HIGH: ArrowUp, URGENT: ChevronsUp };

const BADGE = 'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold';

/** `tone` previews a color that has not been saved yet. */
export function PriorityBadge({ value, tone, className }: { value: string | null | undefined; tone?: LevelTone; className?: string }) {
    const { language } = useLanguage();
    const { colors } = useLevelColors();
    if (!isPriority(value)) return null;
    const Icon = PRIORITY_ICONS[value];
    return (
        <span className={cn(BADGE, 'tone', `tone-${tone ?? colors.priority[value]}`, className)}>
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />{formatTicketValue(value, language)}
        </span>
    );
}

export function SeverityBadge({ value, tone, className }: { value: string | null | undefined; tone?: LevelTone; className?: string }) {
    const { language } = useLanguage();
    const { colors } = useLevelColors();
    if (!isSeverity(value)) return null;
    return <span className={cn(BADGE, 'tone', `tone-${tone ?? colors.severity[value]}`, className)}>{formatTicketValue(value, language)}</span>;
}

/** Settings can preview a different mode or an unsaved palette. */
export function StatusBadge({ value, mode, colors, className }: { value: string; mode?: StatusMode; colors?: StatusColors; className?: string }) {
    const { language } = useLanguage();
    const current = useStatusMode();
    const display = mode ?? current.mode;
    const palette = colors ?? current.colors;
    if (display === 'standard') {
        const filled = value === 'NEW' || value === 'PENDING_USER' || value === 'PENDING_AGENT' || value === 'CLOSED';
        return (
            <span className={cn(BADGE, 'gap-1.5 bg-background text-foreground', className)}>
                <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full border-2 border-current', statusAccent(value, display, palette), filled && 'bg-current')} aria-hidden="true" />{formatTicketValue(value, language, 'standard')}
            </span>
        );
    }
    if (Object.hasOwn(palette, value) || value === 'WITHDRAWN') {
        const tone = statusTone(value, display, palette);
        return <span className={cn(BADGE, 'tone', `tone-${tone}`, className)}>{formatTicketValue(value, language)}</span>;
    }
    return <Badge className={cn('whitespace-nowrap text-xs', getStatusBadgeClass(value), className)}>{formatTicketValue(value, language)}</Badge>;
}
