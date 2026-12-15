import { BuiltInTicketField } from '@prisma/client';
import { translate } from '@/lib/i18n';
import { BUILT_IN_FIELD_TEXT, localizedFieldText, localizedTemplateText, SYSTEM_DEFAULT_TEMPLATE_TEXT, usesShippedLabel } from '@/lib/ticket-form/built-in-text';
import { SYSTEM_DEFAULT_FIELD_INPUTS } from '@/lib/ticket-form/service';
import { TicketFormValidationError } from '@/lib/ticket-form/validation';

const translator = (language: 'en' | 'fr') => (key: string, values?: Record<string, string | number>) => translate(language, key, values);

describe('built-in ticket fields', () => {
    it('keeps the stored English defaults unchanged', () => {
        expect(SYSTEM_DEFAULT_FIELD_INPUTS.map(({ fieldKey, label, placeholder, helpText, options }) => [fieldKey, label, placeholder, helpText, options])).toEqual([
            ['title', 'Title', 'Brief summary of your request', null, []],
            ['description', 'Description', 'Provide as much detail as possible', null, []],
            ['priority', 'Priority', null, null, ['LOW', 'NORMAL', 'HIGH', 'URGENT']],
            ['severity', 'Severity', null, null, ['S1', 'S2', 'S3', 'S4']],
            ['attachments', 'Attachments', null, 'Up to five files, 10 MB each.', []],
            ['tags', 'Tags', null, null, []],
        ]);
    });

    it('shows every default field in the reader’s language without touching the field', () => {
        const french = Object.fromEntries(Object.values(BuiltInTicketField).map((builtIn) => {
            const field = Object.freeze({ builtIn, ...BUILT_IN_FIELD_TEXT[builtIn] });
            return [builtIn, localizedFieldText(field, translator('fr'))];
        }));
        expect(french).toMatchObject({
            TITLE: { label: 'Titre', placeholder: 'Résumé bref de votre demande' },
            PRIORITY: { label: 'Priorité', helpText: 'À quelle vitesse la demande doit être traitée.' },
            SEVERITY: { label: 'Gravité', helpText: 'L’ampleur de l’impact, quelle que soit l’urgence.' },
            ATTACHMENTS: { label: 'Pièces jointes', helpText: 'Cinq fichiers au maximum, 10 Mo chacun.' },
            TAGS: { label: 'Étiquettes' },
        });
        expect(localizedFieldText({ builtIn: 'TITLE', ...BUILT_IN_FIELD_TEXT.TITLE }, translator('en')).label).toBe('Title');
    });

    it('shows wording an organization wrote exactly as written', () => {
        const renamed = { builtIn: 'PRIORITY' as const, label: 'Business impact', placeholder: 'Title', helpText: 'Ask your manager' };
        expect(localizedFieldText(renamed, translator('fr'))).toEqual({ label: 'Business impact', placeholder: 'Title', helpText: 'Ask your manager' });
        expect(usesShippedLabel(renamed)).toBe(false);
        // A custom field that happens to share a built-in label is still the organization's own text.
        expect(localizedFieldText({ builtIn: null, label: 'Title', placeholder: null, helpText: null }, translator('fr')).label).toBe('Title');
    });

    it('translates only the untouched system template', () => {
        const template = { ...SYSTEM_DEFAULT_TEMPLATE_TEXT, isSystemDefault: true };
        expect(localizedTemplateText(template, translator('fr')).name).toBe('Formulaire de ticket par défaut du système');
        expect(localizedTemplateText({ ...template, name: 'Laptop request' }, translator('fr')).name).toBe('Laptop request');
        expect(localizedTemplateText({ ...template, isSystemDefault: false }, translator('fr')).name).toBe(template.name);
    });
});

it('validation errors keep their English API text and carry a translatable template', () => {
    const error = new TicketFormValidationError({
        title: { message: '{field} must be at least {min} characters', values: { field: 'Title', min: 3 } },
        tags: 'One or more selected tags are not available for this department or category',
    });
    expect(error.errors).toEqual({
        title: 'Title must be at least 3 characters',
        tags: 'One or more selected tags are not available for this department or category',
    });
    expect(translate('fr', error.issues.title.message, { ...error.issues.title.values, field: 'Titre' })).toBe('Le champ Titre doit contenir au moins 3 caractères');
});

test('severity is offered in the built-in form but switched off until an administrator turns it on', () => {
    const fields = Object.fromEntries(SYSTEM_DEFAULT_FIELD_INPUTS.map((field) => [field.fieldKey, field.isActive]));
    expect(fields).toEqual({ title: true, description: true, priority: true, severity: false, attachments: true, tags: true });
});
