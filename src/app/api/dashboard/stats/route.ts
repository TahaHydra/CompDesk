import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { projectTicketFormForRole } from '@/lib/api-dto';
import logger from '@/lib/logger';
import { getFeatureFlag } from '@/lib/feature-flags';
import { filterDashboardLinks, parseDashboardLinks } from '@/lib/dashboard-links';
import { loadStaffScope, requestableQueueWhere, scopeCovers } from '@/lib/permissions';
import { broadestTicketView, buildTicketVisibilityWhere, ticketBuiltInVisibilityWhere } from '@/lib/ticket-search';

// GET /api/dashboard/stats
export async function GET() {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const userId = session.user.id;
        const role = session.user.role;

        const scope = await loadStaffScope(userId, role);
        const activeWhereClause: Prisma.TicketWhereInput = {
            AND: [buildTicketVisibilityWhere(userId, role, broadestTicketView(role), scope), { status: { not: 'WITHDRAWN' } }],
        };
        const dashboardLinksEnabled = await getFeatureFlag('feature_dashboard_links_enabled');
        const [total, fresh, open, pending, resolved, urgent, recentTickets, escalated, dashboardLinksSetting] = await Promise.all([
            prisma.ticket.count({ where: activeWhereClause }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: 'NEW' } }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: { in: ['NEW', 'OPEN'] } } }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: { in: ['PENDING_USER', 'PENDING_AGENT'] } } }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: { in: ['RESOLVED', 'CLOSED'] } } }),
            prisma.ticket.count({ where: { AND: [activeWhereClause, ticketBuiltInVisibilityWhere('priority', role)], priority: 'URGENT', status: { notIn: ['CLOSED', 'RESOLVED'] } } }),
            prisma.ticket.findMany({
                where: activeWhereClause,
                include: {
                    queue: { select: { name: true } },
                    requester: { select: { id: true, name: true } },
                    assignments: {
                        select: { user: { select: { id: true, name: true } } },
                        orderBy: { assignedAt: 'asc' },
                    },
                },
                orderBy: { updatedAt: 'desc' },
                take: 5,
            }),
            // Count escalated tickets (escalation level > 0 and not resolved)
            prisma.ticket.count({
                where: {
                    ...activeWhereClause,
                    escalationLevel: { gt: 0 },
                    status: { notIn: ['CLOSED', 'RESOLVED'] },
                },
            }).catch(() => 0), // Field doesn't exist yet — graceful fallback
            dashboardLinksEnabled
                ? prisma.appSetting.findUnique({ where: { key: 'dashboard_links' } })
                : Promise.resolve(null)
        ]);

        const parsedLinks = dashboardLinksEnabled
            ? parseDashboardLinks(dashboardLinksSetting?.value)
            : [];
        const requestable = new Set(role === 'USER' && parsedLinks.some((link) => link.type === 'ticket_form')
            ? (await prisma.queue.findMany({ where: requestableQueueWhere(userId), select: { id: true } })).map((queue) => queue.id)
            : []);
        const customLinks = filterDashboardLinks(parsedLinks, (location) => role === 'USER' ? requestable.has(location.queueId) : scopeCovers(scope, location));

        return NextResponse.json({
            stats: { total, new: fresh, open, pending, resolved, urgent, escalated },
            recentTickets: recentTickets.map((ticket) => projectTicketFormForRole(ticket, role)),
            customLinks,
            ticketView: broadestTicketView(role),
        });
    } catch (error) {
        logger.error('Failed to fetch dashboard stats', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
