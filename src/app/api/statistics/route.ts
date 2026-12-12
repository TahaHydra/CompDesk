import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { performanceReport } from '@/lib/agent-performance';
import logger from '@/lib/logger';
import { isAgentRole } from '@/lib/permissions';
import { PERIODS } from '@/lib/statistics';
import { departmentStatistics, statisticsOverview } from '@/lib/statistics-server';

export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const { id, role } = session.user;
        const params = request.nextUrl.searchParams;
        const report = params.get('report') ?? 'overview';
        const queueId = params.get('queueId');
        const days = PERIODS.find((period) => String(period) === (params.get('days') ?? '30'));
        const invalidParams = [...params.keys()].some((key) =>
            !['report', 'days', 'queueId'].includes(key) || params.getAll(key).length !== 1);
        if (invalidParams || !days || !['overview', 'departments', 'personal', 'agents'].includes(report)
            || (queueId !== null && (!queueId.trim() || queueId.length > 128))
            || (report === 'departments' && (queueId || params.has('days')))) {
            return NextResponse.json({ error: 'Invalid statistics filters' }, { status: 400 });
        }
        if (!isAgentRole(role) && (role !== 'USER' || report !== 'overview' || queueId)) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        const data = report === 'personal' || report === 'agents'
            ? await performanceReport(id, role, report, days, queueId)
            : report === 'departments'
                ? await departmentStatistics(id, role)
                : await statisticsOverview(id, role, days, queueId);
        if (!data) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        logger.error('Failed to load statistics', { error });
        return NextResponse.json({ error: 'Unable to load statistics' }, { status: 500 });
    }
}
