import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { canNavigateQueue, colleaguesWhere, loadStaffScope, navigableQueueIds, scopeCovers, scopeWithin, staffAtWhere, ticketScopeWhere } from '@/lib/permissions';
import { redactPerson } from '@/lib/people-privacy';
import { loadPrivacyContext, sharedDepartments, staffDepartmentsByUser } from '@/lib/people-privacy-server';
import logger from '@/lib/logger';

// How many email-only matches are considered before the visibility filter.
const EMAIL_MATCH_CANDIDATES = 50;

/**
 * GET /api/users/search?kind=requester|assignee&queueId=…&categoryId=…
 * Without a category, assignees are the staff who handle at least part of the department (list filters).
 * With `categoryId` (empty for an uncategorized ticket) they are exactly those who can take that ticket.
 */
export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const query = request.nextUrl.searchParams.get('q')?.trim().slice(0, 100) ?? '';
        const kind = request.nextUrl.searchParams.get('kind') === 'assignee' ? 'assignee' : 'requester';
        const queueId = request.nextUrl.searchParams.get('queueId')?.trim() || null;
        const categoryId = queueId && request.nextUrl.searchParams.has('categoryId') ? request.nextUrl.searchParams.get('categoryId')?.trim() || null : undefined;
        const requestedLimit = Number.parseInt(request.nextUrl.searchParams.get('limit') ?? '20', 10);
        const limit = Math.min(20, Math.max(1, Number.isFinite(requestedLimit) ? requestedLimit : 20));
        const role = session.user.role;
        const viewerScope = await loadStaffScope(session.user.id, role);

        if (queueId && !(categoryId === undefined ? canNavigateQueue(viewerScope, queueId) : scopeCovers(viewerScope, { queueId, categoryId }))) {
            return NextResponse.json({ error: 'Department is outside your authorized scope' }, { status: 403 });
        }
        if (role === 'USER') {
            const own = await prisma.user.findUnique({
                where: { id: session.user.id },
                select: { id: true, name: true, email: true, role: true },
            });
            return NextResponse.json(own && kind === 'requester' ? [{ ...own, departmentNames: [] }] : []);
        }

        const scope = queueId ? scopeWithin(viewerScope, queueId) : viewerScope;
        // Name (or exact id) matches and email-only matches are fetched separately, so that people
        // matched only through an email the viewer may not see can never crowd out real name matches.
        const nameWhere: Prisma.UserWhereInput = query
            ? { OR: [{ id: query }, { name: { contains: query, mode: 'insensitive' } }] }
            : {};
        const emailOnlyWhere: Prisma.UserWhereInput | null = query
            ? { email: { contains: query, mode: 'insensitive' }, NOT: nameWhere }
            : null;
        let relevance: Prisma.UserWhereInput;
        if (kind === 'assignee') {
            relevance = queueId && categoryId !== undefined
                ? staffAtWhere({ queueId, categoryId })
                : { AND: [{ isActive: true }, colleaguesWhere(scope)] };
        } else {
            relevance = { requestedTickets: { some: ticketScopeWhere(scope) } };
        }

        const select = { id: true, name: true, email: true, role: true } satisfies Prisma.UserSelect;
        const orderBy: Prisma.UserOrderByWithRelationInput[] = [{ name: 'asc' }, { email: 'asc' }];
        const [nameMatches, emailMatches] = await Promise.all([
            prisma.user.findMany({ where: { AND: [nameWhere, relevance] }, select, orderBy, take: limit }),
            emailOnlyWhere
                ? prisma.user.findMany({ where: { AND: [emailOnlyWhere, relevance] }, select, orderBy, take: EMAIL_MATCH_CANDIDATES })
                : Promise.resolve([]),
        ]);

        // Contact details follow the people privacy policy, and an email-only match is kept only
        // when the viewer may see that email, so hidden addresses cannot be probed.
        const [privacy, departments] = await Promise.all([
            loadPrivacyContext(session.user),
            staffDepartmentsByUser([...nameMatches, ...emailMatches].map((user) => user.id)),
        ]);
        const present = (user: (typeof nameMatches)[number]) => {
            const own = sharedDepartments(scope, departments.get(user.id) ?? []);
            const queueIds = own.map((department) => department.id);
            const context = kind === 'requester' && !scope.global ? navigableQueueIds(scope) : queueIds;
            return {
                ...redactPerson(user, privacy.policy, privacy.viewer, context),
                departmentNames: own.map((department) => department.name),
            };
        };
        const results = [
            ...nameMatches.map(present),
            ...emailMatches.map(present).filter((user) => 'email' in user),
        ].sort((left, right) => left.name.localeCompare(right.name)).slice(0, limit);
        return NextResponse.json(results);
    } catch (error) {
        logger.error('Failed to search scoped users', { error });
        return NextResponse.json({ error: 'Failed to search users' }, { status: 500 });
    }
}