// A historical public message with an unknown author is insufficient evidence of an unanswered request.
export function hasUncertainImportedResponse(events: { type: string; metadata?: unknown; deletedAt?: Date | string | null }[]) {
    return events.some(event => {
        const data = event.metadata as { source?: string; recordType?: string; glpi?: { unattributed?: boolean } } | null;
        return event.type === 'COMMENT' && !event.deletedAt && data?.source === 'glpi' && data.recordType === 'follow-up'
            && data.glpi?.unattributed !== false;
    });
}

/** Persisted deadlines are authoritative after a policy change restarts the clock. */
export function resolutionSlaBreached(ticket: { status: string; createdAt: Date | string; dueAt?: Date | string | null }, minutes?: number, now = Date.now()): boolean {
    if (['RESOLVED', 'CLOSED', 'WITHDRAWN'].includes(ticket.status)) return false;
    const deadline = ticket.dueAt ? new Date(ticket.dueAt).getTime() : minutes === undefined ? NaN : new Date(ticket.createdAt).getTime() + minutes * 60000;
    return Number.isFinite(deadline) && now > deadline;
}
