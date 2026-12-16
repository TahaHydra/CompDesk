import Link from 'next/link';
import { cn } from '@/lib/utils';

/** Looks like `Tabs`, for choices that each have their own address. */
export function SegmentedLinks({ label, items, className }: {
    label: string;
    items: Array<{ key: string; href: string; label: string; active: boolean; scroll?: boolean; replace?: boolean }>;
    className?: string;
}) {
    return (
        <nav aria-label={label} className={cn('inline-flex max-w-full flex-wrap items-center gap-1 rounded-md bg-muted p-1 text-sm font-medium text-muted-foreground', className)}>
            {items.map((item) => (
                <Link key={item.key} href={item.href} scroll={item.scroll} replace={item.replace} aria-current={item.active ? 'page' : undefined}
                    className={cn('inline-flex min-h-7 min-w-0 items-center justify-center rounded-sm px-3 py-1 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-9',
                        item.active ? 'bg-background text-foreground shadow-sm' : 'hover:text-foreground')}>
                    {item.label}
                </Link>
            ))}
        </nav>
    );
}
