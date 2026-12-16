'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, UsersRound } from 'lucide-react';
import { AdminNameCell, AdminSearch, AdminTable, matchesSearch, type AdminColumn } from '@/components/admin/admin-table';
import { SHARING, TeamDialog, type Team, type TeamPlace } from '@/components/admin/team-dialog';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { Button } from '@/components/ui/button';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { useToast } from '@/components/ui/use-toast';

async function list<T>(url: string): Promise<T[]> {
    const response = await fetch(url, { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok || !Array.isArray(payload)) throw new Error(payload.error || 'The server returned an invalid list');
    return payload;
}

export function TeamsPage() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<Team | 'new' | null>(null);
    const [deleting, setDeleting] = useState<Team | null>(null);
    const [search, setSearch] = useRememberedState<string>('teams', '');
    const teams = useQuery({ queryKey: ['teams', 'admin'], queryFn: () => list<Team>('/api/teams') });
    const places = useQuery({ queryKey: ['queues', 'admin'], queryFn: () => list<TeamPlace>('/api/queues?includeInactive=true') });
    const error = teams.error ?? places.error;
    const remove = useMutation({
        mutationFn: async (id: string) => {
            const response = await fetch(`/api/teams?id=${id}`, { method: 'DELETE' });
            if (!response.ok) throw new Error((await response.json()).error || 'Request failed');
        },
        onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['teams'] }); toast({ title: t('Team deleted') }); },
        onError: (failure: Error) => toast({ title: t('Team could not be deleted'), description: t(failure.message), variant: 'destructive' }),
        onSettled: () => setDeleting(null),
    });

    const readers = (team: Team) => team.members.filter(({ access }) => access !== 'OWN').map(({ user }) => user.name);
    const shared = (team: Team) => team.departments.filter(({ use }) => use === 'SHARED_TICKETS').map(({ queue }) => queue.name);
    const none = <span className="text-muted-foreground">{t('Nobody')}</span>;
    const columns: AdminColumn<Team>[] = [
        { id: 'name', label: t('Team'), order: (team) => team.name, render: (team) => <AdminNameCell name={team.name} editLabel={t('Edit')} onEdit={() => setEditing(team)} /> },
        { id: 'members', label: t('Members'), order: (team) => team.members.length, render: (team) => team.members.length },
        { id: 'readers', label: t('Who sees the tickets'), render: (team) => readers(team).join(', ') || none },
        { id: 'departments', label: t('Departments'), render: (team) => shared(team).join(', ') || <span className="text-muted-foreground">{t('None')}</span> },
        { id: 'sharing', label: t('Sharing'), className: 'md:hidden xl:table-cell', render: (team) => t(SHARING.find(({ value }) => value === team.sharing)!.label) },
    ];
    const listed = (teams.data ?? []).filter((team) => matchesSearch(search, team.name, ...shared(team), ...team.members.map(({ user }) => user.name)));

    return (
        <div className="space-y-5">
            <PageHeader icon={UsersRound} title={t('Teams')} description={t('Let requesters see each other’s tickets, and answer them, without becoming agents.')}>
                <Button onClick={() => setEditing('new')} disabled={!places.data}><Plus className="mr-1 h-4 w-4" />{t('Add team')}</Button>
            </PageHeader>
            {error ? <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-destructive">{t(error.message)}<Button variant="outline" className="ml-3" onClick={() => { void teams.refetch(); void places.refetch(); }}>{t('Try again')}</Button></div> : null}
            {teams.isLoading ? <p role="status">{t('Loading...')}</p> : null}
            {teams.data?.length === 0 ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t('No teams yet. Until you create one, requesters only see their own tickets.')}</div> : null}
            {teams.data?.length ? (
                <>
                    <AdminSearch label={t('Search teams or members…')} value={search} onChange={setSearch} />
                    {listed.length ? (
                        <AdminTable name="teams" rows={listed} columns={columns} actions={(team) => (
                            <>
                                <DropdownMenuItem onSelect={() => setEditing(team)}><Pencil className="mr-2 h-4 w-4" />{t('Edit')}</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(team)}><Trash2 className="mr-2 h-4 w-4" />{t('Delete')}</DropdownMenuItem>
                            </>
                        )} />
                    ) : <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t('No teams match this search.')}</div>}
                </>
            ) : null}
            <ConfirmDestructiveAction open={Boolean(deleting)} onOpenChange={(open) => { if (!open) setDeleting(null); }}
                title={t('Delete team?')} description={t('Members of {name} stop seeing each other’s tickets at once. Tickets, replies and accounts are kept.', { name: deleting?.name ?? '' })}
                pending={remove.isPending} onConfirm={() => { if (deleting) remove.mutate(deleting.id); }} />
            {editing && places.data ? <TeamDialog key={editing === 'new' ? 'new' : `${editing.id}-${editing.version}`} team={editing === 'new' ? null : editing} places={places.data} onClose={() => setEditing(null)} /> : null}
        </div>
    );
}
