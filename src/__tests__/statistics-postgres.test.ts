import { Prisma, PrismaClient } from '@prisma/client';
import { ticketActivitySql } from '@/lib/statistics-server';
import type { Measurements } from '@/lib/statistics';

// CI provides a PostgreSQL service. Local runs can opt in using a test URL.
// Use only a transaction-local temporary table, independent of application data.
const url = process.env.STATISTICS_TEST_DATABASE_URL ?? (process.env.CI ? process.env.DATABASE_URL : undefined);
const postgresTest = url ? it : it.skip;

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
