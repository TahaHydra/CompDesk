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
const mockAssignee = jest.fn();
const mockAccess = jest.fn();
jest.mock('@/lib/prisma', () => ({ prisma: {
    $queryRaw: (...args: unknown[]) => mockQuery(...args),
    $executeRaw: (...args: unknown[]) => mockExecute(...args),
    emailDelivery: { updateMany: (...args: unknown[]) => mockUpdate(...args), findUnique: (...args: unknown[]) => mockTarget(...args) },
    appSetting: { findUnique: (...args: unknown[]) => mockSetting(...args) },
    timelineEvent: { findMany: (...args: unknown[]) => mockTimeline(...args) },
    user: { findFirst: (...args: unknown[]) => mockRecipient(...args) },
    ticketAssignee: { findUnique: (...args: unknown[]) => mockAssignee(...args) },
} }));
jest.mock('@/lib/teams', () => ({ ticketAccess: (...args: unknown[]) => mockAccess(...args) }));
jest.mock('@/lib/branding', () => ({ getBrandingConfig: jest.fn().mockResolvedValue({ applicationName: 'Northwind Support', primaryColor: '#1e3a8a', supportEmail: 'help@example.com', footerText: '' }) }));
jest.mock('@/lib/email-logo', () => ({ loadEmailLogo: jest.fn().mockResolvedValue(null) }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: (...args: unknown[]) => mockLoggerError(...args) } }));
jest.mock('@/lib/email', () => ({
    prepareEmailSender: jest.fn().mockResolvedValue({ provider: 'smtp', send: (...args: unknown[]) => mockSend(...args) }),
}));
process.env.AUTH_URL = 'https://support.example.com';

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
const job = (id: string, event = 'TICKET_ASSIGNED') => ({
    id, event, state: 'QUEUED', attempts: 0, timelineIds: ['event'], dbNow, leaseUntil: new Date(dbNow.getTime() + EMAIL_LEASE_MS),
});
/** An active recipient with access; by default an agent assigned to the ticket. */
const eligible = (recipient: { id?: string; role?: string; assigned?: boolean; follows?: boolean; access?: string | null } = {}) => {
    const { id = 'agent', role = 'AGENT', assigned = true, follows = false, access = 'full' } = recipient;
    mockSetting.mockResolvedValue({ value: 'true' });
    mockAccess.mockResolvedValue(access);
    mockAssignee.mockResolvedValue(assigned ? { userId: id } : null);
    mockRecipient.mockResolvedValue(follows ? { id } : null);
    mockTarget.mockResolvedValue({
        ticket: { id: 'ticket-1', key: 'TCK-1', title: 'Demo ticket', queueId: 'queue', categoryId: 'category', requesterId: 'requester', queue: { name: 'Desk' } },
        recipient: { id, role, email: `${id}@example.com`, isActive: true, preferredLanguage: 'en' },
    });
};
const skipped = (id: string) => expect(mockUpdate).toHaveBeenLastCalledWith({
    where: { id, leaseUntil: job(id).leaseUntil, state: 'QUEUED' },
    data: expect.objectContaining({ state: 'SKIPPED', reason: 'RECIPIENT_INELIGIBLE' }),
});
const sent = () => mockSend.mock.calls.map(([to, content]) => ({ to, ...(content as { subject: string; html: string; text: string }) }));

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

it('drops department-wide new ticket emails queued before agents stopped receiving them', async () => {
    queue([job('queued', 'DEPARTMENT_TICKET_CREATED')]);
    eligible({ role: 'SUPER_ADMIN', assigned: false });

    await processEmailDeliveries();

    expect(mockSend).not.toHaveBeenCalled();
    skipped('queued');
});

describe('checks the recipient again just before sending', () => {
    const NOTE = [{ type: 'INTERNAL_NOTE', content: 'Server password is in the vault', metadata: null }];

    it('sends an internal note to an assigned agent, with a direct link and a staff-only mark', async () => {
        queue([job('note', 'INTERNAL_NOTE')]);
        eligible();
        mockTimeline.mockResolvedValue(NOTE);

        await processEmailDeliveries();

        const [email] = sent();
        expect(email.to).toBe('agent@example.com');
        expect(email.subject).toBe('[TCK-1] New internal note: Demo ticket');
        expect(email.html).toContain('href="https://support.example.com/tickets/ticket-1"');
        expect(email.html).toContain('Server password is in the vault');
        expect(email.html).toContain('Staff only');
        expect(email.html).toContain('you are assigned to this ticket');
        expect(email.text).toContain('Open ticket: https://support.example.com/tickets/ticket-1');
    });

    it('sends an internal note to staff who follow the ticket', async () => {
        queue([job('note', 'INTERNAL_NOTE')]);
        eligible({ id: 'follower', assigned: false, follows: true });
        mockTimeline.mockResolvedValue(NOTE);

        await processEmailDeliveries();

        expect(sent().map(({ to }) => to)).toEqual(['follower@example.com']);
        expect(sent()[0].html).toContain('you follow this ticket');
    });

    it.each([
        ['the requester', { id: 'requester', role: 'USER', assigned: false, follows: true }],
        ['a staff requester who only follows their own ticket', { id: 'requester', role: 'AGENT', assigned: false, follows: true }],
        ['a team member who follows the ticket', { id: 'colleague', role: 'USER', assigned: false, follows: true, access: 'reply' }],
        ['an agent who was removed from the ticket', { id: 'former', assigned: false }],
        ['an agent who stopped following the ticket', { id: 'former', assigned: false, follows: false }],
        ['an agent who lost access to the department', { id: 'agent', access: null }],
    ])('never sends an internal note to %s', async (_name, recipient) => {
        queue([job('note', 'INTERNAL_NOTE')]);
        eligible(recipient);
        mockTimeline.mockResolvedValue(NOTE);

        await processEmailDeliveries();

        expect(mockSend).not.toHaveBeenCalled();
        skipped('note');
    });

    it('skips an assignment email once the agent is no longer assigned', async () => {
        queue([job('assigned', 'TICKET_ASSIGNED')]);
        eligible({ assigned: false, follows: true });

        await processEmailDeliveries();

        expect(mockSend).not.toHaveBeenCalled();
        skipped('assigned');
    });

    it('sends a public reply to the requester and skips staff who are neither assigned nor following', async () => {
        queue([job('reply', 'PUBLIC_COMMENT'), job('bystander', 'PUBLIC_COMMENT')]);
        mockTimeline.mockResolvedValue([{ type: 'COMMENT', content: 'We restarted the service.', metadata: null }]);
        eligible({ id: 'requester', role: 'USER', assigned: false });
        await processEmailDeliveries(1);
        eligible({ id: 'bystander', assigned: false, follows: false });
        await processEmailDeliveries(1);

        expect(sent().map(({ to }) => to)).toEqual(['requester@example.com']);
        expect(sent()[0].html).toContain('you requested this ticket');
        skipped('bystander');
    });

    it('skips an inactive account', async () => {
        queue([job('reply', 'PUBLIC_COMMENT')]);
        eligible({ id: 'requester', role: 'USER', assigned: false });
        mockTarget.mockResolvedValue({ ...(await mockTarget()), recipient: { id: 'requester', role: 'USER', email: 'requester@example.com', isActive: false } });

        await processEmailDeliveries();

        expect(mockSend).not.toHaveBeenCalled();
        skipped('reply');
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

it('restores the escalation level and reason from the timeline', async () => {
    queue([job('with-reason', 'TICKET_ESCALATED'), job('without-reason', 'TICKET_ESCALATED')]);
    eligible();
    mockTimeline
        .mockResolvedValueOnce([{ type: 'ESCALATED', content: 'Customer outage', metadata: { level: 2, reasonProvided: true } }])
        .mockResolvedValueOnce([{ type: 'ESCALATED', content: 'Ticket escalated to level 3', metadata: { level: 3, reasonProvided: false } }]);

    await processEmailDeliveries();

    const texts = sent().map(({ text }) => text).sort();
    expect(texts[0]).toContain('Ticket TCK-1 has been escalated to you (Level 2).');
    expect(texts[0]).toContain('Customer outage');
    expect(texts[1]).toContain('Ticket TCK-1 has been escalated to you (Level 3).');
    expect(texts[1]).toContain('No reason provided');
    expect(texts[1]).not.toContain('Ticket escalated to level 3');
    expect(sent()[0].subject).toBe('[TCK-1] Ticket Escalated: Demo ticket');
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
