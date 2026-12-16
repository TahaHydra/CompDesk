import { addDays, addMonths, dayRangePresets, localDay, monthWeeks } from '@/lib/dates';

describe('calendar days', () => {
    it('moves across months, years and leap days', () => {
        expect([addDays('2026-12-31', 1), addDays('2028-03-01', -1), addDays('2026-03-01', -1)]).toEqual(['2027-01-01', '2028-02-29', '2026-02-28']);
        expect([addMonths('2026-12-16', 1), addMonths('2026-01-16', -1)]).toEqual(['2027-01-16', '2025-12-16']);
        // A shorter month has no such day, so its last one is used.
        expect([addMonths('2026-03-31', -1), addMonths('2028-01-31', 1), addMonths('2026-10-31', 1)]).toEqual(['2026-02-28', '2028-02-29', '2026-11-30']);
    });

    it('lays a month out in whole weeks from Monday', () => {
        const december = monthWeeks('2026-12');
        expect(december).toHaveLength(5);
        expect([december[0][0], december[0][1], december[4][3], december[4][6]]).toEqual(['2026-11-30', '2026-12-01', '2026-12-31', '2027-01-03']);
        expect(monthWeeks('2027-02')).toHaveLength(4);
        expect(monthWeeks('2026-08')).toHaveLength(6);
    });

    it('offers periods that include both ends', () => {
        const periods = Object.fromEntries(dayRangePresets('2026-01-05').map(({ label, from, to }) => [label, [from, to]]));
        expect(periods).toEqual({
            Today: ['2026-01-05', '2026-01-05'], 'Last 7 days': ['2025-12-30', '2026-01-05'], 'Last 30 days': ['2025-12-07', '2026-01-05'],
            'This month': ['2026-01-01', '2026-01-05'], 'Last month': ['2025-12-01', '2025-12-31'],
        });
    });

    it('reads the day in the time zone of the reader', () => {
        expect(localDay(new Date(2026, 0, 5, 0, 30))).toBe('2026-01-05');
        expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
    });
});
