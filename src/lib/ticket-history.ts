import type { AppLanguage } from '@/lib/i18n';
import { formatTicketValue } from '@/lib/ticket-display';
import type { StatusMode } from '@/lib/ticket-statuses';

type Translate = (key: string, values?: Record<string, string | number>) => string;

// History entries are stored as finished English sentences. These are the ones CompDesk writes
// itself; levels are stored as raw values such as PENDING_USER.
const SENTENCES: Record<string, Array<{ pattern: RegExp; message: string; names: string[]; levels?: boolean }>> = {
    STATUS_CHANGE: [
        { pattern: /^Status automatically changed from ([A-Z_]+) to ([A-Z_]+)$/, message: 'Status automatically changed from {from} to {to}', names: ['from', 'to'], levels: true },
        { pattern: /^Status changed from ([A-Z_]+) to ([A-Z_]+)$/, message: 'Status changed from {from} to {to}', names: ['from', 'to'], levels: true },
        { pattern: /^Ticket withdrawn from ([A-Z_]+)$/, message: 'Ticket withdrawn (was {from})', names: ['from'], levels: true },
    ],
    PRIORITY_CHANGE: [
        { pattern: /^Priority changed from ([A-Z_]+) to ([A-Z_]+)$/, message: 'Priority changed from {from} to {to}', names: ['from', 'to'], levels: true },
    ],
    ASSIGNMENT_CHANGE: [
        { pattern: /^([\s\S]+) added as an escalation assignee$/, message: '{name} added as an escalation assignee', names: ['name'] },
        { pattern: /^([\s\S]+) added as an assignee$/, message: '{name} added as an assignee', names: ['name'] },
        { pattern: /^([\s\S]+) removed from the ticket$/, message: '{name} removed from the ticket', names: ['name'] },
        { pattern: /^([\s\S]+) added by administrative replacement$/, message: '{name} added by administrative replacement', names: ['name'] },
        { pattern: /^Assignee removed by administrative replacement$/, message: 'Assignee removed by administrative replacement', names: [] },
    ],
    ESCALATED: [
        { pattern: /^Ticket escalated to level (\d+)$/, message: 'Ticket escalated to level {level}', names: ['level'] },
    ],
    CREATED: [
        { pattern: /^Ticket created via API: ([\s\S]*)$/, message: 'Ticket created via API: {title}', names: ['title'] },
        { pattern: /^Ticket created: ([\s\S]*)$/, message: 'Ticket created: {title}', names: ['title'] },
    ],
};

/** Text of a history entry in the reader's language. Comments, notes and escalation reasons are returned as written. */
export function ticketHistoryText(event: { type: string; content?: string | null }, language: AppLanguage, t: Translate, mode: StatusMode = 'classic'): string {
    const content = event.content ?? '';
    for (const { pattern, message, names, levels } of SENTENCES[event.type] ?? []) {
        const match = pattern.exec(content);
        if (!match) continue;
        return t(message, Object.fromEntries(names.map((name, index) => [name, levels ? formatTicketValue(match[index + 1], language, mode) : match[index + 1]])));
    }
    return content;
}
