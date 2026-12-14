import { Prisma } from '@prisma/client';
import { processEmailDeliveries, runEmailDeliveryTick } from '@/lib/email-delivery-worker';
import { EMAIL_CONCURRENCY, EMAIL_LEASE_MS, EMAIL_SEND_TIMEOUT_MS } from '@/lib/email-queue-policy';

const mockQuery = jest.fn();
const mockExecute = jest.fn();
const mockUpdate = jest.fn();
const mockSetting = jest.fn();
const mockTarget = jest.fn();
const mockSend = jest.fn();
const mockRecipient = jest.fn();
const mockTimeline = jest.fn();
const mockLoggerError = jest.fn();
const mockUpdatedEmail = jest.fn((...args: unknown[]) => ({ subject: 'Update', html: String(args[4]) }));
jest.mock('@/lib/prisma', () => ({ prisma: {
    $queryRaw: (...args: unknown[]) => mockQuery(...args),
    $executeRaw: (...args: unknown[]) => mockExecute(...args),
    emailDelivery: { updateMany: (...args: unknown[]) => mockUpdate(...args), findUnique: (...args: unknown[]) => mockTarget(...args) },
    appSetting: { findUnique: (...args: unknown[]) => mockSetting(...args) },
    timelineEvent: { findMany: (...args: unknown[]) => mockTimeline(...args) },
    user: { findFirst: (...args: unknown[]) => mockRecipient(...args) },
    ticketAssignee: { findUnique: jest.fn().mockResolvedValue({ userId: 'agent' }) },
} }));
jest.mock('@/lib/permissions', () => ({
    canAccessTicket: jest.fn().mockResolvedValue(true),
    newTicketAudienceWhere: (location: object) => ({ audience: location }),
}));
jest.mock('@/lib/branding', () => ({ getBrandingConfig: jest.fn().mockResolvedValue({}) }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: (...args: unknown[]) => mockLoggerError(...args) } }));
jest.mock('@/lib/email', () => ({
    prepareEmailSender: jest.fn().mockResolvedValue({ provider: 'smtp', send: (...args: unknown[]) => mockSend(...args) }),
    newTicketForDepartmentEmail: jest.fn().mockReturnValue({ subject: 'Demo ticket', html: '<p>Demo ticket</p>' }),
    ticketUpdatedEmail: (...args: unknown[]) => mockUpdatedEmail(...args),
}));

const sql = (args: unknown[]) => Prisma.sql(args[0] as TemplateStringsArray, ...args.slice(1));
const isClaim = (args: unknown[]) => sql(args).sql.includes('WITH pending');
const isStartSending = (args: unknown[]) => sql(args).sql.includes(`SET "state" = 'SENDING'`);
const renewedLease = new Date('2030-01-01T00:05:00.000Z');

/** Serves claims from a list and grants every SENDING transition unless told otherwise. */
function queue(jobs: object[], grant = true) {
    const pending = [...jobs];
    mockQuery.mockImplementation(async (...args: unknown[]) => {
        if (isClaim(args)) return pending.length ? [pending.shift()] : [];
        if (isStartSending(args)) return grant ? [{ leaseUntil: renewedLease }] : [];
        throw new Error('unexpected query');
    });
}
// The database clock is an hour behind the app server here; leases must still work.
const dbNow = new Date(Date.now() - 3_600_000);
const job = (id: string, event = 'DEPARTMENT_TICKET_CREATED') => ({
    id, event, state: 'QUEUED', attempts: 0, timelineIds: ['event'], dbNow, leaseUntil: new Date(dbNow.getTime() + EMAIL_LEASE_MS),
});
const eligible = (event = 'DEPARTMENT_TICKET_CREATED') => {
    mockSetting.mockResolvedValue({ value: 'true' });
    mockRecipient.mockResolvedValue({ id: 'agent' });
    mockTarget.mockResolvedValue({
        ticket: { id: 'ticket', key: 'TCK-1', title: 'Demo ticket', queueId: 'queue', categoryId: 'category', requesterId: 'requester', queue: { name: 'Desk' } },
        recipient: { id: 'agent', role: event === 'DEPARTMENT_TICKET_CREATED' ? 'SUPER_ADMIN' : 'AGENT', email: 'agent@example.com', isActive: true },
    });
};

beforeEach(() => {
    jest.clearAllMocks();
    mockUpdate.mockResolvedValue({ count: 1 });
    mockExecute.mockResolvedValue(0);
    mockSend.mockResolvedValue(true);
});

it('retries a failure before provider submission without marking acceptance uncertain', async () => {
    queue([job('queued', 'PUBLIC_COMMENT')]);
    mockSetting.mockRejectedValue(new Error('database connection dropped'));

    await expect(processEmailDeliveries()).resolves.toBe(1);
    expect(mockUpdate).toHaveBeenLastCalledWith({
        where: { id: 'queued', leaseUntil: job('queued').leaseUntil, state: 'QUEUED' },
        data: expect.objectContaining({ state: 'RETRYING', reason: 'PREPARATION_UNAVAILABLE', nextAttemptAt: expect.any(Date), leaseUntil: null }),
    });
    // Retry timing follows the database clock, not the skewed app clock.
    const { nextAttemptAt } = mockUpdate.mock.lastCall[0].data;
    expect(nextAttemptAt.getTime()).toBeLessThan(dbNow.getTime() + 120_000);
});

it('skips a department notification after the recipient loses access to its department or category', async () => {
    queue([job('queued')]);
    eligible();
    mockRecipient.mockResolvedValue(null);

    await processEmailDeliveries();

    const { where } = mockRecipient.mock.calls[0][0];
    expect(where.AND[0]).toEqual({ id: 'agent' });
    expect(where.AND[1].audience).toMatchObject({ queueId: 'queue', categoryId: 'category' });

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenLastCalledWith({
        where: { id: 'queued', leaseUntil: job('queued').leaseUntil, state: 'QUEUED' },
        data: expect.objectContaining({ state: 'SKIPPED', reason: 'RECIPIENT_INELIGIBLE' }),
    });
});

it('compares every lease with the database clock and finishes under the renewed lease', async () => {
    queue([job('queued')]);
    eligible();

    await processEmailDeliveries();

    const sweep = sql(mockExecute.mock.calls[0]);
    expect(sweep.sql).toContain(`"lease_until" <= timezone('UTC', now())`);
    expect(sweep.values).toEqual([]);
    const start = sql(mockQuery.mock.calls.find(isStartSending)!);
    expect(start.sql).toMatch(/"lease_until" >= timezone\('UTC', now\(\)\) \+ INTERVAL '60000 milliseconds'/);
    expect(start.values.some((value) => value instanceof Date)).toBe(false);
    expect(mockSend).toHaveBeenCalledWith('agent@example.com', expect.anything());
    expect(mockUpdate).toHaveBeenLastCalledWith({
        where: { id: 'queued', leaseUntil: renewedLease, state: 'SENDING' },
        data: expect.objectContaining({ state: 'ACCEPTED', finishedAt: expect.any(Date) }),
    });
    expect(Math.abs(mockUpdate.mock.lastCall[0].data.finishedAt.getTime() - dbNow.getTime())).toBeLessThan(10_000);
});

it('releases a job without an attempt when too little lease remains to submit', async () => {
    queue([job('queued')], false);
    eligible();

    await processEmailDeliveries();

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 'queued', leaseUntil: job('queued').leaseUntil, state: 'QUEUED' },
        data: { leaseUntil: null },
    });
});

it('records a submission that outlives the send deadline for review before the lease ends', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
        queue([job('queued')]);
        eligible();
        mockSend.mockReturnValue(new Promise(() => undefined));

        const run = processEmailDeliveries();
        await jest.advanceTimersByTimeAsync(EMAIL_SEND_TIMEOUT_MS);
        await run;

        expect(mockUpdate).toHaveBeenLastCalledWith({
            where: { id: 'queued', leaseUntil: renewedLease, state: 'SENDING' },
            data: expect.objectContaining({ state: 'UNCERTAIN', reason: 'OUTCOME_UNKNOWN' }),
        });
    } finally {
        jest.useRealTimers();
    }
});

it('sends with bounded concurrency, keeps draining, and stops at the per-run cap', async () => {
    queue(Array.from({ length: 10 }, (_, index) => job(`job-${index}`)));
    eligible();
    let active = 0;
    let peak = 0;
    mockSend.mockImplementation(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return true;
    });

    await expect(processEmailDeliveries(7)).resolves.toBe(7);
    expect(mockSend).toHaveBeenCalledTimes(7);
    expect(peak).toBe(EMAIL_CONCURRENCY);
    await expect(processEmailDeliveries()).resolves.toBe(3);
    expect(mockSend).toHaveBeenCalledTimes(10);
});

it('restores the full escalation wording from the timeline level and reason', async () => {
    queue([job('with-reason', 'TICKET_ESCALATED'), job('without-reason', 'TICKET_ESCALATED')]);
    eligible('TICKET_ESCALATED');
    mockTimeline
        .mockResolvedValueOnce([{ type: 'ESCALATED', content: 'Customer outage', metadata: { level: 2, reasonProvided: true } }])
        .mockResolvedValueOnce([{ type: 'ESCALATED', content: 'Ticket escalated to level 3', metadata: { level: 3, reasonProvided: false } }]);

    await processEmailDeliveries();

    expect(mockUpdatedEmail.mock.calls.map((call) => call[4]).sort()).toEqual([
        'This ticket has been escalated to you (Level 2). Reason: Customer outage',
        'This ticket has been escalated to you (Level 3). Reason: No reason provided',
    ]);
    expect(mockUpdatedEmail).toHaveBeenCalledWith({}, 'TCK-1', 'Demo ticket', 'Ticket Escalated', expect.any(String), 'en');
});

it('runs retention cleanup after a processing failure and logs only sanitized identifiers', async () => {
    const failure = Object.assign(new Error('Cannot reach agent@example.com with password hunter2'), { name: 'PrismaClientKnownRequestError', code: 'P1001' });
    const cleanupFailure = Object.assign(new Error('DELETE failed for agent@example.com'), { name: 'PrismaClientUnknownRequestError' });
    mockExecute.mockRejectedValueOnce(failure).mockRejectedValueOnce(cleanupFailure);

    await expect(runEmailDeliveryTick()).resolves.toBe(5000);

    expect(sql(mockExecute.mock.calls[1]).sql).toContain('DELETE FROM "email_deliveries"');
    expect(mockLoggerError).toHaveBeenCalledWith(expect.stringContaining('worker failed'), { error: { name: 'PrismaClientKnownRequestError', code: 'P1001' } });
    expect(mockLoggerError).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'), { error: { name: 'PrismaClientUnknownRequestError' } });
    expect(JSON.stringify(mockLoggerError.mock.calls)).not.toMatch(/example\.com|hunter2/);
});
