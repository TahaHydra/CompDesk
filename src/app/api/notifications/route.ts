import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { loadStaffScope, scopeCovers, ticketScopeWhere, type TicketLocation } from '@/lib/permissions';
import { broadestTicketView, buildTicketVisibilityWhere } from '@/lib/ticket-search';
import { teamTicketsWhere } from '@/lib/teams';
import { projectTicketBuiltIns, projectTicketTimelineEvent } from '@/lib/ticket-form/privacy';
import { internalNoteInvolvementWhere, ticketInvolvementWhere } from '@/lib/tickets/notification-recipients';

export async function GET() {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const userId = session.user.id;
        const role = session.user.role;
        const lastReadSetting = await prisma.appSetting.findUnique({ where: { key: `notifications_read_${userId}` } });
        const parsedLastRead = lastReadSetting ? new Date(lastReadSetting.value) : new Date(0);
        const lastReadAt = Number.isNaN(parsedLastRead.getTime()) ? new Date(0) : parsedLastRead;

        const scope = await loadStaffScope(userId, role);
        const visible = buildTicketVisibilityWhere(userId, role, broadestTicketView(role), scope);
        const roleFor = (ticket: TicketLocation) => scopeCovers(scope, ticket) ? role : 'USER';
        const ticketSelect = { id: true, key: true, title: true, queueId: true, categoryId: true, formSchemaSnapshot: true } as const;
        // A requester also hears about the colleagues' tickets they follow.
        const shared = await teamTicketsWhere(session.user);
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
        const [items, unreadCount, reminders, reminderUnread] = await Promise.all([
            prisma.timelineEvent.findMany({
                where: eventFilter,
                include: {
                    user: { select: { name: true } },
                    ticket: { select: ticketSelect },
                },
                orderBy: { createdAt: 'desc' },
                take: 20,
            }),
            prisma.timelineEvent.count({
                where: { ...eventFilter, createdAt: { gt: lastReadAt } },
            }),
            prisma.ticketReminder.findMany({ where: { userId, deliveredAt: { not: null }, status: { not: 'CANCELLED' }, ticket: ticketFilter }, include: { ticket: { select: ticketSelect } }, orderBy: { deliveredAt: 'desc' }, take: 20 }),
            prisma.ticketReminder.count({ where: { userId, deliveredAt: { gt: lastReadAt }, status: { not: 'CANCELLED' }, ticket: ticketFilter } }),
        ]);

        return NextResponse.json({
            items: [...items.map((item) => ({
                id: item.id,
                type: item.type,
                content: item.deletedAt && role !== 'SUPER_ADMIN' ? '[Deleted comment]' : projectTicketTimelineEvent(item.ticket, item, roleFor(item.ticket)).content,
                createdAt: item.createdAt,
                unread: item.createdAt > lastReadAt,
                userName: item.user.name,
                ticketId: item.ticket.id,
                ticketKey: item.ticket.key,
                ticketTitle: projectTicketBuiltIns(item.ticket, roleFor(item.ticket)).title,
            })), ...reminders.map((reminder) => ({ id: reminder.id, type: 'REMINDER', content: reminder.note, createdAt: reminder.deliveredAt, unread: Boolean(reminder.deliveredAt && reminder.deliveredAt > lastReadAt), userName: session.user.name || '', ticketId: reminder.ticketId, ticketKey: reminder.ticket.key, ticketTitle: projectTicketBuiltIns(reminder.ticket, roleFor(reminder.ticket)).title }))].sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime()).slice(0, 20),
            unreadCount: unreadCount + reminderUnread,
        });
    } catch (error) {
        console.error('Failed to fetch notifications', error);
        return NextResponse.json({ items: [], unreadCount: 0 });
    }
}

export async function POST() {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const key = `notifications_read_${session.user.id}`;
        const value = new Date().toISOString();
        await prisma.appSetting.upsert({
            where: { key },
            update: { value },
            create: { key, value },
        });
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Failed to mark notifications as read', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
