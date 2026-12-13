import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { performanceReport } from '@/lib/agent-performance';
import logger from '@/lib/logger';
import { isAgentRole } from '@/lib/permissions';
import { parseAgentPage, reportPeriod } from '@/lib/statistics';
import { departmentStatistics, statisticsOverview } from '@/lib/statistics-server';

function statisticsJson(body: unknown, status = 200) {
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) return statisticsJson({ error: 'Unauthorized' }, 401);
        const { id, role } = session.user;
        const params = request.nextUrl.searchParams;
        const report = params.get('report') ?? 'overview';
        const queueId = params.get('queueId');
        const period = reportPeriod(params);
        const allowed = ['report'];
        if (report !== 'departments') allowed.push('days', 'year', 'queueId');
        if (report === 'agents') allowed.push('page', 'limit', 'q', 'sort', 'direction', 'selected');
        const paging = report === 'agents' ? parseAgentPage(params) : undefined;
        const invalidParams = [...params.keys()].some((key) => !allowed.includes(key) || params.getAll(key).length !== 1);
        if (invalidParams || !period || !['overview', 'departments', 'personal', 'agents'].includes(report)
            || (queueId !== null && (!queueId.trim() || queueId.length > 128))
            || (report === 'agents' && !paging)) {
            return statisticsJson({ error: 'Invalid statistics filters' }, 400);
        }
        if (!isAgentRole(role) && (role !== 'USER' || report !== 'overview' || queueId)) {
            return statisticsJson({ error: 'Forbidden' }, 403);
        }
        const data = report === 'personal' || report === 'agents'
            ? await performanceReport(id, role, report, period, queueId, paging)
            : report === 'departments'
                ? await departmentStatistics(id, role)
                : await statisticsOverview(id, role, period, queueId);
        if (!data) return statisticsJson({ error: 'Forbidden' }, 403);
        return statisticsJson(data);
    } catch (error) {
        logger.error('Failed to load statistics', { error });
        return statisticsJson({ error: 'Unable to load statistics' }, 500);
    }
}
