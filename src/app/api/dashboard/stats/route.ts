import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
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
        const [total, fresh, open, pending, resolved, urgent, dashboardLinksSetting] = await Promise.all([
            prisma.ticket.count({ where: activeWhereClause }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: 'NEW' } }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: { in: ['NEW', 'OPEN'] } } }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: { in: ['PENDING_USER', 'PENDING_AGENT'] } } }),
            prisma.ticket.count({ where: { ...activeWhereClause, status: { in: ['RESOLVED', 'CLOSED'] } } }),
            prisma.ticket.count({ where: { AND: [activeWhereClause, ticketBuiltInVisibilityWhere('priority', role)], priority: 'URGENT', status: { notIn: ['CLOSED', 'RESOLVED'] } } }),
            dashboardLinksEnabled
                ? prisma.appSetting.findUnique({ where: { key: 'dashboard_links' } })
                : Promise.resolve(null)
        ]);

        const parsedLinks = dashboardLinksEnabled
            ? parseDashboardLinks(dashboardLinksSetting?.value)
            : [];
        const requestable = new Set(role === 'USER' && parsedLinks.some((link) => link.type === 'ticket_form')
            ? (await prisma.queue.findMany({ where: await requestableQueueWhere(userId), select: { id: true } })).map((queue) => queue.id)
            : []);
        const customLinks = filterDashboardLinks(parsedLinks, (location) => role === 'USER' ? requestable.has(location.queueId) : scopeCovers(scope, location));

        return NextResponse.json({
            stats: { total, new: fresh, open, pending, resolved, urgent },
            customLinks,
        });
    } catch (error) {
        logger.error('Failed to fetch dashboard stats', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
