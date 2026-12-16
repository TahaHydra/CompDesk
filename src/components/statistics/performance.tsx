import { CheckCircle2, MessagesSquare, Send, Timer } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { EmptyState } from '@/components/ui/empty-state';
import { durationLabel, type PerformanceReport } from '@/lib/statistics';
import { ActiveTickets } from './active-tickets';
import { ActivityChart } from './activity-chart';
import { AgentComparison, type AgentPaging } from './agent-comparison';
import { Metric } from './metric';

export function Performance({ data, queueId, paging }: { data: PerformanceReport; queueId?: string; paging: AgentPaging }) {
    const { t, language } = useLanguage();
    const number = new Intl.NumberFormat(language).format;
    const sample = (count: number) => count ? t('Sample size · {count}', { count: number(count) }) : t('No recorded times');
    const agent = data.agents[0];
    if (!agent && data.report === 'personal') return <EmptyState>{t('No agents in this scope.')}</EmptyState>;

    return (
        <>
            {data.report === 'personal' ? (
                <>
                    <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                        <Metric icon={Send} title={t('Public replies')} value={number(agent.replies)} note={t('Tickets answered · {count}', { count: number(agent.answered) })} />
                        <Metric icon={CheckCircle2} title={t('Tickets resolved')} value={number(agent.resolved)} note={t('Resolved by you')} />
                        <Metric icon={MessagesSquare} title={t('Median first reply')} value={durationLabel(agent.responseSeconds, language)} note={sample(agent.responses)} />
                        <Metric icon={Timer} title={t('Median resolution time')} value={durationLabel(agent.resolutionSeconds, language)} note={sample(agent.resolutions)} />
                    </div>
                    <div className="grid gap-5 xl:grid-cols-3">
                        <ActivityChart buckets={data.buckets} monthly={data.monthly} personal />
                        <ActiveTickets active={agent.active} view={data.view} queueId={queueId} assigneeId={agent.id} />
                    </div>
                </>
            ) : (
                // Reset saved selections if a refreshed report changes who is visible.
                <AgentComparison key={data.pagination?.rosterVersion} data={data} {...paging} />
            )}
            <details className="text-sm text-muted-foreground">
                <summary className="w-fit cursor-pointer font-medium hover:text-foreground">{t('How are these figures calculated?')}</summary>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Public replies exclude deleted comments, internal notes and replies on your own requests. Each agent’s first reply time starts when the ticket was created.')}</p>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Only the last recorded resolver gets credit. Reopened and withdrawn tickets do not count as resolved. Medians use valid times for events in this period.')}</p>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Active work includes all current assignments, regardless of date. Shared tickets count for each assignee. Reports use the current department of each ticket.')}</p>
                <p className="mt-2 max-w-3xl leading-relaxed">{t('Periods are counted in whole days, from midnight to midnight in universal time (UTC).')}</p>
            </details>
        </>
    );
}
