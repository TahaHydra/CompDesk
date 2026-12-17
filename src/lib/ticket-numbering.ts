import { generateTicketKey } from '@/lib/utils';

export const TICKET_NUMBERING_KEYS = ['ticket_key_style', 'ticket_key_prefix', 'ticket_key_next_number'] as const;
export const TICKET_KEY_STYLES = ['yearly', 'sequential'] as const;
export type TicketKeyStyle = (typeof TICKET_KEY_STYLES)[number];
export type TicketNumbering = { style: TicketKeyStyle; prefix: string };

/** Used until a Super Admin saves another numbering. */
export const DEFAULT_TICKET_NUMBERING: TicketNumbering = { style: 'yearly', prefix: 'TCK' };
/** 2 to 16 uppercase letters and digits starting with a letter, with single hyphens between groups. */
export const TICKET_KEY_PREFIX_PATTERN = /^(?=.{2,16}$)[A-Z][A-Z0-9]*(-[A-Z0-9]+)*$/;
/** The counter is a 32-bit integer column. */
export const MAX_TICKET_NUMBER = 2_147_483_647;

/** `yearly` gives TCK-2026-000123 and restarts each year. `sequential` gives TCK-123 and never restarts. */
export function formatTicketKey({ style, prefix }: TicketNumbering, year: number, count: number): string {
    return style === 'sequential' ? `${prefix}-${count}` : generateTicketKey(year, count, prefix);
}
