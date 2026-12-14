import { Prisma, PrismaClient } from '@prisma/client';
import { ticketActivitySql } from '@/lib/statistics-server';
import { pagedAgentsSql, performanceSql, type PerformanceScope } from '@/lib/agent-performance';
import type { AgentPerformance } from '@/lib/statistics';
import type { Measurements } from '@/lib/statistics';
import { departmentScope } from './helpers/staff-scope';

// CI provides a PostgreSQL service. Local runs can opt in using a test URL.
// Use only a transaction-local temporary table, independent of application data.
const url = process.env.STATISTICS_TEST_DATABASE_URL ?? (process.env.CI ? process.env.DATABASE_URL : undefined);
const postgresTest = url ? it : it.skip;

postgresTest('attributes work to the author and keeps each agent’s activity inside the authorized department pairs', async () => {
    const database = new PrismaClient({ datasourceUrl: url });
    try {
        await database.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL search_path TO pg_temp`;
            await tx.$executeRaw`CREATE TEMP TABLE users (id text, name text, role text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE queue_members (queue_id text, user_id text, role text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE queue_groups (queue_id text, group_id text, role text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE group_members (group_id text, user_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE queues (id text, organization_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE categories (id text, queue_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE category_members (category_id text, user_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE category_groups (category_id text, group_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE organization_members (organization_id text, user_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE organization_groups (organization_id text, group_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE ticket_assignees (ticket_id text, user_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE tickets (id text, queue_id text, status text, created_at timestamp,
                resolved_at timestamp, closed_at timestamp, requester_id text DEFAULT 'customer', category_id text) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE timeline_events (id text, ticket_id text, user_id text, type text,
                created_at timestamp, metadata jsonb, deleted_at timestamp) ON COMMIT DROP`;
            await tx.$executeRaw`INSERT INTO users VALUES ('a','Alice','AGENT'), ('b','Bob','AGENT'), ('c','Carl','AGENT'),
                ('d','Dana','AGENT'), ('customer','Client','USER'), ('boss','Boss','ADMIN')`;
            await tx.$executeRaw`INSERT INTO queue_members VALUES ('it','a','agent'), ('hr','a','agent'),
                ('hr','c','agent'), ('it','d','agent'), ('it','customer','requester'), ('it','boss','admin')`;
            await tx.$executeRaw`INSERT INTO queue_groups VALUES ('it','team','agent')`;
            await tx.$executeRaw`INSERT INTO group_members VALUES ('team','a'), ('team','b')`;
            await tx.$executeRaw`INSERT INTO tickets VALUES
                ('open','it','PENDING_USER','2025-11-01',NULL,NULL),
                ('closed','it','CLOSED','2026-03-01','2026-03-01 05:00','2026-03-02'),
                ('reopened','it','OPEN','2026-03-01',NULL,NULL),
                ('outside','hr','OPEN','2026-03-01',NULL,NULL),
                ('gone','it','WITHDRAWN','2026-03-01',NULL,NULL),
                ('import','it','RESOLVED','1970-01-01','2026-03-01',NULL)`;
            await tx.$executeRaw`INSERT INTO tickets VALUES ('own','it','OPEN','2026-03-01',NULL,NULL,'a')`;
            await tx.$executeRaw`INSERT INTO ticket_assignees VALUES
                ('open','a'), ('open','b'), ('closed','a'), ('closed','b'), ('outside','a'), ('gone','a')`;
            await tx.$executeRaw`INSERT INTO timeline_events VALUES
                ('1','closed','a','COMMENT','2026-03-01 01:00',NULL,NULL),
                ('2','closed','a','COMMENT','2026-03-01 02:00',NULL,NULL),
                ('3','closed','b','COMMENT','2026-03-01 03:00',NULL,NULL),
                ('4','closed','a','STATUS_CHANGE','2026-03-01 04:00','{"to":"RESOLVED"}',NULL),
                ('5','closed','b','STATUS_CHANGE','2026-03-01 05:00','{"to":"RESOLVED"}',NULL),
                ('6','closed','a','STATUS_CHANGE','2026-03-02','{"to":"CLOSED"}',NULL),
                ('7','reopened','a','STATUS_CHANGE','2026-03-01','{"to":"RESOLVED"}',NULL),
                ('8','outside','a','COMMENT','2026-03-01 04:00',NULL,NULL),
                ('9','open','a','INTERNAL_NOTE','2026-03-01',NULL,NULL),
                ('10','open','a','COMMENT','2026-03-01',NULL,'2026-03-02'),
                ('11','own','a','COMMENT','2026-03-01',NULL,NULL),
                ('12','gone','a','COMMENT','2026-03-01',NULL,NULL),
                ('13','open','b','COMMENT','2026-02-01',NULL,NULL),
                ('14','open','b','COMMENT','2026-03-01',NULL,NULL),
                ('15','import','a','COMMENT','2026-03-02','{"source":"glpi","recordType":"task"}',NULL),
                ('16','outside','b','COMMENT','2026-03-02',NULL,NULL)`;

            const read = (scope: PerformanceScope) => tx.$queryRaw<AgentPerformance[]>(
                performanceSql(scope, new Date('2026-03-01T00:00Z'), new Date('2026-03-03T00:00Z')));
            const team = await read({ kind: 'managed', queueIds: ['it'] });
            const report = performanceSql({ kind: 'managed', queueIds: ['it'] }, new Date('2026-03-01T00:00Z'), new Date('2026-03-03T00:00Z'));
            const page = async (q: string, selected: string[], number = 1) => (await tx.$queryRaw<{ total: number; agents: AgentPerformance[] }[]>(
                pagedAgentsSql(report, { page: number, limit: 1, sort: 'resolved', direction: 'desc', q, selected })))[0];
            expect(await page('', [])).toMatchObject({ total: 3, agents: [{ id: 'b' }] });
            expect(await page('', [], 2)).toMatchObject({ total: 3, agents: [{ id: 'a' }] });
            expect(await page('ALi', [])).toMatchObject({ total: 1, agents: [{ id: 'a' }] });
            expect(await page('%', [])).toMatchObject({ total: 0, agents: [] });
            expect(await page('', ['c', 'd'])).toMatchObject({ total: 1, agents: [{ id: 'd' }] });
            expect(await page('', [], 4)).toMatchObject({ total: 3, agents: [] });
            const filtered = async (activity: 'active' | 'idle' | 'resolved' | 'quiet') =>
                (await tx.$queryRaw<{ maxActive: number; agents: AgentPerformance[] }[]>(pagedAgentsSql(report, {
                    page: 1, limit: 25, sort: 'name', direction: 'asc', q: '', selected: [], activity,
                })))[0];
            expect(await filtered('active')).toMatchObject({ maxActive: 1, agents: [{ id: 'a' }, { id: 'b' }] });
            expect(await filtered('idle')).toMatchObject({ maxActive: 0, agents: [{ id: 'd' }] });
            expect(await filtered('resolved')).toMatchObject({ agents: [{ id: 'b' }] });
            expect(await filtered('quiet')).toMatchObject({ agents: [{ id: 'd' }] });
            await tx.$executeRaw`UPDATE users SET name = 'Alice' WHERE id = 'c'`;
            expect(await page('Alice', [])).toMatchObject({ total: 1, agents: [{ id: 'a', hint: null }] });
            await tx.$executeRaw`UPDATE users SET name = ' ALICE ' WHERE id = 'd'`;
            expect(await page('Alice', [], 1)).toMatchObject({ total: 2, agents: [{ id: 'd', hint: 'd' }] });
            expect(await page('Alice', [], 2)).toMatchObject({ total: 2, agents: [{ id: 'a', hint: 'a' }] });
            await tx.$executeRaw`UPDATE users SET name = CASE WHEN id = 'c' THEN 'Carl' ELSE 'Dana' END WHERE id IN ('c','d')`;
            expect(team.map((row) => row.id)).toEqual(['a', 'b', 'd']);
            expect(team[0]).toMatchObject({ replies: 2, answered: 1, responses: 1, responseSeconds: 3600,
                resolved: 0, resolutionSeconds: null, active: { PENDING_USER: 1, OPEN: 0 } });
            expect(team[1]).toMatchObject({ replies: 2, answered: 2, responses: 1, responseSeconds: 10800,
                resolved: 1, resolutionSeconds: 18000, active: { PENDING_USER: 1 } });
            expect(team[2]).toMatchObject({ replies: 0, resolved: 0, responseSeconds: null });
            const personal = await read({ kind: 'personal', userId: 'a', tickets: departmentScope('it') });
            expect(personal).toHaveLength(1);
            expect(personal[0]).toMatchObject({ id: 'a', replies: 2, answered: 1, resolved: 0 });
            const both = await read({ kind: 'managed', queueIds: ['it', 'hr'] });
            expect(both.find((row) => row.id === 'b')?.replies).toBe(2);
            const all = await read({ kind: 'global', queueIds: null });
            expect(all.map((row) => row.id)).toEqual(['a', 'b', 'boss', 'c', 'd']);
            expect(all[0]).toMatchObject({ replies: 3, answered: 2, responseSeconds: 9000, active: { OPEN: 1 } });
        });
    } finally {
        await database.$disconnect();
    }
});

postgresTest('counts in-period events independently of duration quality and computes medians across individual tickets', async () => {
    const database = new PrismaClient({ datasourceUrl: url });
    try {
        await database.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL search_path TO pg_temp`;
            await tx.$executeRaw`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
            await tx.$executeRaw`CREATE TEMP TABLE tickets (
                requester_id text, status text, created_at timestamp, first_response_at timestamp,
                resolved_at timestamp, closed_at timestamp
            ) ON COMMIT DROP`;
            await tx.$executeRaw`INSERT INTO pg_temp.tickets VALUES
                ('me', 'RESOLVED', '2026-03-01 00:00', '2026-03-01 01:00', '2026-03-01 04:00', NULL),
                ('me', 'CLOSED', '2026-03-01 00:00', '2026-03-01 02:00', '2026-03-01 05:00', '2026-03-02'),
                ('me', 'CLOSED', '2026-02-28 23:00', '2026-03-02 00:00', NULL, '2026-03-02 12:00'),
                ('me', 'CLOSED', '1970-01-01', NULL, '2026-03-01', NULL),
                ('me', 'RESOLVED', '2026-03-02 09:00', '2026-03-01', '2026-03-01', NULL),
                ('me', 'OPEN', '2026-02-28', NULL, '2026-03-02', NULL),
                ('me', 'WITHDRAWN', '2026-03-01', '2026-03-01', NULL, '2026-03-01'),
                ('me', 'NEW', '2026-03-02 12:00:01', NULL, NULL, NULL),
                ('other', 'RESOLVED', '2026-03-01', '2026-03-01', '2026-03-01', NULL)`;

            const query = ticketActivitySql(Prisma.sql`t.requester_id = ${'me'}`, new Date('2026-03-01T00:00Z'), new Date('2026-03-02T12:00Z'));
            const rows = await tx.$queryRaw<(Measurements & { day: string | null })[]>(query);
            expect(rows).toHaveLength(3);
            expect(rows.find((row) => row.day === null)).toEqual({
                day: null, received: 3, resolved: 5, responses: 3, resolutions: 3,
                responseSeconds: 7200, resolutionSeconds: 18000,
            });
            expect(rows.find((row) => row.day === '2026-03-01')).toMatchObject({ received: 2, resolved: 4 });
            expect(rows.find((row) => row.day === '2026-03-02')).toMatchObject({ received: 1, resolved: 1 });
        });
    } finally {
        await database.$disconnect();
    }
});
