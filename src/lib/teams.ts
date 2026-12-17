import type { Prisma, Role, TeamSharing } from '@prisma/client';
import { getFeatureFlag } from '@/lib/feature-flags';
import { canAccessTicket, canHandleTicketsAt, type TicketLocation } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

/**
 * Teams let requesters see, and answer, tickets their colleagues share. They are separate from staff
 * access: `canAccessTicket` knows nothing about them, so everything that changes a ticket keeps
 * refusing team members. Only reading, replying, files and following ask `ticketAccess` instead.
 *
 * A colleague's ticket is visible only while all of this is true, checked on every request:
 * the feature is on; the viewer is a requester whose membership allows it; the ticket's requester is in
 * the same team; the team covers the ticket's department; and the ticket is shared with that team.
 */

type Db = Prisma.TransactionClient;
type SharedTicket = { id: string; requesterId: string } & TicketLocation;

const READERS: Prisma.TeamMemberWhereInput = { access: { in: ['READ', 'REPLY'] } };
const enabled = (db: Db) => getFeatureFlag('feature_teams_enabled', db);

/** Teams that this ticket is shared with, and that its requester and department still belong to. */
const sharedWith = (ticket: SharedTicket): Prisma.TeamWhereInput => ({
    shares: { some: { ticketId: ticket.id, shared: true } },
    departments: { some: { queueId: ticket.queueId, use: 'SHARED_TICKETS' } },
    members: { some: { userId: ticket.requesterId, user: { role: 'USER' } } },
});

/** Full account role, personal requester rights outside staff scope, or shared team rights. */
export type TicketAccess = 'full' | 'requester' | 'reply' | 'read';

/** Call only after checking access. Personal and shared access never confer staff capabilities. */
export const ticketRole = (role: Role, access: TicketAccess | null): Role => access === 'full' ? role : 'USER';

/** A staff member can open their own request even after the last handling grant is removed. */
export async function ticketAccess(user: { id: string; role: Role }, ticket: SharedTicket, db: Db = prisma): Promise<TicketAccess | null> {
    if (await canAccessTicket(user.id, user.role, ticket, db)) {
        if (user.role !== 'USER' && ticket.requesterId === user.id && !await canHandleTicketsAt(user.id, user.role, ticket, db)) return 'requester';
        return 'full';
    }
    if (user.role !== 'USER' || ticket.requesterId === user.id || !await enabled(db)) return null;
    const memberships = await db.teamMember.findMany({ where: { ...READERS, userId: user.id, team: sharedWith(ticket) }, select: { access: true } });
    if (!memberships.length) return null;
    return memberships.some(({ access }) => access === 'REPLY') ? 'reply' : 'read';
}

export const canReply = (access: TicketAccess | null) => access === 'full' || access === 'requester' || access === 'reply';

/** {@link ticketAccess} for a list: the tickets this requester sees through a team, without their own. Null when there can be none. */
export async function teamTicketsWhere(user: { id: string; role: Role }, db: Db = prisma): Promise<Prisma.TicketWhereInput | null> {
    if (user.role !== 'USER' || !await enabled(db)) return null;
    const teams = await db.team.findMany({
        where: { members: { some: { ...READERS, userId: user.id } } },
        select: { id: true, departments: { where: { use: 'SHARED_TICKETS' }, select: { queueId: true } } },
    });
    if (!teams.length) return null;
    return { AND: [{ requesterId: { not: user.id } }, { OR: teams.map((team) => ({
        queueId: { in: team.departments.map(({ queueId }) => queueId) },
        teamShares: { some: { teamId: team.id, shared: true } },
        requester: { role: 'USER' as const, teamMemberships: { some: { teamId: team.id } } },
    })) }] };
}

/** {@link ticketAccess} from the other side: the requesters who see this ticket through a team, or null while teams are off. */
export async function teamReadersWhere(ticket: SharedTicket, db: Db = prisma): Promise<Prisma.UserWhereInput | null> {
    if (!await enabled(db)) return null;
    return { isActive: true, role: 'USER', id: { not: ticket.requesterId }, teamMemberships: { some: { ...READERS, team: sharedWith(ticket) } } };
}

/** The teams a requester can share a ticket of this department with, and who would see it. */
export async function sharingTeams(requesterId: string, queueId: string, db: Db = prisma) {
    if (!await enabled(db)) return [];
    const teams = await db.team.findMany({
        where: { members: { some: { userId: requesterId, user: { role: 'USER' } } }, departments: { some: { queueId, use: 'SHARED_TICKETS' } } },
        select: {
            id: true, name: true, sharing: true,
            members: { where: { ...READERS, userId: { not: requesterId }, user: { role: 'USER', isActive: true } }, select: { user: { select: { name: true } } }, orderBy: { user: { name: 'asc' } } },
        },
        orderBy: { name: 'asc' },
    });
    return teams.map(({ members, ...team }) => ({ ...team, readers: members.map(({ user }) => user.name) }));
}

/** Whether a new ticket is shared with a team. `chosen` is what the requester ticked; older clients do not send it. */
export const sharesNewTicket = (team: { id: string; sharing: TeamSharing }, chosen?: readonly string[]) =>
    team.sharing === 'ALWAYS' || (chosen ? chosen.includes(team.id) : team.sharing === 'DEFAULT_ON');

/**
 * Records the choice for every team that could see the new ticket. A refusal is stored too, so that
 * sharing earlier tickets later on never opens one that its requester kept private.
 */
export async function shareNewTicket(tx: Db, ticket: { id: string; requesterId: string; queueId: string }, chosen?: readonly string[]) {
    const teams = await sharingTeams(ticket.requesterId, ticket.queueId, tx);
    if (teams.length) await tx.ticketTeamShare.createMany({ data: teams.map((team) => ({ ticketId: ticket.id, teamId: team.id, shared: sharesNewTicket(team, chosen) })) });
}

/** What the ticket page says about teams: the requester's choices, the viewer's own teams, or for staff who else sees it. */
export async function describeTicketTeams(viewer: { id: string; role: Role }, ticket: SharedTicket) {
    if (viewer.id === ticket.requesterId) {
        const [teams, shares] = await Promise.all([
            sharingTeams(viewer.id, ticket.queueId),
            prisma.ticketTeamShare.findMany({ where: { ticketId: ticket.id, shared: true }, select: { teamId: true } }),
        ]);
        return teams.map(({ sharing, ...team }) => {
            const shared = shares.some(({ teamId }) => teamId === team.id);
            return { ...team, shared, canChange: !(shared && sharing === 'ALWAYS') };
        });
    }
    if (!await enabled(prisma)) return [];
    const teams = await prisma.team.findMany({
        where: { AND: [sharedWith(ticket), viewer.role === 'USER' ? { members: { some: { ...READERS, userId: viewer.id } } } : {}] },
        select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
    return teams.map((team) => ({ ...team, shared: true, canChange: false }));
}
