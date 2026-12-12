import Link from 'next/link';
import { ArrowRight, CheckCircle2, MessagesSquare, Ticket, Timer } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ACTIVE_STATUSES, activeTotal, durationLabel, ticketListHref, type Overview } from '@/lib/statistics';
import { ActivityChart } from './activity-chart';
import { Metric } from './metric';

const statuses = {
    NEW: { label: 'New', color: 'bg-primary' },
    OPEN: { label: 'Open', color: 'bg-sky-500' },
    PENDING_USER: { label: 'Waiting for requester', color: 'bg-amber-500' },
    PENDING_AGENT: { label: 'Waiting for agent', color: 'bg-violet-500' },
};

export function TicketOverview({ data, queueId }: { data: Overview; queueId?: string }) {
    const { t, language } = useLanguage();
    const number = new Intl.NumberFormat(language).format;
    const total = activeTotal(data.active);
    const sample = (count: number) => count ? t('Sample size · {count}', { count: number(count) }) : t('No recorded times');
    return (
        <>
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                <Metric icon={Ticket} title={t('Tickets received')} value={number(data.received)} note={t('Created in this period')} />
                <Metric icon={CheckCircle2} title={t('Tickets resolved')} value={number(data.resolved)} note={t('Includes earlier requests')} />
                <Metric icon={MessagesSquare} title={t('Median first reply')} value={durationLabel(data.responseSeconds, language)} note={sample(data.responses)} />
                <Metric icon={Timer} title={t('Median resolution time')} value={durationLabel(data.resolutionSeconds, language)} note={sample(data.resolutions)} />
            </div>

            <div className="grid gap-5 xl:grid-cols-3">
                <ActivityChart buckets={data.buckets} />
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-lg">{t('Active tickets')}</CardTitle>
                        <p className="text-sm text-muted-foreground">{t('Current status across all dates')}</p>
                    </CardHeader>
                    <CardContent>
                        <Link className="group flex items-center justify-between gap-3 rounded-md py-2 text-primary hover:underline"
                            href={ticketListHref(data.view, 'active', queueId)}>
                            <span className="text-3xl font-bold tabular-nums">{number(total)}</span>
                            <span className="inline-flex items-center gap-1 text-sm font-medium">{t('View all')}<ArrowRight className="h-4 w-4" /></span>
                        </Link>
                        <div className="mb-4 mt-2 flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                            {ACTIVE_STATUSES.map((status) => (
                                <span key={status} className={statuses[status].color} style={{ flex: data.active[status] }} />
                            ))}
                        </div>
                        <div className="divide-y">
                            {ACTIVE_STATUSES.map((status) => (
                                <Link key={status} href={ticketListHref(data.view, status, queueId)}
                                    className="flex items-center gap-3 py-3 text-sm hover:text-primary hover:underline">
                                    <span className={'h-2.5 w-2.5 shrink-0 rounded-full ' + statuses[status].color} />
                                    {t(statuses[status].label)}
                                    <span className="ml-auto font-semibold tabular-nums">{number(data.active[status])}</span>
                                </Link>
                            ))}
                        </div>
                    </CardContent>
                </Card>
            </div>
            <details className="text-sm text-muted-foreground">
                <summary className="w-fit cursor-pointer font-medium hover:text-foreground">{t('How are these figures calculated?')}</summary>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('We count each ticket on its creation date and its latest resolution date, using the closure date if needed. Reopened tickets count again only once resolved. Withdrawn tickets are excluded.')}</p>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Times run from creation to the first public staff reply or resolution recorded by CompDesk in this period. Medians use only valid timestamps and include nights and weekends.')}</p>
            </details>
        </>
    );
}
