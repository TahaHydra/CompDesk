import type { AppLanguage } from '@/lib/i18n';
import { isPriority, isSeverity } from '@/lib/ticket-levels';
import type { StatusMode } from '@/lib/ticket-statuses';

type Localized = Record<AppLanguage, string>;

// Labels for one ticket. Filters and statistics use their own plural wording.
const STANDARD_STATUS_LABELS: Record<string, Localized> = {
    NEW: { en: 'New', fr: 'Nouveau' },
    OPEN: { en: 'In progress (assigned)', fr: 'En cours (Attribué)' },
    PENDING_USER: { en: 'Pending', fr: 'En attente' },
    PENDING_AGENT: { en: 'Pending', fr: 'En attente' },
    RESOLVED: { en: 'Resolved', fr: 'Résolu' },
    CLOSED: { en: 'Closed', fr: 'Clos' },
    WITHDRAWN: { en: 'Withdrawn', fr: 'Retiré' },
};

const CLASSIC_STATUS_LABELS: Record<string, Localized> = {
    NEW: { en: 'New', fr: 'Nouveau' },
    OPEN: { en: 'Open', fr: 'Ouvert' },
    PENDING_USER: { en: 'Pending User', fr: 'En attente de l’utilisateur' },
    PENDING_AGENT: { en: 'Pending Agent', fr: 'En attente de l’agent' },
    RESOLVED: { en: 'Resolved', fr: 'Résolu' },
    CLOSED: { en: 'Closed', fr: 'Fermé' },
    WITHDRAWN: { en: 'Withdrawn', fr: 'Retiré' },
};

const PRIORITY_LABELS: Record<string, Localized> = {
    LOW: { en: 'Low', fr: 'Faible' },
    NORMAL: { en: 'Normal', fr: 'Normale' },
    HIGH: { en: 'High', fr: 'Haute' },
    URGENT: { en: 'Urgent', fr: 'Urgente' },
};

const SEVERITY_LABELS: Record<string, Localized> = {
    S1: { en: 'S1 · Critical', fr: 'S1 · Critique' },
    S2: { en: 'S2 · Major', fr: 'S2 · Élevée' },
    S3: { en: 'S3 · Moderate', fr: 'S3 · Modérée' },
    S4: { en: 'S4 · Minor', fr: 'S4 · Mineure' },
};

const ROLE_LABELS: Record<string, Localized> = {
    USER: { en: 'Requester', fr: 'Demandeur' },
    AGENT: { en: 'Agent', fr: 'Agent' },
    ADMIN: { en: 'Department admin', fr: 'Administrateur de département' },
    SUPER_ADMIN: { en: 'Super Admin', fr: 'Super administrateur' },
};

function normalizeTicketValue(value: string) {
    return value.trim().toUpperCase().replace(/[\s-]+/g, '_');
}

/** Readable name of a stored status, priority or severity. Unknown values are returned unchanged. */
export function formatTicketValue(value: string, language: AppLanguage = 'en', mode: StatusMode = 'classic') {
    const normalized = normalizeTicketValue(value);
    const label = PRIORITY_LABELS[normalized] ?? SEVERITY_LABELS[normalized] ?? (mode === 'standard' ? STANDARD_STATUS_LABELS : CLASSIC_STATUS_LABELS)[normalized];
    return label ? label[language] : value;
}

export function formatRole(role: string, language: AppLanguage = 'en') {
    return ROLE_LABELS[role]?.[language] ?? role;
}

/** Label for an option of a form field: built-in levels are localized, organization options are shown as written. */
export function formatFieldOption(field: { builtIn: string | null }, option: string, language: AppLanguage) {
    if (field.builtIn === 'PRIORITY' && isPriority(option)) return PRIORITY_LABELS[option][language];
    if (field.builtIn === 'SEVERITY' && isSeverity(option)) return SEVERITY_LABELS[option][language];
    return option;
}

export function getStatusBadgeClass(value: string) {
    const normalized = normalizeTicketValue(value);
    return CLASSIC_STATUS_LABELS[normalized] ? `status-${normalized.toLowerCase()}` : '';
}
