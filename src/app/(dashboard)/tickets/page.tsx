'use client';

import Link from 'next/link';
import { Plus, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { FilterInput, TicketFiltersButton } from '@/components/tickets/ticket-filters';
import { TicketTable } from '@/components/tickets/ticket-table';
import { useTicketList } from '@/components/tickets/use-ticket-list';
import { broadestView, type TicketSort } from '@/lib/ticket-list';

const STAFF_COLUMNS: TicketSort[] = ['key', 'title', 'department', 'requester', 'assignee', 'status', 'priority', 'createdAt'];
const REQUESTER_COLUMNS = STAFF_COLUMNS.filter((column) => column !== 'requester');

export default function TicketsPage() {
    const { t } = useLanguage();
    const list = useTicketList({
        path: '/tickets',
        defaultOrder: { column: 'createdAt', direction: 'desc' },
        // A search looks everywhere this person may look, unless they chose a scope.
        defaultView: (role, filters) => filters.search ? broadestView(role) : 'my',
    });
    const widest = broadestView(list.role);
    const columns = list.role === 'USER' ? REQUESTER_COLUMNS : STAFF_COLUMNS;
    const scope: string | undefined = list.result.data?.scope?.label;

    return (
        <div className="space-y-6">
            <PageHeader title={t('Tickets')} description={t('{count} tickets total', { count: list.pagination.total })}>
                <Button asChild className="gap-2"><Link href="/tickets/new"><Plus className="h-4 w-4" /> {t('New Ticket')}</Link></Button>
            </PageHeader>
            <Card className="overflow-hidden">
                <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:gap-3">
                    {widest === 'my' ? null : (
                        <Tabs value={list.view === 'my' ? 'my' : widest} onValueChange={(view) => list.change({ view })}>
                            <TabsList>
                                <TabsTrigger value="my">{t('My Tickets')}</TabsTrigger>
                                <TabsTrigger value={widest}>{t(widest === 'queue' ? 'Departments' : 'All permitted')}</TabsTrigger>
                            </TabsList>
                        </Tabs>
                    )}
                    {scope ? <Badge variant="outline" className="max-lg:hidden">{t(scope)}</Badge> : null}
                    <div className="relative min-w-0 flex-1 basis-56 sm:max-w-80 md:ml-auto">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <FilterInput aria-label={t('Search tickets')} placeholder={t('Key, title, people, tags, category…')} value={list.filters.search} onChange={(search) => list.change({ search })} className="h-9 pl-9" />
                    </div>
                    <TicketFiltersButton list={list} columns={columns} />
                </div>
                <TicketTable list={list} columns={columns} />
            </Card>
        </div>
    );
}
