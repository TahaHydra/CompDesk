import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import { getFeatureFlag } from '@/lib/feature-flags';
import logger from '@/lib/logger';
import { createOrganizationSchema, deleteOrganization, OrganizationError, organizationSelect, updateOrganization, updateOrganizationSchema } from '@/lib/organizations';
import { prisma } from '@/lib/prisma';

// Organizations are managed by Super Admins only; their administrators cannot change them.
async function superAdmin() {
    const session = await auth();
    return session?.user?.role === 'SUPER_ADMIN' ? session.user : null;
}
const forbidden = () => NextResponse.json({ error: 'Only super administrators can manage organizations' }, { status: 403 });

function failure(error: unknown, action: string) {
    if (error instanceof OrganizationError) {
        return NextResponse.json({ error: error.message, ...(error.review ? { code: 'REVIEW_REQUIRED', review: error.review } : {}) }, { status: error.status });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return NextResponse.json({ error: 'Organization name already exists' }, { status: 409 });
    logger.error(`Failed to ${action} organization`, { error });
    return NextResponse.json({ error: 'Organizations could not be saved or loaded' }, { status: 500 });
}

export async function GET() {
    try {
        if (!await superAdmin()) return forbidden();
        const organizations = await prisma.organization.findMany({ select: organizationSelect, orderBy: { name: 'asc' } });
        return NextResponse.json(organizations, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) { return failure(error, 'load'); }
}

export async function POST(req: NextRequest) {
    try {
        const actor = await superAdmin();
        if (!actor) return forbidden();
        if (!await getFeatureFlag('feature_organizations_enabled')) return NextResponse.json({ error: 'Turn on Organizations in Settings → Features first' }, { status: 409 });
        const parsed = createOrganizationSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const organization = await prisma.organization.create({ data: parsed.data, select: organizationSelect });
        await auditLog({ userId: actor.id, action: 'organization.created', entity: 'organization', entityId: organization.id, metadata: { name: organization.name } });
        return NextResponse.json(organization, { status: 201 });
    } catch (error) { return failure(error, 'create'); }
}

// Moving departments answers 409 with `review` first; repeat the request with `reviewToken` to confirm it.
export async function PATCH(req: NextRequest) {
    try {
        const actor = await superAdmin();
        if (!actor) return forbidden();
        const parsed = updateOrganizationSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        // While the feature is off its page is hidden, so only clearing what is left is allowed.
        const { name, description, administratorIds, departmentIds } = parsed.data;
        const grows = name !== undefined || description !== undefined || Boolean(administratorIds?.length) || Boolean(departmentIds?.length);
        if (grows && !await getFeatureFlag('feature_organizations_enabled')) {
            return NextResponse.json({ error: 'Turn on Organizations in Settings → Features first' }, { status: 409 });
        }
        const { organization, added, removed } = await updateOrganization(parsed.data);
        await auditLog({
            userId: actor.id,
            action: added.length || removed.length ? 'organization.departments_changed' : parsed.data.administratorIds ? 'organization.administrators_assigned' : 'organization.updated',
            entity: 'organization', entityId: organization.id,
            metadata: { name: organization.name, addedDepartmentIds: added, removedDepartmentIds: removed, ...(parsed.data.administratorIds ? { administratorIds: parsed.data.administratorIds } : {}) },
        });
        return NextResponse.json(organization);
    } catch (error) { return failure(error, 'update'); }
}

export async function DELETE(req: NextRequest) {
    try {
        const actor = await superAdmin();
        if (!actor) return forbidden();
        const id = z.guid().safeParse(req.nextUrl.searchParams.get('id'));
        if (!id.success) return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
        const name = await deleteOrganization(id.data);
        await auditLog({ userId: actor.id, action: 'organization.deleted', entity: 'organization', entityId: id.data, metadata: { name } });
        return NextResponse.json({ success: true });
    } catch (error) { return failure(error, 'delete'); }
}
