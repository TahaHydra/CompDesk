import { processEmailDeliveries } from '@/lib/email-delivery-worker';

const mockQuery = jest.fn();
const mockUpdate = jest.fn();
const mockSetting = jest.fn();
const mockTarget = jest.fn();
const mockSend = jest.fn();
const mockAgentQueues = jest.fn();
jest.mock('@/lib/prisma', () => ({ prisma: {
    $queryRaw: (...args: unknown[]) => mockQuery(...args),
    emailDelivery: { updateMany: (...args: unknown[]) => mockUpdate(...args), findUnique: (...args: unknown[]) => mockTarget(...args) },
    appSetting: { findUnique: (...args: unknown[]) => mockSetting(...args) },
} }));
jest.mock('@/lib/permissions', () => ({
    canAccessTicket: jest.fn().mockResolvedValue(true),
    getAgentAccessibleQueueIds: (...args: unknown[]) => mockAgentQueues(...args),
}));
jest.mock('@/lib/branding', () => ({ getBrandingConfig: jest.fn().mockResolvedValue({}) }));
jest.mock('@/lib/email', () => ({
    prepareEmailSender: jest.fn().mockResolvedValue({ provider: 'smtp', send: (...args: unknown[]) => mockSend(...args) }),
    newTicketForDepartmentEmail: jest.fn().mockReturnValue({ subject: 'Demo ticket', html: '<p>Demo ticket</p>' }),
}));

beforeEach(() => {
    jest.clearAllMocks();
    mockUpdate.mockResolvedValue({ count: 1 });
});

it('retries a failure before provider submission without marking acceptance uncertain', async () => {
    const leaseUntil = new Date(Date.now() + 300_000);
    mockQuery.mockResolvedValueOnce([{ id: 'queued', leaseUntil, event: 'PUBLIC_COMMENT', state: 'QUEUED', attempts: 0 }]).mockResolvedValue([]);
    mockSetting.mockRejectedValue(new Error('database connection dropped'));

    await expect(processEmailDeliveries()).resolves.toBeUndefined();
    expect(mockUpdate).toHaveBeenLastCalledWith({
        where: { id: 'queued', leaseUntil, state: 'QUEUED' },
        data: expect.objectContaining({ state: 'RETRYING', reason: 'PREPARATION_UNAVAILABLE', nextAttemptAt: expect.any(Date), leaseUntil: null }),
    });
});

it('skips a department notification after the recipient loses agent membership', async () => {
    const leaseUntil = new Date(Date.now() + 300_000);
    mockQuery.mockResolvedValueOnce([{ id: 'queued', leaseUntil, event: 'DEPARTMENT_TICKET_CREATED', state: 'QUEUED', attempts: 0 }]).mockResolvedValue([]);
    mockSetting.mockResolvedValue({ value: 'true' });
    mockTarget.mockResolvedValue({
        ticket: { id: 'ticket', key: 'TCK-1', title: 'Demo ticket', queueId: 'queue', requesterId: 'requester', queue: { name: 'Desk' } },
        recipient: { id: 'admin', role: 'SUPER_ADMIN', email: 'admin@example.com', isActive: true },
    });
    mockAgentQueues.mockResolvedValue([]);
    mockSend.mockResolvedValue(true);

    await processEmailDeliveries();

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenLastCalledWith({
        where: { id: 'queued', leaseUntil, state: 'QUEUED' },
        data: expect.objectContaining({ state: 'SKIPPED', reason: 'RECIPIENT_INELIGIBLE' }),
    });
});
