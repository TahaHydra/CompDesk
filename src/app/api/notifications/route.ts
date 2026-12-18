import { NextResponse } from 'next/server';
import type { Session } from 'next-auth';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { loadStaffScope, scopeCovers, ticketScopeWhere, type TicketLocation } from '@/lib/permissions';
import { broadestTicketView, buildTicketVisibilityWhere } from '@/lib/ticket-search';
import { teamTicketsWhere } from '@/lib/teams';
import { projectTicketBuiltIns, projectTicketTimelineEvent } from '@/lib/ticket-form/privacy';
import { internalNoteInvolvementWhere, ticketInvolvementWhere } from '@/lib/tickets/notification-recipients';

// Listing and marking an item read must enforce exactly the same ticket and recipient rules.
async function notificationFilters(user: Session['user']) {
    const { id: userId, role } = user;
    const scope = await loadStaffScope(userId, role);
    const visible = buildTicketVisibilityWhere(userId, role, broadestTicketView(role), scope);
    const roleFor = (ticket: TicketLocation) => scopeCovers(scope, ticket) ? role : 'USER';
    // A requester also hears about the colleagues' tickets they follow.
    const shared = await teamTicketsWhere(user);
    // Tickets the person may open today. Reminders they set themselves need nothing more.
    const ticketFilter: Prisma.TicketWhereInput = shared ? { OR: [visible, { AND: [shared, { watchers: { some: { userId } } }] }] } : visible;

    // Being able to open a ticket is not asking to hear about it: the feed holds the tickets the
    // person requested, is assigned to or follows. Internal notes reach assigned and following staff only.
    const eventFilter: Prisma.TimelineEventWhereInput = {
        userId: { not: userId },
        OR: [
            { type: { not: 'INTERNAL_NOTE' }, ticket: { AND: [ticketFilter, ticketInvolvementWhere(userId)] } },
            ...(role === 'USER' ? [] : [{ type: 'INTERNAL_NOTE' as const, ticket: { AND: [ticketScopeWhere(scope), internalNoteInvolvementWhere(userId)] } }]),
        ],
    };
    const reminderFilter: Prisma.TicketReminderWhereInput = {
        userId, deliveredAt: { not: null }, status: { not: 'CANCELLED' }, ticket: ticketFilter,
    };
    return { eventFilter, reminderFilter, roleFor };
}

export async function GET() {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const userId = session.user.id;
        const role = session.user.role;
        const lastReadSetting = await prisma.appSetting.findUnique({ where: { key: `notifications_read_${userId}` } });
        const parsedLastRead = lastReadSetting ? new Date(lastReadSetting.value) : new Date(0);
        const lastReadAt = Number.isNaN(parsedLastRead.getTime()) ? new Date(0) : parsedLastRead;

        const { eventFilter, reminderFilter, roleFor } = await notificationFilters(session.user);
        const ticketSelect = { id: true, key: true, title: true, queueId: true, categoryId: true, formSchemaSnapshot: true } as const;
        const [items, unreadCount, reminders, reminderUnread] = await Promise.all([
            prisma.timelineEvent.findMany({
                where: eventFilter,
                include: {
                    user: { select: { name: true } },
                    ticket: { select: ticketSelect },
                    notificationReads: { where: { userId }, select: { userId: true } },
                },
                orderBy: { createdAt: 'desc' },
                take: 20,
            }),
            prisma.timelineEvent.count({
                where: { ...eventFilter, createdAt: { gt: lastReadAt }, notificationReads: { none: { userId } } },
            }),
            prisma.ticketReminder.findMany({ where: reminderFilter, include: { ticket: { select: ticketSelect } }, orderBy: { deliveredAt: 'desc' }, take: 20 }),
            prisma.ticketReminder.count({ where: { ...reminderFilter, deliveredAt: { gt: lastReadAt }, readAt: null } }),
        ]);

        return NextResponse.json({
            items: [...items.map((item) => ({
                id: item.id,
                type: item.type,
                content: item.deletedAt && role !== 'SUPER_ADMIN' ? '[Deleted comment]' : projectTicketTimelineEvent(item.ticket, item, roleFor(item.ticket)).content,
                createdAt: item.createdAt,
                unread: item.createdAt > lastReadAt && item.notificationReads.length === 0,
                userName: item.user.name,
                ticketId: item.ticket.id,
                ticketKey: item.ticket.key,
                ticketTitle: projectTicketBuiltIns(item.ticket, roleFor(item.ticket)).title,
            })), ...reminders.map((reminder) => ({
                id: reminder.id,
                type: 'REMINDER',
                content: reminder.note,
                createdAt: reminder.deliveredAt,
                unread: Boolean(!reminder.readAt && reminder.deliveredAt && reminder.deliveredAt > lastReadAt),
                userName: session.user.name || '',
                ticketId: reminder.ticketId,
                ticketKey: reminder.ticket.key,
                ticketTitle: projectTicketBuiltIns(reminder.ticket, roleFor(reminder.ticket)).title,
            }))].sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime()).slice(0, 20),
            unreadCount: unreadCount + reminderUnread,
        });
    } catch (error) {
        console.error('Failed to fetch notifications', error);
        return NextResponse.json({ items: [], unreadCount: 0 });
    }
}

const readItem = z.object({ id: z.string().min(1).max(255), kind: z.enum(['event', 'reminder']) }).strict();

export async function PATCH(request: Request) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const input = readItem.safeParse(await request.json().catch(() => null));
        if (!input.success) return NextResponse.json({ error: 'Invalid notification' }, { status: 400 });

        const { id, kind } = input.data;
        const userId = session.user.id;
        const { eventFilter, reminderFilter } = await notificationFilters(session.user);
        if (kind === 'reminder') {
            const result = await prisma.ticketReminder.updateMany({
                where: { ...reminderFilter, id }, data: { readAt: new Date() },
            });
            if (!result.count) return NextResponse.json({ error: 'Notification unavailable' }, { status: 404 });
        } else {
            const event = await prisma.timelineEvent.findFirst({ where: { ...eventFilter, id }, select: { id: true } });
            if (!event) return NextResponse.json({ error: 'Notification unavailable' }, { status: 404 });
            await prisma.notificationRead.createMany({ data: [{ userId, eventId: id }], skipDuplicates: true });
        }
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Failed to mark notification as read', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function POST() {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const userId = session.user.id;
        const key = `notifications_read_${userId}`;
        const now = new Date();
        const value = now.toISOString();
        await prisma.$transaction([
            prisma.appSetting.upsert({ where: { key }, update: { value }, create: { key, value } }),
            // The timestamp now covers these individual reads.
            prisma.notificationRead.deleteMany({ where: { userId, event: { createdAt: { lte: now } } } }),
        ]);
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Failed to mark notifications as read', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
