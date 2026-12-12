import type { AppLanguage } from '@/lib/i18n';
import type { TicketView } from '@/lib/ticket-search';

export const PERIODS = [7, 30, 90] as const;
export type Period = typeof PERIODS[number];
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
    active: ActiveCounts;
    replies: number;
    answered: number;
}

export interface PerformanceReport {
    report: 'personal' | 'agents';
    departments: Department[];
    view: TicketView;
    start: string;
    end: string;
    agents: AgentPerformance[];
    buckets: ActivityBucket[];
}

// Distinguish duplicate names using only identities already in the authorized report.
export function agentNameHints(agents: Pick<AgentPerformance, 'id' | 'name'>[]) {
    const groups = new Map<string, string[]>();
    for (const { id, name } of agents) {
        const key = name.trim().replace(/\s+/g, ' ').toLowerCase();
        const ids = groups.get(key) ?? [];
        ids.push(id);
        groups.set(key, ids);
    }
    const hints = new Map<string, string>();
    for (const ids of groups.values()) {
        if (ids.length < 2) continue;
        const unique = new Set(ids.map((id) => id.slice(-6))).size === ids.length;
        for (const id of ids) hints.set(id, unique ? id.slice(-6) : id);
    }
    return hints;
}

const DAY = 86_400_000;

export function statisticsStart(days: Period, now: Date) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
}

// Keep the chart legible at phone width. Each bucket covers whole UTC days.
export function activityBuckets(start: Date, days: Period, rows: (Activity & { day: string })[]): ActivityBucket[] {
    const width = days === 7 ? 1 : days / 10;
    const date = (offset: number) => new Date(start.getTime() + offset * DAY).toISOString().slice(0, 10);
    const buckets = Array.from({ length: days / width }, (_, index) => ({
        start: date(index * width), end: date((index + 1) * width - 1), received: 0, resolved: 0,
    }));
    for (const row of rows) {
        const bucket = buckets[Math.floor((Date.parse(row.day) - start.getTime()) / (width * DAY))];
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
