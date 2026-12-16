import type { EmailNotificationEvent, Prisma } from '@prisma/client';

export const emailEventSetting: Record<EmailNotificationEvent, string> = {
    TICKET_CREATED: 'email_on_ticket_created',
    DEPARTMENT_TICKET_CREATED: 'email_on_ticket_created',
    TICKET_ASSIGNED: 'email_on_ticket_assigned',
    TICKET_UPDATED: 'email_on_ticket_updated',
    TICKET_ESCALATED: 'email_on_ticket_updated',
    PUBLIC_COMMENT: 'email_on_new_comment',
    // Internal notes go to staff only, under the same "new comment" preference.
    INTERNAL_NOTE: 'email_on_new_comment',
};

interface Notification {
    event: EmailNotificationEvent;
    recipientIds: string[];
    timelineIds?: string[];
}

/** Call inside the same transaction that writes the ticket event. */
export async function enqueueTicketEmails(tx: Prisma.TransactionClient, ticketId: string, ...notifications: Notification[]) {
    const jobs = notifications.flatMap(({ event, recipientIds, timelineIds }) =>
        [...new Set(recipientIds)].map((recipientId) => ({ ticketId, recipientId, event, timelineIds })),
    );
    if (!jobs.length) return;

    const keys = [...new Set(jobs.map(({ event }) => emailEventSetting[event]))];
    const settings = await tx.appSetting.findMany({ where: { key: { in: keys }, value: 'true' }, select: { key: true } });
    const enabled = new Set(settings.map(({ key }) => key));
    const now = new Date();
    await tx.emailDelivery.createMany({
        data: jobs.map((job) => ({
            ...job, createdAt: now, nextAttemptAt: now,
            ...(enabled.has(emailEventSetting[job.event]) ? {} : {
                state: 'SKIPPED', reason: 'NOTIFICATION_DISABLED', finishedAt: now, timelineIds: [],
            }),
        })),
    });
}
