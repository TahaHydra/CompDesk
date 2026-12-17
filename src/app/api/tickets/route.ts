import { resolutionSlaBreached } from '@/lib/sla-deadline';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma, Priority, TicketStatus } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { assertApiResponseSafe, projectTicketFormForRole } from '@/lib/api-dto';
import { createTicketSchema } from '@/lib/validations';
import { checkRateLimit } from '@/lib/utils';
import { canNavigateQueue, loadStaffScope, scopeCovers, ticketScopeWhere } from '@/lib/permissions';
import {
    buildTicketTagFilter,
    buildTicketTextSearch,
    buildTicketVisibilityWhere,
    forTicketRole,
    normalizeTicketView,
    ticketScopeLabel,
    ticketBuiltInVisibilityWhere,
} from '@/lib/ticket-search';
import { createTicketFromResolvedTemplate } from '@/lib/tickets/create-ticket';
import { loadPrivacyContext, redactTicketPeople } from '@/lib/people-privacy-server';
import { TemplateResolutionError } from '@/lib/ticket-form/service';
import { TicketFormValidationError } from '@/lib/ticket-form/validation';
import logger from '@/lib/logger';
import { isTagAvailable } from '@/lib/tag-scope';
import { parseTicketFilters, type TicketOrder } from '@/lib/ticket-list';
import { databaseOrder, isTextOrder, pageInTextOrder } from '@/lib/ticket-order';
import { teamTicketsWhere } from '@/lib/teams';

const VALID_STATUSES = new Set(Object.values(TicketStatus));
const VALID_PRIORITIES = new Set(Object.values(Priority));
const DEFAULT_ORDER: TicketOrder = { column: 'createdAt', direction: 'desc' };

function parseStatuses(value: string | null): TicketStatus[] {
    if (!value) return [];
    if (value.toLowerCase() === 'pending') return [TicketStatus.PENDING_USER, TicketStatus.PENDING_AGENT];
    return [...new Set(value.split(',').filter((item): item is TicketStatus => VALID_STATUSES.has(item as TicketStatus)))];
}

/** An exact moment, undefined when absent, or null when it is not a date. */
function parseMoment(value: string | null): Date | undefined | null {
    if (!value) return undefined;
    const parsed = z.iso.datetime().safeParse(value);
    return parsed.success ? new Date(parsed.data) : null;
}

function parseIds(value: string | null, maximum: number): string[] {
    return [...new Set((value ?? '').split(',').map((item) => item.trim()).filter(Boolean))].slice(0, maximum);
}

export async function GET(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { searchParams } = new URL(req.url);
        const rawPage = Number.parseInt(searchParams.get('page') ?? '1', 10);
        const rawLimit = Number.parseInt(searchParams.get('limit') ?? '20', 10);
        const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 20;
        const search = searchParams.get('search')?.trim() ?? '';
        const role = session.user.role;
        const userId = session.user.id;
        const view = normalizeTicketView(role, searchParams.get('view'), Boolean(search));

        const scope = await loadStaffScope(userId, role);
        const fieldVisible = (key: string) => forTicketRole(role, scope, (effective) => ticketBuiltInVisibilityWhere(key, effective));
        const conditions: Prisma.TicketWhereInput[] = [view === 'team' ? await teamTicketsWhere(session.user) ?? { id: { in: [] } } : buildTicketVisibilityWhere(userId, role, view, scope)];

        const queueId = searchParams.get('queueId');
        if (queueId && queueId !== 'all') {
            if (role !== 'USER' && !canNavigateQueue(scope, queueId)
                && !await prisma.ticket.findFirst({ where: { queueId, requesterId: userId }, select: { id: true } })) {
                return NextResponse.json({ error: 'You cannot filter tickets from this department' }, { status: 403 });
            }
            conditions.push({ queueId });
        }

        const categoryId = searchParams.get('categoryId');
        if (categoryId && categoryId !== 'all') {
            const category = await prisma.category.findFirst({
                where: { id: categoryId, isActive: true, archivedAt: null },
                select: { queueId: true },
            });
            if (!category) return NextResponse.json({ error: 'Category not found or inactive' }, { status: 400 });
            if (queueId && queueId !== 'all' && category.queueId !== queueId) {
                return NextResponse.json({ error: 'The selected category does not belong to the selected department' }, { status: 400 });
            }
            if (role !== 'USER' && !scopeCovers(scope, { queueId: category.queueId, categoryId })
                && !await prisma.ticket.findFirst({ where: { queueId: category.queueId, categoryId, requesterId: userId }, select: { id: true } })) {
                return NextResponse.json({ error: 'You cannot filter tickets from this category' }, { status: 403 });
            }
            conditions.push({ categoryId });
        }

        const statuses = parseStatuses(searchParams.get('status'));
        if (statuses.length === 0) conditions.push({ status: { not: 'WITHDRAWN' } });
        if (statuses.length === 1) conditions.push({ status: statuses[0] });
        if (statuses.length > 1) conditions.push({ status: { in: statuses } });

        const priorities = parseIds(searchParams.get('priority'), VALID_PRIORITIES.size).filter((item): item is Priority => VALID_PRIORITIES.has(item as Priority));
        if (priorities.length) {
            conditions.push(fieldVisible('priority'));
            conditions.push({ priority: priorities.length === 1 ? priorities[0] : { in: priorities } });
        }

        const title = searchParams.get('title')?.trim().slice(0, 200);
        if (title) conditions.push(fieldVisible('title'), { title: { contains: title, mode: 'insensitive' } });

        const createdFrom = parseMoment(searchParams.get('createdFrom'));
        const createdBefore = parseMoment(searchParams.get('createdBefore'));
        if (createdFrom === null || createdBefore === null) return NextResponse.json({ error: 'Invalid date filter' }, { status: 400 });
        if (createdFrom || createdBefore) conditions.push({ createdAt: { gte: createdFrom, lt: createdBefore } });

        const requesterId = searchParams.get('requesterId');
        if (requesterId && requesterId !== 'all') conditions.push({ requesterId });
        const assigneeId = searchParams.get('assigneeId');
        if (assigneeId && assigneeId !== 'all') {
            conditions.push(assigneeId === 'unassigned'
                ? { assignments: { none: {} } }
                : { assignments: { some: { userId: assigneeId } } });
        }

        const ticketId = searchParams.get('ticketId')?.trim();
        if (ticketId) conditions.push({ id: ticketId });
        const ticketKey = searchParams.get('ticketKey')?.trim();
        // Part of a reference finds it: "2524" finds GLPI-ACME-2524. Like every filter here, it only
        // narrows the tickets this person may already see.
        if (ticketKey) conditions.push({ key: { contains: ticketKey.slice(0, 100), mode: 'insensitive' } });

        const tagIds = parseIds(searchParams.get('tagIds'), 20);
        if (tagIds.length > 0) conditions.push(fieldVisible('tags'), buildTicketTagFilter(tagIds, 'any'));
        const privacy = await loadPrivacyContext(session.user);
        const privacyFor = (effective: typeof role) => effective === role ? privacy : {
            policy: privacy.policy, viewer: { id: userId, role: effective, administeredQueueIds: new Set<string>() },
        };
        if (search) conditions.push(forTicketRole(role, scope, (effective) =>
            buildTicketTextSearch(search, effective, view === 'team' ? undefined : privacyFor(effective))));

        const where: Prisma.TicketWhereInput = { AND: conditions };
        const order = parseTicketFilters(searchParams).order ?? DEFAULT_ORDER;
        const slice = { skip: (page - 1) * limit, take: limit };
        const pageIds = isTextOrder(order) ? await pageInTextOrder(where, order, role, slice, scope) : null;
        const [found, total] = await Promise.all([
            prisma.ticket.findMany({
                // The page was chosen from the same conditions; they stay so that a change in between cannot widen it.
                where: pageIds ? { AND: [where, { id: { in: pageIds } }] } : where,
                include: {
                    queue: { select: { id: true, name: true } },
                    category: { select: { id: true, name: true } },
                    requester: { select: { id: true, name: true, email: true, role: true } },
                    assignments: {
                        select: { user: { select: { id: true, name: true, email: true, role: true } } },
                        orderBy: { assignedAt: 'asc' },
                    },
                    tags: { include: { tag: { include: { scopes: { select: { queueId: true, categoryId: true } } } } } },
                    _count: { select: {
                        timeline: scope.global ? true : { where: { OR: [
                            { type: { not: 'INTERNAL_NOTE' } },
                            { ticket: ticketScopeWhere(scope) },
                        ] } },
                    } },
                },
                ...(pageIds ? {} : { orderBy: databaseOrder(order), ...slice }),
            }),
            prisma.ticket.count({ where }),
        ]);
        const tickets = pageIds ? pageIds.flatMap((id) => found.find((ticket) => ticket.id === id) ?? []) : found;

        const queueIds = [...new Set(tickets.map((ticket) => ticket.queueId))];
        const slaPolicies = queueIds.length > 0
            ? await prisma.slaPolicy.findMany({
                where: { queueId: { in: queueIds } },
                select: { queueId: true, priority: true, resolutionMinutes: true },
            })
            : [];
        const slaMap = new Map(slaPolicies.map((sla) => [`${sla.queueId}:${sla.priority}`, sla.resolutionMinutes] as const));
        const now = Date.now();
        const enrichedTickets = tickets.map((ticket) => {
            const slaBreached = resolutionSlaBreached(ticket, slaMap.get(`${ticket.queueId}:${ticket.priority}`), now);
            const effective = scopeCovers(scope, ticket) ? role : 'USER';
            const projected = projectTicketFormForRole(ticket, effective);
            // List chips need the tag and, for staff, whether it still fits the ticket's department and category.
            const tags = (projected.tags ?? []).map(({ tag }) => ({ id: tag.id, name: tag.name, color: tag.color, ...(effective === 'USER' ? {} : { available: isTagAvailable(tag, ticket.queueId, ticket.categoryId) }) }));
            // Contact details follow the people privacy policy, evaluated in this ticket's department.
            return redactTicketPeople({ ...projected, tags, assignees: ticket.assignments.map(({ user }) => user), assignments: undefined, slaBreached }, privacyFor(effective));
        });

        return NextResponse.json(assertApiResponseSafe({
            tickets: enrichedTickets,
            pagination: { page, limit, total, pages: Math.ceil(total / limit) },
            scope: { view, label: ticketScopeLabel(role, view) },
            tagMode: 'any',
        }));
    } catch (error) {
        logger.error('Failed to fetch tickets', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        if (!checkRateLimit(`ticket:create:${session.user.id}`, 10, 60000)) {
            return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
        }

        const parsed = createTicketSchema.safeParse(await req.json());
        if (!parsed.success) {
            return NextResponse.json({ error: 'Ticket validation failed', details: parsed.error.flatten() }, { status: 400 });
        }
        const result = await createTicketFromResolvedTemplate({
            source: 'web',
            actor: { id: session.user.id, email: session.user.email, role: session.user.role },
            requester: { id: session.user.id, email: session.user.email, role: session.user.role },
            input: parsed.data,
        });
        const privacy = await loadPrivacyContext({ id: session.user.id, role: result.role });
        return NextResponse.json(assertApiResponseSafe(redactTicketPeople(result.ticket, privacy)), { status: result.replayed ? 200 : 201 });
    } catch (error) {
        if (error instanceof TemplateResolutionError) {
            return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
        }
        if (error instanceof TicketFormValidationError) {
            return NextResponse.json({ error: error.message, details: error.errors, issues: error.issues }, { status: 400 });
        }
        if (error instanceof Error && error.message === 'FORBIDDEN_QUEUE') {
            return NextResponse.json({ error: 'You do not have access to this department' }, { status: 403 });
        }
        logger.error('Failed to create ticket', { error });
        return NextResponse.json({ error: 'Failed to create ticket' }, { status: 500 });
    }
}
