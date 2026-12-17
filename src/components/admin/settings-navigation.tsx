'use client';

import {
    CircleDot, Flag, Globe2, Hash, Link as LinkIcon, Lock, Mail, Palette, Package, RefreshCw, Send, Shield, Users, Webhook, KeyRound, ToggleLeft,
    type LucideIcon,
} from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { cn } from '@/lib/utils';

export const SETTINGS_GROUPS = [
    {
        label: 'General',
        sections: [
            { id: 'branding', label: 'Branding', icon: Palette },
            { id: 'language', label: 'Language', icon: Globe2 },
            { id: 'statuses', label: 'Ticket statuses', icon: CircleDot },
            { id: 'levels', label: 'Priority and severity', icon: Flag },
            { id: 'numbering', label: 'Ticket numbering', icon: Hash },
            { id: 'links', label: 'Quick Links', icon: LinkIcon },
            { id: 'features', label: 'Features', icon: ToggleLeft },
        ],
    },
    {
        label: 'Security and privacy',
        sections: [
            { id: 'security', label: 'Security', icon: Lock },
            { id: 'sso', label: 'Single sign-on', icon: Shield },
            { id: 'privacy', label: 'Privacy', icon: Users },
        ],
    },
    {
        label: 'Email and notifications',
        sections: [
            { id: 'smtp', label: 'Email Delivery', icon: Mail },
            { id: 'emails', label: 'Email Notifications', icon: Send },
        ],
    },
    {
        label: 'Integrations',
        sections: [
            { id: 'api', label: 'API Clients', icon: KeyRound },
            { id: 'webhooks', label: 'Webhooks', icon: Webhook },
        ],
    },
    {
        label: 'Maintenance',
        sections: [
            { id: 'updates', label: 'Updates', icon: RefreshCw },
            { id: 'demo', label: 'Demo data', icon: Package },
        ],
    },
] as const satisfies ReadonlyArray<{ label: string; sections: ReadonlyArray<{ id: string; label: string; icon: LucideIcon }> }>;

export type SettingsSectionId = (typeof SETTINGS_GROUPS)[number]['sections'][number]['id'];

const SECTION_IDS: readonly string[] = SETTINGS_GROUPS.flatMap((group) => group.sections.map((section) => section.id));

/** Section named by `?tab=`, or Branding for a missing or unknown value. */
export function parseSettingsSection(value: string | null): SettingsSectionId {
    return value && SECTION_IDS.includes(value) ? value as SettingsSectionId : 'branding';
}

/** Grouped links beside the content on desktop, one grouped select on smaller screens. */
export function SettingsNavigation({ current, onSelect }: { current: SettingsSectionId; onSelect: (section: SettingsSectionId) => void }) {
    const { t } = useLanguage();
    return (
        <>
            <div className="lg:hidden">
                <label htmlFor="settings-section" className="sr-only">{t('Settings section')}</label>
                <select
                    id="settings-section"
                    value={current}
                    onChange={(event) => onSelect(parseSettingsSection(event.target.value))}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    {SETTINGS_GROUPS.map((group) => (
                        <optgroup key={group.label} label={t(group.label)}>
                            {group.sections.map((section) => <option key={section.id} value={section.id}>{t(section.label)}</option>)}
                        </optgroup>
                    ))}
                </select>
            </div>
            <nav aria-label={t('Settings sections')} className="hidden space-y-3 lg:sticky lg:top-0 lg:block lg:self-start">
                {SETTINGS_GROUPS.map((group) => (
                    <div key={group.label}>
                        <p className="mb-1 px-2.5 text-xs font-medium text-muted-foreground">{t(group.label)}</p>
                        <ul className="space-y-0.5">
                            {group.sections.map((section) => {
                                const active = section.id === current;
                                return (
                                    <li key={section.id}>
                                        <a
                                            href={`?tab=${section.id}`}
                                            aria-current={active ? 'page' : undefined}
                                            onClick={(event) => {
                                                // Opening in a new tab or window keeps working.
                                                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                                event.preventDefault();
                                                onSelect(section.id);
                                            }}
                                            className={cn(
                                                'group flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                                active ? 'bg-primary/10 text-primary' : 'text-foreground/90 hover:bg-accent hover:text-accent-foreground'
                                            )}
                                        >
                                            <section.icon strokeWidth={1.75} className={cn('h-4 w-4 shrink-0', !active && 'text-muted-foreground group-hover:text-accent-foreground')} aria-hidden="true" />{t(section.label)}
                                        </a>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                ))}
            </nav>
        </>
    );
}
