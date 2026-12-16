import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { requestableQueueWhere } from '@/lib/permissions';
import { userListWhere } from '@/lib/user-list-filter';

// CI provides a migrated PostgreSQL service. Local runs can opt in using a test URL.
// Everything happens in one transaction that is always rolled back.
const url = process.env.ACCESS_TEST_DATABASE_URL ?? (process.env.CI ? process.env.DATABASE_URL : undefined);
const postgresTest = url ? it : it.skip;

class Rollback extends Error {}

postgresTest('requesters reach public departments and the private ones granted to them, and nothing else', async () => {
    const database = new PrismaClient({ datasourceUrl: url });
    const suffix = randomUUID().slice(0, 8);
    try {
        await expect(database.$transaction(async (tx) => {
            const queue = (name: string, data: object) => tx.queue.create({ data: { name: `${name} ${suffix}`, ...data } });
            const open = await queue('Open', { isPublic: true });
            const direct = await queue('Direct', {});
            const viaGroup = await queue('Group', {});
            const staffOnly = await queue('Staff', {});
            const closed = await queue('Closed', { isPublic: true, isActive: false });
            const user = (name: string) => tx.user.create({ data: { name, email: `${name}-${suffix}@example.com`, normalizedEmail: `${name}-${suffix}@example.com`.toLowerCase(), role: 'USER' } });
            const [ann, bob] = [await user('ann'), await user('bob')];
            const group = await tx.group.create({ data: { name: `Team ${suffix}`, members: { create: { userId: ann.id } }, queueAssignments: { create: [{ queueId: viaGroup.id, role: 'requester' }] } } });
            await tx.queueMember.createMany({ data: [
                { userId: ann.id, queueId: direct.id, role: 'requester' },
                { userId: ann.id, queueId: closed.id, role: 'requester' },
                { userId: ann.id, queueId: staffOnly.id, role: 'agent' },
            ] });
            const reachable = async (userId: string) => (await tx.queue.findMany({
                where: { AND: [{ name: { endsWith: suffix } }, await requestableQueueWhere(userId, tx)] }, orderBy: { name: 'asc' },
            })).map((item) => item.id);
            expect(await reachable(ann.id)).toEqual([direct.id, viaGroup.id, open.id]);
            expect(await reachable(bob.id)).toEqual([open.id]);

            const listed = async (department: string) => (await tx.user.findMany({ where: { AND: [userListWhere(suffix, 'all', department)] }, orderBy: { name: 'asc' } })).map((item) => item.name);
            expect(await listed(viaGroup.id)).toEqual(['ann']);
            expect(await listed('none')).toEqual(['bob']);
            expect(await listed('all')).toEqual(['ann', 'bob']);
            expect(group.id).toBeTruthy();
            throw new Rollback();
        }, { timeout: 20_000 })).rejects.toBeInstanceOf(Rollback);
    } finally {
        await database.$disconnect();
    }
}, 30_000);
