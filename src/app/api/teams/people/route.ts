import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';

// GET /api/teams/people?q=: active requesters a Super Admin can add to a team.
export async function GET(req: NextRequest) {
    try {
        const session = await auth();
        if (session?.user?.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Only super administrators can manage teams' }, { status: 403 });
        const search = { contains: req.nextUrl.searchParams.get('q')?.trim().slice(0, 100) ?? '', mode: 'insensitive' as const };
        const people = await prisma.user.findMany({
            where: { role: 'USER', isActive: true, OR: [{ name: search }, { email: search }] },
            select: { id: true, name: true, email: true, isActive: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 20,
        });
        return NextResponse.json(people, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        logger.error('Failed to search team members', { error });
        return NextResponse.json({ error: 'Failed to search users' }, { status: 500 });
    }
}
