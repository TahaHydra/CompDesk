import type { AppLanguage } from '@/lib/i18n';

export function dateLocale(language: AppLanguage) {
    return language === 'fr' ? 'fr-FR' : 'en-GB';
}

export function formatDate(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleDateString(dateLocale(language));
}

/** Day, hour and minute, for lists. */
export function formatDateMinute(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleString(dateLocale(language), { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * A calendar day stored as `YYYY-MM-DD`, such as the answer to a date field. It has no time, so no time
 * zone may move it. Anything else is returned as it was written.
 */
export function formatCalendarDay(value: string, language: AppLanguage) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
    // JavaScript would turn 31 February into 3 March.
    const exists = day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
    return exists ? day.toLocaleDateString(dateLocale(language), { timeZone: 'UTC' }) : value;
}

export function formatDateTime(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleString(dateLocale(language));
}
