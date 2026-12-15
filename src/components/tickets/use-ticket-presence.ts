'use client';

import { useEffect, useState } from 'react';

const INTERVAL = 5_000;
/** A hidden tab still counts as open, but does not need to ask who else is there. */
const HIDDEN_INTERVAL = 30_000;

export interface TicketViewer { id: string; name: string }

/**
 * Tells colleagues that this person has the ticket open and returns who else does. Leaving in any way
 * is reported at once: another page, a page loaded by the sidebar, a closed tab or the browser's Back.
 */
export function useTicketPresence(ticketId: string, enabled: boolean): TicketViewer[] | undefined {
    const [viewers, setViewers] = useState<TicketViewer[]>();
    useEffect(() => {
        if (!enabled) return;
        const url = `/api/tickets/${ticketId}/presence`;
        let here = true;
        let lastSent = 0;
        let sending: Promise<void> | null = null;
        const announce = () => {
            if (!here || sending) return;
            lastSent = Date.now();
            sending = fetch(url, { method: 'POST' })
                .then(async (response) => {
                    const payload = response.ok ? await response.json() : null;
                    if (here && Array.isArray(payload?.viewers)) setViewers(payload.viewers);
                })
                // The next one tries again.
                .catch(() => undefined)
                .finally(() => { sending = null; });
        };
        // `keepalive` lets the request finish after the page is gone.
        const leave = () => { void fetch(url, { method: 'DELETE', keepalive: true }).catch(() => undefined); };
        const tick = () => { if (!document.hidden || Date.now() - lastSent >= HIDDEN_INTERVAL) announce(); };
        const onVisibility = () => { if (!document.hidden) announce(); };
        // React does not run the cleanup below when the document itself is replaced.
        const onPageHide = () => { here = false; leave(); };
        const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) { here = true; announce(); } };
        announce();
        const interval = window.setInterval(tick, INTERVAL);
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', onPageHide);
        window.addEventListener('pageshow', onPageShow);
        return () => {
            here = false;
            window.clearInterval(interval);
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', onPageHide);
            window.removeEventListener('pageshow', onPageShow);
            setViewers(undefined);
            // An announcement still on its way would arrive after the goodbye and undo it.
            if (sending) void sending.then(leave);
            else leave();
        };
    }, [enabled, ticketId]);
    return viewers;
}
