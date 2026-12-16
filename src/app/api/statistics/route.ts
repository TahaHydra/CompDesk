import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import { agentExport } from '@/lib/agent-export';
import { translate } from '@/lib/i18n';
import { performanceReport } from '@/lib/agent-performance';
import { getFeatureFlag } from '@/lib/feature-flags';
import logger from '@/lib/logger';
import { isAgentRole } from '@/lib/permissions';
import { MAX_AGENT_EXPORT, parseAgentPage, reportPeriod } from '@/lib/statistics';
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
        const format = params.get('format');
        const language = params.get('language') ?? 'en';
        const allowed = ['report'];
        if (report !== 'departments') allowed.push('days', 'year', 'queueId');
        if (report === 'agents') {
            allowed.push('q', 'sort', 'direction', 'selected', 'activity');
            if (format === null) allowed.push('page', 'limit');
            else allowed.push('format', 'language');
        }
        const paging = report === 'agents' ? parseAgentPage(params) : undefined;
        const invalidParams = [...params.keys()].some((key) => !allowed.includes(key) || params.getAll(key).length !== 1);
        if (invalidParams || !period || !['overview', 'departments', 'personal', 'agents'].includes(report)
            || (format !== null && format !== 'csv' && format !== 'xlsx')
            || (language !== 'en' && language !== 'fr')
            || (queueId !== null && (!queueId.trim() || queueId.length > 128))
            || (report === 'agents' && !paging)) {
            return statisticsJson({ error: 'Invalid statistics filters' }, 400);
        }
        if (!isAgentRole(role) && (role !== 'USER' || report !== 'overview' || queueId || !await getFeatureFlag('feature_requester_statistics_enabled'))) {
            return statisticsJson({ error: 'Forbidden' }, 403);
        }
        if (format && report === 'agents' && paging) {
            // Recompute the same scoped report in one snapshot, independent of the UI page.
            const data = await performanceReport(id, role, 'agents', period, queueId, { ...paging, page: 1, limit: MAX_AGENT_EXPORT });
            if (!data) return statisticsJson({ error: 'Forbidden' }, 403);
            if ((data.pagination?.total ?? 0) > MAX_AGENT_EXPORT) return statisticsJson({ error: 'Export too large' }, 413);
            if (!data.agents.length) return statisticsJson({ error: 'No matching agents' }, 404);
            const department = data.departments.find((d) => d.id === queueId)?.name
                ?? translate(language, role === 'ADMIN' ? 'All managed departments' : 'All visible departments');
            const file = agentExport(data, format, language, department);
            await auditLog({
                action: 'statistics.agents_exported', userId: id, entity: 'statistics',
                metadata: { format, rows: data.agents.length, queueId, start: data.start, end: data.end },
            });
            return new NextResponse(typeof file === 'string' ? file : new Uint8Array(file), { headers: {
                'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="CompDesk-agents-${data.start}-${data.end}.${format}"`,
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            } });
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
