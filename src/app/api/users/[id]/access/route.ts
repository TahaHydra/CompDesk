import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { describeStaffAccess, replaceStaffGrants, StaffAccessError, staffAccessSchema } from '@/lib/staff-access';

const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };
const notFound = () => NextResponse.json({ error: 'User not found' }, { status: 404 });

async function superAdmin() {
    const session = await auth();
    return session?.user?.role === 'SUPER_ADMIN' ? session.user : null;
}

// GET /api/users/[id]/access: direct and inherited staff grants, and the access they add up to.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        if (!await superAdmin()) return NextResponse.json({ error: 'Only super administrators can manage users' }, { status: 403 });
        const id = z.guid().safeParse((await params).id);
        const access = id.success ? await describeStaffAccess(id.data) : null;
        return access ? NextResponse.json(access, NO_STORE) : notFound();
    } catch (error) {
        logger.error('Failed to load staff access', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// PUT /api/users/[id]/access: replaces the departments and categories this person handles as an agent.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const actor = await superAdmin();
        if (!actor) return NextResponse.json({ error: 'Only super administrators can manage users' }, { status: 403 });
        const id = z.guid().safeParse((await params).id);
        if (!id.success) return notFound();
        const parsed = staffAccessSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { previous, unreachableAssignments } = await replaceStaffGrants(id.data, parsed.data);
        await auditLog({ userId: actor.id, action: 'user.access_changed', entity: 'user', entityId: id.data, metadata: { previous, current: parsed.data.grants, unreachableAssignments } });
        return NextResponse.json({ unreachableAssignments }, NO_STORE);
    } catch (error) {
        if (error instanceof StaffAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
        logger.error('Failed to change staff access', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
