import { Prisma, Role } from '@prisma/client';
import { visibleFieldsForRole } from '@/lib/people-privacy';
import type { PrivacyContext } from '@/lib/people-privacy-server';
import { ticketScopeWhere, type StaffScope } from '@/lib/permissions';

/** `team` holds the tickets colleagues share with a requester; see src/lib/teams.ts. */
export type TicketView = 'my' | 'queue' | 'all' | 'team';
export type TicketTagMode = 'any';

export function broadestTicketView(role: Role): TicketView {
    if (role === 'USER') return 'my';
    return 'all';
}

/** Workload reports must link to the same staff-only rows they counted. */
export function reportTicketView(role: Role): TicketView {
    return role === 'AGENT' || role === 'ADMIN' ? 'queue' : broadestTicketView(role);
}

export function normalizeTicketView(role: Role, requested: string | null, hasSearch: boolean): TicketView {
    const fallback = hasSearch ? broadestTicketView(role) : 'my';
    if (!requested) return fallback;
    if (role === 'USER') return requested === 'team' ? 'team' : 'my';
    if (requested === 'queue') return 'queue';
    return requested === 'my' ? 'my' : 'all';
}

export function ticketScopeLabel(role: Role, view: TicketView): string {
    if (view === 'team') return 'Tickets shared by your teams';
    if (view === 'my') return role === 'USER' ? 'My requested tickets' : 'My requested or assigned tickets';
    if (role === 'SUPER_ADMIN') return 'All tickets globally';
    if (view === 'queue') return 'All tickets in accessible departments';
    return 'My requests and tickets I can handle';
}

export function buildTicketVisibilityWhere(userId: string, role: Role, view: TicketView, scope: StaffScope): Prisma.TicketWhereInput {
    if (role === 'USER') return { requesterId: userId };
    const visible = ticketScopeWhere(scope);
    if (view === 'queue' || view !== 'my' && scope.global) return visible;
    // Ownership follows the requester. An assignment alone never restores a lost grant.
    const work = view === 'my' ? { AND: [visible, { assignments: { some: { userId } } }] } : visible;
    return { OR: [{ requesterId: userId }, work] };
}

/** Match fields using the same role as the projected row, before counting, sorting or paging. */
export function forTicketRole(role: Role, scope: StaffScope, match: (effective: Role) => Prisma.TicketWhereInput): Prisma.TicketWhereInput {
    if (role === 'USER' || scope.global) return match(role);
    const staff = ticketScopeWhere(scope);
    return { OR: [
        { AND: [staff, match(role)] },
        { AND: [{ NOT: staff }, match('USER')] },
    ] };
}

/** Gate searchable columns in PostgreSQL so matching/pagination/counts cannot reveal hidden values. */
export function ticketBuiltInVisibilityWhere(fieldKey: string, role: Role): Prisma.TicketWhereInput {
    const fieldContains = (field: Prisma.InputJsonValue): Prisma.TicketWhereInput => ({ formSchemaSnapshot: { path: ['fields'], array_contains: [field] } });
    const gate = (identity: Record<string, string>): Prisma.TicketWhereInput => ({ OR: [
        { formSchemaSnapshot: { equals: Prisma.DbNull } },
        { formSchemaSnapshot: { equals: Prisma.JsonNull } },
        { NOT: fieldContains(identity) },
        { AND: [fieldContains({ ...identity, visibleTo: [role] }), { NOT: fieldContains({ ...identity, isActive: false }) }] },
    ] });
    // Current schemas require canonical field keys; also cover older snapshots identified by builtIn.
    return { AND: [gate({ fieldKey }), gate({ builtIn: fieldKey.toUpperCase() })] };
}

/** Apply the same contact policy to matches, counts and sorted pages as to the returned people. */
function emailMatches(search: string, { viewer, policy }: PrivacyContext): Prisma.TicketWhereInput[] {
    const managed = [...viewer.administeredQueueIds];
    const matches = (requester: boolean, queues: string[]): Prisma.TicketWhereInput => {
        const roles = Object.values(Role).filter((role) =>
            visibleFieldsForRole(policy, viewer, role, queues, { subjectIsTicketRequester: requester }).email);
        const person: Prisma.UserWhereInput = {
            email: { contains: search, mode: 'insensitive' },
            OR: [{ id: viewer.id }, { role: { in: roles } }],
        };
        return {
            ...(queues.length ? { queueId: { in: queues } } : {}),
            ...(requester ? { requester: { is: person } } : { assignments: { some: { user: person } } }),
        };
    };
    // Department administrators have agent rights everywhere and additional rights only in managed queues.
    const conditions = [matches(true, []), matches(false, [])];
    if (managed.length) conditions.push(matches(true, managed), matches(false, managed));
    return conditions;
}

/** Team lists and callers without a privacy context never match email addresses. */
export function buildTicketTextSearch(search: string, role: Role = 'USER', privacy?: PrivacyContext): Prisma.TicketWhereInput {
    return {
        OR: [
            { id: search },
            { key: { contains: search, mode: 'insensitive' } },
            { AND: [ticketBuiltInVisibilityWhere('title', role), { title: { contains: search, mode: 'insensitive' } }] },
            { AND: [ticketBuiltInVisibilityWhere('description', role), { description: { contains: search, mode: 'insensitive' } }] },
            { requesterId: search },
            { requester: { is: { name: { contains: search, mode: 'insensitive' } } } },
            { assignments: { some: { userId: search } } },
            { assignments: { some: { user: { name: { contains: search, mode: 'insensitive' } } } } },
            ...(privacy ? emailMatches(search, privacy) : []),
            { AND: [ticketBuiltInVisibilityWhere('tags', role), { tags: { some: { tag: { name: { contains: search, mode: 'insensitive' } } } } }] },
            { category: { is: { name: { contains: search, mode: 'insensitive' } } } },
            { queue: { is: { name: { contains: search, mode: 'insensitive' } } } },
        ],
    };
}

export function buildTicketTagFilter(tagIds: string[], mode: TicketTagMode = 'any'): Prisma.TicketWhereInput {
    if (tagIds.length === 0) return {};
    if (mode === 'any') return { tags: { some: { tagId: { in: tagIds } } } };
    return {};
}
