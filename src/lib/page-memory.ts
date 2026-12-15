/**
 * Remembers how pages were filtered while this browser tab is open, separately for each signed-in
 * person. Nothing here is needed for a page to work, so blocked or full storage is ignored.
 */
const PREFIX = 'compdesk-page:';
const LAST_LIST = 'last-list';
const LIST_PATHS = ['/tickets', '/queue', '/dashboard'];

export function recall(userId: string | undefined, name: string): string | null {
    if (!userId) return null;
    try { return sessionStorage.getItem(`${PREFIX}${userId}:${name}`); } catch { return null; }
}

export function remember(userId: string | undefined, name: string, value: string) {
    if (!userId) return;
    try { sessionStorage.setItem(`${PREFIX}${userId}:${name}`, value); } catch { /* See above. */ }
}

/** Called by every ticket list, so that a ticket can lead back to the list it was opened from. */
export function rememberTicketList(userId: string | undefined, path: string, query: string) {
    remember(userId, path, query);
    remember(userId, LAST_LIST, query ? `${path}?${query}` : path);
}

/** The ticket list this person looked at last, with its filters. */
export function lastTicketList(userId: string | undefined): string {
    const saved = recall(userId, LAST_LIST);
    return saved && LIST_PATHS.includes(saved.split('?')[0]) ? saved : '/tickets';
}
