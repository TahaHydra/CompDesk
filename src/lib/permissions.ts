import { Prisma, type Role } from '@prisma/client';
import { getFeatureFlag } from '@/lib/feature-flags';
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

/** Where a ticket sits. Both parts are required: a lookup that forgets the category must not compile. */
export interface TicketLocation { queueId: string; categoryId: string | null }

/** Prisma client or an open transaction. */
type Db = Pick<Prisma.TransactionClient, 'queue' | 'category'>;

/**
 * What a staff member may handle. Grants add up, whether direct or through a group:
 * a department covers all of its categories, future ones included, and its uncategorized tickets;
 * a category covers only the tickets filed in it. `global` is set for Super Admins and nobody else.
 */
export interface StaffScope {
    global: boolean;
    departmentIds: string[];
    /** Individually granted categories, without those already covered by a department. */
    categories: Array<{ id: string; queueId: string }>;
    administeredDepartmentIds: string[];
}

const NO_ACCESS: StaffScope = { global: false, departmentIds: [], categories: [], administeredDepartmentIds: [] };
const viaGroup = (userId: string) => ({ members: { some: { userId } } });

function agentQueueWhere(userId: string): Prisma.QueueWhereInput {
    return { OR: [{ members: { some: { userId, role: 'agent' } } }, { groups: { some: { role: 'agent', group: viaGroup(userId) } } }] };
}

/** Departments administered directly, through a group, or through their organization. */
function administeredQueueWhere(userId: string): Prisma.QueueWhereInput {
    return { OR: [
        { members: { some: { userId, role: 'admin' } } },
        { groups: { some: { role: 'admin', group: viaGroup(userId) } } },
        { organization: { is: { OR: [
            { members: { some: { userId, role: 'admin' } } },
            { groups: { some: { role: 'admin', group: viaGroup(userId) } } },
        ] } } },
    ] };
}

async function queueIds(where: Prisma.QueueWhereInput, db: Db): Promise<string[]> {
    return (await db.queue.findMany({ where, select: { id: true } })).map((queue) => queue.id);
}

/**
 * Loads the current grants. Nothing is cached, so a revoked grant stops working with the next request
 * or background job. Administrator grants only count for accounts that have the ADMIN role.
 */
export async function loadStaffScope(userId: string, role: Role, db: Db = prisma): Promise<StaffScope> {
    if (role === 'SUPER_ADMIN') return { ...NO_ACCESS, global: true };
    if (role !== 'ADMIN' && role !== 'AGENT') return NO_ACCESS;
    const [agentOf, administered, granted] = await Promise.all([
        queueIds(agentQueueWhere(userId), db),
        role === 'ADMIN' ? queueIds(administeredQueueWhere(userId), db) : Promise.resolve([]),
        db.category.findMany({
            where: { OR: [{ members: { some: { userId, role: 'agent' } } }, { groups: { some: { role: 'agent', group: viaGroup(userId) } } }] },
            select: { id: true, queueId: true },
        }),
    ]);
    const departmentIds = [...new Set([...administered, ...agentOf])];
    return {
        global: false,
        departmentIds,
        categories: granted.filter((category) => !departmentIds.includes(category.queueId)).map(({ id, queueId }) => ({ id, queueId })),
        administeredDepartmentIds: administered,
    };
}

/** The same scope limited to one department, for a filter chosen by the user. */
export function scopeWithin(scope: StaffScope, queueId: string): StaffScope {
    return {
        global: false,
        departmentIds: scope.global || scope.departmentIds.includes(queueId) ? [queueId] : [],
        categories: scope.categories.filter((category) => category.queueId === queueId),
        administeredDepartmentIds: scope.administeredDepartmentIds.filter((id) => id === queueId),
    };
}

/** Whether tickets filed at this location are in scope. */
export function scopeCovers(scope: StaffScope, { queueId, categoryId }: TicketLocation): boolean {
    return scope.global || scope.departmentIds.includes(queueId)
        || Boolean(categoryId && scope.categories.some((category) => category.id === categoryId && category.queueId === queueId));
}

export function isEmptyScope(scope: StaffScope): boolean {
    return !scope.global && scope.departmentIds.length === 0 && scope.categories.length === 0;
}

const unique = (ids: string[]) => [...new Set(ids)];

/** {@link scopeCovers} for Prisma ticket queries. Combine it with user filters through AND. */
export function ticketScopeWhere(scope: StaffScope): Prisma.TicketWhereInput {
    if (scope.global) return {};
    const departments = { queueId: { in: scope.departmentIds } };
    if (!scope.categories.length) return departments;
    return { OR: [
        departments,
        ...[...categoriesByDepartment(scope)].map(([queueId, categoryIds]) => ({ queueId, categoryId: { in: categoryIds } })),
    ] };
}

/**
 * Granted categories per department. A category only matches tickets filed in its own department,
 * so a ticket whose category and department disagree is never opened through the category.
 */
function categoriesByDepartment(scope: StaffScope): Map<string, string[]> {
    const byDepartment = new Map<string, string[]>();
    for (const { id, queueId } of scope.categories) byDepartment.set(queueId, [...(byDepartment.get(queueId) ?? []), id]);
    return byDepartment;
}

/** {@link scopeCovers} for raw PostgreSQL, where `t` is the tickets table. */
export function ticketScopeSql(scope: StaffScope): Prisma.Sql {
    if (scope.global) return Prisma.sql`TRUE`;
    const conditions = [
        ...(scope.departmentIds.length ? [Prisma.sql`t.queue_id IN (${Prisma.join(scope.departmentIds)})`] : []),
        ...[...categoriesByDepartment(scope)].map(([queueId, categoryIds]) =>
            Prisma.sql`(t.queue_id = ${queueId} AND t.category_id IN (${Prisma.join(categoryIds)}))`),
    ];
    return conditions.length ? Prisma.sql`(${Prisma.join(conditions, ' OR ')})` : Prisma.sql`FALSE`;
}

/**
 * Departments to offer in filters and routing: those fully in scope and the parents of granted
 * categories. This is for navigation only; being listed here never opens a ticket.
 */
export function navigableQueueWhere(scope: StaffScope): Prisma.QueueWhereInput {
    return scope.global ? {} : { id: { in: navigableQueueIds(scope) } };
}

/** Ids behind {@link navigableQueueWhere}; empty for a Super Admin, who needs no list. */
export function navigableQueueIds(scope: StaffScope): string[] {
    return unique([...scope.departmentIds, ...scope.categories.map(({ queueId }) => queueId)]);
}

/** Whether a department may be chosen in a filter. See {@link navigableQueueWhere}. */
export function canNavigateQueue(scope: StaffScope, queueId: string): boolean {
    return scope.global || navigableQueueIds(scope).includes(queueId);
}

/** Categories of one department that staff may choose for filters and routing. */
export function navigableCategoryWhere(scope: StaffScope, queueId: string): Prisma.CategoryWhereInput {
    if (scope.global || scope.departmentIds.includes(queueId)) return { queueId };
    return { queueId, id: { in: scope.categories.map(({ id }) => id) } };
}

export async function getAdministeredQueueIds(userId: string, db: Db = prisma): Promise<string[]> {
    return queueIds(administeredQueueWhere(userId), db);
}

export async function canAdministerQueue(userId: string, role: Role, queueId: string): Promise<boolean> {
    if (role === 'SUPER_ADMIN') return true;
    if (role !== 'ADMIN') return false;
    return Boolean(await prisma.queue.findFirst({ where: { AND: [{ id: queueId }, administeredQueueWhere(userId)] }, select: { id: true } }));
}

/** Whether a staff account may handle tickets at this location: as an assignee, a note author or when moving a ticket there. */
export async function canHandleTicketsAt(userId: string, role: Role, location: TicketLocation, db?: Db): Promise<boolean> {
    return scopeCovers(await loadStaffScope(userId, role, db), location);
}

/**
 * Departments where a requester may open tickets: every active public department, plus active private
 * ones they were given access to directly, through a group or through a team. This grants nothing
 * else: it never shows other people's tickets and never counts as working in the department.
 */
export async function requestableQueueWhere(userId: string, db: Pick<Prisma.TransactionClient, 'appSetting'> = prisma): Promise<Prisma.QueueWhereInput> {
    const teams = await getFeatureFlag('feature_teams_enabled', db);
    return {
        isActive: true,
        OR: [
            { isPublic: true },
            { members: { some: { userId, role: 'requester' } } },
            { groups: { some: { role: 'requester', group: viaGroup(userId) } } },
            ...(teams ? [{ teams: { some: { use: 'OPEN_TICKETS' as const, team: { members: { some: { userId } } } } } }] : []),
        ],
    };
}

/**
 * The role used for both form resolution and submission. A staff grant takes precedence,
 * otherwise the same public and private request grants apply to everyone.
 */
export async function requestRoleAt(userId: string, role: Role, location: TicketLocation, db: Db & Pick<Prisma.TransactionClient, 'appSetting'> = prisma): Promise<Role | null> {
    if (role !== 'USER' && await canHandleTicketsAt(userId, role, location, db)) return role;
    const department = await db.queue.findFirst({ where: { AND: [{ id: location.queueId }, await requestableQueueWhere(userId, db)] }, select: { id: true } });
    return department ? 'USER' : null;
}

export async function canRequestAt(userId: string, role: Role, location: TicketLocation, db: Db & Pick<Prisma.TransactionClient, 'appSetting'> = prisma): Promise<boolean> {
    return (await requestRoleAt(userId, role, location, db)) !== null;
}

/** For request pickers only. Never pass these extra departments into a handling or routing check. */
export async function requestDepartments(userId: string, scope: StaffScope) {
    const personal = new Set(scope.global ? [] : await queueIds(await requestableQueueWhere(userId), prisma));
    const where: Prisma.QueueWhereInput = scope.global ? { isActive: true } : {
        isActive: true, id: { in: unique([...personal, ...navigableQueueIds(scope)]) },
    };
    return { where, covers: (location: TicketLocation) => personal.has(location.queueId) || scopeCovers(scope, location) };
}

/** Own requests or work in scope. Use canHandleTicketsAt for staff actions and ticketAccess for the viewer's role. */
export async function canAccessTicket(
    userId: string,
    role: Role,
    ticket: { requesterId: string } & TicketLocation,
    db?: Db
): Promise<boolean> {
    if (ticket.requesterId === userId) return true;
    if (role === 'USER') return false;
    return canHandleTicketsAt(userId, role, ticket, db);
}

const STAFF_ROLES: Role[] = ['AGENT', 'ADMIN', 'SUPER_ADMIN'];

function agentGrants(queue: Prisma.QueueWhereInput, category: Prisma.CategoryWhereInput): Prisma.UserWhereInput[] {
    return [
        { queueMemberships: { some: { role: 'agent', queue } } },
        { categoryMemberships: { some: { role: 'agent', category } } },
        { groupMemberships: { some: { group: { OR: [
            { queueAssignments: { some: { role: 'agent', queue } } },
            { categoryAssignments: { some: { role: 'agent', category } } },
        ] } } } },
    ];
}

/** ADMIN accounts administering a matching department, directly, through a group or through its organization. */
function adminGrants(queue: Prisma.QueueWhereInput): Prisma.UserWhereInput {
    const organization: Prisma.OrganizationWhereInput = { departments: { some: queue } };
    return { role: 'ADMIN', OR: [
        { queueMemberships: { some: { role: 'admin', queue } } },
        { organizationMemberships: { some: { role: 'admin', organization } } },
        { groupMemberships: { some: { group: { OR: [
            { queueAssignments: { some: { role: 'admin', queue } } },
            { organizationAssignments: { some: { role: 'admin', organization } } },
        ] } } } },
    ] };
}

function staffGrants(queue: Prisma.QueueWhereInput, category: Prisma.CategoryWhereInput): Prisma.UserWhereInput {
    return { OR: [
        { role: 'SUPER_ADMIN' },
        { role: { in: ['AGENT', 'ADMIN'] }, OR: agentGrants(queue, category) },
        adminGrants(queue),
    ] };
}

/** Active ADMIN accounts that administer this department: {@link canAdministerQueue} from the other side. */
export function departmentAdministratorsWhere(queueId: string): Prisma.UserWhereInput {
    return { isActive: true, ...adminGrants({ id: queueId }) };
}

/** An id that matches nothing, for a ticket without a category. */
const at = ({ queueId, categoryId }: TicketLocation): [Prisma.QueueWhereInput, Prisma.CategoryWhereInput] =>
    [{ id: queueId }, { queueId, id: { in: categoryId ? [categoryId] : [] } }];

/** {@link canHandleTicketsAt} from the other side: every active account that may handle tickets at this location. */
export function staffAtWhere(location: TicketLocation): Prisma.UserWhereInput {
    return { isActive: true, ...staffGrants(...at(location)) };
}

/** Staff who can handle at least some of the tickets in this scope. Two agents of different categories do not match. */
export function colleaguesWhere(scope: StaffScope): Prisma.UserWhereInput {
    if (scope.global) return { role: { in: STAFF_ROLES } };
    return staffGrants(
        { id: { in: navigableQueueIds(scope) } },
        { OR: [{ queueId: { in: scope.departmentIds } }, { id: { in: scope.categories.map(({ id }) => id) } }] },
    );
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
