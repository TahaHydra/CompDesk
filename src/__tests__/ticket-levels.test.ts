import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_LEVEL_COLORS, LEVEL_TONES, levelColorsSchema, parseLevelColors, PRIORITIES, SEVERITIES } from '@/lib/ticket-levels';
import { formatFieldOption, formatTicketValue } from '@/lib/ticket-display';
import { ticketHistoryText } from '@/lib/ticket-history';
import { translate } from '@/lib/i18n';

const css = readFileSync(path.join(process.cwd(), 'src', 'app', 'globals.css'), 'utf8');

function luminance(hex: string) {
    const [red, green, blue] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
        .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: string, second: string) {
    const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
}

describe('priority and severity presets', () => {
    it.each(LEVEL_TONES.flatMap((tone) => [[tone, 'light'], [tone, 'dark']]))('%s meets WCAG AA in the %s theme', (tone, theme) => {
        const selector = theme === 'dark' ? `.dark .tone-${tone}` : `\n.tone-${tone}`;
        const rule = css.replace(/\r\n/g, '\n').split(`${selector} {`)[1]?.split('}')[0] ?? '';
        const background = /--tone-bg: (#[0-9a-f]{6})/.exec(rule)?.[1];
        const foreground = /--tone-fg: (#[0-9a-f]{6})/.exec(rule)?.[1];
        expect(background && foreground).toBeTruthy();
        expect(contrast(background!, foreground!)).toBeGreaterThanOrEqual(4.5);
    });

    it('accepts only complete preset choices and falls back to the defaults', () => {
        expect(levelColorsSchema.safeParse(DEFAULT_LEVEL_COLORS).success).toBe(true);
        expect(levelColorsSchema.safeParse({ ...DEFAULT_LEVEL_COLORS, priority: { ...DEFAULT_LEVEL_COLORS.priority, LOW: '#ff0000' } }).success).toBe(false);
        expect(levelColorsSchema.safeParse({ priority: DEFAULT_LEVEL_COLORS.priority }).success).toBe(false);
        expect(parseLevelColors('{"priority":{"LOW":"url(javascript:alert(1))"}}')).toEqual(DEFAULT_LEVEL_COLORS);
        expect(parseLevelColors('not json')).toEqual(DEFAULT_LEVEL_COLORS);
        expect(parseLevelColors(undefined)).toEqual(DEFAULT_LEVEL_COLORS);
    });
});

describe('level names', () => {
    it('never shows a raw stored value in either language', () => {
        for (const value of [...PRIORITIES, ...SEVERITIES]) {
            for (const language of ['en', 'fr'] as const) expect(formatTicketValue(value, language)).not.toBe(value);
        }
        expect(PRIORITIES.map((value) => formatTicketValue(value, 'fr'))).toEqual(['Faible', 'Normale', 'Haute', 'Urgente']);
        expect(SEVERITIES.map((value) => formatTicketValue(value, 'fr'))).toEqual(['S1 · Critique', 'S2 · Élevée', 'S3 · Modérée', 'S4 · Mineure']);
    });

    it('does not translate options an organization wrote, even when they look like a level', () => {
        expect(formatFieldOption({ builtIn: null }, 'LOW', 'fr')).toBe('LOW');
        expect(formatFieldOption({ builtIn: 'PRIORITY' }, 'LOW', 'fr')).toBe('Faible');
    });

    it('translates system history and leaves comments and reasons as written', () => {
        const t = (key: string, values?: Record<string, string | number>) => translate('fr', key, values);
        expect(ticketHistoryText({ type: 'PRIORITY_CHANGE', content: 'Priority changed from LOW to URGENT' }, 'fr', t)).toBe('Priorité modifiée : Faible → Urgente');
        expect(ticketHistoryText({ type: 'COMMENT', content: 'Priority changed from LOW to URGENT' }, 'fr', t)).toBe('Priority changed from LOW to URGENT');
        expect(ticketHistoryText({ type: 'ESCALATED', content: 'Customer outage' }, 'fr', t)).toBe('Customer outage');
    });
});
