import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { sortCategories, type AdminCategory } from '@/components/admin/category-types';
import { auditActionLabels, auditEntityLabels, auditGroupLabels } from '@/lib/audit-log-labels';
import { localizedBrandingText } from '@/lib/branding-schema';
import { translate } from '@/lib/i18n';
import { logDateBounds } from '@/lib/log-filters';
import { matchesSearch } from '@/lib/search-text';
import { IMPORTED_FORM_DESCRIPTION, localizedTemplateText } from '@/lib/ticket-form/built-in-text';

const french = (key: string, values?: Record<string, string | number>) => translate('fr', key, values);
const sources = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'scripts'], { encoding: 'utf8' }).split('\n')
    .filter((file) => /\.(ts|tsx|mjs)$/.test(file) && !/test/.test(file) && fs.existsSync(file));

test('every action the application writes to the log has plain words, in French too', () => {
    const written = new Set<string>();
    for (const file of sources.filter((name) => /^src\/(app\/api|lib)\//.test(name))) {
        const text = fs.readFileSync(file, 'utf8');
        for (const [, rest] of text.matchAll(/\baction: ([^\n]+)/g)) {
            for (const [, action] of rest.matchAll(/'([a-z_]+(?:\.[a-z_]+)+)'/g)) written.add(action);
        }
    }
    expect(written.size).toBeGreaterThan(80);
    expect([...written].filter((action) => !auditActionLabels[action])).toEqual([]);
    const groups = Object.keys(auditActionLabels).map((action) => action.split('.')[0]);
    expect(groups.filter((group) => !auditGroupLabels[group])).toEqual([]);
    const unchanged = new Set(['Message', 'Messages', 'SMTP', 'Microsoft Entra', 'Ticket', 'Tickets', 'Webhook', 'Webhooks']);
    const labels = [...Object.values(auditActionLabels), ...Object.values(auditGroupLabels), ...Object.values(auditEntityLabels)];
    expect(labels.filter((label) => french(label) === label && !unchanged.has(label))).toEqual([]);
});

test('log filters take exact moments, so a day starts where the reader is, and still accept days', () => {
    expect(logDateBounds({})).toBeUndefined();
    expect(logDateBounds({ createdFrom: '2026-12-15T23:00:00.000Z', createdBefore: '2026-12-16T23:00:00.000Z' }))
        .toEqual({ gte: new Date('2026-12-15T23:00:00Z'), lt: new Date('2026-12-16T23:00:00Z') });
    expect(logDateBounds({ dateFrom: '2026-12-15' })).toEqual({ gte: new Date('2026-12-15T00:00:00Z') });
});

test('a search ignores capitals and accents and takes words in any order', () => {
    expect(matchesSearch('evreux cab', 'Cabinet Évreux')).toBe(true);
    expect(matchesSearch('evreux paris', 'Cabinet Évreux')).toBe(false);
    expect(matchesSearch('  ', null)).toBe(true);
});

test('text that CompDesk wrote follows the reader, and text someone wrote does not', () => {
    expect(localizedBrandingText('loginHeading', 'Welcome to Support Acme', french)).toBe('Bienvenue sur Support Acme');
    expect(localizedBrandingText('loginHeading', 'Bienvenue sur Support Acme', (key, values) => translate('en', key, values))).toBe('Welcome to Support Acme');
    expect(localizedBrandingText('loginHeading', 'Support Acme', french)).toBe('Support Acme');
    expect(localizedTemplateText({ name: 'Import', description: IMPORTED_FORM_DESCRIPTION }, french).description).not.toBe(IMPORTED_FORM_DESCRIPTION);
    expect(localizedTemplateText({ name: 'Import', description: 'Ours' }, french).description).toBe('Ours');
});

test('categories are ordered by the chosen heading without changing the given list', () => {
    const category = (name: string, tickets: number, isActive = true) => ({ name, isActive, _count: { tickets } }) as AdminCategory;
    const list = [category('VPN', 2), category('Écran', 10), category('Accès', 0, false)];
    const names = (column: 'name' | 'tickets' | 'status' | '', direction: 'asc' | 'desc' = 'asc') => sortCategories(list, { column, direction }, () => '', 'fr').map(({ name }) => name);
    expect(names('')).toEqual(['VPN', 'Écran', 'Accès']);
    expect(names('name')).toEqual(['Accès', 'Écran', 'VPN']);
    expect(names('tickets', 'desc')).toEqual(['Écran', 'VPN', 'Accès']);
    expect(list[0].name).toBe('VPN');
});

test('only the documented text sizes are used', () => {
    const offenders = sources.filter((file) => file.endsWith('.tsx')).filter((file) => /text-\[\d+px\]|rounded-\[\d/.test(fs.readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
});
