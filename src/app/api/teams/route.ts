import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { createTeam, createTeamSchema, TeamError, teamSelect, updateTeam, updateTeamSchema } from '@/lib/teams-admin';

// A team decides who reads whose tickets, so only Super Admins manage them: a member who could add
// people would open those people's future tickets to the team.
async function superAdmin() {
    const session = await auth();
    return session?.user?.role === 'SUPER_ADMIN' ? session.user : null;
}
const forbidden = () => NextResponse.json({ error: 'Only super administrators can manage teams' }, { status: 403 });

function failure(error: unknown, action: string) {
    if (error instanceof TeamError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return NextResponse.json({ error: 'Team name already exists' }, { status: 409 });
    logger.error(`Failed to ${action} team`, { error });
    return NextResponse.json({ error: 'Teams could not be saved or loaded' }, { status: 500 });
}

const audit = (userId: string, action: string, team: { id: string; name: string; sharing: string; departments: Array<{ use: string; queue: { id: string } }> }, changes: object) => auditLog({
    userId, action, entity: 'team', entityId: team.id,
    metadata: { name: team.name, sharing: team.sharing, departments: team.departments.map(({ use, queue }) => ({ use, queueId: queue.id })), ...changes },
});

export async function GET() {
    try {
        if (!await superAdmin()) return forbidden();
        return NextResponse.json(await prisma.team.findMany({ select: teamSelect, orderBy: { name: 'asc' } }), { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) { return failure(error, 'load'); }
}

export async function POST(req: NextRequest) {
    try {
        const actor = await superAdmin();
        if (!actor) return forbidden();
        const parsed = createTeamSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { team, changes } = await createTeam(parsed.data);
        await audit(actor.id, 'team.created', team, changes);
        return NextResponse.json(team, { status: 201 });
    } catch (error) { return failure(error, 'create'); }
}

export async function PATCH(req: NextRequest) {
    try {
        const actor = await superAdmin();
        if (!actor) return forbidden();
        const parsed = updateTeamSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { team, changes } = await updateTeam(parsed.data);
        await audit(actor.id, 'team.updated', team, changes);
        return NextResponse.json(team);
    } catch (error) { return failure(error, 'update'); }
}

// Deleting a team ends its sharing. Tickets, replies and accounts stay.
export async function DELETE(req: NextRequest) {
    try {
        const actor = await superAdmin();
        if (!actor) return forbidden();
        const id = z.guid().safeParse(req.nextUrl.searchParams.get('id'));
        const team = id.success ? await prisma.team.findUnique({ where: { id: id.data }, select: { name: true } }) : null;
        if (!id.success || !team) return NextResponse.json({ error: 'Team not found' }, { status: 404 });
        await prisma.team.deleteMany({ where: { id: id.data } });
        await auditLog({ userId: actor.id, action: 'team.deleted', entity: 'team', entityId: id.data, metadata: { name: team.name } });
        return NextResponse.json({ success: true });
    } catch (error) { return failure(error, 'delete'); }
}
