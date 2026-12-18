import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { statusAccent } from '@/components/tickets/status-accent';
import { formatTicketValue } from '@/lib/ticket-display';
import { ACTIVE_STATUSES, activeTotal, ticketListHref, type ActiveCounts } from '@/lib/statistics';
import type { TicketView } from '@/lib/ticket-search';

const classicStatuses = {
    NEW: 'New',
    OPEN: 'Open',
    PENDING_USER: 'Waiting for requester',
    PENDING_AGENT: 'Waiting for agent',
};

type Row = { status: keyof ActiveCounts | 'pending'; label: string; color: string; count: number };

export function ActiveTickets({ active, view, queueId, assigneeId }: {
    active: ActiveCounts; view: TicketView; queueId?: string; assigneeId?: string;
}) {
    const { t, language } = useLanguage();
    const { mode, colors } = useStatusMode();
    const color = (status: keyof ActiveCounts) => 'bg-current ' + statusAccent(status, mode, colors);
    const number = new Intl.NumberFormat(language).format;
    const total = activeTotal(active);
    const rows: Row[] = mode === 'standard' ? [
        { status: 'NEW', label: formatTicketValue('NEW', language, mode), color: color('NEW'), count: active.NEW },
        { status: 'OPEN', label: formatTicketValue('OPEN', language, mode), color: color('OPEN'), count: active.OPEN },
        { status: 'pending', label: formatTicketValue('PENDING_USER', language, mode), color: color('PENDING_USER'), count: active.PENDING_USER + active.PENDING_AGENT },
    ] : ACTIVE_STATUSES.map((status) => ({ status, label: t(classicStatuses[status]), color: color(status), count: active[status] }));
    function href(status: Row['status'] | 'active') {
        return ticketListHref(view, status, queueId) + (assigneeId ? '&assigneeId=' + encodeURIComponent(assigneeId) : '');
    }
    return (
        <Card>
            <CardHeader className="pb-3">
                <CardTitle>{t(assigneeId ? 'Assigned to me' : 'Active tickets')}</CardTitle>
                <p className="text-sm text-muted-foreground">{t('Current status across all dates')}</p>
            </CardHeader>
            <CardContent>
                <Link className="group flex items-center justify-between gap-3 rounded-md py-2 text-primary hover:underline"
                    href={href('active')}>
                    <span className="text-2xl font-bold tabular-nums">{number(total)}</span>
                    <span className="inline-flex items-center gap-1 text-sm font-medium">{t('View all')}<ArrowRight className="h-4 w-4" /></span>
                </Link>
                <div className="mb-4 mt-2 flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                    {rows.map(({ status, color, count }) => (
                        <span key={status} className={color} style={{ flex: count }} />
                    ))}
                </div>
                <div className="divide-y">
                    {rows.map(({ status, label, color, count }) => (
                        <Link key={status} href={href(status)}
                            className="flex items-center gap-3 py-3 text-sm hover:text-primary hover:underline">
                            <span className={'h-2.5 w-2.5 shrink-0 rounded-full ' + color} />
                            {label}
                            <span className="ml-auto font-semibold tabular-nums">{number(count)}</span>
                        </Link>
                    ))}
                </div>
            </CardContent>
        </Card>
    );
}
