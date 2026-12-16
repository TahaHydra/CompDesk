const mockAuth = jest.fn();
const mockPrisma = {
    ticket: { findUnique: jest.fn(), updateMany: jest.fn() },
    timelineEvent: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    attachment: { findMany: jest.fn() },
    $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/permissions', () => ({ canAccessTicket: jest.fn().mockResolvedValue(true) }));
jest.mock('@/lib/ticket-moderation', () => ({ canEditTimelineEntry: () => true, canDeleteTimelineEntry: () => true, canModerateTicketConversation: jest.fn().mockResolvedValue(false) }));
jest.mock('@/lib/email-queue', () => ({ enqueueTicketEmails: jest.fn() }));
jest.mock('@/lib/tickets/notification-recipients', () => ({ ticketNotificationRecipients: jest.fn().mockResolvedValue([]) }));
jest.mock('@/lib/audit', () => ({ auditLog: jest.fn() }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn() } }));

import { NextRequest } from 'next/server';
import { PATCH, POST } from '@/app/api/tickets/[id]/comments/route';

const TICKET = '550e8400-e29b-41d4-a716-446655440000';
const IMAGE = '550e8400-e29b-41d4-a716-446655440001';
const EVENT = '550e8400-e29b-41d4-a716-446655440002';
const rich = (...content: unknown[]) => ({ type: 'doc', content });
const bold = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'bold' }] }] });
const image = { type: 'image', attrs: { attachmentId: IMAGE, alt: 'screen.png' } };
const params = { params: Promise.resolve({ id: TICKET }) };
const post = (body: object) => POST(new NextRequest(`http://localhost/api/tickets/${TICKET}/comments`, { method: 'POST', body: JSON.stringify(body) }), params);

beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: 'agent', role: 'AGENT' } });
    mockPrisma.ticket.findUnique.mockResolvedValue({ id: TICKET, requesterId: 'requester', queueId: 'q', categoryId: null, firstPublicResponseAt: new Date() });
    mockPrisma.$transaction.mockImplementation((callback: (tx: typeof mockPrisma) => unknown) => callback(mockPrisma));
    mockPrisma.timelineEvent.create.mockImplementation(({ data }) => ({ id: EVENT, ...data }));
    mockPrisma.attachment.findMany.mockResolvedValue([{ id: IMAGE, isInternal: false, detectedMimetype: 'image/png', scanStatus: 'NOT_CONFIGURED' }]);
});

describe('formatted replies', () => {
    it('stores the validated document beside its plain text, and plain replies stay plain', async () => {
        expect((await post({ content: 'ignored', rich: rich(bold('Restart <b>Outlook</b>'), image) })).status).toBe(201);
        expect(mockPrisma.timelineEvent.create.mock.calls[0][0].data).toMatchObject({
            content: 'Restart Outlook\n[Image: screen.png]',
            // Typed markup is removed from the document too, so it says exactly what the plain text says.
            metadata: { format: 'rich-v1', rich: rich(bold('Restart Outlook'), image) },
        });
        expect(mockPrisma.attachment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [IMAGE] }, ticketId: TICKET, deletedAt: null } }));

        expect((await post({ content: 'Plain <i>reply</i>' })).status).toBe(201);
        expect(mockPrisma.timelineEvent.create.mock.calls[1][0].data.content).toBe('Plain reply');
        expect(mockPrisma.timelineEvent.create.mock.calls[1][0].data.metadata).toBeUndefined();
    });

    it('refuses images that are not visible attachments of this ticket', async () => {
        mockPrisma.attachment.findMany.mockResolvedValue([]); // another ticket's file, or removed
        const foreign = await post({ rich: rich(image) });
        expect(foreign.status).toBe(400);
        expect((await foreign.json()).error).toBe('An image in the message is not available to everyone who can read it.');

        mockPrisma.attachment.findMany.mockResolvedValue([{ id: IMAGE, isInternal: true, detectedMimetype: 'image/png', scanStatus: 'NOT_CONFIGURED' }]);
        expect((await post({ rich: rich(image) })).status).toBe(400);
        expect((await post({ rich: rich(image), isInternal: true })).status).toBe(201);

        mockPrisma.attachment.findMany.mockResolvedValue([{ id: IMAGE, isInternal: false, detectedMimetype: 'image/svg+xml', scanStatus: 'NOT_CONFIGURED' }]);
        expect((await post({ rich: rich(image) })).status).toBe(400);
        mockPrisma.attachment.findMany.mockResolvedValue([{ id: IMAGE, isInternal: false, detectedMimetype: 'image/png', scanStatus: 'INFECTED' }]);
        expect((await post({ rich: rich(image), isInternal: true })).status).toBe(400);
        expect(mockPrisma.timelineEvent.create).toHaveBeenCalledTimes(1);
    });

    it('refuses documents outside the format and empty ones', async () => {
        expect((await post({ rich: rich({ type: 'iframe', attrs: { src: 'https://example.com' } }) })).status).toBe(400);
        expect((await post({ rich: rich({ type: 'paragraph' }) })).status).toBe(400);
        expect((await post({})).status).toBe(400);
        expect(mockPrisma.timelineEvent.create).not.toHaveBeenCalled();
    });

    it('drops the formatted version when an entry is edited as plain text', async () => {
        mockPrisma.timelineEvent.findUnique.mockResolvedValue({
            id: EVENT, ticketId: TICKET, userId: 'agent', type: 'COMMENT', content: 'Old', createdAt: new Date(), deletedAt: null,
            metadata: { format: 'rich-v1', rich: rich(bold('Old')), importedFrom: 'glpi' }, user: { role: 'AGENT' },
        });
        mockPrisma.timelineEvent.update.mockImplementation(({ data }) => ({ id: EVENT, ...data }));
        const edit = (body: object) => PATCH(new NextRequest(`http://localhost/api/tickets/${TICKET}/comments`, { method: 'PATCH', body: JSON.stringify({ eventId: EVENT, ...body }) }), params);

        expect((await edit({ content: 'New plain text' })).status).toBe(200);
        const plain = mockPrisma.timelineEvent.update.mock.calls[0][0].data;
        expect(plain.content).toBe('New plain text');
        expect(plain.metadata).toEqual(expect.objectContaining({ importedFrom: 'glpi', edited: true }));
        expect(plain.metadata).not.toHaveProperty('rich');
        expect(plain.metadata).not.toHaveProperty('format');

        expect((await edit({ rich: rich(bold('New bold')) })).status).toBe(200);
        expect(mockPrisma.timelineEvent.update.mock.calls[1][0].data).toMatchObject({ content: 'New bold', metadata: { format: 'rich-v1', rich: rich(bold('New bold')), edited: true } });
    });
});
