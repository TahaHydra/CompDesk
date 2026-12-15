'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
    AlertCircle,
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    Clock,
    Flame,
    Hourglass,
    Link as LinkIcon,
    Plus,
    Ticket,
    TrendingUp,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/layout/page-header';
import { useBranding } from '@/components/providers/branding-provider';
import { useLanguage } from '@/components/providers/language-provider';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { PriorityBadge, StatusBadge } from '@/components/tickets/ticket-badges';
import { AssigneeSummary } from '@/components/tickets/assignee-summary';
import { PersonName } from '@/components/people/person-name';
import type { DashboardLink } from '@/lib/dashboard-links';

interface RecentTicket {
    id: string;
    key: string;
    title: string;
    status: string;
    priority: string | null;
    severity?: string | null;
    createdAt: string;
    slaBreached?: boolean;
    requester?: { id: string; name: string } | null;
    assignments?: Array<{ user: { id: string; name: string } }>;
}

interface DashboardData {
    /** `open` counts new tickets and tickets in progress together. */
    stats: { total: number; new: number; open: number; pending: number; resolved: number; urgent: number; escalated: number };
    recentTickets: RecentTicket[];
    customLinks: DashboardLink[];
    ticketView: 'my' | 'queue' | 'all';
}

export default function DashboardPage() {
    const branding = useBranding();
    const { t, language } = useLanguage();
    const { mode } = useStatusMode();
    const { data, isLoading, error, refetch } = useQuery<DashboardData>({
        queryKey: ['dashboard-stats'],
        queryFn: async () => {
            const response = await fetch('/api/dashboard/stats');
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to fetch dashboard');
            if (!payload.stats || !['total', 'new', 'open', 'pending', 'resolved', 'urgent', 'escalated'].every((key) => typeof payload.stats[key] === 'number') || !Array.isArray(payload.recentTickets) || !Array.isArray(payload.customLinks)) throw new Error('The server returned an invalid dashboard');
            return payload;
        },
    });

    if (error && !data) return <div role="alert" className="rounded-lg border p-6">{error instanceof Error ? t(error.message) : t('Request failed')}<Button className="ml-3" onClick={() => void refetch()}>{t('Try again')}</Button></div>;

    const stats = data?.stats ?? { total: 0, new: 0, open: 0, pending: 0, resolved: 0, urgent: 0, escalated: 0 };
    const recentTickets = data?.recentTickets ?? [];
    const customLinks = data?.customLinks ?? [];
    const ticketView = data?.ticketView ?? 'my';
    const ticketHref = (filters = '') => `/tickets?view=${ticketView}${filters}`;
    const standard = mode === 'standard';
    const statCards = [
        { label: t('Total Tickets'), value: stats.total, icon: Ticket, className: 'text-primary', href: ticketHref() },
        ...(standard ? [
            { label: t('New tickets'), value: stats.new, icon: AlertCircle, className: 'text-sky-700 dark:text-sky-300', href: ticketHref('&status=NEW') },
            { label: t('In progress'), value: stats.open - stats.new, icon: Hourglass, className: 'text-violet-700 dark:text-violet-300', href: ticketHref('&status=OPEN') },
        ] : [
            { label: t('Open'), value: stats.open, icon: AlertCircle, className: 'text-sky-700 dark:text-sky-300', href: ticketHref('&status=NEW,OPEN') },
        ]),
        { label: t('Pending'), value: stats.pending, icon: Clock, className: 'text-amber-700 dark:text-amber-300', href: ticketHref('&status=pending') },
        { label: t('Resolved'), value: stats.resolved, icon: CheckCircle2, className: 'text-emerald-700 dark:text-emerald-300', href: ticketHref('&status=RESOLVED,CLOSED') },
        ...(standard ? [] : [{ label: t('Urgent'), value: stats.urgent, icon: Flame, className: 'text-rose-700 dark:text-rose-300', href: ticketHref('&priority=URGENT&status=NEW,OPEN,PENDING_USER,PENDING_AGENT') }]),
    ];
    const dateFormatter = new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', { dateStyle: 'short' });

    return (
        <div className="space-y-8">
            {error ? <div role="alert" className="rounded-lg border p-4">{error instanceof Error ? t(error.message) : t('Request failed')}<Button className="ml-3" onClick={() => void refetch()}>{t('Try again')}</Button></div> : null}
            <PageHeader eyebrow={t('Overview')} title={t('Dashboard')} description={t('A snapshot of activity across {name}', { name: branding.shortApplicationName })}>
                <Button asChild><Link href="/tickets/new"><Plus className="mr-2 h-4 w-4" />{t('New Ticket')}</Link></Button>
            </PageHeader>

            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
                {statCards.map((stat, index) => (
                    <Link key={stat.label} href={stat.href} className="animate-rise" style={{ '--i': index } as React.CSSProperties}>
                        <Card className="group h-full border shadow-sm transition-colors hover:border-primary/40">
                            <CardContent className="p-4 sm:p-5">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="min-w-0"><p className="truncate text-xs font-medium text-muted-foreground sm:text-sm">{t(stat.label)}</p><p className={`mt-1 text-2xl font-bold tabular-nums sm:text-3xl ${stat.className}`}>{isLoading ? <span className="inline-block h-7 w-10 animate-pulse rounded bg-muted align-middle" /> : stat.value}</p></div>
                                    <div className="shrink-0 rounded-lg border bg-muted/40 p-2.5"><stat.icon className={`h-5 w-5 ${stat.className}`} /></div>
                                </div>
                            </CardContent>
                        </Card>
                    </Link>
                ))}
            </div>

            {customLinks.length ? (
                <section className="space-y-4">
                    <h2 className="flex items-center gap-2 text-lg font-semibold"><LinkIcon className="h-5 w-5 text-primary" />{t('Quick Links')}</h2>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        {customLinks.map((link) => {
                            const content = <Card className="h-full border shadow-sm transition-colors hover:border-primary/45"><CardContent className="flex items-center gap-3 p-4"><div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/35">{link.iconUrl ? <Image src={link.iconUrl} alt="" width={32} height={32} className="h-8 w-8 object-contain" unoptimized /> : <LinkIcon className="h-4 w-4 text-muted-foreground" />}</div><p className="min-w-0 flex-1 truncate text-sm font-medium">{link.title}</p><ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" /></CardContent></Card>;
                            if (link.type === 'ticket_form') {
                                const params = new URLSearchParams({ queueId: link.queueId });
                                if (link.categoryId) params.set('categoryId', link.categoryId);
                                return <Link href={`/tickets/new?${params}`} key={`ticket_form:${link.queueId}:${link.categoryId ?? ''}`} className="group block">{content}</Link>;
                            }
                            return <a href={link.url} target="_blank" rel="noopener noreferrer" key={`external:${link.url}`} className="group block">{content}</a>;
                        })}
                    </div>
                </section>
            ) : null}

            <Card className="border shadow-sm">
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="flex items-center gap-2 text-lg"><TrendingUp className="h-5 w-5 text-primary" />{t('Recent Activity')}</CardTitle>
                    <Button asChild variant="ghost" size="sm" className="text-primary"><Link href="/tickets">{t('View all')}<ArrowRight className="ml-1 h-3.5 w-3.5" /></Link></Button>
                </CardHeader>
                <CardContent className="px-0 pb-0">
                    {isLoading ? (
                        <div className="space-y-2 px-4 pb-4">{Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-11 animate-pulse rounded-lg bg-muted/60" />)}</div>
                    ) : !recentTickets.length ? (
                        <div className="flex flex-col items-center justify-center py-12 text-center"><div className="mb-4 rounded-full border bg-muted/40 p-4"><Ticket className="h-7 w-7 text-muted-foreground" /></div><p className="text-lg font-medium">{t('No tickets yet')}</p><p className="mt-1 text-sm text-muted-foreground">{t('Create your first ticket to get started')}</p><Button asChild size="sm" className="mt-4"><Link href="/tickets/new"><Plus className="mr-2 h-3.5 w-3.5" />{t('Create Ticket')}</Link></Button></div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead><tr className="border-b bg-muted/35"><Header>{t('ID')}</Header><Header>{t('Title')}</Header><Header className="hidden md:table-cell">{t('Requester')}</Header><Header className="hidden lg:table-cell">{t('Assignee')}</Header><Header>{t('Status')}</Header><Header className="hidden sm:table-cell">{t('Priority')}</Header><Header className="hidden lg:table-cell">{t('Date')}</Header></tr></thead>
                                <tbody className="divide-y">
                                    {recentTickets.map((ticket) => (
                                        <tr key={ticket.id} className="transition-colors hover:bg-muted/30">
                                            <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-muted-foreground">{ticket.key}{ticket.slaBreached ? <AlertTriangle className="ml-1 inline h-3 w-3 text-destructive" /> : null}</td>
                                            <td className="max-w-[200px] px-4 py-3 font-medium"><Link href={`/tickets/${ticket.id}`} className="block truncate rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">{ticket.title}</Link></td>
                                            <td className="hidden px-4 py-3 text-muted-foreground md:table-cell"><PersonName person={ticket.requester} ticketId={ticket.id} /></td>
                                            <td className="hidden px-4 py-3 lg:table-cell"><AssigneeSummary assignees={(ticket.assignments ?? []).map((assignment) => assignment.user)} ticketId={ticket.id} /></td>
                                            <td className="px-4 py-3"><StatusBadge value={ticket.status} /></td>
                                            <td className="hidden px-4 py-3 sm:table-cell"><PriorityBadge value={ticket.priority} /></td>
                                            <td className="hidden whitespace-nowrap px-4 py-3 text-xs text-muted-foreground lg:table-cell">{dateFormatter.format(new Date(ticket.createdAt))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

function Header({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return <th className={`px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground ${className}`}>{children}</th>;
}
