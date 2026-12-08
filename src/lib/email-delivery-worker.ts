import type { EmailDelivery } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getBrandingConfig, type BrandingConfig } from '@/lib/branding';
import { newCommentEmail, newTicketForDepartmentEmail, prepareEmailSender, ticketAssignedEmail, ticketCreatedEmail, ticketUpdatedEmail } from '@/lib/email';
import { emailEventSetting } from '@/lib/email-queue';
import { getEmailFailure, nextEmailAttempt } from '@/lib/email-queue-policy';
import logger from '@/lib/logger';
import { canAccessTicket, getAgentAccessibleQueueIds } from '@/lib/permissions';
import { projectPublicTicketTimelineEvent, ticketPublicTitle } from '@/lib/ticket-form/privacy';

const emailAddress = z.email();
const retentionMs = 30 * 24 * 60 * 60 * 1000;
type Outcome = { state: Exclude<EmailDelivery['state'], 'QUEUED' | 'SENDING'>; reason: string | null; nextAttemptAt?: Date };
type QueuedEmail = Pick<EmailDelivery, 'id' | 'event' | 'timelineIds' | 'attempts'> & {
    leaseUntil: Date;
    state: 'QUEUED' | 'RETRYING';
};

function retryOutcome(attempts: number, reason: string, retryAfterMs?: number): Outcome {
    const nextAttemptAt = nextEmailAttempt(attempts, Date.now(), retryAfterMs);
    return nextAttemptAt ? { state: 'RETRYING', reason, nextAttemptAt } : { state: 'FAILED', reason };
}

async function claimEmail() {
    const [claimed] = await prisma.$queryRaw<QueuedEmail[]>`
        WITH pending AS (
            SELECT "id" FROM "email_deliveries"
            WHERE "state" IN ('QUEUED', 'RETRYING') AND "next_attempt_at" <= timezone('UTC', now())
                AND ("lease_until" IS NULL OR "lease_until" <= timezone('UTC', now()))
            ORDER BY "next_attempt_at", "created_at", "id"
            FOR UPDATE SKIP LOCKED LIMIT 1
        )
        UPDATE "email_deliveries" AS delivery
        SET "lease_until" = timezone('UTC', now()) + INTERVAL '5 minutes'
        FROM pending WHERE delivery."id" = pending."id"
        RETURNING delivery."id", delivery."lease_until" AS "leaseUntil", delivery."state",
            delivery."event", delivery."timeline_ids" AS "timelineIds", delivery."attempts"`;
    return claimed;
}

async function renderEmail(job: QueuedEmail, ticket: {
    id: string; key: string; title: string; formSchemaSnapshot: unknown; queue: { name: string };
}, branding: BrandingConfig) {
    const title = ticketPublicTitle(ticket);
    if (job.event === 'TICKET_CREATED') return ticketCreatedEmail(branding, ticket.key, title);
    if (job.event === 'TICKET_ASSIGNED') return ticketAssignedEmail(branding, ticket.key, title);
    if (job.event === 'DEPARTMENT_TICKET_CREATED') return newTicketForDepartmentEmail(branding, ticket.key, title, ticket.queue.name);

    const entries = await prisma.timelineEvent.findMany({
        where: { id: { in: job.timelineIds }, ticketId: ticket.id, deletedAt: null },
        select: { type: true, content: true, metadata: true },
    });
    if (job.event === 'PUBLIC_COMMENT') {
        const comment = entries.find(({ type }) => type === 'COMMENT');
        return comment ? newCommentEmail(branding, ticket.key, title, (comment.content ?? '').slice(0, 200)) : null;
    }
    if (job.event === 'TICKET_ESCALATED') {
        const escalation = entries.find(({ type }) => type === 'ESCALATED');
        return escalation ? ticketUpdatedEmail(branding, ticket.key, title, 'Ticket Escalated', escalation.content ?? '') : null;
    }
    const details = entries.filter(({ type }) => type === 'STATUS_CHANGE' || type === 'PRIORITY_CHANGE')
        .map((entry) => projectPublicTicketTimelineEvent(ticket, entry).content)
        .filter(Boolean).join(', ');
    return details ? ticketUpdatedEmail(branding, ticket.key, title, 'Ticket Updated', details) : null;
}

async function validateRecipient(event: QueuedEmail['event'], target: {
    ticket: { id: string; queueId: string; requesterId: string } | null;
    recipient: { id: string; email: string; role: Parameters<typeof canAccessTicket>[1]; isActive: boolean } | null;
}) {
    const { ticket, recipient } = target;
    if (!ticket || !recipient?.isActive) return false;
    if (event === 'DEPARTMENT_TICKET_CREATED') {
        return recipient.role !== 'USER' && recipient.id !== ticket.requesterId
            && (await getAgentAccessibleQueueIds(recipient.id)).includes(ticket.queueId);
    }
    if (!await canAccessTicket(recipient.id, recipient.role, ticket)) return false;
    if (event === 'TICKET_CREATED') return recipient.id === ticket.requesterId;
    if (event === 'TICKET_ASSIGNED' || event === 'TICKET_ESCALATED') {
        return recipient.role !== 'USER' && !!await prisma.ticketAssignee.findUnique({
            where: { ticketId_userId: { ticketId: ticket.id, userId: recipient.id } },
            select: { userId: true },
        });
    }
    if (recipient.id === ticket.requesterId) return true;
    return !!await prisma.user.findFirst({
        where: { id: recipient.id, OR: [
            { watchedTickets: { some: { ticketId: ticket.id } } },
            { ticketAssignments: { some: { ticketId: ticket.id } } },
        ] },
        select: { id: true },
    });
}

export async function processEmailDeliveries() {
    const now = new Date();
    await prisma.emailDelivery.updateMany({
        where: { state: 'SENDING', leaseUntil: { lte: now } },
        data: { state: 'UNCERTAIN', reason: 'OUTCOME_UNKNOWN', leaseUntil: null, finishedAt: now, timelineIds: [] },
    });

    let branding: BrandingConfig | undefined;
    let sender: Awaited<ReturnType<typeof prepareEmailSender>> | undefined;
    for (let index = 0; index < 12; index += 1) {
        const job = await claimEmail();
        if (!job) return;
        const owned = { id: job.id, leaseUntil: job.leaseUntil, state: job.state };

        const finish = async (result: Outcome, state: EmailDelivery['state'] = owned.state, extra: Partial<Pick<EmailDelivery, 'attempts' | 'provider'>> = {}) => {
            await prisma.emailDelivery.updateMany({
                where: { ...owned, state },
                data: {
                    ...result, ...extra, leaseUntil: null,
                    ...(result.state === 'RETRYING' ? {} : { finishedAt: new Date(), timelineIds: [] }),
                },
            });
        };
        const attempts = job.attempts + 1;
        let content: Awaited<ReturnType<typeof renderEmail>>;
        let recipientEmail: string;
        try {
            const setting = await prisma.appSetting.findUnique({ where: { key: emailEventSetting[job.event] }, select: { value: true } });
            if (setting?.value !== 'true') {
                await finish({ state: 'SKIPPED', reason: 'NOTIFICATION_DISABLED' });
                continue;
            }
            branding ??= await getBrandingConfig();
            sender ??= await prepareEmailSender();
            // Read the account and ticket after preparing the transport so these checks
            // use current membership, role, address, and ticket data close to submission.
            const target = await prisma.emailDelivery.findUnique({
                where: owned,
                select: {
                    ticket: { select: { id: true, requesterId: true, queueId: true, key: true, title: true, formSchemaSnapshot: true, queue: { select: { name: true } } } },
                    recipient: { select: { id: true, role: true, email: true, isActive: true } },
                },
            });
            if (!target?.recipient || !target.ticket || !await validateRecipient(job.event, target)) {
                await finish({ state: 'SKIPPED', reason: 'RECIPIENT_INELIGIBLE' });
                continue;
            }
            const address = emailAddress.safeParse(target.recipient.email);
            if (!address.success) {
                await finish({ state: 'SKIPPED', reason: 'RECIPIENT_ADDRESS_INVALID' });
                continue;
            }
            recipientEmail = address.data;
            content = await renderEmail(job, target.ticket, branding);
            if (!content) {
                await finish({ state: 'SKIPPED', reason: 'EVENT_UNAVAILABLE' });
                continue;
            }
            if (!sender.send) {
                await finish({ state: 'FAILED', reason: 'PROVIDER_NOT_CONFIGURED' }, owned.state, { provider: sender.provider });
                continue;
            }
        } catch {
            await finish(retryOutcome(attempts, 'PREPARATION_UNAVAILABLE'), owned.state, { attempts });
            continue;
        }

        // A claim can expire safely during preparation. Once we begin submission, a lost
        // worker may have reached the provider, so its expired lease needs operator review.
        const lease = await prisma.emailDelivery.updateMany({
            where: { ...owned, leaseUntil: { equals: job.leaseUntil, gt: new Date() } },
            data: { state: 'SENDING', attempts, provider: sender.provider },
        });
        if (!lease.count) continue;

        let outcome: Outcome;
        try {
            const accepted = await sender.send(recipientEmail, content);
            outcome = accepted ? { state: 'ACCEPTED', reason: null } : { state: 'FAILED', reason: 'SMTP_REJECTED' };
        } catch (error) {
            const failure = getEmailFailure(sender.provider, error);
            outcome = failure.status === 'RETRYING' ? retryOutcome(attempts, failure.reason, failure.retryAfterMs) : { state: failure.status, reason: failure.reason };
        }
        await finish(outcome, 'SENDING');
    }
}

let timer: ReturnType<typeof setInterval> | undefined;
let running = false;
let nextCleanup = 0;

export function startEmailDeliveryWorker() {
    if (timer) return;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            await processEmailDeliveries();
            if (Date.now() >= nextCleanup) {
                const cutoff = new Date(Date.now() - retentionMs);
                const removed = await prisma.$executeRaw`
                    DELETE FROM "email_deliveries" WHERE "id" IN (
                        SELECT "id" FROM "email_deliveries" WHERE "finished_at" < ${cutoff}
                        ORDER BY "finished_at", "id" FOR UPDATE SKIP LOCKED LIMIT 1000
                    )`;
                nextCleanup = Date.now() + (removed === 1000 ? 60_000 : 3_600_000);
            }
        } catch {
            logger.error('Email delivery worker failed. Expired claims will be marked for review.');
        } finally {
            running = false;
        }
    };
    timer = setInterval(() => void tick(), 5000);
    timer.unref();
    void tick();
}
