'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { AlertTriangle, Inbox, Search } from 'lucide-react';
import { PAGE_TITLE, PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { FilterInput, TicketFiltersButton } from '@/components/tickets/ticket-filters';
import { TicketQuickFilters } from '@/components/tickets/quick-filters';
import { TicketTable } from '@/components/tickets/ticket-table';
import { useTicketList } from '@/components/tickets/use-ticket-list';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ticketColumns } from '@/lib/ticket-list';

export default function QueueInboxPage() {
    const { t } = useLanguage();
    const departments = useQuery<Array<{ id: string; name: string }>>({
        queryKey: ['queues', 'accessible'],
        queryFn: async () => {
            const response = await fetch('/api/queues?accessible=true');
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to load departments');
            if (!Array.isArray(payload)) throw new Error('The server returned an invalid department list');
            return payload;
        },
    });
    const list = useTicketList({
        path: '/queue',
        defaultOrder: { column: 'createdAt', direction: 'desc' },
        defaultView: () => 'queue',
        refetchInterval: 15_000,
        // Without a department there is nothing to ask for.
        enabled: Boolean(departments.data?.length),
    });

    const columns = ticketColumns(list.role);

    if (departments.error && !departments.data) {
        return (
            <div className="flex min-h-[45vh] flex-col items-center justify-center text-center">
                <AlertTriangle className="h-10 w-10 text-destructive" />
                <h1 className="mt-4 text-lg font-semibold">{t('Department Inbox unavailable')}</h1>
                <p className="mt-2 max-w-md text-sm text-muted-foreground">{t(departments.error.message)}</p>
                <Button className="mt-5" variant="outline" onClick={() => void departments.refetch()}>{t('Try again')}</Button>
            </div>
        );
    }

    if (departments.data?.length === 0) {
        return (
            <div className="flex h-full flex-col items-center justify-center py-32 text-center">
                <div className="mb-6 rounded-full bg-destructive/10 p-6"><AlertTriangle className="h-12 w-12 text-destructive" /></div>
                <h1 className={PAGE_TITLE}>{t('No Access')}</h1>
                <p className="mt-2 max-w-md text-muted-foreground">{t('You do not currently have agent access to any departments. Please contact an administrator to be assigned to a department.')}</p>
                <Button asChild variant="outline" className="mt-6"><Link href="/tickets">{t('Return to My Tickets')}</Link></Button>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <PageHeader icon={Inbox} title={t('Department Inbox')} description={t(list.pagination.total === 1 ? '{count} ticket in your departments' : '{count} tickets in your departments', { count: list.pagination.total })} />
            <Card className="overflow-hidden">
                <div className="flex items-center justify-between gap-2 border-b p-3 sm:gap-3">
                    <div className="relative min-w-0 flex-1 sm:max-w-80">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <FilterInput aria-label={t('Search tickets')} title={t('Key, title, people, tags, category…')} placeholder={t('Search…')} value={list.filters.search} onChange={(search) => list.change({ search })} className="pl-9" />
                    </div>
                    <TicketFiltersButton list={list} columns={columns} />
                </div>
                <TicketQuickFilters list={list} />
                <TicketTable list={list} columns={columns} departments />
            </Card>
        </div>
    );
}
