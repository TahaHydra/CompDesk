import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { getFeatureFlag } from '@/lib/feature-flags';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { sharingTeams } from '@/lib/teams';

/**
 * GET /api/teams/mine?queueId=…: whether the signed-in requester sees colleagues' tickets and, for a
 * department, the teams a new ticket can be shared with.
 */
export async function GET(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const { id, role } = session.user;
        const queueId = z.guid().safeParse(req.nextUrl.searchParams.get('queueId'));
        if (role !== 'USER' || !await getFeatureFlag('feature_teams_enabled')) return NextResponse.json({ seesTickets: false, teams: [] });
        const [reading, teams] = await Promise.all([
            prisma.teamMember.count({ where: { userId: id, access: { in: ['READ', 'REPLY'] } } }),
            queueId.success ? sharingTeams(id, queueId.data) : [],
        ]);
        return NextResponse.json({ seesTickets: reading > 0, teams }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        logger.error('Failed to load teams', { error });
        return NextResponse.json({ error: 'Teams could not be saved or loaded' }, { status: 500 });
    }
}
