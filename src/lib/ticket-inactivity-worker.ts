import type { Prisma, TicketStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { enqueueTicketEmails } from '@/lib/email-queue';
import logger from '@/lib/logger';
import { ticketPublicTitle } from '@/lib/ticket-form/privacy';
import { INACTIVITY_SETTING, readInactivitySettings, ruleError, ruleFor, type InactivityRule } from '@/lib/ticket-inactivity';
import { STATUS_CHOICES } from '@/lib/ticket-statuses';
import { getStatusMode } from '@/lib/ticket-statuses-server';
import { statusTimestampChanges } from '@/lib/tickets/lifecycle';
import { ticketNotificationRecipients } from '@/lib/tickets/notification-recipients';
import { fireWebhook } from '@/lib/webhooks';

// Replies and edits do not always touch the parent ticket. Reading or following one is not activity.
function inactive(status: TicketStatus, rule: InactivityRule, now: Date): Prisma.TicketWhereInput {
    const cutoff = new Date(now.getTime() - rule.delay * (rule.unit === 'days' ? 24 : 1) * 3_600_000);
    const recent = [{ createdAt: { gt: cutoff } }, { deletedAt: { gt: cutoff } }];
    return {
        status, updatedAt: { lte: cutoff },
        timeline: { none: { OR: [...recent, { metadata: { path: ['editedAt'], gt: cutoff.toISOString() } }] } },
        attachments: { none: { OR: recent } },
    };
}

export async function processInactiveTickets(now = new Date()) {
    const setting = await prisma.appSetting.findUnique({ where: { key: INACTIVITY_SETTING } });
    const config = readInactivitySettings(setting?.value);
    if (!setting || !config || !config.rules.some((rule) => rule.enabled)) return;
    const { actorId, mode, rules } = config;
    if (mode !== await getStatusMode() || ruleError(rules, mode)) return;
    const actor = { id: actorId, role: 'SUPER_ADMIN' as const, isActive: true };
    if (!await prisma.user.count({ where: actor })) return;

    // Include both stored kinds of Pending, even when they share one display label.
    const eligible = STATUS_CHOICES.classic.flatMap((status) => {
        const rule = ruleFor(status, rules, mode);
        return rule ? [inactive(status, rule, now)] : [];
    });
    if (!eligible.length) return;
    const tickets = await prisma.ticket.findMany({
        where: { OR: eligible }, orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: 25,
        select: { id: true, status: true, version: true, key: true, title: true, formSchemaSnapshot: true },
    });
    for (const ticket of tickets) {
        const { id, status, version } = ticket;
        const rule = ruleFor(status, rules, mode)!;
        const { to } = rule;
        const changed = await prisma.$transaction(async (tx) => {
            // Serialize with ticket activity and other replicas. Recheck after acquiring the lock.
            const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM tickets WHERE id = ${id} FOR UPDATE SKIP LOCKED`;
            if (!locked.length) return false;
            const current = await tx.appSetting.findUnique({ where: { key: INACTIVITY_SETTING } });
            if (current?.value !== setting.value || mode !== await getStatusMode(tx) || !await tx.user.count({ where: actor })) return false;
            const result = await tx.ticket.updateMany({
                where: { id, version, ...inactive(status, rule, now) },
                data: { status: to, updatedAt: now, version: { increment: 1 }, ...statusTimestampChanges(status, to, now) },
            });
            if (!result.count) return false;
            const metadata = { from: status, to, automatic: true, delay: rule.delay, unit: rule.unit };
            const event = await tx.timelineEvent.create({
                data: { ticketId: id, userId: actorId, type: 'STATUS_CHANGE', content: `Status automatically changed from ${status} to ${to}`, metadata },
                select: { id: true },
            });
            await tx.auditLog.create({ data: { userId: actorId, action: 'ticket.inactivity', entity: 'ticket', entityId: id, metadata } });
            const recipientIds = await ticketNotificationRecipients(id, actorId, tx);
            await enqueueTicketEmails(tx, id, { event: 'TICKET_UPDATED', recipientIds, timelineIds: [event.id] });
            return true;
        });
        if (changed && to === 'RESOLVED') await fireWebhook('ticket.resolved', { ticketId: id, key: ticket.key, title: ticketPublicTitle(ticket) });
    }
}

let timer: ReturnType<typeof setTimeout> | undefined;
export function startInactivityWorker() {
    if (timer) return;
    const tick = async () => {
        try { await processInactiveTickets(); }
        catch (error) { logger.error('Ticket inactivity check failed', { error }); }
        finally { timer = setTimeout(tick, 5 * 60_000); timer.unref(); }
    };
    timer = setTimeout(tick, 5_000);
    timer.unref();
}
