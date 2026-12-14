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

function departmentWhere(department: Exclude<UserDepartmentFilter, 'all'>): Prisma.UserWhereInput {
    if (department === 'none') return { queueMemberships: { none: {} }, groupMemberships: { none: { group: { queueAssignments: { some: {} } } } } };
    return { OR: [
        { queueMemberships: { some: { queueId: department } } },
        { groupMemberships: { some: { group: { queueAssignments: { some: { queueId: department } } } } } },
    ] };
}

/** The Admin → Users search, shared by the list and bulk actions so both match the same accounts. */
export function userListWhere(q: string, status: UserStatusFilter, department: UserDepartmentFilter = 'all'): Prisma.UserWhereInput {
    const contains = q.replace(/[\\%_]/g, '\\$&');
    const search: Prisma.UserWhereInput = q ? { OR: [{ name: { contains, mode: 'insensitive' } }, { email: { contains, mode: 'insensitive' } }] } : {};
    const matching = status === 'all' ? search : { ...search, isActive: status === 'active' };
    return department === 'all' ? matching : { ...matching, AND: [departmentWhere(department)] };
}
