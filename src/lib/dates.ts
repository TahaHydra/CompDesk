import type { AppLanguage } from '@/lib/i18n';

export function dateLocale(language: AppLanguage) {
    return language === 'fr' ? 'fr-FR' : 'en-GB';
}

export function formatDate(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleDateString(dateLocale(language));
}

export function formatDateTime(value: string | Date, language: AppLanguage) {
    return new Date(value).toLocaleString(dateLocale(language));
}
