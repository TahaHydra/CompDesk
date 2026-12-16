import type { Prisma } from '@prisma/client';
import { z } from 'zod';

export const USER_STATUSES = ['all', 'active', 'inactive'] as const;
export type UserStatusFilter = (typeof USER_STATUSES)[number];

export function parseUserStatus(value: string | null): UserStatusFilter | undefined {
    const status = value ?? 'all';
    return (USER_STATUSES as readonly string[]).includes(status) ? status as UserStatusFilter : undefined;
}

/** A department, `none` for accounts without any department, or `all`. */
export const userDepartmentSchema = z.union([z.literal('all'), z.literal('none'), z.guid()]);
export type UserDepartmentFilter = z.infer<typeof userDepartmentSchema>;

/** Any link to a matching department: staff, requester, one of its categories or its organization, directly, through a group or through a team that may open tickets there. */
function linkedTo(queue: Prisma.QueueWhereInput): Prisma.UserWhereInput {
    const category: Prisma.CategoryWhereInput = { queue };
    const organization: Prisma.OrganizationWhereInput = { departments: { some: queue } };
    return { OR: [
        { queueMemberships: { some: { queue } } },
        { categoryMemberships: { some: { category } } },
        { organizationMemberships: { some: { organization } } },
        { teamMemberships: { some: { team: { departments: { some: { use: 'OPEN_TICKETS', queue } } } } } },
        { groupMemberships: { some: { group: { OR: [
            { queueAssignments: { some: { queue } } },
            { categoryAssignments: { some: { category } } },
            { organizationAssignments: { some: { organization } } },
        ] } } } },
    ] };
}

function departmentWhere(department: Exclude<UserDepartmentFilter, 'all'>): Prisma.UserWhereInput {
    return department === 'none' ? { NOT: linkedTo({}) } : linkedTo({ id: department });
}

/** The Admin → Users search, shared by the list and bulk actions so both match the same accounts. */
export function userListWhere(q: string, status: UserStatusFilter, department: UserDepartmentFilter = 'all'): Prisma.UserWhereInput {
    const contains = q.replace(/[\\%_]/g, '\\$&');
    const search: Prisma.UserWhereInput = q ? { OR: [{ name: { contains, mode: 'insensitive' } }, { email: { contains, mode: 'insensitive' } }] } : {};
    const matching = status === 'all' ? search : { ...search, isActive: status === 'active' };
    return department === 'all' ? matching : { ...matching, AND: [departmentWhere(department)] };
}
