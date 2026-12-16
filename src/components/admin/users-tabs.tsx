'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLanguage } from '@/components/providers/language-provider';
import { cn } from '@/lib/utils';

/** Switches between accounts and teams. Shown only while teams are turned on. */
export function UsersTabs() {
    const { t } = useLanguage();
    const pathname = usePathname();
    return (
        <nav aria-label={t('Users and teams')} className="mb-6 flex gap-1 border-b">
            {[{ href: '/admin/users', label: t('Users') }, { href: '/admin/users/teams', label: t('Teams') }].map(({ href, label }) => {
                const active = pathname === href;
                return (
                    <Link key={href} href={href} aria-current={active ? 'page' : undefined}
                        className={cn('-mb-px rounded-t-sm border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                            active ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground')}>{label}</Link>
                );
            })}
        </nav>
    );
}
