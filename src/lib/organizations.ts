import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { getFeatureFlag } from '@/lib/feature-flags';
import { departmentAdministratorsWhere } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export class OrganizationError extends Error {
    constructor(message: string, public status = 400, public review?: DepartmentReview) { super(message); }
}

const name = z.string().trim().min(1).max(100);
const description = z.string().trim().max(500).transform((value) => value || null).nullable();
const ids = z.array(z.guid()).max(500).transform((values) => [...new Set(values)]);

export const createOrganizationSchema = z.object({ name, description: description.optional() }).strict();
export const updateOrganizationSchema = z.object({
    id: z.guid(),
    name: name.optional(),
    description: description.optional(),
    /** Accounts with the ADMIN role who administer every department of the organization. */
    administratorIds: ids.optional(),
    departmentIds: ids.optional(),
    /** Token of the review the administrator confirmed; required when departments change organization. */
    reviewToken: z.string().max(64).optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'id' && key !== 'reviewToken'), 'At least one organization field is required');

export interface DepartmentReview {
    token: string;
    departments: Array<{ id: string; name: string; tickets: number; from: string | null; to: string | null; gaining: string[]; losing: string[] }>;
}

export const organizationSelect = {
    id: true, name: true, description: true,
    departments: { select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } },
    members: { select: { user: { select: { id: true, name: true, email: true, role: true, isActive: true } } } },
    groups: { select: { group: { select: { id: true, name: true } } } },
} satisfies Prisma.OrganizationSelect;

type Update = z.infer<typeof updateOrganizationSchema>;

/**
 * Serializes organization changes with each other and with turning the feature off, so that a
 * check made under the lock still holds when the change is saved.
 */
export async function lockOrganizations(tx: Prisma.TransactionClient) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1937824633)`;
}

export const ORGANIZATIONS_DISABLED = 'Turn on Organizations in Settings → Features first';
export const ORGANIZATIONS_IN_USE = 'Remove every department and administrator from your organizations before turning them off.';

// Administration, not ticket access: an ADMIN who is already an agent of the department still
// gains or loses the administrator powers there, and the review must show it.
const administratorsOf = async (tx: Prisma.TransactionClient, queueId: string) =>
    (await tx.user.findMany({ where: departmentAdministratorsWhere(queueId), select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }));

export async function createOrganization(data: z.infer<typeof createOrganizationSchema>) {
    return prisma.$transaction(async (tx) => {
        await lockOrganizations(tx);
        if (!await getFeatureFlag('feature_organizations_enabled', tx)) throw new OrganizationError(ORGANIZATIONS_DISABLED, 409);
        return tx.organization.create({ data, select: organizationSelect });
    });
}

/**
 * Applies the change, then compares who can open each moved department's tickets before and after.
 * Without the matching review token everything is rolled back and the review is returned, because
 * moving a department hands its whole ticket history to other administrators.
 */
export async function updateOrganization({ id, reviewToken, administratorIds, departmentIds, ...fields }: Update) {
    return prisma.$transaction(async (tx) => {
        // One organization change at a time, so that the reviewed outcome is the applied one.
        await lockOrganizations(tx);
        // While the feature is off its page is hidden, so an organization may only be emptied.
        const grows = fields.name !== undefined || fields.description !== undefined || Boolean(administratorIds?.length) || Boolean(departmentIds?.length);
        if (grows && !await getFeatureFlag('feature_organizations_enabled', tx)) throw new OrganizationError(ORGANIZATIONS_DISABLED, 409);
        const organization = await tx.organization.findUnique({ where: { id }, select: { name: true, departments: { select: { id: true } } } });
        if (!organization) throw new OrganizationError('Organization not found', 404);

        const current = organization.departments.map((department) => department.id);
        const added = departmentIds?.filter((queueId) => !current.includes(queueId)) ?? [];
        const removed = departmentIds ? current.filter((queueId) => !departmentIds.includes(queueId)) : [];
        const moved = await tx.queue.findMany({
            where: { id: { in: [...added, ...removed] } },
            select: { id: true, name: true, organization: { select: { name: true } }, _count: { select: { tickets: true } } },
            orderBy: { name: 'asc' },
        });
        if (moved.length !== added.length + removed.length) throw new OrganizationError('One or more departments do not exist');
        const before = new Map<string, Array<{ id: string; name: string }>>();
        for (const department of moved) before.set(department.id, await administratorsOf(tx, department.id));

        if (administratorIds) {
            const valid = await tx.user.count({ where: { id: { in: administratorIds }, role: 'ADMIN', isActive: true } });
            const kept = await tx.organizationMember.count({ where: { organizationId: id, userId: { in: administratorIds }, user: { OR: [{ role: { not: 'ADMIN' } }, { isActive: false }] } } });
            // A disabled administrator may stay listed; nobody new may be added without the role.
            if (valid + kept !== administratorIds.length) throw new OrganizationError('Organization administrators must be active users with the ADMIN role');
            await tx.organizationMember.deleteMany({ where: { organizationId: id, userId: { notIn: administratorIds } } });
            await tx.organizationMember.createMany({ data: administratorIds.map((userId) => ({ organizationId: id, userId })), skipDuplicates: true });
        }
        if (removed.length) await tx.queue.updateMany({ where: { id: { in: removed } }, data: { organizationId: null } });
        if (added.length) await tx.queue.updateMany({ where: { id: { in: added } }, data: { organizationId: id } });
        const updated = await tx.organization.update({ where: { id }, data: fields, select: organizationSelect });

        if (moved.length) {
            const departments: DepartmentReview['departments'] = [];
            const fingerprint: unknown[] = [];
            for (const department of moved) {
                const [previous, next] = [before.get(department.id)!, await administratorsOf(tx, department.id)];
                const gaining = next.filter((user) => !previous.some((other) => other.id === user.id));
                const losing = previous.filter((user) => !next.some((other) => other.id === user.id));
                departments.push({
                    id: department.id, name: department.name, tickets: department._count.tickets,
                    from: department.organization?.name ?? null, to: added.includes(department.id) ? updated.name : null,
                    gaining: gaining.map((user) => user.name), losing: losing.map((user) => user.name),
                });
                fingerprint.push([department.id, added.includes(department.id), department.organization?.name ?? null, gaining.map((user) => user.id), losing.map((user) => user.id)]);
            }
            const token = createHash('sha256').update(JSON.stringify([id, fingerprint])).digest('hex');
            if (token !== reviewToken) throw new OrganizationError('Review who gains and loses access before moving departments', 409, { token, departments });
        }
        return { organization: updated, added, removed };
    });
}

export async function deleteOrganization(id: string) {
    return prisma.$transaction(async (tx) => {
        await lockOrganizations(tx);
        const organization = await tx.organization.findUnique({ where: { id }, select: { name: true, _count: { select: { departments: true, members: true, groups: true } } } });
        if (!organization) throw new OrganizationError('Organization not found', 404);
        const { departments, members, groups } = organization._count;
        if (departments + members + groups > 0) throw new OrganizationError('Remove the departments and administrators of this organization before deleting it', 409);
        await tx.organization.delete({ where: { id } });
        return organization.name;
    });
}

/** Organizations that still group departments or grant administration. While one exists the feature stays on. */
export function organizationsInUse(db: Pick<Prisma.TransactionClient, 'organization'> = prisma): Promise<number> {
    return db.organization.count({ where: { OR: [{ departments: { some: {} } }, { members: { some: {} } }, { groups: { some: {} } }] } });
}
