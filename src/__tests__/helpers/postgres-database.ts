import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

// CI provides a PostgreSQL service. Local runs can opt in using a test URL.
export const testDatabaseUrl = process.env.ACCESS_TEST_DATABASE_URL ?? (process.env.CI ? process.env.DATABASE_URL : undefined);

/** Creates an empty, fully migrated database of its own beside the given one, so a suite can commit freely. */
export async function createTestDatabase(url: string) {
    const name = `compdesk_test_${randomBytes(6).toString('hex')}`;
    const own = new URL(url);
    own.pathname = `/${name}`;
    const administer = async (statement: string) => {
        const admin = new PrismaClient({ datasourceUrl: url });
        try { await admin.$executeRawUnsafe(statement); } finally { await admin.$disconnect(); }
    };
    await administer(`CREATE DATABASE "${name}"`);
    execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: own.toString() }, stdio: 'pipe' });
    const database = new PrismaClient({ datasourceUrl: own.toString() });
    return {
        database,
        drop: async () => {
            await database.$disconnect();
            await administer(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        },
    };
}
