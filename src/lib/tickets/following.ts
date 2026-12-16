import type { Role } from '@prisma/client';
import type { TicketAccess } from '@/lib/teams';

/**
 * Whether someone can follow a ticket. The requester is always told about their own ticket, so it is
 * not for them. Staff with access to the ticket can, and so can team members who see it.
 */
export function canFollowTicket(user: { id: string; role: Role }, ticket: { requesterId: string }, access: TicketAccess | null): boolean {
    if (!access || ticket.requesterId === user.id) return false;
    if (access === 'full') return user.role !== 'USER';
    return access === 'read' || access === 'reply';
}
