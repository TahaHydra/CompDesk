import type { Prisma } from '@prisma/client';

export const USER_STATUSES = ['all', 'active', 'inactive'] as const;
export type UserStatusFilter = (typeof USER_STATUSES)[number];

export function parseUserStatus(value: string | null): UserStatusFilter | undefined {
    const status = value ?? 'all';
    return (USER_STATUSES as readonly string[]).includes(status) ? status as UserStatusFilter : undefined;
}

/** The Admin → Users search, shared by the list and bulk actions so both match the same accounts. */
export function userListWhere(q: string, status: UserStatusFilter): Prisma.UserWhereInput {
    const contains = q.replace(/[\\%_]/g, '\\$&');
    const search: Prisma.UserWhereInput = q ? { OR: [{ name: { contains, mode: 'insensitive' } }, { email: { contains, mode: 'insensitive' } }] } : {};
    return status === 'all' ? search : { ...search, isActive: status === 'active' };
}
