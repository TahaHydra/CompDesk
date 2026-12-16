import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { TabTitle } from '@/components/layout/page-title';
import { cn } from '@/lib/utils';

/** The main title of a page, wherever it stands. */
export const PAGE_TITLE = 'text-2xl font-bold tracking-tight sm:text-3xl';

interface PageHeaderProps {
    title: string;
    description?: ReactNode;
    icon: LucideIcon;
    /** Right-aligned actions: at most one primary and one secondary. */
    children?: ReactNode;
    className?: string;
}

/** Every page opens with this: an icon, the title, one line of description and the main action. */
export function PageHeader({ title, description, icon: Icon, children, className }: PageHeaderProps) {
    return (
        <div className={cn('flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between', className)}>
            <TabTitle title={title} />
            <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary" aria-hidden="true"><Icon className="h-5 w-5" /></span>
                <div className="min-w-0">
                    <h1 className={PAGE_TITLE}>{title}</h1>
                    {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
                </div>
            </div>
            {children ? <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div> : null}
        </div>
    );
}
