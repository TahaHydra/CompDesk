import type { AppLanguage } from '@/lib/i18n';
import { ticketHistoryText } from '@/lib/ticket-history';
import type { StatusMode } from '@/lib/ticket-statuses';

/**
 * One line naming what happened, then optional text. Change events already read as a sentence
 * ("Status changed from NEW to OPEN"); comments and reminders show their text beneath a label, and a
 * created ticket shows no text because it would only repeat the ticket title.
 */
export function notificationText(n: { type: string; content?: string | null }, t: (key: string, values?: Record<string, string | number>) => string, language: AppLanguage = 'en', mode: StatusMode = 'classic'): { title: string; detail?: string } {
    const content = n.content?.trim() || undefined;
    switch (n.type) {
        case 'CREATED': return { title: t('Ticket created') };
        case 'COMMENT': return { title: t('New comment'), detail: content };
        case 'INTERNAL_NOTE': return { title: t('Internal note'), detail: content };
        case 'REMINDER': return { title: t('Ticket reminder'), detail: content };
        default: return { title: content ? ticketHistoryText({ type: n.type, content }, language, t, mode) : n.type.replace(/_/g, ' ').toLowerCase() };
    }
}
