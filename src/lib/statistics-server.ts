import { Prisma, type Role } from '@prisma/client';
import { getQueueInboxQueueIds } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { broadestTicketView } from '@/lib/ticket-search';
import {
    ACTIVE_STATUSES, activityBuckets, statisticsWindow,
    type ActiveCounts, type Department, type DepartmentReport, type Measurements, type Overview, type Period, type Workload,
} from '@/lib/statistics';

type Scope = {
    departments: Department[];
    where: Prisma.TicketWhereInput;
    predicate: Prisma.Sql;
    empty: boolean;
};

// Both the Prisma counts and the PostgreSQL time series use the same validated scope.
async function statisticsScope(userId: string, role: Role, queueId: string | null): Promise<Scope | null> {
    if (role === 'USER') {
        if (queueId) return null;
        return { departments: [], where: { requesterId: userId }, predicate: Prisma.sql`t.requester_id = ${userId}`, empty: false };
    }

    const allowed = await getQueueInboxQueueIds(userId, role);
    const ids = role === 'SUPER_ADMIN' ? null : allowed ?? [];
    if (ids && queueId && !ids.includes(queueId)) return null;
    const departments = await prisma.queue.findMany({
        where: ids ? { id: { in: ids } } : {},
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
    });
    if (queueId && !departments.some((department) => department.id === queueId)) return null;
    const selected = queueId ? [queueId] : ids;
    if (selected === null) return { departments, where: {}, predicate: Prisma.sql`TRUE`, empty: false };
    return {
        departments,
        where: { queueId: { in: selected } },
        predicate: selected.length ? Prisma.sql`t.queue_id IN (${Prisma.join(selected)})` : Prisma.sql`FALSE`,
        empty: !selected.length,
    };
}

function emptyCounts(): ActiveCounts {
    return { NEW: 0, OPEN: 0, PENDING_USER: 0, PENDING_AGENT: 0 };
}

function statusCounts(where: Prisma.TicketWhereInput, perDepartment = false) {
    return prisma.ticket.groupBy({
        by: perDepartment ? ['queueId', 'status'] : ['status'],
        where: { ...where, status: { in: [...ACTIVE_STATUSES] } },
        _count: { _all: true },
    });
}

function departmentCounts(where: Prisma.TicketWhereInput) {
    return prisma.ticket.groupBy({
        by: ['queueId'],
        where: { ...where, status: { in: [...ACTIVE_STATUSES] } },
        _count: { _all: true },
    });
}

type ActivityRow = Measurements & { day: string | null };

// COALESCE(resolved_at, closed_at) in the period, spelled out so each column's
// index can find the rows. Bounds are UTC wall times.
export function resolvedWithin(from: string, through: string) {
    return Prisma.sql`(t.resolved_at BETWEEN ${from}::timestamp AND ${through}::timestamp
        OR (t.resolved_at IS NULL AND t.closed_at BETWEEN ${from}::timestamp AND ${through}::timestamp))`;
}

// ROLLUP provides the whole-period medians in the null-day row. Combining daily
// medians would give a quiet day the same weight as a busy one.
export function ticketActivitySql(predicate: Prisma.Sql, start: Date, now: Date) {
    // Ticket columns are UTC timestamps without a time zone. Bind UTC wall
    // times so the database session's time zone cannot shift the boundaries.
    const from = start.toISOString().slice(0, -1);
    const through = now.toISOString().slice(0, -1);
    return Prisma.sql`
        WITH events AS (
            SELECT event.at::date AS day, event.kind,
                -- Imported tickets may have only a placeholder or last-edit date.
                -- Keep the resolution event even if its duration is unknowable.
                CASE WHEN t.created_at > TIMESTAMP '1970-01-01' AND event.at >= t.created_at
                    THEN EXTRACT(EPOCH FROM event.at - t.created_at)::double precision END AS seconds
            FROM tickets t
            CROSS JOIN LATERAL (VALUES
                ('received', t.created_at),
                ('response', t.first_response_at),
                ('resolved', CASE WHEN t.status IN ('RESOLVED', 'CLOSED')
                    THEN COALESCE(t.resolved_at, t.closed_at) END)
            ) AS event(kind, at)
            -- Find tickets with any event in the period through the per-column
            -- indexes before expanding them, instead of scanning every ticket.
            WHERE ${predicate} AND t.status <> 'WITHDRAWN'
              AND (t.created_at BETWEEN ${from}::timestamp AND ${through}::timestamp
                OR t.first_response_at BETWEEN ${from}::timestamp AND ${through}::timestamp
                OR ${resolvedWithin(from, through)})
              AND event.at BETWEEN ${from}::timestamp AND ${through}::timestamp
        )
        SELECT to_char(day, 'YYYY-MM-DD') AS day,
            COUNT(*) FILTER (WHERE kind = 'received')::int AS received,
            COUNT(*) FILTER (WHERE kind = 'resolved')::int AS resolved,
            COUNT(seconds) FILTER (WHERE kind = 'response')::int AS responses,
            COUNT(seconds) FILTER (WHERE kind = 'resolved')::int AS resolutions,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds)
                FILTER (WHERE kind = 'response') AS "responseSeconds",
            percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds)
                FILTER (WHERE kind = 'resolved') AS "resolutionSeconds"
        FROM events GROUP BY ROLLUP(day)
    `;
}

export async function statisticsOverview(userId: string, role: Role, period: Period, queueId: string | null): Promise<Overview | null> {
    const scope = await statisticsScope(userId, role, queueId);
    if (!scope) return null;
    const { start, end, days, monthly } = statisticsWindow(period);
    const active = emptyCounts();
    const [events, counts] = scope.empty ? [[], []] : await prisma.$transaction([
        prisma.$queryRaw<ActivityRow[]>(ticketActivitySql(scope.predicate, start, end)),
        statusCounts(scope.where),
    ], { isolationLevel: 'RepeatableRead' });
    for (const row of counts) {
        if (row.status in active) active[row.status as keyof ActiveCounts] = row._count._all;
    }
    const totals = events.find((row) => row.day === null);
    const daily = events.filter((row): row is ActivityRow & { day: string } => row.day !== null);
    return {
        report: 'overview', view: broadestTicketView(role), departments: scope.departments, active, monthly,
        buckets: activityBuckets(start, days, daily, monthly),
        received: totals?.received ?? 0, resolved: totals?.resolved ?? 0,
        responses: totals?.responses ?? 0, resolutions: totals?.resolutions ?? 0,
        responseSeconds: totals?.responseSeconds ?? null, resolutionSeconds: totals?.resolutionSeconds ?? null,
    };
}

export async function departmentStatistics(userId: string, role: Role): Promise<DepartmentReport | null> {
    if (role === 'USER') return null;
    const scope = await statisticsScope(userId, role, null);
    if (!scope) return null;
    const departments = scope.departments.map((department): Workload => ({
        ...department, active: emptyCounts(), unassigned: 0, escalated: 0,
    }));
    const byId = new Map(departments.map((department) => [department.id, department]));
    if (departments.length) {
        const [counts, unassigned, escalated] = await prisma.$transaction([
            statusCounts(scope.where, true),
            departmentCounts({ ...scope.where, assignments: { none: {} } }),
            departmentCounts({ ...scope.where, escalationLevel: { gt: 0 } }),
        ], { isolationLevel: 'RepeatableRead' });
        for (const row of counts) {
            const department = byId.get(row.queueId);
            if (department && row.status in department.active) department.active[row.status as keyof ActiveCounts] = row._count._all;
        }
        for (const [key, rows] of [['unassigned', unassigned], ['escalated', escalated]] as const) {
            for (const row of rows) {
                const department = byId.get(row.queueId);
                if (department) department[key] = row._count._all;
            }
        }
    }
    return { report: 'departments', view: broadestTicketView(role), departments };
}
