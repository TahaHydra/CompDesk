import type { FormFieldType } from '@prisma/client';
import { formatCalendarDay } from '@/lib/dates';
import type { AppLanguage } from '@/lib/i18n';

/** Types whose answer fits on a line or two. */
const SHORT_TYPES: readonly FormFieldType[] = ['TEXT', 'DROPDOWN', 'MULTISELECT', 'CHECKBOX', 'DATE'];

/** About what two lines of the Details panel hold. A longer answer is cut there and stays complete with the others. */
const DETAILS_LENGTH = 60;

/** Built-in fields already have their own place on a ticket. */
export function canShowInDetails(field: { type: FormFieldType; builtIn?: string | null }): boolean {
    return !field.builtIn && SHORT_TYPES.includes(field.type);
}

interface AnsweredForm {
    fields: Array<{ id: string; fieldKey: string; label: string; type: FormFieldType; builtIn: string | null; showInDetails?: boolean }>;
    values: Record<string, unknown>;
}

export interface FormAnswer { id: string; label: string; text: string }

function answerText(type: FormFieldType, value: unknown, language: AppLanguage, t: (key: string) => string): string {
    if (value === undefined || value === null) return '';
    if (typeof value === 'boolean') return t(value ? 'Yes' : 'No');
    if (Array.isArray(value)) return value.map((item) => typeof item === 'object' && item && 'filename' in item ? String(item.filename) : String(item)).join(', ');
    return type === 'DATE' ? formatCalendarDay(String(value), language) : String(value);
}

/** The custom answers of a ticket, split between its Details panel and the card named after the form. */
export function ticketAnswers(form: AnsweredForm | null | undefined, language: AppLanguage, t: (key: string) => string): { details: FormAnswer[]; answers: FormAnswer[] } {
    const details: FormAnswer[] = [];
    const answers: FormAnswer[] = [];
    for (const field of form?.fields ?? []) {
        const text = field.builtIn ? '' : answerText(field.type, form!.values[field.fieldKey], language, t);
        if (!text) continue;
        const answer = { id: field.id, label: field.label, text };
        const inDetails = Boolean(field.showInDetails) && canShowInDetails(field);
        if (inDetails) details.push(answer);
        if (!inDetails || text.length > DETAILS_LENGTH) answers.push(answer);
    }
    return { details, answers };
}
