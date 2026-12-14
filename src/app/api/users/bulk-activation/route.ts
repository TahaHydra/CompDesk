import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { requestSourceIp } from '@/lib/request-ip';
import { userDepartmentSchema, userListWhere } from '@/lib/user-list-filter';

const MAX_ACCOUNTS = 10_000;
// Imported accounts without a usable address keep a reserved `.invalid` domain until an admin fixes them.
const PLACEHOLDER_EMAIL = '.invalid';

const bodySchema = z.object({
    isActive: z.boolean(),
    ids: z.array(z.string().uuid()).min(1).max(1000).optional(),
    filter: z.object({
        q: z.string().max(100).refine((value) => !value.includes('\0')).default(''),
        status: z.enum(['all', 'active', 'inactive']).default('all'),
        department: userDepartmentSchema.default('all'),
    }).strict().optional(),
}).strict().refine((value) => Boolean(value.ids) !== Boolean(value.filter), { message: 'Send either ids or a filter' });

// POST /api/users/bulk-activation: enable or disable many accounts at once (Super Admin only).
// Disabling never touches your own account or the last active Super Admin, and revokes sessions.
// Enabling skips accounts that still have a placeholder email address.
export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Only super administrators can manage users' }, { status: 403 });
        }
        const parsed = bodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
        const { isActive, ids, filter } = parsed.data;

        const selection: Prisma.UserWhereInput = ids ? { id: { in: [...new Set(ids)] } } : userListWhere(filter!.q.trim(), filter!.status, filter!.department);
        const result = await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(1937824631)`;
            const candidates = await tx.user.findMany({
                where: { AND: [selection, { isActive: !isActive }] },
                select: { id: true, role: true, email: true },
                take: MAX_ACCOUNTS + 1,
            });
            if (candidates.length > MAX_ACCOUNTS) throw new Error('TOO_MANY');
            let skippedPlaceholder = 0;
            let skippedSelf = 0;
            const targets = candidates.filter((user) => {
                if (isActive && user.email.toLowerCase().endsWith(PLACEHOLDER_EMAIL)) { skippedPlaceholder += 1; return false; }
                if (!isActive && user.id === session.user.id) { skippedSelf += 1; return false; }
                return true;
            });
            if (!isActive) {
                const superAdmins = targets.filter((user) => user.role === 'SUPER_ADMIN').length;
                if (superAdmins) {
                    const active = await tx.user.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
                    if (active - superAdmins < 1) throw new Error('LAST_SUPER_ADMIN');
                }
            }
            const targetIds = targets.map((user) => user.id);
            const updated = targetIds.length ? await tx.user.updateMany({
                where: { id: { in: targetIds }, isActive: !isActive },
                data: { isActive, sessionVersion: { increment: 1 }, credentialsChangedAt: new Date() },
            }) : { count: 0 };
            return { updated: updated.count, targetIds, skippedPlaceholder, skippedSelf };
        }, { timeout: 60_000 });

        void auditLog({
            userId: session.user.id,
            action: isActive ? 'user.bulk_activated' : 'user.bulk_deactivated',
            entity: 'user',
            metadata: {
                count: result.updated,
                selection: ids ? 'ids' : 'filter',
                ...(filter ? { filter } : {}),
                skippedPlaceholderEmail: result.skippedPlaceholder,
                userIds: result.targetIds.slice(0, 1000),
                sessionsRevoked: true,
            },
            ipAddress: requestSourceIp(req),
            userAgent: req.headers.get('user-agent') || undefined,
        });
        return NextResponse.json({
            updated: result.updated,
            skippedPlaceholderEmail: result.skippedPlaceholder,
            skippedSelf: result.skippedSelf,
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        if (error instanceof Error && error.message === 'LAST_SUPER_ADMIN') return NextResponse.json({ error: 'At least one active super administrator is required' }, { status: 409 });
        if (error instanceof Error && error.message === 'TOO_MANY') return NextResponse.json({ error: `Narrow the search to at most ${MAX_ACCOUNTS} accounts` }, { status: 400 });
        logger.error('Failed to change account activation in bulk', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
