import type { TicketStatus } from '@prisma/client';

/**
 * How statuses are named and which rules they follow.
 *
 * - `standard`: New, In progress (assigned), Pending, Resolved, Closed. First-run setup chooses it.
 * - `classic`: the statuses and rules of CompDesk before 0.9.0-beta.8. An installation without the
 *   setting uses it, so an upgrade changes nothing until a Super Admin switches.
 *
 * Both use the same stored values: switching never modifies a ticket, and the API and webhooks keep
 * the values they always had.
 */
export type StatusMode = 'standard' | 'classic';

export const STATUS_MODE_SETTING = 'ticket_statuses';

export function parseStatusMode(value: string | null | undefined): StatusMode {
    return value === 'standard' ? 'standard' : 'classic';
}

/** The statuses staff can choose on a ticket, in order. */
export const STATUS_CHOICES: Record<StatusMode, readonly TicketStatus[]> = {
    standard: ['NEW', 'OPEN', 'PENDING_USER', 'RESOLVED', 'CLOSED'],
    classic: ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT', 'RESOLVED', 'CLOSED'],
};

/** In standard mode both stored kinds of pending are the single Pending status. */
export function statusChoice(status: string, mode: StatusMode): string {
    return mode === 'standard' && status === 'PENDING_AGENT' ? 'PENDING_USER' : status;
}

/** The same for a list filter, where `pending` covers both kinds. Older links keep working. */
export function statusFilter(filter: string, mode: StatusMode): string {
    return mode === 'standard' && (filter === 'PENDING_USER' || filter === 'PENDING_AGENT') ? 'pending' : filter;
}

/** Everyone who can open the ticket may reopen a resolved one; a closed one needs staff. Classic mode has no such action. */
export function canReopen(status: string, isStaff: boolean, mode: StatusMode): boolean {
    return mode === 'standard' && (status === 'RESOLVED' || (status === 'CLOSED' && isStaff));
}
