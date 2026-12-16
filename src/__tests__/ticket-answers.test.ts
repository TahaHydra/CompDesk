import { canShowInDetails, ticketAnswers } from '@/lib/ticket-form/answers';
import { templateFieldInputSchema } from '@/lib/ticket-form/schemas';

const t = (key: string) => key;
const field = (fieldKey: string, type: string, showInDetails = false, builtIn: string | null = null) => ({ id: fieldKey, fieldKey, label: fieldKey, type, builtIn, showInDetails }) as never;
const split = (fields: never[], values: Record<string, unknown>) => {
    const { details, answers } = ticketAnswers({ fields, values }, 'fr', t);
    return [details.map(({ text }) => text), answers.map(({ text }) => text)];
};

it('moves the chosen answers to the details and leaves the others under the form name', () => {
    expect(split([field('cabinet', 'TEXT', true), field('day', 'DATE', true), field('agreed', 'CHECKBOX', true), field('reason', 'TEXT')],
        { cabinet: 'Cabinet B12', day: '2026-12-18', agreed: false, reason: 'Broken' })).toEqual([['Cabinet B12', '18/12/2026', 'No'], ['Broken']]);
});

it('keeps an answer that is cut in the details complete with the others', () => {
    const long = 'Cabinet '.repeat(12).trim();
    expect(split([field('cabinet', 'TEXT', true)], { cabinet: long })).toEqual([[long], [long]]);
});

it('leaves out empty answers, built-in fields and tickets without a form', () => {
    expect(split([field('a', 'TEXT', true), field('b', 'MULTISELECT'), field('title', 'TEXT', true, 'TITLE')], { a: '', b: [], title: 'Printer' })).toEqual([[], []]);
    expect(ticketAnswers(null, 'fr', t)).toEqual({ details: [], answers: [] });
});

it('never puts long texts or files in the details, even if a form says so', () => {
    expect(split([field('story', 'TEXTAREA', true)], { story: 'Once' })).toEqual([[], ['Once']]);
    expect(canShowInDetails({ type: 'FILE' })).toBe(false);
    expect(canShowInDetails({ type: 'DROPDOWN', builtIn: 'PRIORITY' })).toBe(false);
    expect(canShowInDetails({ type: 'DROPDOWN', builtIn: null })).toBe(true);
});

it('accepts forms saved by clients that do not know the option', () => {
    expect(templateFieldInputSchema.safeParse({ fieldKey: 'cabinet', label: 'Cabinet', type: 'TEXT', sortOrder: 10 }).success).toBe(true);
});
