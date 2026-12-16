import type { AppLanguage } from '@/lib/i18n';

export function dateLocale(language: AppLanguage) {
    return language === 'fr' ? 'fr-FR' : 'en-GB';
}

export function formatDate(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleDateString(dateLocale(language));
}

/** Day, hour and minute: the one way CompDesk writes a moment, in the time zone of the reader. */
export function formatDateMinute(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleString(dateLocale(language), { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * A calendar day stored as `YYYY-MM-DD`, such as the answer to a date field. It has no time, so no time
 * zone may move it. Return null for malformed or nonexistent days.
 */
export function parseCalendarDay(value: string) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
    // JavaScript would turn 31 February into 3 March.
    return day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value) ? day : null;
}

export function formatCalendarDay(value: string, language: AppLanguage) {
    return parseCalendarDay(value)?.toLocaleDateString(dateLocale(language), { timeZone: 'UTC' }) ?? value;
}

/** Today, or another moment, as a `YYYY-MM-DD` day in the reader's time zone. */
export function localDay(date = new Date()) {
    const two = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

const moveDay = (day: string, move: (date: Date) => void) => { const date = new Date(`${day}T00:00:00Z`); move(date); return date.toISOString().slice(0, 10); };
const lastOfMonth = (month: string) => moveDay(`${month}-01`, (date) => date.setUTCMonth(date.getUTCMonth() + 1, 0));

export const addDays = (day: string, count: number) => moveDay(day, (date) => date.setUTCDate(date.getUTCDate() + count));

/** The same day of another month, or that month's last day when it is shorter. */
export function addMonths(day: string, count: number) {
    const month = moveDay(`${day.slice(0, 7)}-01`, (date) => date.setUTCMonth(date.getUTCMonth() + count)).slice(0, 7);
    return [`${month}-${day.slice(8)}`, lastOfMonth(month)].sort()[0];
}

/** The weeks of a `YYYY-MM` month, from Monday to Sunday, with the days around it that fill them. */
export function monthWeeks(month: string): string[][] {
    const start = `${month}-01`;
    const monday = addDays(start, -((new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7));
    const weeks: string[][] = [];
    for (let day = monday; day <= lastOfMonth(month); day = addDays(day, 7)) weeks.push(Array.from({ length: 7 }, (_, index) => addDays(day, index)));
    return weeks;
}

/** Periods people ask for most, both ends included. */
export function dayRangePresets(today: string): Array<{ label: string; from: string; to: string }> {
    const lastMonth = addMonths(`${today.slice(0, 7)}-01`, -1);
    return [
        { label: 'Today', from: today, to: today },
        { label: 'Last 7 days', from: addDays(today, -6), to: today },
        { label: 'Last 30 days', from: addDays(today, -29), to: today },
        { label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
        { label: 'Last month', from: lastMonth, to: lastOfMonth(lastMonth.slice(0, 7)) },
    ];
}

/** Midnight at the start of a local day, or of the day after it. */
export function startOfDay(day: string, offset = 0) {
    const [year, month, date] = day.split('-').map(Number);
    const start = new Date(year, month - 1, date + offset);
    return Number.isNaN(start.getTime()) ? null : start.toISOString();
}
