import { prisma } from '@/lib/prisma';

/**
 * How long someone stays listed when their browser cannot say that it left, for example after a crash.
 * Browsers slow the timers of hidden tabs down to one a minute, so it must stay above that.
 */
export const PRESENCE_SECONDS = 90;

/** Staff who have this ticket open. Informative only, never used for authorization. */
export async function activeViewers(ticketId: string) {
    const entries = await prisma.ticketPresence.findMany({
        where: { ticketId, lastSeenAt: { gte: new Date(Date.now() - PRESENCE_SECONDS * 1000) } },
        select: { lastSeenAt: true, user: { select: { id: true, name: true, image: true } } },
        orderBy: { lastSeenAt: 'desc' },
    });
    return entries.map(({ user, lastSeenAt }) => ({ ...user, lastSeenAt }));
}
