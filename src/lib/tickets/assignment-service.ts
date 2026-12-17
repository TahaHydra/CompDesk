import { AssignmentSource, Prisma, Role, type TicketStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { auditLog } from '@/lib/audit';
import { enqueueTicketEmails } from '@/lib/email-queue';
import { fireWebhook } from '@/lib/webhooks';
import { canHandleTicketsAt, isAgentRole, type TicketLocation } from '@/lib/permissions';
import { ticketAccess, ticketRole } from '@/lib/teams';
import { holdAccounts } from '@/lib/tickets/current-access';
import { getStatusMode } from '@/lib/ticket-statuses-server';
import { ticketNotificationRecipients } from '@/lib/tickets/notification-recipients';

export interface AssignmentActor {
    id: string;
    role: Role;
}

export class AssignmentServiceError extends Error {
    constructor(message: string, public status: number, public currentVersion?: number) {
        super(message);
    }
}

const assignmentInclude = {
    user: { select: { id: true, name: true, email: true, image: true, role: true, isActive: true } },
    assignedBy: { select: { id: true, name: true } },
} satisfies Prisma.TicketAssigneeInclude;

async function accessibleTicket(actor: AssignmentActor, ticketId: string) {
    const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: { id: true, key: true, title: true, formSchemaSnapshot: true, queueId: true, categoryId: true, requesterId: true, firstAssignedAt: true, version: true, status: true },
    });
    if (!ticket) throw new AssignmentServiceError('Ticket not found', 404);
    const access = await ticketAccess(actor, ticket);
    if (access !== 'full' && access !== 'requester') throw new AssignmentServiceError('Forbidden', 403);
    return { ticket, role: ticketRole(actor.role, access) };
}

async function authorizedTicket(actor: AssignmentActor, ticketId: string) {
    if (!isAgentRole(actor.role)) throw new AssignmentServiceError('Users cannot manage ticket assignments', 403);
    const { ticket, role } = await accessibleTicket(actor, ticketId);
    if (role === 'USER') throw new AssignmentServiceError('Forbidden', 403);
    return ticket;
}

async function validateCandidate(userId: string, location: TicketLocation) {
    const candidate = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, image: true, role: true, isActive: true },
    });
    if (!candidate || !candidate.isActive || !isAgentRole(candidate.role)) {
        throw new AssignmentServiceError('The assignee must be an active agent or administrator', 400);
    }
    if (!(await canHandleTicketsAt(candidate.id, candidate.role, location))) {
        throw new AssignmentServiceError('The assignee does not have access to the ticket department or category', 400);
    }
    return candidate;
}

/** Both checks again, in the transaction that saves the assignment: nobody is given a ticket they just lost access to. */
export async function assertCanAssign(tx: Prisma.TransactionClient, actorId: string, addedUserIds: string[], location: TicketLocation) {
    const roles = await holdAccounts(tx, [...new Set([actorId, ...addedUserIds])]);
    const handles = async (id: string) => roles.has(id) && canHandleTicketsAt(id, roles.get(id)!, location, tx);
    if (!(await handles(actorId))) throw new AssignmentServiceError('Forbidden', 403);
    for (const id of addedUserIds) {
        if (!(await handles(id))) throw new AssignmentServiceError('The assignee does not have access to the ticket department or category', 400);
    }
}

async function assignmentIds(ticketId: string): Promise<string[]> {
    const rows = await prisma.ticketAssignee.findMany({ where: { ticketId }, select: { userId: true }, orderBy: { assignedAt: 'asc' } });
    return rows.map((row) => row.userId);
}

function requireCurrentVersion(actualVersion: number, expectedVersion: number) {
    if (actualVersion !== expectedVersion) {
        throw new AssignmentServiceError('Ticket changed since it was loaded. Refresh before changing assignments.', 409, actualVersion);
    }
}

async function claimMutationVersion(
    tx: Prisma.TransactionClient,
    ticketId: string,
    expectedVersion: number,
    firstAssignedAt?: Date,
    starts = false
) {
    const changed = await tx.ticket.updateMany({
        where: { id: ticketId, version: expectedVersion },
        data: {
            version: { increment: 1 },
            ...(firstAssignedAt ? { firstAssignedAt } : {}),
            ...(starts ? { status: 'OPEN' as const } : {}),
        },
    });
    if (changed.count !== 1) throw new AssignmentServiceError('Ticket changed since it was loaded. Refresh before changing assignments.', 409);
}

/** With the standard statuses, a new ticket is in progress as soon as someone has it. */
async function startsWork(ticket: { status: TicketStatus }, addedUserIds: string[]): Promise<boolean> {
    return ticket.status === 'NEW' && addedUserIds.length > 0 && await getStatusMode() === 'standard';
}

/** The same history entry and emails as a status changed by hand. New assignees already get their own email. */
async function recordStart(tx: Prisma.TransactionClient, ticketId: string, actorId: string, addedUserIds: string[]) {
    const event = await tx.timelineEvent.create({
        data: { ticketId, userId: actorId, type: 'STATUS_CHANGE', content: 'Status changed from NEW to OPEN', metadata: { from: 'NEW', to: 'OPEN', reason: 'assigned' } },
        select: { id: true },
    });
    const recipientIds = (await ticketNotificationRecipients(ticketId, actorId, tx)).filter((id) => !addedUserIds.includes(id));
    await enqueueTicketEmails(tx, ticketId, { event: 'TICKET_UPDATED', recipientIds, timelineIds: [event.id] });
}

async function recordAudit(actorId: string, ticketId: string, action: string, metadata: Record<string, unknown>) {
    await auditLog({ userId: actorId, action, entity: 'ticket_assignment', entityId: ticketId, metadata });
}

export async function listAssignments(actor: AssignmentActor, ticketId: string) {
    const { role } = await accessibleTicket(actor, ticketId);
    const assignments = await prisma.ticketAssignee.findMany({ where: { ticketId }, include: assignmentInclude, orderBy: { assignedAt: 'asc' } });
    if (role !== 'USER') return assignments;
    return assignments.map((assignment) => ({
        id: assignment.id,
        ticketId: assignment.ticketId,
        userId: assignment.userId,
        assignedAt: assignment.assignedAt,
        source: assignment.source,
        user: { id: assignment.user.id, name: assignment.user.name, image: assignment.user.image },
    }));
}

export async function addAssignee(
    actor: AssignmentActor,
    ticketId: string,
    userId: string,
    expectedVersion: number,
    source: AssignmentSource = AssignmentSource.MANUAL
) {
    const ticket = await authorizedTicket(actor, ticketId);
    requireCurrentVersion(ticket.version, expectedVersion);
    if (source === AssignmentSource.CLAIM && userId !== actor.id) throw new AssignmentServiceError('A claim can only assign the current user', 403);
    const candidate = await validateCandidate(userId, ticket);
    const previousAssignmentIds = await assignmentIds(ticketId);
    if (previousAssignmentIds.includes(userId)) {
        const assignment = await prisma.ticketAssignee.findUnique({ where: { ticketId_userId: { ticketId, userId } }, include: assignmentInclude });
        return { assignment, alreadyAssigned: true, previousAssignmentIds, resultingAssignmentIds: previousAssignmentIds, version: ticket.version };
    }

    const assignedAt = new Date();
    const starts = await startsWork(ticket, [userId]);
    const assignment = await prisma.$transaction(async (tx) => {
        await assertCanAssign(tx, actor.id, [userId], ticket);
        await claimMutationVersion(tx, ticketId, expectedVersion, ticket.firstAssignedAt ? undefined : assignedAt, starts);
        const created = await tx.ticketAssignee.create({ data: { ticketId, userId, assignedById: actor.id, source }, include: assignmentInclude });
        const resultingAssignmentIds = [...previousAssignmentIds, userId];
        await tx.timelineEvent.create({
            data: {
                ticketId,
                userId: actor.id,
                type: 'ASSIGNMENT_CHANGE',
                content: `${candidate.name} added as an assignee`,
                metadata: { action: 'added', addedUserId: userId, source, previousAssignmentIds, resultingAssignmentIds },
            },
        });
        if (starts) await recordStart(tx, ticketId, actor.id, [userId]);
        await enqueueTicketEmails(tx, ticketId, { event: 'TICKET_ASSIGNED', recipientIds: [userId] });
        return created;
    });
    const resultingAssignmentIds = [...previousAssignmentIds, userId];
    await recordAudit(actor.id, ticketId, 'ticket.assignment_added', { addedUserId: userId, source, previousAssignmentIds, resultingAssignmentIds, expectedVersion, resultingVersion: expectedVersion + 1 });
    fireWebhook('ticket.assignment_added', { ticketId, key: ticket.key, addedUserId: userId, source, assigneeIds: resultingAssignmentIds });
    return { assignment, alreadyAssigned: false, previousAssignmentIds, resultingAssignmentIds, version: expectedVersion + 1 };
}

export async function claimTicket(actor: AssignmentActor, ticketId: string, expectedVersion: number) {
    return addAssignee(actor, ticketId, actor.id, expectedVersion, AssignmentSource.CLAIM);
}

export async function removeAssignee(
    actor: AssignmentActor,
    ticketId: string,
    userId: string,
    expectedVersion: number,
    source: AssignmentSource = AssignmentSource.MANUAL
) {
    const ticket = await authorizedTicket(actor, ticketId);
    requireCurrentVersion(ticket.version, expectedVersion);
    const previousAssignmentIds = await assignmentIds(ticketId);
    if (!previousAssignmentIds.includes(userId)) return { removed: false, previousAssignmentIds, resultingAssignmentIds: previousAssignmentIds, version: ticket.version };
    const removedUser = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const resultingAssignmentIds = previousAssignmentIds.filter((id) => id !== userId);
    await prisma.$transaction(async (tx) => {
        await claimMutationVersion(tx, ticketId, expectedVersion);
        const result = await tx.ticketAssignee.deleteMany({ where: { ticketId, userId } });
        if (result.count !== 1) throw new AssignmentServiceError('Assignment changed concurrently. Refresh and try again.', 409);
        await tx.timelineEvent.create({
            data: {
                ticketId,
                userId: actor.id,
                type: 'ASSIGNMENT_CHANGE',
                content: `${removedUser?.name ?? 'Assignee'} removed from the ticket`,
                metadata: { action: 'removed', removedUserId: userId, source, previousAssignmentIds, resultingAssignmentIds },
            },
        });
    });
    await recordAudit(actor.id, ticketId, 'ticket.assignment_removed', { removedUserId: userId, source, previousAssignmentIds, resultingAssignmentIds, expectedVersion, resultingVersion: expectedVersion + 1 });
    fireWebhook('ticket.assignment_removed', { ticketId, key: ticket.key, removedUserId: userId, source, assigneeIds: resultingAssignmentIds });
    return { removed: true, previousAssignmentIds, resultingAssignmentIds, version: expectedVersion + 1 };
}

export async function unclaimSelf(actor: AssignmentActor, ticketId: string, expectedVersion: number) {
    return removeAssignee(actor, ticketId, actor.id, expectedVersion, AssignmentSource.CLAIM);
}

export async function replaceAssignmentSet(
    actor: AssignmentActor,
    ticketId: string,
    requestedUserIds: string[],
    expectedVersion: number,
    source: AssignmentSource = AssignmentSource.MANUAL
) {
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new AssignmentServiceError('Only administrators can replace the full assignment set', 403);
    const ticket = await authorizedTicket(actor, ticketId);
    requireCurrentVersion(ticket.version, expectedVersion);
    const nextIds = [...new Set(requestedUserIds)];
    const candidates = await Promise.all(nextIds.map((userId) => validateCandidate(userId, ticket)));
    const candidateById = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    const previousAssignmentIds = await assignmentIds(ticketId);
    const requestedAddedIds = nextIds.filter((id) => !previousAssignmentIds.includes(id));
    const removedIds = previousAssignmentIds.filter((id) => !nextIds.includes(id));
    if (requestedAddedIds.length === 0 && removedIds.length === 0) {
        return { previousAssignmentIds, resultingAssignmentIds: previousAssignmentIds, addedIds: [], removedIds: [], version: ticket.version };
    }

    const starts = await startsWork(ticket, requestedAddedIds);
    const changed = await prisma.$transaction(async (tx) => {
        await assertCanAssign(tx, actor.id, requestedAddedIds, ticket);
        await claimMutationVersion(tx, ticketId, expectedVersion, requestedAddedIds.length > 0 && !ticket.firstAssignedAt ? new Date() : undefined, starts);
        if (removedIds.length > 0) await tx.ticketAssignee.deleteMany({ where: { ticketId, userId: { in: removedIds } } });
        const created = requestedAddedIds.length > 0
            ? await tx.ticketAssignee.createManyAndReturn({ data: requestedAddedIds.map((userId) => ({ ticketId, userId, assignedById: actor.id, source })), skipDuplicates: true, select: { userId: true } })
            : [];
        const createdIds = created.map((assignment) => assignment.userId);
        const resulting = await tx.ticketAssignee.findMany({ where: { ticketId }, select: { userId: true }, orderBy: { assignedAt: 'asc' } });
        const resultingAssignmentIds = resulting.map((assignment) => assignment.userId);
        const timeline = [
            ...removedIds.map((userId) => ({ ticketId, userId: actor.id, type: 'ASSIGNMENT_CHANGE' as const, content: 'Assignee removed by administrative replacement', metadata: { action: 'removed', removedUserId: userId, source, previousAssignmentIds, resultingAssignmentIds } })),
            ...createdIds.map((userId) => ({ ticketId, userId: actor.id, type: 'ASSIGNMENT_CHANGE' as const, content: `${candidateById.get(userId)?.name ?? 'User'} added by administrative replacement`, metadata: { action: 'added', addedUserId: userId, source, previousAssignmentIds, resultingAssignmentIds } })),
        ];
        if (timeline.length > 0) await tx.timelineEvent.createMany({ data: timeline });
        if (starts) await recordStart(tx, ticketId, actor.id, createdIds);
        await enqueueTicketEmails(tx, ticketId, { event: 'TICKET_ASSIGNED', recipientIds: createdIds });
        return { createdIds, resultingAssignmentIds };
    });
    await recordAudit(actor.id, ticketId, 'ticket.assignments_replaced', { source, previousAssignmentIds, resultingAssignmentIds: changed.resultingAssignmentIds, addedUserIds: changed.createdIds, removedUserIds: removedIds, expectedVersion, resultingVersion: expectedVersion + 1 });
    fireWebhook('ticket.assignments_replaced', { ticketId, key: ticket.key, source, assigneeIds: changed.resultingAssignmentIds });
    return { previousAssignmentIds, resultingAssignmentIds: changed.resultingAssignmentIds, addedIds: changed.createdIds, removedIds, version: expectedVersion + 1 };
}
