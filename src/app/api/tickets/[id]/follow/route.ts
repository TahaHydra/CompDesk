import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { ticketAccess } from '@/lib/teams';
import { canFollowTicket } from '@/lib/tickets/following';

const bodySchema = z.object({ following: z.boolean() }).strict();

// PUT /api/tickets/[id]/follow: someone who may open a ticket without being its requester asks for its
// updates, or stops them. Staff who follow a ticket hear about its replies, changes and internal notes;
// a team member only about what the requester sees. Assignment is separate: assignees are told anyway.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { id: ticketId } = await params;
        const userId = session.user.id;
        const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { id: true, requesterId: true, queueId: true, categoryId: true } });
        const access = ticket && await ticketAccess(session.user, ticket);
        if (!ticket || !canFollowTicket(session.user, ticket, access)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        // Following grants nothing: access is checked again before every notification.
        if (parsed.data.following) await prisma.ticketWatcher.createMany({ data: [{ ticketId, userId }], skipDuplicates: true });
        else await prisma.ticketWatcher.deleteMany({ where: { ticketId, userId } });
        return NextResponse.json({ following: parsed.data.following });
    } catch (error) {
        logger.error('Failed to follow ticket', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
