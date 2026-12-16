import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { sharingTeams } from '@/lib/teams';

const bodySchema = z.object({ teamId: z.guid(), shared: z.boolean() }).strict();

// PUT /api/tickets/[id]/teams: the requester shares their ticket with one of their teams, or stops.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { teamId, shared } = parsed.data;
        const { id: ticketId } = await params;
        const userId = session.user.id;

        const refused = await prisma.$transaction(async (tx) => {
            const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select: { requesterId: true, queueId: true } });
            // Nobody else decides this, support included, and others learn nothing about the ticket.
            if (!ticket || ticket.requesterId !== userId) return { error: 'Forbidden', status: 403 };
            const team = (await sharingTeams(userId, ticket.queueId, tx)).find(({ id }) => id === teamId);
            if (!team) return { error: 'This team does not cover the ticket', status: 403 };
            if (!shared && team.sharing === 'ALWAYS') return { error: 'Tickets are always shared with this team', status: 409 };
            await tx.ticketTeamShare.upsert({ where: { ticketId_teamId: { ticketId, teamId } }, create: { ticketId, teamId, shared }, update: { shared } });
            return null;
        });
        if (refused) return NextResponse.json({ error: refused.error }, { status: refused.status });
        await auditLog({ userId, action: shared ? 'ticket.shared_with_team' : 'ticket.unshared_with_team', entity: 'ticket', entityId: ticketId, metadata: { teamId } });
        return NextResponse.json({ shared });
    } catch (error) {
        logger.error('Failed to change ticket sharing', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
