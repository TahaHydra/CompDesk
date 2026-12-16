import type { ReactNode } from 'react';
import { Inbox, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** What a list shows when it has nothing to list: an icon, one sentence and, if it helps, one action. */
export function EmptyState({ icon: Icon = Inbox, title, children, action, className }: {
    icon?: LucideIcon;
    /** A short heading, for a page that has never held anything. */
    title?: string;
    children: ReactNode;
    action?: ReactNode;
    className?: string;
}) {
    return (
        <div className={cn('flex flex-col items-center justify-center rounded-lg border bg-card px-4 py-12 text-center', className)}>
            <Icon className="mb-3 h-8 w-8 text-muted-foreground" aria-hidden="true" />
            {title ? <p className="mb-1 text-base font-semibold">{title}</p> : null}
            <p className="max-w-md text-sm text-muted-foreground">{children}</p>
            {action ? <div className="mt-4">{action}</div> : null}
        </div>
    );
}
