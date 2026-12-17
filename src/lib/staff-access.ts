import { Prisma, type Role } from '@prisma/client';
import { z } from 'zod';
import { isAgentRole, loadStaffScope, ticketScopeWhere } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { staffDepartmentsByUser } from '@/lib/people-privacy-server';

export class StaffAccessError extends Error {
    constructor(message: string, public status = 400) { super(message); }
}

const uniqueIds = (max: number) => z.array(z.guid()).max(max).refine((ids) => new Set(ids).size === ids.length, 'Each entry may appear once');
const grantsSchema = z.object({
    /** Whole departments, with their future categories and uncategorized tickets. */
    departmentIds: uniqueIds(500),
    /** Single categories of other departments. */
    categoryIds: uniqueIds(1000),
}).strict();

/** `expected` is what the editor showed, so two administrators cannot overwrite each other unnoticed. */
export const staffAccessSchema = z.object({
    grants: grantsSchema,
    expected: grantsSchema,
    /** Department of each chosen category as the editor showed it. Older clients omit it; otherwise it must be complete. */
    categoryDepartments: z.record(z.guid(), z.guid()).optional(),
}).strict().refine(
    ({ grants, categoryDepartments }) => !categoryDepartments || grants.categoryIds.every((id) => Object.hasOwn(categoryDepartments, id)),
    { message: 'Name the department of every chosen category', path: ['categoryDepartments'] },
);
export type StaffGrants = z.infer<typeof grantsSchema>;

async function directGrants(db: Prisma.TransactionClient, userId: string): Promise<StaffGrants> {
    const [departments, categories] = [
        await db.queueMember.findMany({ where: { userId, role: 'agent' }, select: { queueId: true } }),
        await db.categoryMember.findMany({ where: { userId }, select: { categoryId: true } }),
    ];
    return { departmentIds: departments.map(({ queueId }) => queueId).sort(), categoryIds: categories.map(({ categoryId }) => categoryId).sort() };
}

/** Everything that gives this person access, and the result of adding it up. Null for an unknown account. */
export async function describeStaffAccess(userId: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true, name: true, role: true,
            queueMemberships: { where: { role: 'admin' }, select: { queueId: true } },
            organizationMemberships: { select: { organization: { select: { id: true, name: true } } } },
            groupMemberships: { select: { group: { select: {
                id: true, name: true,
                queueAssignments: { where: { role: { in: ['agent', 'admin'] } }, select: { queueId: true, role: true } },
                categoryAssignments: { select: { categoryId: true } },
                organizationAssignments: { select: { organization: { select: { id: true, name: true } } } },
            } } } },
        },
    });
    if (!user) return null;
    const [grants, effective] = await Promise.all([directGrants(prisma, userId), staffDepartmentsByUser([userId])]);
    return {
        user: { id: user.id, name: user.name, role: user.role },
        grants,
        // Administration is assigned in Departments and Organizations, not here.
        administeredDepartmentIds: user.queueMemberships.map(({ queueId }) => queueId),
        organizations: user.organizationMemberships.map(({ organization }) => organization),
        groups: user.groupMemberships.map(({ group }) => ({
            id: group.id, name: group.name,
            departmentIds: group.queueAssignments.filter(({ role }) => role === 'agent').map(({ queueId }) => queueId),
            administeredDepartmentIds: group.queueAssignments.filter(({ role }) => role === 'admin').map(({ queueId }) => queueId),
            categoryIds: group.categoryAssignments.map(({ categoryId }) => categoryId),
            organizations: group.organizationAssignments.map(({ organization }) => organization),
        })).filter((group) => group.departmentIds.length || group.administeredDepartmentIds.length || group.categoryIds.length || group.organizations.length),
        effective: user.role === 'SUPER_ADMIN' ? null : effective.get(userId) ?? [],
    };
}

/** Both are free of duplicates, so equal length and containment mean the same set. */
function sameIds(left: string[], right: string[]): boolean {
    const ids = new Set(right);
    return left.length === right.length && left.every((id) => ids.has(id));
}

/**
 * Replaces the direct agent grants of one person in a single transaction. Administrator, requester
 * and group grants are never touched. Returns how many open tickets are still assigned to the
 * person although they can no longer open them.
 */
export async function replaceStaffGrants(userId: string, { grants, expected, categoryDepartments }: z.infer<typeof staffAccessSchema>) {
    return prisma.$transaction(async (tx) => {
        // A role change updates the same row first, so a requester can never be left with staff grants.
        const [user] = await tx.$queryRaw<Array<{ role: Role }>>`SELECT role FROM users WHERE id = ${userId} FOR UPDATE`;
        if (!user) throw new StaffAccessError('User not found', 404);
        if (!isAgentRole(user.role)) throw new StaffAccessError('Only agents and administrators can be given tickets to handle');
        const previous = await directGrants(tx, userId);
        if (!sameIds(previous.departmentIds, expected.departmentIds) || !sameIds(previous.categoryIds, expected.categoryIds)) {
            throw new StaffAccessError('Someone else changed this access. Review it again before saving.', 409);
        }
        const added = {
            departments: grants.departmentIds.filter((id) => !previous.departmentIds.includes(id)),
            categories: grants.categoryIds.filter((id) => !previous.categoryIds.includes(id)),
        };
        // A category move locks the category FOR UPDATE and refuses categories with agents.
        // Locking here makes the two wait for each other, so a grant never lands on a category
        // that has just moved, and the department read below is the current one.
        if (grants.categoryIds.length) await tx.$queryRaw`SELECT id FROM categories WHERE id IN (${Prisma.join(grants.categoryIds)}) ORDER BY id FOR SHARE`;
        // Existing grants on inactive departments and archived categories may stay; new ones need an active target.
        const [departments, categories] = [
            added.departments.length ? await tx.queue.count({ where: { id: { in: added.departments }, isActive: true } }) : 0,
            await tx.category.findMany({ where: { id: { in: grants.categoryIds } }, select: { id: true, queueId: true, isActive: true, archivedAt: true, queue: { select: { isActive: true } } } }),
        ];
        // The category moved after the editor was opened: the person would land in another department.
        if (categoryDepartments && categories.some((category) => categoryDepartments[category.id] !== category.queueId)) {
            throw new StaffAccessError('A category moved to another department in the meantime. Review the access again before saving.', 409);
        }
        const usable = new Set(categories.filter((category) => category.isActive && !category.archivedAt && category.queue.isActive).map(({ id }) => id));
        if (departments !== added.departments.length || categories.length !== grants.categoryIds.length || added.categories.some((id) => !usable.has(id))) {
            throw new StaffAccessError('One or more departments or categories do not exist or are inactive');
        }
        if (categories.some((category) => grants.departmentIds.includes(category.queueId))) {
            throw new StaffAccessError('Choose either a whole department or some of its categories');
        }

        await tx.queueMember.deleteMany({ where: { userId, role: 'agent', queueId: { notIn: grants.departmentIds } } });
        await tx.categoryMember.deleteMany({ where: { userId, categoryId: { notIn: grants.categoryIds } } });
        if (added.departments.length) await tx.queueMember.createMany({ data: added.departments.map((queueId) => ({ userId, queueId, role: 'agent' })) });
        if (added.categories.length) await tx.categoryMember.createMany({ data: added.categories.map((categoryId) => ({ userId, categoryId })) });

        const scope = await loadStaffScope(userId, user.role, tx);
        const unreachableAssignments = scope.global ? 0 : await tx.ticket.count({ where: {
            assignments: { some: { userId } }, status: { notIn: ['RESOLVED', 'CLOSED', 'WITHDRAWN'] }, NOT: ticketScopeWhere(scope),
        } });
        return { previous, unreachableAssignments };
    });
}

/** Removes grants the new role cannot use, so that they do not come back to life if the role changes again. */
export async function dropUnusableGrants(tx: Prisma.TransactionClient, userId: string, role: Role) {
    // Direct requester grants are independent of staff grants. Team sharing remains requester-only.
    if (role !== 'USER') await tx.teamMember.deleteMany({ where: { userId } });
    if (role !== 'ADMIN') {
        await tx.queueMember.deleteMany({ where: { userId, role: 'admin' } });
        await tx.organizationMember.deleteMany({ where: { userId } });
    }
    if (role === 'USER') {
        await tx.queueMember.deleteMany({ where: { userId, role: 'agent' } });
        await tx.categoryMember.deleteMany({ where: { userId } });
    }
}
