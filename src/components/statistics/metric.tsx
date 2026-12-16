import type { LucideIcon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';

export function Metric({ title, value, note, icon: Icon }: {
    title: string; value: string; note: string; icon: LucideIcon;
}) {
    return (
        <Card>
            <CardContent className="flex h-full flex-col p-4">
                <div className="flex flex-1 items-start justify-between gap-2 text-sm font-medium text-muted-foreground">
                    {title}<Icon aria-hidden className="hidden h-5 w-5 shrink-0 text-primary sm:block" />
                </div>
                <p className="mt-2 break-words text-2xl font-bold tabular-nums">{value}</p>
                <p className="mt-1 text-xs text-muted-foreground">{note}</p>
            </CardContent>
        </Card>
    );
}
