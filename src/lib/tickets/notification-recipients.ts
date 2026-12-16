import type { Prisma } from '@prisma/client';
import { staffAtWhere } from '@/lib/permissions';
import { teamReadersWhere } from '@/lib/teams';

/** Watching or being assigned does not grant access; current roles and grants are checked before sending. */
export async function ticketNotificationRecipients(ticketId: string, excludingUserId: string, db: Prisma.TransactionClient): Promise<string[]> {
    const ticket = await db.ticket.findUnique({
        where: { id: ticketId }, select: { id: true, requesterId: true, queueId: true, categoryId: true },
    });
    if (!ticket) return [];
    const teamReaders = await teamReadersWhere(ticket, db);
    const recipients = await db.user.findMany({
        where: {
            isActive: true,
            id: { not: excludingUserId },
            AND: [
                { OR: [
                    { id: ticket.requesterId },
                    { watchedTickets: { some: { ticketId } } },
                    { ticketAssignments: { some: { ticketId } } },
                ] },
                { OR: [{ id: ticket.requesterId, role: 'USER' }, staffAtWhere(ticket), ...(teamReaders ? [teamReaders] : [])] },
            ],
        },
        select: { id: true },
    });
    return recipients.map(({ id }) => id);
}
