import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ACTIVE_STATUSES, activeTotal, ticketListHref, type ActiveCounts } from '@/lib/statistics';
import type { TicketView } from '@/lib/ticket-search';

const statuses = {
    NEW: { label: 'New', color: 'bg-primary' },
    OPEN: { label: 'Open', color: 'bg-sky-500' },
    PENDING_USER: { label: 'Waiting for requester', color: 'bg-amber-500' },
    PENDING_AGENT: { label: 'Waiting for agent', color: 'bg-violet-500' },
};

export function ActiveTickets({ active, view, queueId, assigneeId }: {
    active: ActiveCounts; view: TicketView; queueId?: string; assigneeId?: string;
}) {
    const { t, language } = useLanguage();
    const number = new Intl.NumberFormat(language).format;
    const total = activeTotal(active);
    function href(status: keyof ActiveCounts | 'active') {
        return ticketListHref(view, status, queueId) + (assigneeId ? '&assigneeId=' + encodeURIComponent(assigneeId) : '');
    }
    return (
        <Card>
            <CardHeader className="pb-3">
                <CardTitle className="text-lg">{t(assigneeId ? 'Assigned to me' : 'Active tickets')}</CardTitle>
                <p className="text-sm text-muted-foreground">{t('Current status across all dates')}</p>
            </CardHeader>
            <CardContent>
                <Link className="group flex items-center justify-between gap-3 rounded-md py-2 text-primary hover:underline"
                    href={href('active')}>
                    <span className="text-3xl font-bold tabular-nums">{number(total)}</span>
                    <span className="inline-flex items-center gap-1 text-sm font-medium">{t('View all')}<ArrowRight className="h-4 w-4" /></span>
                </Link>
                <div className="mb-4 mt-2 flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                    {ACTIVE_STATUSES.map((status) => (
                        <span key={status} className={statuses[status].color} style={{ flex: active[status] }} />
                    ))}
                </div>
                <div className="divide-y">
                    {ACTIVE_STATUSES.map((status) => (
                        <Link key={status} href={href(status)}
                            className="flex items-center gap-3 py-3 text-sm hover:text-primary hover:underline">
                            <span className={'h-2.5 w-2.5 shrink-0 rounded-full ' + statuses[status].color} />
                            {t(statuses[status].label)}
                            <span className="ml-auto font-semibold tabular-nums">{number(active[status])}</span>
                        </Link>
                    ))}
                </div>
            </CardContent>
        </Card>
    );
}
