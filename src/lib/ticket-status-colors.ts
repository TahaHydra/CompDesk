import type { TicketStatus } from '@prisma/client';
import { z } from 'zod';
import { LEVEL_TONES, type LevelTone } from '@/lib/ticket-levels';
import { statusChoice, type StatusMode } from '@/lib/ticket-statuses';

export const STATUS_COLORS_SETTING = 'ticket_status_colors';
const statuses = z.enum(['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT', 'RESOLVED', 'CLOSED', 'WITHDRAWN']);
export const statusColorsSchema = z.partialRecord(statuses, z.enum(LEVEL_TONES));
export type StatusColors = z.infer<typeof statusColorsSchema>;

const defaults: Record<TicketStatus, LevelTone> = {
    NEW: 'green', OPEN: 'blue', PENDING_USER: 'amber', PENDING_AGENT: 'orange',
    RESOLVED: 'slate', CLOSED: 'slate', WITHDRAWN: 'slate',
};

export function parseStatusColors(value?: string): StatusColors {
    if (!value) return {};
    try { return statusColorsSchema.parse(JSON.parse(value)); } catch { return {}; }
}

// Keep the separate classic waiting-for-agent choice when switching to the combined Pending status.
export function statusTone(value: string, mode: StatusMode, colors: StatusColors = {}): LevelTone {
    const status = statuses.safeParse(statusChoice(value, mode));
    if (!status.success) return 'slate';
    const key = status.data;
    return colors[key] ?? (mode === 'classic' && key === 'RESOLVED' ? 'violet' : defaults[key]);
}
