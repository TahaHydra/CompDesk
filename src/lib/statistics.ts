import type { AppLanguage } from '@/lib/i18n';
import type { TicketView } from '@/lib/ticket-search';
import { FIRST_PAGE, parsePage, type ListPage } from '@/lib/list-pagination';

export const PERIODS = [7, 30, 90, 365] as const;
export const FIRST_REPORT_YEAR = 1970;
export type Period = typeof PERIODS[number] | { year: number };

export function reportPeriod(params: Pick<URLSearchParams, 'get'>, now = new Date()): Period | undefined {
    const year = params.get('year');
    const days = params.get('days');
    if (year === null) return PERIODS.find((period) => String(period) === (days ?? '30'));
    if (days !== null || !/^\d{4}$/.test(year) || +year < FIRST_REPORT_YEAR || +year > now.getUTCFullYear()) return;
    return { year: +year };
}

export function periodParams(period: Period) {
    return new URLSearchParams(typeof period === 'number' ? { days: String(period) } : { year: String(period.year) });
}
export const ACTIVE_STATUSES = ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT'] as const;
export type ActiveCounts = Record<typeof ACTIVE_STATUSES[number], number>;

export interface Department { id: string; name: string }
export interface Workload extends Department {
    active: ActiveCounts;
    unassigned: number;
    escalated: number;
}

export interface Activity {
    received: number;
    resolved: number;
}
export interface ActivityBucket extends Activity {
    start: string;
    end: string;
}
export interface Measurements extends Activity {
    responses: number;
    resolutions: number;
    responseSeconds: number | null;
    resolutionSeconds: number | null;
}
export interface Overview extends Measurements {
    report: 'overview';
    monthly: boolean;
    view: TicketView;
    departments: Department[];
    active: ActiveCounts;
    buckets: ActivityBucket[];
}
export interface DepartmentReport {
    report: 'departments';
    view: TicketView;
    departments: Workload[];
}

export interface AgentPerformance extends Omit<Measurements, 'received'> {
    id: string;
    name: string;
    hint?: string | null;
    active: ActiveCounts;
    replies: number;
    answered: number;
}

export const MAX_COMPARISON = 50;
export const MAX_AGENT_EXPORT = 10_000;
export const ACTIVITY_FILTERS = {
    all: 'All agents',
    active: 'With active tickets',
    idle: 'Without active tickets',
    resolved: 'With resolutions',
    quiet: 'No replies or resolutions',
} as const;
export type AgentActivity = keyof typeof ACTIVITY_FILTERS;
export const AGENT_MEASURES = {
    active: 'Active tickets',
    answered: 'Tickets answered',
    replies: 'Public replies',
    resolved: 'Tickets resolved',
    responseSeconds: 'Median first reply',
    resolutionSeconds: 'Median resolution time',
} as const;
const SORT_KEYS = ['name', 'active', 'answered', 'replies', 'resolved', 'responseSeconds', 'resolutionSeconds'] as const;
export type AgentPage = ListPage & {
    sort: typeof SORT_KEYS[number]; direction: 'asc' | 'desc'; selected: string[];
    activity?: AgentActivity;
};
export const FIRST_AGENT_PAGE: AgentPage = { ...FIRST_PAGE, sort: 'name', direction: 'asc', selected: [] };

export function parseAgentPage(params: URLSearchParams): AgentPage | undefined {
    const pagination = parsePage(params);
    const sort = SORT_KEYS.find((key) => key === (params.get('sort') ?? 'name'));
    const direction = params.get('direction') ?? 'asc';
    const selected = params.get('selected')?.split(',') ?? [];
    const activity = (Object.keys(ACTIVITY_FILTERS) as AgentActivity[]).find((key) => key === (params.get('activity') ?? 'all'));
    if (!pagination || !sort || !activity || (direction !== 'asc' && direction !== 'desc')
        || selected.length > MAX_COMPARISON || selected.some((id) => !/^[a-zA-Z0-9_-]{8,64}$/.test(id))) return;
    return { ...pagination, sort, direction, selected, activity };
}

export interface PerformanceReport {
    report: 'personal' | 'agents';
    monthly: boolean;
    departments: Department[];
    view: TicketView;
    start: string;
    end: string;
    agents: AgentPerformance[];
    pagination?: { page: number; limit: number; total: number; maxActive: number; rosterVersion: string };
    buckets: ActivityBucket[];
}

const DAY = 86_400_000;

export function statisticsStart(days: number, now: Date) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
}

export function statisticsWindow(period: Period, now = new Date()) {
    if (typeof period === 'number') {
        return { start: statisticsStart(period, now), end: now, days: period, monthly: period === 365 };
    }
    const start = new Date(Date.UTC(period.year, 0, 1));
    const end = new Date(Math.min(now.getTime(), Date.UTC(period.year + 1, 0, 1) - 1));
    return { start, end, days: Math.floor((end.getTime() - start.getTime()) / DAY) + 1, monthly: true };
}

// Keep the chart legible at phone width. Each bucket covers whole UTC days.
export function activityBuckets(start: Date, days: number, rows: (Activity & { day: string })[], monthly = false): ActivityBucket[] {
    const width = Math.ceil(days / 10);
    const date = (offset: number) => new Date(start.getTime() + offset * DAY).toISOString().slice(0, 10);
    const buckets: ActivityBucket[] = [];
    for (let offset = 0; offset < days;) {
        const day = new Date(start.getTime() + offset * DAY);
        const nextMonth = Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1);
        const next = Math.min(days, monthly ? (nextMonth - start.getTime()) / DAY : offset + width);
        buckets.push({ start: date(offset), end: date(next - 1), received: 0, resolved: 0 });
        offset = next;
    }
    for (const row of rows) {
        const bucket = buckets.find(({ start, end }) => start <= row.day && row.day <= end);
        if (!bucket) continue;
        bucket.received += row.received;
        bucket.resolved += row.resolved;
    }
    return buckets;
}

export function durationLabel(seconds: number | null, language: AppLanguage): string {
    if (seconds === null) return '—';
    if (seconds < 60) return '< 1 min';
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    if (hours >= 24) {
        const days = Math.floor(hours / 24) + (language === 'fr' ? ' j' : ' d');
        return hours % 24 ? days + ' ' + hours % 24 + ' h' : days;
    }
    if (!hours) return minutes + ' min';
    return hours + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '');
}

export function activeTotal(counts: ActiveCounts) {
    return ACTIVE_STATUSES.reduce((sum, status) => sum + counts[status], 0);
}

export function ticketListHref(view: TicketView, status: keyof ActiveCounts | 'active' | 'pending' | 'NEW,OPEN', queueId?: string, unassigned = false) {
    const params = new URLSearchParams({ view, status: status === 'active' ? ACTIVE_STATUSES.join(',') : status });
    if (queueId) params.set('queueId', queueId);
    if (unassigned) params.set('assigneeId', 'unassigned');
    return '/tickets?' + params;
}
