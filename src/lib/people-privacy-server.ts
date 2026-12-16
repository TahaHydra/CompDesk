import type { Prisma, Role } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getAdministeredQueueIds, scopeCovers, type StaffScope } from '@/lib/permissions';
import {
    PEOPLE_PRIVACY_SETTING_KEY,
    parsePeoplePrivacy,
    redactPerson,
    visibleFieldsFor,
    type PeoplePrivacyPolicy,
    type PrivacyViewer,
} from '@/lib/people-privacy';

export type PrivacyContext = { policy: PeoplePrivacyPolicy; viewer: PrivacyViewer };

export async function getPeoplePrivacyPolicy(): Promise<PeoplePrivacyPolicy> {
    const setting = await prisma.appSetting.findUnique({ where: { key: PEOPLE_PRIVACY_SETTING_KEY } });
    return parsePeoplePrivacy(setting?.value);
}

/** Loads the policy and the viewer's administered departments once per request. */
export async function loadPrivacyContext(user: { id: string; role: Role }): Promise<PrivacyContext> {
    const [policy, administered] = await Promise.all([
        getPeoplePrivacyPolicy(),
        user.role === 'ADMIN' ? getAdministeredQueueIds(user.id) : Promise.resolve([] as string[]),
    ]);
    return { policy, viewer: { id: user.id, role: user.role, administeredQueueIds: new Set(administered) } };
}

type Person = { id: string; email?: string | null; role?: Role | null };

type NamedId = { id: string; name: string };

/** A department where someone works as staff: all of it (`categories: null`), or only some categories. */
export type Department = NamedId & { categories: NamedId[] | null };

const DEPARTMENT = { select: { id: true, name: true } } satisfies Prisma.QueueDefaultArgs;
const QUEUE_GRANTS = { where: { role: { in: ['agent', 'admin'] } }, select: { role: true, queue: DEPARTMENT } } satisfies Prisma.User$queueMembershipsArgs & Prisma.Group$queueAssignmentsArgs;
const CATEGORY_GRANTS = { select: { category: { select: { id: true, name: true, queue: DEPARTMENT } } } } satisfies Prisma.User$categoryMembershipsArgs;
const ORGANIZATION_GRANTS = { select: { organization: { select: { departments: DEPARTMENT } } } } satisfies Prisma.User$organizationMembershipsArgs;

/** Departments where each user works as staff, through any grant that their role can use, sorted by name. */
export async function staffDepartmentsByUser(userIds: readonly string[]): Promise<Map<string, Department[]>> {
    if (userIds.length === 0) return new Map();
    const users = await prisma.user.findMany({
        where: { id: { in: [...userIds] }, role: { not: 'USER' } },
        select: {
            id: true, role: true,
            queueMemberships: QUEUE_GRANTS, categoryMemberships: CATEGORY_GRANTS, organizationMemberships: ORGANIZATION_GRANTS,
            groupMemberships: { select: { group: { select: {
                queueAssignments: QUEUE_GRANTS, categoryAssignments: CATEGORY_GRANTS, organizationAssignments: ORGANIZATION_GRANTS,
            } } } },
        },
    });
    const byName = (left: NamedId, right: NamedId) => left.name.localeCompare(right.name);
    return new Map(users.map((user) => {
        const groups = user.groupMemberships.map(({ group }) => group);
        const whole = new Map<string, NamedId>();
        for (const { role, queue } of [...user.queueMemberships, ...groups.flatMap((group) => group.queueAssignments)]) {
            if (role === 'agent' || user.role !== 'AGENT') whole.set(queue.id, queue);
        }
        if (user.role !== 'AGENT') {
            for (const { organization } of [...user.organizationMemberships, ...groups.flatMap((group) => group.organizationAssignments)]) {
                for (const queue of organization.departments) whole.set(queue.id, queue);
            }
        }
        const partial = new Map<string, NamedId & { categories: Map<string, NamedId> }>();
        for (const { category: { queue, ...category } } of [...user.categoryMemberships, ...groups.flatMap((group) => group.categoryAssignments)]) {
            if (whole.has(queue.id)) continue;
            if (!partial.has(queue.id)) partial.set(queue.id, { ...queue, categories: new Map() });
            partial.get(queue.id)!.categories.set(category.id, category);
        }
        return [user.id, [
            ...[...whole.values()].map((queue) => ({ ...queue, categories: null })),
            ...[...partial.values()].map((queue) => ({ ...queue, categories: [...queue.categories.values()].sort(byName) })),
        ].sort(byName)] as const;
    }));
}

/**
 * Departments where the viewer and this person can work on the same tickets. Two agents who hold
 * different categories of one department share nothing.
 */
export function sharedDepartments(scope: StaffScope, departments: readonly Department[]): Department[] {
    return departments.filter(({ id, categories }) => categories
        ? categories.some((category) => scopeCovers(scope, { queueId: id, categoryId: category.id }))
        : scopeCovers(scope, { queueId: id, categoryId: null }) || scope.categories.some(({ queueId }) => queueId === id));
}

const normalizedName = (name: string) => name.trim().toLocaleLowerCase();

/**
 * When different people in one view share a name, returns a short hint for each of them:
 * the part of their email before "@" when the viewer may see it, otherwise their department(s)
 * (only the departments in `contextQueueIds` for requesters). Unique names get no hint.
 */
export async function sameNameHints(
    people: ReadonlyArray<{ id: string; name: string }>,
    { policy, viewer }: PrivacyContext,
    contextQueueIds: readonly string[],
    ticketRequesterId?: string,
): Promise<Record<string, string>> {
    const byName = new Map<string, Set<string>>();
    for (const person of people) {
        if (!person?.id || !person.name) continue;
        const key = normalizedName(person.name);
        if (!byName.has(key)) byName.set(key, new Set());
        byName.get(key)!.add(person.id);
    }
    const duplicateIds = [...byName.values()].filter((ids) => ids.size > 1).flatMap((ids) => [...ids]);
    if (duplicateIds.length === 0) return {};
    const [users, departments] = await Promise.all([
        prisma.user.findMany({ where: { id: { in: duplicateIds } }, select: { id: true, email: true, role: true } }),
        staffDepartmentsByUser(duplicateIds),
    ]);
    const hints: Record<string, string> = {};
    for (const user of users) {
        const visible = visibleFieldsFor(policy, viewer, user, contextQueueIds, { subjectIsTicketRequester: user.id === ticketRequesterId });
        const userDepartments = (departments.get(user.id) ?? [])
            .filter((department) => viewer.role !== 'USER' || contextQueueIds.includes(department.id))
            .map((department) => department.name);
        const hint = visible.email ? user.email.split('@')[0] : userDepartments.join(', ');
        if (hint) hints[user.id] = hint;
    }
    return hints;
}

/**
 * Applies the policy to the people embedded in a ticket payload (requester, assignees,
 * escalation target), using the ticket's department as the relationship context.
 */
export function redactTicketPeople<T extends {
    queueId: string;
    requester?: Person | null;
    assignments?: Array<{ user: Person }>;
    assignees?: Person[];
    escalatedTo?: Person | null;
}>(ticket: T, { policy, viewer }: PrivacyContext): T {
    const context = [ticket.queueId];
    const redact = <P extends Person>(person: P) => redactPerson(person, policy, viewer, context);
    return {
        ...ticket,
        // Whoever can see this ticket is handling (or watching) the requester's request.
        ...(ticket.requester ? { requester: redactPerson(ticket.requester, policy, viewer, context, { subjectIsTicketRequester: true }) } : {}),
        ...(ticket.assignments ? { assignments: ticket.assignments.map((assignment) => ({ ...assignment, user: redact(assignment.user) })) } : {}),
        ...(ticket.assignees ? { assignees: ticket.assignees.map(redact) } : {}),
        ...(ticket.escalatedTo ? { escalatedTo: redact(ticket.escalatedTo) } : {}),
    };
}
