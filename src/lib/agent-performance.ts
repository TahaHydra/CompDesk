import { Prisma, type Role } from '@prisma/client';
import { canNavigateQueue, isAdminRole, isAgentRole, isEmptyScope, loadStaffScope, navigableQueueWhere, scopeWithin, ticketScopeSql, type StaffScope } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { activityBuckets, FIRST_AGENT_PAGE, statisticsWindow, type AgentPage, type AgentPerformance, type PerformanceReport, type Period } from '@/lib/statistics';
import { resolvedWithin } from '@/lib/statistics-server';
import { broadestTicketView } from '@/lib/ticket-search';

export type PerformanceScope =
    | { kind: 'personal'; userId: string; tickets: StaffScope }
    | { kind: 'managed'; queueIds: string[] }
    | { kind: 'global'; queueIds: string[] | null };

type Row = AgentPerformance & { daily: { day: string; replies: number; resolved: number }[] | null };

type AgentResult = { agents: AgentPerformance[]; total: number; maxActive: number; rosterVersion: string };

// Only sort and select from the authorized report. Compute name hints and a
// roster version before filtering so selections survive a search or page change.
export function pagedAgentsSql(report: Prisma.Sql, options: AgentPage) {
    const { page, limit, q, selected, sort, direction } = options;
    const column = {
        name: Prisma.sql`lower(name)`,
        active: Prisma.sql`active_count`,
        answered: Prisma.sql`answered`, resolved: Prisma.sql`resolved`, replies: Prisma.sql`replies`,
        responseSeconds: Prisma.sql`"responseSeconds"`, resolutionSeconds: Prisma.sql`"resolutionSeconds"`,
    }[sort];
    const activity = {
        all: Prisma.sql`TRUE`,
        active: Prisma.sql`active_count > 0`,
        idle: Prisma.sql`active_count = 0`,
        resolved: Prisma.sql`resolved > 0`,
        quiet: Prisma.sql`replies = 0 AND resolved = 0`,
    }[options.activity ?? 'all'];
    const order = direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    return Prisma.sql`
        WITH roster AS (
            SELECT r.*, lower(regexp_replace(trim(name), '[[:space:]]+', ' ', 'g')) AS normalized,
                (active->>'OPEN')::int + (active->>'NEW')::int
                + (active->>'PENDING_USER')::int + (active->>'PENDING_AGENT')::int AS active_count
            FROM (${report}) r
        ), named AS (
            SELECT *, CASE WHEN count(*) OVER (PARTITION BY normalized) > 1
                THEN CASE WHEN count(*) OVER (PARTITION BY normalized, right(id, 6)) > 1
                    THEN id ELSE right(id, 6) END END AS hint
            FROM roster
        ), matches AS (
            SELECT * FROM named
            WHERE ${q ? Prisma.sql`strpos(lower(name), lower(${q})) > 0` : Prisma.sql`TRUE`}
              AND ${activity}
              AND ${selected.length ? Prisma.sql`id IN (${Prisma.join(selected)})` : Prisma.sql`TRUE`}
        )
        SELECT count(*)::int AS total, coalesce(max(active_count), 0) AS "maxActive",
            (SELECT md5(coalesce(string_agg(id, ',' ORDER BY id), '')) FROM roster) AS "rosterVersion",
            ARRAY(SELECT to_jsonb(m) - 'normalized' - 'active_count'
                FROM matches m ORDER BY ${column} ${order} NULLS LAST, name, id
                LIMIT ${limit} OFFSET ${(page - 1) * limit}) AS agents
        FROM matches
    `;
}

// The per-ticket lookups inflate the cost estimate enough to trigger JIT
// compilation, which then takes longer than the query itself.
async function withoutJit<T>(query: Prisma.Sql) {
    const [, rows] = await prisma.$transaction([prisma.$executeRaw`SET LOCAL jit = off`, prisma.$queryRaw<T>(query)]);
    return rows;
}

export async function performanceReport(userId: string, role: Role, report: PerformanceReport['report'], period: Period, queueId: string | null, paging = FIRST_AGENT_PAGE): Promise<PerformanceReport | null> {
    if (!isAgentRole(role) || (report === 'agents' && !isAdminRole(role))) return null;

    // An administrator's own inbox can be wider than their management authority.
    const own = await loadStaffScope(userId, role);
    const allowed: StaffScope = report === 'agents' ? { ...own, departmentIds: own.administeredDepartmentIds, categories: [] } : own;
    if (queueId && !canNavigateQueue(allowed, queueId)) return null;
    const departments = await prisma.queue.findMany({
        where: navigableQueueWhere(allowed),
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
    });
    if (queueId && !departments.some((department) => department.id === queueId)) return null;
    const tickets = queueId ? scopeWithin(allowed, queueId) : allowed;
    const empty = isEmptyScope(tickets);
    const scope: PerformanceScope = report === 'personal' ? { kind: 'personal', userId, tickets }
        : role === 'SUPER_ADMIN' ? { kind: 'global', queueIds: queueId ? [queueId] : null } : { kind: 'managed', queueIds: tickets.departmentIds };
    const { start, end, days, monthly } = statisticsWindow(period);
    const sql = performanceSql(scope, start, end);
    const common = {
        departments, monthly, view: broadestTicketView(role),
        start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10),
    };
    if (report === 'agents') {
        const [result] = empty ? [] : await withoutJit<AgentResult[]>(pagedAgentsSql(sql, paging));
        return {
            ...common, report, buckets: [], agents: result?.agents ?? [],
            pagination: { page: paging.page, limit: paging.limit, total: result?.total ?? 0,
                maxActive: result?.maxActive ?? 0, rosterVersion: result?.rosterVersion ?? '' },
        };
    }
    const rows = empty ? [] : await withoutJit<Row[]>(sql);
    const daily = rows[0]?.daily ?? [];
    return {
        report, ...common,
        agents: rows.map(({ id, name, active, replies, answered, resolved, responses, resolutions, responseSeconds, resolutionSeconds }) =>
            ({ id, name, active, replies, answered, resolved, responses, resolutions, responseSeconds, resolutionSeconds })),
        buckets: activityBuckets(start, days, daily.map((row) => ({ ...row, received: row.replies })), monthly),
    };
}

// Exclude deleted replies, requester comments and GLPI tasks imported as comments.
function publicReply(alias: 'event' | 'previous') {
    const row = alias === 'event' ? Prisma.sql`event` : Prisma.sql`previous`;
    return Prisma.sql`${row}.type = 'COMMENT' AND ${row}.deleted_at IS NULL
        AND (${row}.metadata->>'source' IS DISTINCT FROM 'glpi'
            OR (${row}.metadata->>'recordType' = 'follow-up' AND ${row}.metadata->'glpi'->>'staffReply' = 'true'))`;
}

export function performanceSql(scope: PerformanceScope, start: Date, now: Date) {
    const from = start.toISOString().slice(0, -1);
    const through = now.toISOString().slice(0, -1);
    // A personal report follows the viewer's own ticket scope; comparisons cover whole departments.
    const queueIds = scope.kind === 'personal' ? [] : scope.queueIds;
    const queues = (field: Prisma.Sql) => queueIds === null ? Prisma.sql`TRUE`
        : queueIds.length ? Prisma.sql`${field} IN (${Prisma.join(queueIds)})` : Prisma.sql`FALSE`;
    const membership = scope.kind === 'managed' ? Prisma.sql`role = 'agent'` : Prisma.sql`role IN ('agent','admin')`;
    const administrators = scope.kind === 'managed' ? Prisma.empty : Prisma.sql`
            UNION
            SELECT om.user_id, q.id, NULL FROM organization_members om JOIN queues q ON q.organization_id = om.organization_id
            WHERE ${queues(Prisma.sql`q.id`)}
            UNION
            SELECT gm.user_id, q.id, NULL FROM organization_groups og JOIN queues q ON q.organization_id = og.organization_id
            JOIN group_members gm ON gm.group_id = og.group_id WHERE ${queues(Prisma.sql`q.id`)}`;
    const actor = (field: Prisma.Sql) => {
        if (scope.kind === 'personal') return Prisma.sql`${field} = ${scope.userId}`;
        if (scope.kind === 'managed') return Prisma.sql`EXISTS (
            SELECT 1 FROM members m WHERE m.user_id = ${field} AND m.queue_id = t.queue_id
              AND (m.category_id IS NULL OR m.category_id = t.category_id)
        )`;
        return Prisma.sql`TRUE`;
    };
    const roster = scope.kind === 'personal' ? Prisma.sql`u.id = ${scope.userId}`
        : scope.kind === 'global' && scope.queueIds === null ? Prisma.sql`TRUE`
        : Prisma.sql`EXISTS (SELECT 1 FROM members m WHERE m.user_id = u.id) OR w.user_id IS NOT NULL`;

    return Prisma.sql`
        WITH members AS (
            -- A null category means the whole department.
            SELECT user_id, queue_id, NULL::text AS category_id FROM queue_members WHERE ${membership} AND ${queues(Prisma.sql`queue_id`)}
            UNION
            SELECT gm.user_id, qg.queue_id, NULL FROM queue_groups qg JOIN group_members gm ON gm.group_id = qg.group_id
            WHERE ${membership} AND ${queues(Prisma.sql`qg.queue_id`)}
            UNION
            SELECT cm.user_id, c.queue_id, c.id FROM category_members cm JOIN categories c ON c.id = cm.category_id
            WHERE ${queues(Prisma.sql`c.queue_id`)}
            UNION
            SELECT gm.user_id, c.queue_id, c.id FROM category_groups cg JOIN categories c ON c.id = cg.category_id
            JOIN group_members gm ON gm.group_id = cg.group_id WHERE ${queues(Prisma.sql`c.queue_id`)}
            ${administrators}
        ), scoped AS NOT MATERIALIZED (
            SELECT * FROM tickets t WHERE t.status <> 'WITHDRAWN' AND ${scope.kind === 'personal' ? ticketScopeSql(scope.tickets) : queues(Prisma.sql`t.queue_id`)}
        ), work AS (
            SELECT a.user_id, t.id, t.status::text AS kind, NULL::timestamp AS at, NULL::double precision AS seconds
            FROM scoped t JOIN ticket_assignees a ON a.ticket_id = t.id
            WHERE t.status IN ('NEW','OPEN','PENDING_USER','PENDING_AGENT') AND ${actor(Prisma.sql`a.user_id`)}

            UNION ALL
            -- Start from the period's comments (type, created_at index) so the
            -- cost follows the period instead of the whole history.
            SELECT event.user_id, t.id, 'reply', event.created_at,
                CASE WHEN t.created_at > TIMESTAMP '1970-01-01' AND event.created_at >= t.created_at
                    AND NOT EXISTS (
                        SELECT 1 FROM timeline_events previous
                        WHERE previous.ticket_id = t.id AND previous.user_id = event.user_id
                          AND (previous.created_at, previous.id) < (event.created_at, event.id)
                          AND ${publicReply('previous')}
                    ) THEN EXTRACT(EPOCH FROM event.created_at - t.created_at)::double precision END
            FROM timeline_events event JOIN scoped t ON t.id = event.ticket_id
            WHERE event.type = 'COMMENT' AND event.created_at BETWEEN ${from}::timestamp AND ${through}::timestamp
              AND event.user_id <> t.requester_id AND ${publicReply('event')} AND ${actor(Prisma.sql`event.user_id`)}

            UNION ALL
            -- Pick the last resolver before applying the viewer filter. A later
            -- closure or a prior resolution by another agent must not steal credit.
            SELECT resolver.user_id, t.id, 'resolved', COALESCE(t.resolved_at, t.closed_at),
                CASE WHEN t.created_at > TIMESTAMP '1970-01-01' AND COALESCE(t.resolved_at, t.closed_at) >= t.created_at
                    THEN EXTRACT(EPOCH FROM COALESCE(t.resolved_at, t.closed_at) - t.created_at)::double precision END
            FROM scoped t CROSS JOIN LATERAL (
                SELECT e.user_id FROM timeline_events e
                WHERE e.ticket_id = t.id AND e.deleted_at IS NULL AND (
                    (e.type = 'STATUS_CHANGE'
                      AND e.metadata->>'to' = CASE WHEN t.resolved_at IS NULL THEN 'CLOSED' ELSE 'RESOLVED' END)
                    OR (e.type = 'INTERNAL_NOTE' AND e.created_at = t.resolved_at
                      AND e.metadata->>'source' = 'glpi' AND e.metadata->>'recordType' = 'solution'
                      AND e.metadata->'glpi'->>'confirmedResolution' = 'true')
                )
                ORDER BY (e.type = 'STATUS_CHANGE') DESC, e.created_at DESC, e.id DESC LIMIT 1
            ) resolver
            WHERE t.status IN ('RESOLVED','CLOSED') AND ${resolvedWithin(from, through)}
              AND ${actor(Prisma.sql`resolver.user_id`)}
        )
        SELECT u.id, u.name,
            jsonb_build_object(
                'NEW', COUNT(*) FILTER (WHERE kind = 'NEW'), 'OPEN', COUNT(*) FILTER (WHERE kind = 'OPEN'),
                'PENDING_USER', COUNT(*) FILTER (WHERE kind = 'PENDING_USER'),
                'PENDING_AGENT', COUNT(*) FILTER (WHERE kind = 'PENDING_AGENT')
            ) AS active,
            COUNT(*) FILTER (WHERE kind = 'reply')::int AS replies,
            COUNT(DISTINCT w.id) FILTER (WHERE kind = 'reply')::int AS answered,
            COUNT(*) FILTER (WHERE kind = 'resolved')::int AS resolved,
            COUNT(seconds) FILTER (WHERE kind = 'reply')::int AS responses,
            COUNT(seconds) FILTER (WHERE kind = 'resolved')::int AS resolutions,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE kind = 'reply') AS "responseSeconds",
            percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE kind = 'resolved') AS "resolutionSeconds",
            ${scope.kind === 'personal' ? Prisma.sql`(
                SELECT jsonb_agg(d) FROM (
                    SELECT to_char(at, 'YYYY-MM-DD') AS day,
                        COUNT(*) FILTER (WHERE kind = 'reply') AS replies,
                        COUNT(*) FILTER (WHERE kind = 'resolved') AS resolved
                    FROM work WHERE at IS NOT NULL GROUP BY 1
                ) d
            )` : Prisma.sql`NULL::jsonb`} AS daily
        FROM users u LEFT JOIN work w ON w.user_id = u.id
        WHERE u.role IN ('AGENT','ADMIN','SUPER_ADMIN') AND (${roster})
        GROUP BY u.id, u.name ORDER BY u.name, u.id
    `;
}
