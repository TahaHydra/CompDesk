import { Prisma, type EmailDelivery, type Role } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getBrandingConfig, type BrandingConfig } from '@/lib/branding';
import { prepareEmailSender } from '@/lib/email';
import { loadEmailLogo } from '@/lib/email-logo';
import { emailEventSetting } from '@/lib/email-queue';
import {
    EMAIL_CONCURRENCY, EMAIL_LEASE_MS, EMAIL_MIN_SEND_LEASE_MS, EMAIL_SEND_TIMEOUT_MS, EMAIL_TICK_LIMIT,
    emailErrorIdentity, getEmailFailure, nextEmailAttempt,
} from '@/lib/email-queue-policy';
import { normalizeLanguage, translate, type AppLanguage } from '@/lib/i18n';
import logger from '@/lib/logger';
import { ticketHistoryText } from '@/lib/ticket-history';
import { getStatusMode } from '@/lib/ticket-statuses-server';
import { ticketAccess } from '@/lib/teams';
import { projectPublicTicketTimelineEvent, ticketPublicTitle } from '@/lib/ticket-form/privacy';
import { renderTicketEmail, ticketPageUrl, type EmailLogo, type TicketEmailReason } from '@/lib/ticket-email';

const emailAddress = z.email();
type Outcome = { state: Exclude<EmailDelivery['state'], 'QUEUED' | 'SENDING'>; reason: string | null; nextAttemptAt?: Date };
type QueuedEmail = Pick<EmailDelivery, 'id' | 'event' | 'timelineIds' | 'attempts'> & {
    leaseUntil: Date;
    state: 'QUEUED' | 'RETRYING';
    dbNow: Date;
};
type Sender = Awaited<ReturnType<typeof prepareEmailSender>>;
type Owned = { id: string; leaseUntil: Date; state: EmailDelivery['state'] };

// Lease times always come from the database clock so app server skew cannot strand or steal jobs.
const dbNow = Prisma.raw(`timezone('UTC', now())`);
const interval = (ms: number) => Prisma.raw(`INTERVAL '${Math.trunc(ms)} milliseconds'`);
// TIMESTAMP(3) columns hold UTC wall time; a text cast avoids session time zone conversion.
const utcTimestamp = (value: Date) => Prisma.sql`${value.toISOString()}::timestamp(3)`;

class SendDeadlineError extends Error {}

function retryOutcome(attempts: number, reason: string, now: Date, retryAfterMs?: number): Outcome {
    const nextAttemptAt = nextEmailAttempt(attempts, now.getTime(), retryAfterMs);
    return nextAttemptAt ? { state: 'RETRYING', reason, nextAttemptAt } : { state: 'FAILED', reason };
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SendDeadlineError('Email submission deadline reached')), ms);
    });
    return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** Memoize a load for one run, but let a failed load be retried by the next job. */
function shared<T>(load: () => Promise<T>) {
    let pending: Promise<T> | undefined;
    return () => (pending ??= load().catch((error: unknown) => {
        pending = undefined;
        throw error;
    }));
}

async function claimEmail() {
    // QUEUED jobs are always due: their next_attempt_at was written with the enqueuing server's clock.
    const [claimed] = await prisma.$queryRaw<QueuedEmail[]>`
        WITH pending AS (
            SELECT "id" FROM "email_deliveries"
            WHERE ("state" = 'QUEUED' OR ("state" = 'RETRYING' AND "next_attempt_at" <= ${dbNow}))
                AND ("lease_until" IS NULL OR "lease_until" <= ${dbNow})
            ORDER BY "next_attempt_at", "created_at", "id"
            FOR UPDATE SKIP LOCKED LIMIT 1
        )
        UPDATE "email_deliveries" AS delivery
        SET "lease_until" = ${dbNow} + ${interval(EMAIL_LEASE_MS)}
        FROM pending WHERE delivery."id" = pending."id"
        RETURNING delivery."id", delivery."lease_until" AS "leaseUntil", delivery."state",
            delivery."event", delivery."timeline_ids" AS "timelineIds", delivery."attempts", ${dbNow} AS "dbNow"`;
    return claimed;
}

/** Moves an owned job to SENDING only with enough lease left, and renews the lease for the submission. */
async function startSending(owned: Owned, attempts: number, provider: string) {
    const [sending] = await prisma.$queryRaw<Array<{ leaseUntil: Date }>>`
        UPDATE "email_deliveries"
        SET "state" = 'SENDING', "attempts" = ${attempts}::int, "provider" = ${provider},
            "lease_until" = ${dbNow} + ${interval(EMAIL_LEASE_MS)}
        WHERE "id" = ${owned.id} AND "state" = ${owned.state}::"EmailDeliveryState"
            AND "lease_until" = ${utcTimestamp(owned.leaseUntil)}
            AND "lease_until" >= ${dbNow} + ${interval(EMAIL_MIN_SEND_LEASE_MS)}
        RETURNING "lease_until" AS "leaseUntil"`;
    return sending;
}

function escalationDetails({ content, metadata }: { content: string | null; metadata: Prisma.JsonValue }, language: AppLanguage) {
    const data = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
    const level = typeof data.level === 'number' && Number.isInteger(data.level) && data.level > 0 ? data.level : null;
    const reason = data.reasonProvided === false ? '' : (content ?? '').trim();
    return { level, reason: reason || translate(language, 'No reason provided') };
}

type EmailTicket = { id: string; key: string; title: string; formSchemaSnapshot: unknown; queue: { name: string } };

async function renderEmail(job: QueuedEmail, ticket: EmailTicket, look: Look, language: AppLanguage, reason: TicketEmailReason) {
    const t = (key: string, values?: Record<string, string | number>) => translate(language, key, values);
    const base = {
        branding: look.branding,
        logo: look.logo,
        language,
        reason,
        ticket: { key: ticket.key, title: ticketPublicTitle(ticket), department: ticket.queue.name },
        ticketUrl: ticketPageUrl(ticket.id),
    };
    if (job.event === 'TICKET_CREATED') return renderTicketEmail({ ...base, kind: 'created' });
    if (job.event === 'TICKET_ASSIGNED') return renderTicketEmail({ ...base, kind: 'assigned' });
    // Agents are no longer emailed about every new ticket of their department; jobs queued before are dropped.
    if (job.event === 'DEPARTMENT_TICKET_CREATED') return null;

    const entries = await prisma.timelineEvent.findMany({
        where: { id: { in: job.timelineIds }, ticketId: ticket.id, deletedAt: null },
        select: { type: true, content: true, metadata: true },
    });
    if (job.event === 'PUBLIC_COMMENT') {
        const comment = entries.find(({ type }) => type === 'COMMENT');
        return comment ? renderTicketEmail({ ...base, kind: 'comment', detail: comment.content ?? '' }) : null;
    }
    if (job.event === 'INTERNAL_NOTE') {
        // Rendered only for a recipient checked as staff above, and only from an entry that is still an internal note.
        const note = entries.find(({ type }) => type === 'INTERNAL_NOTE');
        return note ? renderTicketEmail({ ...base, kind: 'internal_note', detail: note.content ?? '' }) : null;
    }
    if (job.event === 'TICKET_ESCALATED') {
        const escalation = entries.find(({ type }) => type === 'ESCALATED');
        if (!escalation) return null;
        const { level, reason: why } = escalationDetails(escalation, language);
        return renderTicketEmail({ ...base, kind: 'escalated', level, detail: why });
    }
    const statusMode = await getStatusMode();
    const details = entries.filter(({ type }) => type === 'STATUS_CHANGE' || type === 'PRIORITY_CHANGE')
        .map((entry) => ticketHistoryText(projectPublicTicketTimelineEvent(ticket, entry), language, t, statusMode))
        .filter(Boolean).join('\n');
    return details ? renderTicketEmail({ ...base, kind: 'updated', detail: details }) : null;
}

type Target = {
    ticket: { id: string; queueId: string; categoryId: string | null; requesterId: string } | null;
    recipient: { id: string; email: string; role: Role; isActive: boolean } | null;
};

async function follows(ticketId: string, userId: string) {
    return !!await prisma.user.findFirst({
        where: { id: userId, watchedTickets: { some: { ticketId } } },
        select: { id: true },
    });
}

/**
 * Checks again, just before sending, that the recipient is still involved in the ticket and may still
 * open it: removed assignees, disabled accounts and people who stopped following get nothing.
 * Returns why they receive the email, or null when they no longer should.
 */
async function validateRecipient(event: QueuedEmail['event'], target: Target): Promise<TicketEmailReason | null> {
    const { ticket, recipient } = target;
    if (!ticket || !recipient?.isActive) return null;
    if (event === 'DEPARTMENT_TICKET_CREATED') return null;
    const access = await ticketAccess(recipient, ticket);
    if (!access) return null;
    if (event === 'TICKET_CREATED') return recipient.id === ticket.requesterId ? 'requester' : null;
    const assigned = access === 'full' && recipient.role !== 'USER' && !!await prisma.ticketAssignee.findUnique({
        where: { ticketId_userId: { ticketId: ticket.id, userId: recipient.id } },
        select: { userId: true },
    });
    if (event === 'TICKET_ASSIGNED' || event === 'TICKET_ESCALATED') return assigned ? 'assignee' : null;
    if (event === 'INTERNAL_NOTE') {
        // Staff with their own access to the ticket only: never a requester, never through a team.
        if (recipient.role === 'USER' || access !== 'full') return null;
        if (assigned) return 'assignee';
        if (recipient.id === ticket.requesterId) return null;
        return await follows(ticket.id, recipient.id) ? 'follower' : null;
    }
    if (recipient.id === ticket.requesterId) return 'requester';
    if (assigned) return 'assignee';
    return await follows(ticket.id, recipient.id) ? 'follower' : null;
}

type Look = { branding: BrandingConfig; logo: EmailLogo | null };

async function deliverEmail(job: QueuedEmail, loads: { look: () => Promise<Look>; sender: () => Promise<Sender> }) {
    const skew = job.dbNow.getTime() - Date.now();
    const clock = () => new Date(Date.now() + skew);
    let owned: Owned = { id: job.id, leaseUntil: job.leaseUntil, state: job.state };

    const finish = async (result: Outcome, extra: Partial<Pick<EmailDelivery, 'attempts' | 'provider'>> = {}) => {
        await prisma.emailDelivery.updateMany({
            where: owned,
            data: {
                ...result, ...extra, leaseUntil: null,
                ...(result.state === 'RETRYING' ? {} : { finishedAt: clock(), timelineIds: [] }),
            },
        });
    };
    const attempts = job.attempts + 1;
    let content: NonNullable<Awaited<ReturnType<typeof renderEmail>>>;
    let recipientEmail: string;
    let sender: Sender;
    try {
        const setting = await prisma.appSetting.findUnique({ where: { key: emailEventSetting[job.event] }, select: { value: true } });
        if (setting?.value !== 'true') return finish({ state: 'SKIPPED', reason: 'NOTIFICATION_DISABLED' });
        const look = await loads.look();
        sender = await loads.sender();
        // Read the account and ticket after preparing the transport so these checks
        // use current membership, role, address, and ticket data close to submission.
        const target = await prisma.emailDelivery.findUnique({
            where: owned,
            select: {
                ticket: { select: { id: true, requesterId: true, queueId: true, categoryId: true, key: true, title: true, formSchemaSnapshot: true, queue: { select: { name: true } } } },
                recipient: { select: { id: true, role: true, email: true, isActive: true, preferredLanguage: true } },
            },
        });
        const reason = target?.recipient && target.ticket ? await validateRecipient(job.event, target) : null;
        if (!target?.recipient || !target.ticket || !reason) {
            return finish({ state: 'SKIPPED', reason: 'RECIPIENT_INELIGIBLE' });
        }
        const address = emailAddress.safeParse(target.recipient.email);
        if (!address.success) return finish({ state: 'SKIPPED', reason: 'RECIPIENT_ADDRESS_INVALID' });
        recipientEmail = address.data;
        const rendered = await renderEmail(job, target.ticket, look, normalizeLanguage(target.recipient.preferredLanguage), reason);
        if (!rendered) return finish({ state: 'SKIPPED', reason: 'EVENT_UNAVAILABLE' });
        content = rendered;
        if (!sender.send) return finish({ state: 'FAILED', reason: 'PROVIDER_NOT_CONFIGURED' }, { provider: sender.provider });
    } catch {
        return finish(retryOutcome(attempts, 'PREPARATION_UNAVAILABLE', clock()), { attempts });
    }
    const send = sender.send;

    // A claim can expire safely during preparation. Once we begin submission, a lost
    // worker may have reached the provider, so its expired lease needs operator review.
    const sending = await startSending(owned, attempts, sender.provider);
    if (!sending) {
        // Too little lease left, or another worker owns the job now: release it without counting an attempt.
        await prisma.emailDelivery.updateMany({ where: owned, data: { leaseUntil: null } });
        return;
    }
    owned = { id: job.id, leaseUntil: sending.leaseUntil, state: 'SENDING' };

    let outcome: Outcome;
    try {
        const accepted = await withDeadline(send(recipientEmail, content), EMAIL_SEND_TIMEOUT_MS);
        outcome = accepted ? { state: 'ACCEPTED', reason: null } : { state: 'FAILED', reason: 'SMTP_REJECTED' };
    } catch (error) {
        const failure = error instanceof SendDeadlineError
            ? { status: 'UNCERTAIN' as const, reason: 'OUTCOME_UNKNOWN' }
            : getEmailFailure(sender.provider, error);
        outcome = failure.status === 'RETRYING'
            ? retryOutcome(attempts, failure.reason, clock(), failure.retryAfterMs)
            : { state: failure.status, reason: failure.reason };
    }
    await finish(outcome);
}

async function loadLook(): Promise<Look> {
    const branding = await getBrandingConfig();
    // A missing or unreadable logo leaves the name alone in the header; it never holds an email back.
    const logo = await loadEmailLogo(branding).catch(() => null);
    return { branding, logo };
}

/** Drains due jobs with bounded concurrency; returns how many jobs were claimed. */
export async function processEmailDeliveries(limit = EMAIL_TICK_LIMIT) {
    await prisma.$executeRaw`
        UPDATE "email_deliveries"
        SET "state" = 'UNCERTAIN', "reason" = 'OUTCOME_UNKNOWN', "lease_until" = NULL,
            "finished_at" = ${dbNow}, "timeline_ids" = '{}'
        WHERE "state" = 'SENDING' AND "lease_until" <= ${dbNow}`;

    const loads = { look: shared(loadLook), sender: shared(prepareEmailSender) };
    let claimed = 0;
    let drained = false;
    const lane = async () => {
        while (!drained && claimed < limit) {
            claimed += 1;
            const job = await claimEmail();
            if (!job) {
                claimed -= 1;
                drained = true;
                return;
            }
            await deliverEmail(job, loads);
        }
    };
    const results = await Promise.allSettled(Array.from({ length: Math.min(EMAIL_CONCURRENCY, limit) }, lane));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
    return claimed;
}

export async function cleanupEmailDeliveries() {
    return prisma.$executeRaw`
        DELETE FROM "email_deliveries" WHERE "id" IN (
            SELECT "id" FROM "email_deliveries" WHERE "finished_at" < ${dbNow} - INTERVAL '30 days'
            ORDER BY "finished_at", "id" FOR UPDATE SKIP LOCKED LIMIT 1000
        )`;
}

let nextCleanup = 0;

/** One worker pass; returns the delay before the next pass. */
export async function runEmailDeliveryTick() {
    let claimed = 0;
    try {
        claimed = await processEmailDeliveries();
    } catch (error) {
        logger.error('Email delivery worker failed. Expired claims will be marked for review.', { error: emailErrorIdentity(error) });
    }
    if (Date.now() >= nextCleanup) {
        try {
            const removed = await cleanupEmailDeliveries();
            nextCleanup = Date.now() + (removed === 1000 ? 60_000 : 3_600_000);
        } catch (error) {
            nextCleanup = Date.now() + 60_000;
            logger.error('Email delivery retention cleanup failed.', { error: emailErrorIdentity(error) });
        }
    }
    // Keep draining a backlog instead of waiting for the regular interval.
    return claimed >= EMAIL_TICK_LIMIT ? 250 : 5000;
}

let started = false;

export function startEmailDeliveryWorker() {
    if (started) return;
    started = true;
    const loop = async () => {
        const delay = await runEmailDeliveryTick().catch(() => 5000);
        setTimeout(() => void loop(), delay).unref();
    };
    void loop();
}
