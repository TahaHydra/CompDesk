import type { BuiltInTicketField } from '@prisma/client';

/** English text CompDesk ships for its own fields. It is what the database stores and doubles as the translation key. */
export interface BuiltInFieldText {
    label: string;
    placeholder: string | null;
    helpText: string | null;
}

export const SYSTEM_DEFAULT_TEMPLATE_TEXT = {
    name: 'System Default Ticket Form',
    description: 'Protected fallback form used when a department or category has no active template assignment.',
} as const;

/** Stored by the GLPI importer on the form it creates. */
export const IMPORTED_FORM_DESCRIPTION = 'The system form with the custom ticket fields imported from GLPI.';

export const BUILT_IN_FIELD_TEXT: Record<BuiltInTicketField, BuiltInFieldText> = {
    TITLE: { label: 'Title', placeholder: 'Brief summary of your request', helpText: null },
    DESCRIPTION: { label: 'Description', placeholder: 'Provide as much detail as possible', helpText: null },
    PRIORITY: { label: 'Priority', placeholder: null, helpText: null },
    SEVERITY: { label: 'Severity', placeholder: null, helpText: null },
    ATTACHMENTS: { label: 'Attachments', placeholder: null, helpText: 'Up to five files, 10 MB each.' },
    TAGS: { label: 'Tags', placeholder: null, helpText: null },
};

/** Shown under priority and severity when the form does not define its own help text. */
const FALLBACK_HELP: Partial<Record<BuiltInTicketField, string>> = {
    PRIORITY: 'How quickly this needs to be handled.',
    SEVERITY: 'How serious the impact is, whatever the urgency.',
};

type Translate = (key: string, values?: Record<string, string | number>) => string;
type FieldText = { builtIn: BuiltInTicketField | null } & BuiltInFieldText;

/**
 * Text to display for a field. Built-in fields follow the reader's language as long as the stored
 * text is still the one CompDesk shipped; wording an organization wrote itself is shown as written.
 * Stored labels, keys and values are never changed.
 */
export function localizedFieldText(field: FieldText, t: Translate): BuiltInFieldText {
    if (!field.builtIn) return { label: field.label, placeholder: field.placeholder, helpText: field.helpText };
    const shipped = BUILT_IN_FIELD_TEXT[field.builtIn];
    const fallbackHelp = FALLBACK_HELP[field.builtIn];
    return {
        label: field.label === shipped.label ? t(shipped.label) : field.label,
        placeholder: field.placeholder !== null && field.placeholder === shipped.placeholder ? t(field.placeholder) : field.placeholder,
        helpText: field.helpText
            ? (field.helpText === shipped.helpText ? t(field.helpText) : field.helpText)
            : fallbackHelp ? t(fallbackHelp) : null,
    };
}

export function usesShippedLabel(field: { builtIn: BuiltInTicketField | null; label: string }): boolean {
    return Boolean(field.builtIn && field.label === BUILT_IN_FIELD_TEXT[field.builtIn].label);
}

/** Name and description of a template; only text that CompDesk wrote itself is translated. */
export function localizedTemplateText(
    template: { name: string; description?: string | null; isSystemDefault?: boolean },
    t: Translate,
): { name: string; description: string | null } {
    const description = template.description ?? null;
    if (!template.isSystemDefault) return { name: template.name, description: description === IMPORTED_FORM_DESCRIPTION ? t(description) : description };
    return {
        name: template.name === SYSTEM_DEFAULT_TEMPLATE_TEXT.name ? t(template.name) : template.name,
        description: description === SYSTEM_DEFAULT_TEMPLATE_TEXT.description ? t(description) : description,
    };
}
