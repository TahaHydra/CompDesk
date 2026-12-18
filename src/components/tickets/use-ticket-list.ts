'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { recall, rememberTicketList } from '@/lib/page-memory';
import { countFilters, NO_FILTERS, PAGE_SIZES, parseTicketFilters, ticketApiQuery, writeTicketFilters, type TicketFilters, type TicketOrder } from '@/lib/ticket-list';

const DEFAULT_LIMIT = 20;

interface Options {
    path: '/tickets' | '/queue' | '/dashboard';
    defaultOrder: TicketOrder;
    /** The scope while the address names none. */
    defaultView: (role: string | undefined, filters: TicketFilters) => string;
    defaultLimit?: number;
    refetchInterval?: number;
    enabled?: boolean;
}

/**
 * One ticket list. The address is the only place its filters live. A page opened without any gets back
 * the ones this person last used there, and opening a ticket never loses them.
 */
export function useTicketList({ path, defaultOrder, defaultView, defaultLimit = DEFAULT_LIMIT, refetchInterval, enabled = true }: Options) {
    const params = useSearchParams();
    const { data: session } = useSession();
    const userId = session?.user?.id;
    const role = session?.user?.role as string | undefined;
    const address = params.toString();
    const limitKey = `compdesk-${path.slice(1)}-page-size`;
    const [storedLimit, setStoredLimit] = useState(defaultLimit);
    // Undefined until storage was read; then the address being restored, or null once the list is settled.
    const [restoring, setRestoring] = useState<string | null>();

    useEffect(() => {
        if (!userId) return;
        // Next.js starts following history changes in an effect of its own, which runs after this one.
        const timer = window.setTimeout(() => {
            try {
                const size = Number(localStorage.getItem(limitKey));
                if (PAGE_SIZES.some((value) => value === size)) setStoredLimit(size);
            } catch { /* The default size applies. */ }
            const saved = window.location.search ? '' : writeTicketFilters(parseTicketFilters(new URLSearchParams(recall(userId, path) ?? ''))).toString();
            if (saved) window.history.replaceState(null, '', `${path}?${saved}`);
            setRestoring(saved || null);
        }, 0);
        return () => window.clearTimeout(timer);
    }, [limitKey, path, userId]);
    const ready = restoring === null || (restoring !== undefined && restoring === address);
    useEffect(() => {
        if (!ready) return;
        setRestoring(null);
        rememberTicketList(userId, path, address);
    }, [address, path, ready, userId]);

    const filters = useMemo(() => parseTicketFilters(new URLSearchParams(address)), [address]);
    const replace = useCallback((next: TicketFilters) => {
        const query = writeTicketFilters(next).toString();
        window.history.replaceState(null, '', query ? `${path}?${query}` : path);
    }, [path]);
    /** Changes some filters and returns to the first page. Reads the live address, so quick changes add up. */
    const change = useCallback((patch: Partial<TicketFilters>) => {
        replace({ ...parseTicketFilters(new URLSearchParams(window.location.search)), page: 1, ...patch });
    }, [replace]);
    /** Clears every filter and keeps the order, then applies `patch`. */
    const reset = useCallback((patch: Partial<TicketFilters> = {}) => {
        const { order, limit } = parseTicketFilters(new URLSearchParams(window.location.search));
        replace({ ...NO_FILTERS, order, limit, ...patch });
    }, [replace]);
    const setLimit = useCallback((limit: number) => {
        setStoredLimit(limit);
        try { localStorage.setItem(limitKey, String(limit)); } catch { /* It applies until the page is closed. */ }
        change({ limit: null });
    }, [change, limitKey]);

    const view = filters.view ?? defaultView(role, filters);
    const limit = filters.limit ?? storedLimit;
    const order = filters.order ?? defaultOrder;
    const query = ticketApiQuery(filters, { view, limit, order }).toString();
    const result = useQuery({
        // Every change to a ticket refreshes all lists through the first part.
        queryKey: ['tickets', path, query],
        enabled: Boolean(role) && ready && enabled,
        placeholderData: keepPreviousData,
        refetchInterval,
        queryFn: async () => {
            const response = await fetch(`/api/tickets?${query}`);
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to fetch tickets');
            if (!Array.isArray(payload.tickets) || !payload.pagination || !['page', 'pages', 'total'].every((key) => typeof payload.pagination[key] === 'number')) throw new Error('The server returned an invalid ticket list');
            return payload;
        },
    });

    const pagination: { page: number; pages: number; total: number; limit: number } = result.data?.pagination ?? { page: 1, pages: 1, total: 0, limit };
    // Tickets may have left the list since its page was remembered.
    const lastPage = Math.max(1, pagination.pages);
    const beyondLastPage = Boolean(result.data) && !result.isPlaceholderData && filters.page > lastPage;
    useEffect(() => { if (beyondLastPage) change({ page: lastPage }); }, [beyondLastPage, change, lastPage]);

    return {
        role, filters, view, limit, order, change, reset, setLimit, pagination, result,
        tickets: (result.data?.tickets ?? []) as ListedTicket[],
        filterCount: countFilters(filters),
    };
}

export type TicketList = ReturnType<typeof useTicketList>;

export interface ListedTicket {
    id: string;
    key: string;
    title: string;
    status: string;
    priority: string | null;
    createdAt: string;
    updatedAt: string;
    slaBreached?: boolean;
    queue?: { id: string; name: string } | null;
    requester?: { id: string; name: string } | null;
    assignees?: Array<{ id: string; name: string }>;
    tags?: Array<{ id: string; name: string; color?: string; available?: boolean }>;
}
