import { FRENCH_DICTIONARY, translate } from '@/lib/i18n';
import { auditProject, auditSource, isInterfaceText, placeholderMismatches, readFrenchDictionary } from '../../scripts/i18n-audit.mjs';

const format = (items: Array<{ file: string; line: number; text: string }>) => items.map((item) => `${item.file}:${item.line} ${JSON.stringify(item.text)}`);

describe('French and English coverage', () => {
    // Fix a failure by wrapping the text in t() and adding the French entry; `npm run i18n:check` prints the same list.
    const { missing, unwrapped } = auditProject(process.cwd(), FRENCH_DICTIONARY);

    it('has a French entry for every interface key and server message', () => {
        expect(format(missing)).toEqual([]);
    });

    it('has no interface text written outside the translation system', () => {
        expect(format(unwrapped)).toEqual([]);
    });

    it('keeps every {placeholder} and defines each key once', () => {
        expect(placeholderMismatches(FRENCH_DICTIONARY)).toEqual([]);
        expect(readFrenchDictionary(process.cwd()).duplicates).toEqual([]);
    });
});

describe('localization audit rules', () => {
    const audit = (text: string) => auditSource('src/components/example.tsx', text);

    it('reports text that bypasses t()', () => {
        const found = audit(`
            export function Example({ t, error }) {
                toast({ title: 'Settings saved' });
                return <section aria-label="Team members"><p>Read the guide</p><Input placeholder={busy ? 'Loading' : t('Search')} />{open ? 'Opened' : null}</section>;
            }
        `).unwrapped.map((item) => item.text);
        expect(found).toEqual(['Settings saved', 'Team members', 'Read the guide', 'Loading', 'Opened']);
    });

    it('collects keys from t(), label tables and errors', () => {
        const found = audit(`
            const STEPS = [{ label: 'First step' }];
            export function Example() {
                throw new Error('Could not load');
                return <p>{t(ok ? 'All good' : 'Not yet')}</p>;
            }
        `).keys.map((item) => item.text);
        expect(found).toEqual(['First step', 'Could not load', 'All good', 'Not yet']);
    });

    it.each(['https://example.com', 'smtp_host', 'ticket.created', 'user@example.com', '{count}', '12 / 40', '-----BEGIN CERTIFICATE-----', 'CompDesk', 'SMTP'])('ignores %s', (value) => {
        expect(isInterfaceText(value)).toBe(false);
    });

    it('skips organization content and code samples', () => {
        expect(audit(`export function Example({ queue }) { return <div>{queue.name}<code>docker compose pull</code></div>; }`).unwrapped).toEqual([]);
    });
});

describe('messages completed by the server', () => {
    it('translates the sentence and keeps its values', () => {
        expect(translate('fr', 'Image must be between 1 byte and 5 MB')).toBe('L’image doit faire entre 1 octet et 5 Mo');
        expect(translate('fr', 'SMTP client key is not a valid PEM private key.')).toBe('SMTP client key : la clé privée PEM n’est pas valide.');
        expect(translate('en', 'Image must be between 1 byte and 5 MB')).toBe('Image must be between 1 byte and 5 MB');
    });

    it('leaves unknown text and replacement patterns alone', () => {
        expect(translate('fr', 'Mailbox rejected by relay 42')).toBe('Mailbox rejected by relay 42');
        expect(translate('fr', 'Delete {name}', { name: 'A $& B' })).toBe('Supprimer A $& B');
    });
});
