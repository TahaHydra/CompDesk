const mockSendMail = jest.fn();
const mockAuditLog = jest.fn();
const mockFindMany = jest.fn();
const mockClose = jest.fn();
const mockCreateTransport = jest.fn((options: object) => { void options; return { sendMail: mockSendMail, close: mockClose }; });

jest.mock('nodemailer', () => ({
    __esModule: true,
    default: { createTransport: (options: object) => mockCreateTransport(options) },
}));
jest.mock('@/lib/logger', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@/lib/prisma', () => ({
    prisma: { appSetting: { findMany: mockFindMany } },
}));
jest.mock('@/lib/branding', () => ({
    getBrandingConfig: jest.fn(async () => ({
        applicationName: 'CompDesk',
        mainLogoUrl: '',
        lightLogoUrl: '',
        primaryColor: '#4f46e5',
        accentColor: '#8b5cf6',
        footerText: '',
        supportEmail: '',
    })),
}));
jest.mock('@/lib/audit', () => ({ auditLog: mockAuditLog }));

import { getSmtpConfig, prepareEmailSender, resetQueueSmtpTransport, sendEmail } from '@/lib/email';

describe('email delivery', () => {
    beforeEach(() => {
        resetQueueSmtpTransport();
        jest.clearAllMocks();
        mockFindMany.mockResolvedValue([
            { key: 'smtp_host', value: 'smtp.example.com' },
            { key: 'smtp_port', value: '587' },
            { key: 'smtp_secure', value: 'false' },
            { key: 'smtp_user', value: 'sender@example.com' },
            { key: 'smtp_password', value: 'secret' },
            { key: 'smtp_from', value: 'sender@example.com' },
        ]);
        mockSendMail.mockResolvedValue({ accepted: ['recipient@example.com'] });
        mockAuditLog.mockResolvedValue(undefined);
    });

    it('sends group notifications separately so recipients cannot see each other', async () => {
        await expect(sendEmail({
            to: ['one@example.com', 'two@example.com', 'one@example.com'],
            subject: 'Ticket update',
            html: '<p>Update</p>',
        })).resolves.toBe(true);

        expect(mockSendMail).toHaveBeenCalledTimes(2);
        expect(mockSendMail.mock.calls.map(([message]) => message.to)).toEqual(['one@example.com', 'two@example.com']);
        expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.delivery_succeeded' }));
    });

    it('records a classified transport failure', async () => {
        mockSendMail.mockRejectedValue(Object.assign(new Error('blocked'), { code: 'EACCES' }));

        await expect(sendEmail({
            to: 'one@example.com',
            subject: 'Ticket update',
            html: '<p>Update</p>',
        })).resolves.toBe(false);

        expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
            action: 'email.delivery_failed',
            metadata: expect.objectContaining({ error: expect.stringContaining('operating system or container network policy') }),
        }));
    });

    it('lets queued delivery retry a temporary SMTP settings read failure', async () => {
        mockFindMany.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('database connection dropped'));
        await expect(prepareEmailSender()).rejects.toThrow('database connection dropped');
        expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('reuses one pooled queue transport that never resends a message after a dropped connection', async () => {
        const first = await prepareEmailSender();
        const second = await prepareEmailSender();
        await expect(first.send?.('one@example.com', { subject: 'Ticket', html: '<p>Hi</p>' })).resolves.toBe(true);
        await expect(second.send?.('two@example.com', { subject: 'Ticket', html: '<p>Hi</p>' })).resolves.toBe(true);

        expect(mockCreateTransport).toHaveBeenCalledTimes(1);
        expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ pool: true, maxConnections: 4, maxRequeues: 0, socketTimeout: 10000 }));
        expect(mockClose).not.toHaveBeenCalled();
    });

    it('rebuilds the pooled queue transport when SMTP settings change', async () => {
        await prepareEmailSender();
        mockFindMany.mockResolvedValue([
            { key: 'smtp_host', value: 'relay.example.com' },
            { key: 'smtp_user', value: 'sender@example.com' },
            { key: 'smtp_password', value: 'secret' },
            { key: 'smtp_from', value: 'sender@example.com' },
        ]);
        await prepareEmailSender();

        expect(mockCreateTransport).toHaveBeenCalledTimes(2);
        expect(mockCreateTransport).toHaveBeenLastCalledWith(expect.objectContaining({ host: 'relay.example.com', pool: true }));
        expect(mockClose).toHaveBeenCalledTimes(1);
    });

    it('keeps direct sends on a short-lived transport', async () => {
        await sendEmail({ to: 'one@example.com', subject: 'Ticket update', html: '<p>Update</p>' });
        expect(mockCreateTransport).toHaveBeenCalledWith(expect.not.objectContaining({ pool: true }));
    });
});
test('an environment password bypasses decryption of unused saved credentials', async () => {
 const prior=process.env.SMTP_PASS;process.env.SMTP_PASS='synthetic-override';
 mockFindMany.mockResolvedValue([{key:'smtp_password',value:'enc:v1:unavailable-old-key'}]);
 try { expect((await getSmtpConfig({} as any)).pass).toBe('synthetic-override'); }
 finally { if(prior===undefined)delete process.env.SMTP_PASS;else process.env.SMTP_PASS=prior; }
});
