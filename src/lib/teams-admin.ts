import { Prisma, TeamAccess, TeamSharing } from '@prisma/client';
import { z } from 'zod';
import { getFeatureFlag } from '@/lib/feature-flags';
import { prisma } from '@/lib/prisma';
import { holdAccounts } from '@/lib/tickets/current-access';

export class TeamError extends Error {
    constructor(message: string, public status = 400) { super(message); }
}

const ids = z.array(z.guid()).max(500).transform((values) => [...new Set(values)]);
const teamFields = {
    name: z.string().trim().min(1).max(100),
    sharing: z.nativeEnum(TeamSharing),
    members: z.array(z.object({ userId: z.guid(), access: z.nativeEnum(TeamAccess) }).strict()).max(500)
        .refine((members) => new Set(members.map(({ userId }) => userId)).size === members.length, 'Each entry may appear once'),
    /** Departments whose shared tickets the team sees. */
    sharedDepartmentIds: ids,
    /** Private departments where every member may open tickets. */
    openDepartmentIds: ids,
    /** Shares the members' earlier tickets once, except those their requester kept private. */
    shareExisting: z.boolean().default(false),
};
export const createTeamSchema = z.object(teamFields).strict();
/** The whole team is replaced. `version` is the one the editor opened. */
export const updateTeamSchema = z.object({ id: z.guid(), version: z.number().int().positive(), ...teamFields }).strict();

export const teamSelect = {
    id: true, name: true, sharing: true, version: true,
    members: { select: { access: true, user: { select: { id: true, name: true, email: true, isActive: true } } }, orderBy: { user: { name: 'asc' } } },
    departments: { select: { use: true, queue: { select: { id: true, name: true } } }, orderBy: { queue: { name: 'asc' } } },
} satisfies Prisma.TeamSelect;

type Team = z.infer<typeof createTeamSchema>;

/** Saves members and departments of a team whose row this transaction already holds. Returns what changed, for the audit log. */
async function replaceContents(tx: Prisma.TransactionClient, teamId: string, team: Team) {
    const [before, places] = [
        await tx.teamMember.findMany({ where: { teamId }, select: { userId: true, access: true } }),
        await tx.queue.count({ where: { id: { in: [...new Set([...team.sharedDepartmentIds, ...team.openDepartmentIds])] } } }),
    ];
    if (places !== new Set([...team.sharedDepartmentIds, ...team.openDepartmentIds]).size) throw new TeamError('One or more departments do not exist');
    const added = team.members.filter(({ userId }) => !before.some((member) => member.userId === userId));
    if (added.length) {
        // Staff open tickets through their own access, so a team only ever holds requesters. A disabled member may stay listed.
        const accounts = await holdAccounts(tx, added.map(({ userId }) => userId));
        if (added.some(({ userId }) => accounts.get(userId) !== 'USER')) throw new TeamError('Only active requesters can be added to a team');
    }
    const removed = before.filter(({ userId }) => !team.members.some((member) => member.userId === userId));
    const changed = team.members.filter(({ userId, access }) => before.some((member) => member.userId === userId && member.access !== access));
    await tx.teamMember.deleteMany({ where: { teamId, userId: { in: removed.map(({ userId }) => userId) } } });
    if (added.length) await tx.teamMember.createMany({ data: added.map((member) => ({ teamId, ...member })) });
    for (const { userId, access } of changed) await tx.teamMember.update({ where: { teamId_userId: { teamId, userId } }, data: { access } });
    await tx.teamDepartment.deleteMany({ where: { teamId } });
    await tx.teamDepartment.createMany({ data: [
        ...team.sharedDepartmentIds.map((queueId) => ({ teamId, queueId, use: 'SHARED_TICKETS' as const })),
        ...team.openDepartmentIds.map((queueId) => ({ teamId, queueId, use: 'OPEN_TICKETS' as const })),
    ] });
    // A choice already made for a ticket, in particular to keep it private, is never replaced.
    const sharedExisting = team.shareExisting ? await tx.$executeRaw`
        INSERT INTO ticket_team_shares (ticket_id, team_id, shared, updated_at)
        SELECT t.id, m.team_id, true, timezone('UTC', NOW())
        FROM tickets t
        JOIN team_members m ON m.user_id = t.requester_id AND m.team_id = ${teamId}
        JOIN team_departments d ON d.team_id = m.team_id AND d.queue_id = t.queue_id AND d.use = 'SHARED_TICKETS'
        WHERE t.status <> 'WITHDRAWN'
        ON CONFLICT DO NOTHING` : 0;
    return { added, removed: removed.map(({ userId }) => userId), changed, sharedExisting };
}

async function requireTeams(tx: Prisma.TransactionClient) {
    if (!await getFeatureFlag('feature_teams_enabled', tx)) throw new TeamError('Turn on Teams in Settings → Features first', 409);
}

export async function createTeam(team: Team) {
    return prisma.$transaction(async (tx) => {
        await requireTeams(tx);
        const { id } = await tx.team.create({ data: { name: team.name, sharing: team.sharing }, select: { id: true } });
        const changes = await replaceContents(tx, id, team);
        return { team: await tx.team.findUniqueOrThrow({ where: { id }, select: teamSelect }), changes };
    }, { timeout: 30_000 });
}

export async function updateTeam({ id, version, ...team }: z.infer<typeof updateTeamSchema>) {
    return prisma.$transaction(async (tx) => {
        await requireTeams(tx);
        const { count } = await tx.team.updateMany({ where: { id, version }, data: { name: team.name, sharing: team.sharing, version: { increment: 1 } } });
        if (count !== 1) {
            if (!await tx.team.count({ where: { id } })) throw new TeamError('Team not found', 404);
            throw new TeamError('Someone else changed this team. Review it again before saving.', 409);
        }
        const changes = await replaceContents(tx, id, team);
        return { team: await tx.team.findUniqueOrThrow({ where: { id }, select: teamSelect }), changes };
    }, { timeout: 30_000 });
}
