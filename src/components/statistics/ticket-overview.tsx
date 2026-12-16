import { CheckCircle2, MessagesSquare, Ticket, Timer } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { ActiveTickets } from './active-tickets';
import { durationLabel, type Overview } from '@/lib/statistics';
import { ActivityChart } from './activity-chart';
import { Metric } from './metric';

export function TicketOverview({ data, queueId }: { data: Overview; queueId?: string }) {
    const { t, language } = useLanguage();
    const number = new Intl.NumberFormat(language).format;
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
                <ActivityChart buckets={data.buckets} monthly={data.monthly} />
                <ActiveTickets active={data.active} view={data.view} queueId={queueId} />
            </div>
            <details className="text-sm text-muted-foreground">
                <summary className="w-fit cursor-pointer font-medium hover:text-foreground">{t('How are these figures calculated?')}</summary>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('We count each ticket on its creation date and its latest resolution date, using the closure date if needed. Reopened tickets count again only once resolved. Withdrawn tickets are excluded.')}</p>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Times run from creation to the first public staff reply or resolution recorded by CompDesk in this period. Medians use only valid timestamps and include nights and weekends.')}</p>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Periods are counted in whole days, from midnight to midnight in universal time (UTC).')}</p>
            </details>
        </>
    );
}
