import type { Prisma, Role } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export function isAdminRole(role: Role): boolean {
    return role === 'ADMIN' || role === 'SUPER_ADMIN';
}

export function isSuperAdminRole(role: Role): boolean {
    return role === 'SUPER_ADMIN';
}

export function isAgentRole(role: Role): boolean {
    return role === 'AGENT' || isAdminRole(role);
}

export async function getAgentAccessibleQueueIds(userId: string): Promise<string[]> {
    const [groupQueues, directQueues] = await Promise.all([
        prisma.queueGroup.findMany({
            where: {
                group: { members: { some: { userId } } },
                role: 'agent',
            },
            select: { queueId: true },
        }),
        prisma.queueMember.findMany({
            where: { userId, role: 'agent' },
            select: { queueId: true },
        }),
    ]);

    return [
        ...new Set([
            ...groupQueues.map((queue) => queue.queueId),
            ...directQueues.map((queue) => queue.queueId),
        ]),
    ];
}

export async function getAdministeredQueueIds(userId: string): Promise<string[]> {
    const [groupQueues, directQueues] = await Promise.all([
        prisma.queueGroup.findMany({
            where: {
                group: { members: { some: { userId } } },
                role: 'admin',
            },
            select: { queueId: true },
        }),
        prisma.queueMember.findMany({
            where: { userId, role: 'admin' },
            select: { queueId: true },
        }),
    ]);

    return [
        ...new Set([
            ...groupQueues.map((queue) => queue.queueId),
            ...directQueues.map((queue) => queue.queueId),
        ]),
    ];
}

/**
 * Queue scope used by the Department Inbox.
 * Super administrators can see every department, department administrators
 * see the departments they administer plus any where they are also agents,
 * and agents see their assigned departments.
 */
export async function getQueueInboxQueueIds(userId: string, role: Role): Promise<string[] | null> {
    if (role === 'SUPER_ADMIN') return null;
    if (role === 'ADMIN') {
        const [administered, assigned] = await Promise.all([
            getAdministeredQueueIds(userId),
            getAgentAccessibleQueueIds(userId),
        ]);
        return [...new Set([...administered, ...assigned])];
    }
    if (role === 'AGENT') return getAgentAccessibleQueueIds(userId);
    return [];
}

export async function canAdministerQueue(userId: string, role: Role, queueId: string): Promise<boolean> {
    if (role === 'SUPER_ADMIN') return true;
    if (role !== 'ADMIN') return false;
    const queueIds = await getAdministeredQueueIds(userId);
    return queueIds.includes(queueId);
}
export async function canAccessQueue(userId: string, role: Role, queueId: string): Promise<boolean> {
    if (role === 'SUPER_ADMIN') return true;
    if (role === 'ADMIN') {
        const queueIds = await getQueueInboxQueueIds(userId, role);
        return Boolean(queueIds?.includes(queueId));
    }
    if (role !== 'AGENT') return false;

    const queueIds = await getAgentAccessibleQueueIds(userId);
    return queueIds.includes(queueId);
}

/**
 * Departments where a requester may open tickets: every active public department, plus active private
 * ones they were given access to directly or through a group. A requester membership grants nothing
 * else: it never shows other people's tickets and never counts as working in the department.
 */
export function requestableQueueWhere(userId: string): Prisma.QueueWhereInput {
    return {
        isActive: true,
        OR: [
            { isPublic: true },
            { members: { some: { userId, role: 'requester' } } },
            { groups: { some: { role: 'requester', group: { members: { some: { userId } } } } } },
        ],
    };
}

/** Whether this person may open a ticket in the department, and so read its categories, form and suggestions. */
export async function canRequestInQueue(userId: string, role: Role, queueId: string): Promise<boolean> {
    if (role !== 'USER') return canAccessQueue(userId, role, queueId);
    return Boolean(await prisma.queue.findFirst({ where: { AND: [{ id: queueId }, requestableQueueWhere(userId)] }, select: { id: true } }));
}

export async function canAccessTicket(
    userId: string,
    role: Role,
    ticket: { requesterId: string; queueId: string }
): Promise<boolean> {
    if (role === 'SUPER_ADMIN') return true;
    if (role === 'ADMIN') return canAccessQueue(userId, role, ticket.queueId);
    if (role === 'USER') return ticket.requesterId === userId;
    if (role === 'AGENT') return canAccessQueue(userId, role, ticket.queueId);
    return false;
}
/**
 * Hard deletion is intentionally narrower than ticket access.
 * Super administrators can remove any ticket. Every other role may only
 * withdraw a ticket they requested while it is still unassigned.
 */
export function canDeleteTicket(
    userId: string,
    role: Role,
    ticket: { requesterId: string; assignmentCount: number }
): boolean {
    if (role === 'SUPER_ADMIN') return true;
    return ticket.requesterId === userId && ticket.assignmentCount === 0;
}
