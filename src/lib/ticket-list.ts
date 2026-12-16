/**
 * Filters, order and page of a ticket list. The page URL holds them, so a list can be reloaded,
 * bookmarked or linked to; `useTicketList` reads and writes them.
 */
export const TICKET_SORTS = ['key', 'title', 'department', 'requester', 'assignee', 'status', 'priority', 'createdAt', 'updatedAt'] as const;
export type TicketSort = (typeof TICKET_SORTS)[number];
export type SortDirection = 'asc' | 'desc';
export interface TicketOrder { column: TicketSort; direction: SortDirection }

/** The same columns wherever tickets are listed. Requesters only see whose a ticket is in their team list. */
const COLUMNS: readonly TicketSort[] = ['key', 'title', 'requester', 'assignee', 'status', 'priority', 'createdAt', 'updatedAt'];
export const ticketColumns = (role: string | undefined, view?: string) => role === 'USER' && view !== 'team' ? COLUMNS.filter((column) => column !== 'requester') : COLUMNS;

export const PAGE_SIZES = [10, 20, 50] as const;
/** Withdrawn tickets are never listed, so they are not a choice. */
const STATUSES = ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT', 'RESOLVED', 'CLOSED'];
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface TicketFilters {
    /** Null while the address names no scope; each page then picks its own. */
    view: string | null;
    search: string;
    title: string;
    /** Part of a reference, or a complete ticket ID. */
    reference: string;
    statuses: string[];
    priorities: string[];
    /** `all` means no filter for these four; an assignee may also be `unassigned`. */
    queueId: string;
    categoryId: string;
    requesterId: string;
    assigneeId: string;
    tagIds: string[];
    /** Creation days in the reader's time zone, both included (YYYY-MM-DD). */
    from: string;
    to: string;
    order: TicketOrder | null;
    page: number;
    /** Null uses the page size this browser last chose. */
    limit: number | null;
}

export const NO_FILTERS: TicketFilters = {
    view: null, search: '', title: '', reference: '', statuses: [], priorities: [], queueId: 'all', categoryId: 'all',
    requesterId: 'all', assigneeId: 'all', tagIds: [], from: '', to: '', order: null, page: 1, limit: null,
};

const list = (value: string | null) => [...new Set((value ?? '').split(',').map((item) => item.trim()).filter(Boolean))];
const positive = (value: string | null) => { const parsed = Number.parseInt(value ?? '', 10); return Number.isFinite(parsed) && parsed > 0 ? parsed : null; };

/** Unknown values are dropped. Links written by earlier versions, such as `status=pending`, keep working. */
export function parseTicketFilters(params: URLSearchParams): TicketFilters {
    const statuses = list(params.get('status')).flatMap((status) => status.toLowerCase() === 'pending' ? ['PENDING_USER', 'PENDING_AGENT'] : [status]);
    const column = TICKET_SORTS.find((value) => value === params.get('sort'));
    const limit = positive(params.get('limit'));
    const day = (name: string) => { const value = params.get(name) ?? ''; return DAY.test(value) ? value : ''; };
    return {
        view: params.get('view'),
        search: (params.get('search') ?? '').trim(),
        title: (params.get('title') ?? '').trim(),
        reference: (params.get('ticketId') ?? params.get('ticketKey') ?? '').trim(),
        statuses: STATUSES.filter((status) => statuses.includes(status)),
        priorities: PRIORITIES.filter((priority) => list(params.get('priority')).includes(priority)),
        queueId: params.get('queueId') || 'all',
        categoryId: params.get('categoryId') || 'all',
        requesterId: params.get('requesterId') || 'all',
        assigneeId: params.get('assigneeId') || 'all',
        tagIds: list(params.get('tagIds')),
        from: day('from'),
        to: day('to'),
        order: column ? { column, direction: params.get('direction') === 'asc' ? 'asc' : 'desc' } : null,
        page: positive(params.get('page')) ?? 1,
        limit: limit && Math.min(50, limit),
    };
}

/** The shortest address for these filters. */
export function writeTicketFilters(filters: TicketFilters): URLSearchParams {
    const params = new URLSearchParams();
    const set = (name: string, value: string | null) => { if (value) params.set(name, value); };
    const setId = (name: string, value: string) => { if (value !== 'all') set(name, value); };
    set('view', filters.view);
    set('search', filters.search.trim());
    set('title', filters.title.trim());
    set(UUID.test(filters.reference.trim()) ? 'ticketId' : 'ticketKey', filters.reference.trim());
    set('status', filters.statuses.join(','));
    set('priority', filters.priorities.join(','));
    setId('queueId', filters.queueId);
    setId('categoryId', filters.categoryId);
    setId('requesterId', filters.requesterId);
    setId('assigneeId', filters.assigneeId);
    set('tagIds', filters.tagIds.join(','));
    set('from', filters.from);
    set('to', filters.to);
    if (filters.order) { params.set('sort', filters.order.column); params.set('direction', filters.order.direction); }
    if (filters.page > 1) params.set('page', String(filters.page));
    if (filters.limit) params.set('limit', String(filters.limit));
    return params;
}

/** Midnight at the start of a local day, or of the day after it. */
function startOfDay(day: string, offset = 0) {
    const [year, month, date] = day.split('-').map(Number);
    const start = new Date(year, month - 1, date + offset);
    return Number.isNaN(start.getTime()) ? null : start.toISOString();
}

/** The same filters for `GET /api/tickets`, where days become exact moments. */
export function ticketApiQuery(filters: TicketFilters, resolved: { view: string; limit: number; order: TicketOrder }): URLSearchParams {
    const params = writeTicketFilters({ ...filters, ...resolved });
    params.set('page', String(filters.page));
    params.delete('from');
    params.delete('to');
    const from = filters.from && startOfDay(filters.from);
    const before = filters.to && startOfDay(filters.to, 1);
    if (from) params.set('createdFrom', from);
    if (before) params.set('createdBefore', before);
    return params;
}

/** How many things narrow the list. The scope, the order and the page do not. */
export function countFilters(filters: TicketFilters): number {
    return [
        filters.search, filters.title, filters.reference, filters.statuses.length, filters.priorities.length, filters.queueId !== 'all',
        filters.categoryId !== 'all', filters.requesterId !== 'all', filters.assigneeId !== 'all', filters.tagIds.length, filters.from || filters.to,
    ].filter(Boolean).length;
}

/** The widest list a role may open. The server applies the same rule. */
export function broadestView(role?: string): 'my' | 'queue' | 'all' {
    return role === 'ADMIN' || role === 'SUPER_ADMIN' ? 'all' : role === 'AGENT' ? 'queue' : 'my';
}
