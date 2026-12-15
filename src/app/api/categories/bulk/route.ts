import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { getAdministeredQueueIds, isAdminRole } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { lockCategories } from '@/lib/tickets/category-routing';

const ids = z.array(z.guid()).min(1).max(500).transform((values) => [...new Set(values)]);
const bodySchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('archive'), ids }).strict(),
    z.object({ action: z.literal('restore'), ids }).strict(),
    z.object({ action: z.literal('assign_template'), ids, templateId: z.guid().nullable() }).strict(),
]);

const AUDIT_ACTIONS = {
    archive: 'category.bulk_archived',
    restore: 'category.bulk_restored',
    assign_template: 'category.bulk_template_assigned',
} as const;

// POST /api/categories/bulk: archive, restore or assign a ticket form to several categories.
// Department admins may only assign a form, and only in departments they administer, exactly as for one category.
// Categories that are already in the requested state or no longer exist are counted, not treated as an error.
export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || !isAdminRole(session.user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const input = parsed.data;
        if (session.user.role !== 'SUPER_ADMIN' && input.action !== 'assign_template') {
            return NextResponse.json({ error: 'Department administrators may only assign the category ticket form and suggested help articles' }, { status: 403 });
        }
        if (input.action === 'assign_template' && input.templateId) {
            const template = await prisma.ticketFormTemplate.findFirst({ where: { id: input.templateId, isActive: true, archivedAt: null }, select: { id: true } });
            if (!template) return NextResponse.json({ error: 'Category overrides must use an active template' }, { status: 400 });
        }

        const result = await prisma.$transaction(async (tx) => {
            // A category that is being moved is checked against its new department.
            await lockCategories(tx, input.ids);
            const administered = session.user.role === 'SUPER_ADMIN' ? null : new Set(await getAdministeredQueueIds(session.user.id, tx));
            const categories = await tx.category.findMany({ where: { id: { in: input.ids } }, select: { id: true, queueId: true, isActive: true, templateId: true } });
            if (administered && categories.some((category) => !administered.has(category.queueId))) return null;
            const targets = categories.filter((category) => input.action === 'assign_template'
                ? category.templateId !== input.templateId
                : category.isActive !== (input.action === 'restore'));
            const data = input.action === 'assign_template' ? { templateId: input.templateId }
                : input.action === 'restore' ? { isActive: true, archivedAt: null }
                    : { isActive: false, archivedAt: new Date() };
            const targetIds = targets.map((category) => category.id);
            if (targetIds.length) await tx.category.updateMany({ where: { id: { in: targetIds } }, data });
            return { updatedIds: targetIds, unchanged: categories.length - targetIds.length, missing: input.ids.length - categories.length };
        });
        if (!result) return NextResponse.json({ error: 'You do not administer this category department' }, { status: 403 });

        if (result.updatedIds.length) {
            await auditLog({
                userId: session.user.id,
                action: AUDIT_ACTIONS[input.action],
                entity: 'category',
                metadata: { count: result.updatedIds.length, categoryIds: result.updatedIds, ...(input.action === 'assign_template' ? { templateId: input.templateId } : {}) },
            });
        }
        return NextResponse.json({ updated: result.updatedIds.length, unchanged: result.unchanged, missing: result.missing }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        logger.error('Failed to update categories in bulk', { error });
        return NextResponse.json({ error: 'Failed to update categories' }, { status: 500 });
    }
}
