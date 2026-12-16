import type { Prisma } from '@prisma/client';
import { staffAtWhere } from '@/lib/permissions';
import { teamReadersWhere } from '@/lib/teams';

/**
 * Who hears about a ticket: the people involved in it, never everyone who may open it.
 *
 * - `public`: the requester, the current assignees and the people who follow the ticket.
 * - `internal` (internal notes): only assigned staff and staff who follow the ticket. The requester never does.
 *
 * Being involved grants nothing: everyone must still hold access to the ticket today. The email worker
 * checks the same rules again just before sending, and the in-app feed uses {@link ticketInvolvementWhere}.
 */
export type NotificationAudience = 'public' | 'internal';

export async function ticketNotificationRecipients(
    ticketId: string,
    excludingUserId: string,
    db: Prisma.TransactionClient,
    audience: NotificationAudience = 'public',
): Promise<string[]> {
    const ticket = await db.ticket.findUnique({
        where: { id: ticketId }, select: { id: true, requesterId: true, queueId: true, categoryId: true },
    });
    if (!ticket) return [];
    const where: Prisma.UserWhereInput = audience === 'internal'
        ? {
            isActive: true,
            id: { not: excludingUserId },
            role: { not: 'USER' },
            AND: [
                { OR: [
                    { ticketAssignments: { some: { ticketId } } },
                    // The requester may be on the ticket as a follower from earlier versions; that does not open notes to them.
                    { id: { not: ticket.requesterId }, watchedTickets: { some: { ticketId } } },
                ] },
                staffAtWhere(ticket),
            ],
        }
        : await publicRecipientsWhere(ticket, excludingUserId, db);
    const recipients = await db.user.findMany({ where, select: { id: true } });
    return recipients.map(({ id }) => id);
}

async function publicRecipientsWhere(
    ticket: { id: string; requesterId: string; queueId: string; categoryId: string | null },
    excludingUserId: string,
    db: Prisma.TransactionClient,
): Promise<Prisma.UserWhereInput> {
    const teamReaders = await teamReadersWhere(ticket, db);
    return {
        isActive: true,
        id: { not: excludingUserId },
        AND: [
            { OR: [
                { id: ticket.requesterId },
                { watchedTickets: { some: { ticketId: ticket.id } } },
                { ticketAssignments: { some: { ticketId: ticket.id } } },
            ] },
            { OR: [{ id: ticket.requesterId, role: 'USER' }, staffAtWhere(ticket), ...(teamReaders ? [teamReaders] : [])] },
        ],
    };
}

/** The tickets a person is involved in: theirs, assigned to them, or followed by them. Access is checked separately. */
export function ticketInvolvementWhere(userId: string): Prisma.TicketWhereInput {
    return { OR: [
        { requesterId: userId },
        { assignments: { some: { userId } } },
        { watchers: { some: { userId } } },
    ] };
}

/** The tickets whose internal notes a staff member is told about: assigned to them, or followed without being their own. */
export function internalNoteInvolvementWhere(userId: string): Prisma.TicketWhereInput {
    return { OR: [
        { assignments: { some: { userId } } },
        { requesterId: { not: userId }, watchers: { some: { userId } } },
    ] };
}
