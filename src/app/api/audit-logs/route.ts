import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { escapeLogPattern, logDateBounds, logDateFilter, logMoment, logPage, logSortDirection, logTextFilter } from '@/lib/log-filters';
import { prisma } from '@/lib/prisma';

const query = z.object({
    page: logPage,
    limit: z.coerce.number().int().min(1).default(50).transform((limit) => Math.min(limit, 100)),
    action: logTextFilter,
    actionGroup: logTextFilter,
    entity: logTextFilter,
    userId: logTextFilter,
    actor: logTextFilter,
    ipAddress: logTextFilter,
    dateFrom: logDateFilter,
    dateTo: logDateFilter,
    createdFrom: logMoment,
    createdBefore: logMoment,
    search: logTextFilter,
    options: z.literal('true').optional(),
    sort: z.enum(['date', 'action', 'actor', 'entity', 'ipAddress']).default('date'),
    direction: logSortDirection.default('desc'),
});

type AuditLogOptions = { actions: string[]; entities: string[] };

async function loadOptions() {
    const [result] = await prisma.$queryRaw<AuditLogOptions[]>`
        WITH recent AS (
            SELECT "action", "entity" FROM "audit_logs" ORDER BY "created_at" DESC LIMIT 5000
        )
        SELECT ARRAY(SELECT DISTINCT "action" FROM recent ORDER BY "action" LIMIT 200) AS actions,
               ARRAY(SELECT DISTINCT "entity" FROM recent ORDER BY "entity" LIMIT 200) AS entities`;
    return result ?? { actions: [], entities: [] };
}

function contains(text: string) {
    return { contains: escapeLogPattern(text), mode: 'insensitive' as const };
}

function actorMatch(text: string): Prisma.AuditLogWhereInput['user'] {
    return { is: { OR: [{ name: contains(text) }, { email: contains(text) }] } };
}

function json(body: unknown, status = 200) {
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

// GET /api/audit-logs — list audit logs with pagination and filters
export async function GET(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return json({ error: 'Forbidden' }, 403);
        }

        const filters = query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
        if (!filters.success) return json({ error: 'Invalid log filters' }, 400);
        const { page, limit, action, actionGroup, entity, userId, actor, ipAddress, dateFrom, dateTo, search, options, sort, direction } = filters.data;
        if (options) return json(await loadOptions());
        if (dateFrom && dateTo && dateFrom > dateTo) return json({ error: 'End date must be on or after start date' }, 400);

        const bounds = logDateBounds(filters.data);
        const where: Prisma.AuditLogWhereInput = bounds ? { createdAt: bounds } : {};
        if (action) where.action = action;
        else if (actionGroup) where.action = { startsWith: escapeLogPattern(actionGroup) + '.' };
        if (entity) where.entity = entity;
        if (userId) where.userId = userId;
        if (actor) where.user = actorMatch(actor);
        if (ipAddress) where.ipAddress = contains(ipAddress);
        if (search) {
            const term = contains(search);
            where.OR = [{ action: term }, { entity: term }, { ipAddress: term }, { user: actorMatch(search) }];
        }

        const columns: Record<typeof sort, Prisma.AuditLogOrderByWithRelationInput> = {
            date: { createdAt: direction },
            actor: { user: { name: direction } },
            action: { action: direction },
            entity: { entity: direction },
            ipAddress: { ipAddress: { sort: direction, nulls: 'last' } },
        };
        const orderBy: Prisma.AuditLogOrderByWithRelationInput[] = [
            columns[sort], ...(sort === 'date' ? [] : [{ createdAt: 'desc' as const }]), { id: 'desc' },
        ];
        const [logs, total] = await Promise.all([
            prisma.auditLog.findMany({
                where,
                include: {
                    user: { select: { id: true, name: true, email: true } },
                },
                orderBy,
                skip: (page - 1) * limit,
                take: limit,
            }),
            prisma.auditLog.count({ where }),
        ]);

        return json({
            logs,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error('Failed to fetch audit logs', error);
        return json({ error: 'Internal server error' }, 500);
    }
}
