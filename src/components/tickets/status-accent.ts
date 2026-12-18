import type { LevelTone } from '@/lib/ticket-levels';
import { statusTone, type StatusColors } from '@/lib/ticket-status-colors';
import type { StatusMode } from '@/lib/ticket-statuses';

// Use currentColor for the ring, fill or chart segment so each status has a single accent.
const accents: Record<LevelTone, string> = {
    green: 'text-green-500', blue: 'text-sky-500', amber: 'text-amber-500',
    orange: 'text-orange-500', cyan: 'text-cyan-500', violet: 'text-violet-500',
    red: 'text-red-500', pink: 'text-pink-500', slate: 'text-foreground',
};

export function statusAccent(status: string, mode: StatusMode, colors: StatusColors) {
    return accents[statusTone(status, mode, colors)];
}
