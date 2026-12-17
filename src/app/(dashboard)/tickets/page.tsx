'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Plus, Search, Ticket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { FilterInput, TicketFiltersButton } from '@/components/tickets/ticket-filters';
import { TicketQuickFilters } from '@/components/tickets/quick-filters';
import { TicketTable } from '@/components/tickets/ticket-table';
import { useMyTeams } from '@/components/tickets/team-sharing';
import { useTicketList } from '@/components/tickets/use-ticket-list';
import { broadestView, ticketColumns } from '@/lib/ticket-list';

export default function TicketsPage() {
    const { t } = useLanguage();
    const list = useTicketList({
        path: '/tickets',
        defaultOrder: { column: 'createdAt', direction: 'desc' },
        // A search looks everywhere this person may look, unless they chose a scope.
        defaultView: (role, filters) => filters.search ? broadestView(role) : 'my',
    });
    const widest = broadestView(list.role);
    const columns = ticketColumns(list.role, list.view);
    const { data: mine } = useMyTeams(list.role === 'USER');
    const { change } = list;
    // A remembered team list goes back to one's own tickets once no team opens any.
    const teamListGone = mine?.seesTickets === false && list.view === 'team';
    useEffect(() => { if (teamListGone) change({ view: null }); }, [change, teamListGone]);
    const tabs = [{ value: 'my', label: t('My Tickets') }];
    if (widest === 'all') {
        if (list.role !== 'SUPER_ADMIN') tabs.push({ value: 'queue', label: t('Departments') });
        tabs.push({ value: 'all', label: t('All permitted') });
    } else if (mine?.seesTickets) {
        tabs.push({ value: 'team', label: t('My team') });
    }
    const selected = tabs.some((tab) => tab.value === list.view) ? list.view : widest;
    const table = (
        <>
            <TicketQuickFilters list={list} />
            <TicketTable list={list} columns={columns} departments />
        </>
    );
    const scope: string | undefined = list.result.data?.scope?.label;

    return (
        <div className="space-y-6">
            <PageHeader icon={Ticket} title={t('Tickets')} description={[t(list.pagination.total === 1 ? '{count} ticket total' : '{count} tickets total', { count: list.pagination.total }), scope && t(scope)].filter(Boolean).join(' · ')}>
                <Button asChild className="gap-2"><Link href="/tickets/new"><Plus className="h-4 w-4" /> {t('New Ticket')}</Link></Button>
            </PageHeader>
            <Tabs asChild value={selected} onValueChange={(view) => list.change({ view })}>
                <Card className="overflow-hidden">
                    <div className="flex flex-col gap-2 border-b p-3 md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-3">
                        {tabs.length > 1 ? (
                            <TabsList aria-label={t('Tickets')} className="h-auto max-md:h-auto flex-wrap">
                                {tabs.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
                            </TabsList>
                        ) : null}
                        <div className="flex min-w-0 items-center gap-2 md:ml-auto">
                            <div className="relative min-w-0 flex-1 md:w-64 lg:w-80">
                                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                                <FilterInput aria-label={t('Search tickets')} title={t('Key, title, people, tags, category…')} placeholder={t('Search…')} value={list.filters.search} onChange={(search) => list.change({ search })} className="pl-9" />
                            </div>
                            <TicketFiltersButton list={list} columns={columns} />
                        </div>
                    </div>
                    {tabs.length > 1 ? tabs.map(({ value }) => (
                        <TabsContent key={value} value={value} className="mt-0 focus-visible:ring-inset">{table}</TabsContent>
                    )) : table}
                </Card>
            </Tabs>
        </div>
    );
}
