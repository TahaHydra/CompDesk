import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { ticketAccess } from '@/lib/teams';

const bodySchema = z.object({ following: z.boolean() }).strict();

// PUT /api/tickets/[id]/follow: a team member asks for the updates of a colleague's ticket, or stops them.
// Requesters and staff are already told about their tickets, so it is not for them.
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
        if (access !== 'read' && access !== 'reply') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        // Following grants nothing: access is checked again before every notification.
        if (parsed.data.following) await prisma.ticketWatcher.createMany({ data: [{ ticketId, userId }], skipDuplicates: true });
        else await prisma.ticketWatcher.deleteMany({ where: { ticketId, userId } });
        return NextResponse.json({ following: parsed.data.following });
    } catch (error) {
        logger.error('Failed to follow ticket', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
