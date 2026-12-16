import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import { CategoryCopyError, copyCategories, MAX_COPIES, MAX_COPY_DEPARTMENTS, MAX_COPY_SOURCES } from '@/lib/category-copy';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';

const uniqueIds = (max: number) => z.array(z.guid()).min(1).max(max).transform((ids) => [...new Set(ids)]);
const bodySchema = z.object({
    categoryIds: uniqueIds(MAX_COPY_SOURCES),
    queueIds: uniqueIds(MAX_COPY_DEPARTMENTS),
    /** Reports what would happen without changing anything. */
    preview: z.boolean().default(false),
}).strict();

// POST /api/categories/copy: create independent copies of categories in other departments (Super Admin only).
// Departments that already have a category with the same name are reported and left alone.
export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Only super administrators can copy categories' }, { status: 403 });
        }
        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { categoryIds, queueIds, preview } = parsed.data;
        if (categoryIds.length * queueIds.length > MAX_COPIES) {
            return NextResponse.json({ error: `Copy at most ${MAX_COPIES} categories at a time` }, { status: 400 });
        }

        const result = await prisma.$transaction(async (tx) => {
            // Two copies at once would both read the old list of names.
            if (!preview) await tx.$executeRaw`SELECT pg_advisory_xact_lock(1937824632)`;
            return copyCategories(tx, { categoryIds, queueIds, preview });
        }, { timeout: 60_000 });

        if (result.created.length) {
            await auditLog({
                userId: session.user.id,
                action: 'category.copied',
                entity: 'category',
                metadata: { count: result.created.length, created: result.created.map(({ id, sourceId, queueId }) => ({ id, sourceId, queueId })) },
            });
        }
        return NextResponse.json({ copies: result.copies, created: result.created.length }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        if (error instanceof CategoryCopyError) return NextResponse.json({ error: error.message }, { status: error.status });
        logger.error('Failed to copy categories', { error });
        return NextResponse.json({ error: 'Failed to copy categories' }, { status: 500 });
    }
}
