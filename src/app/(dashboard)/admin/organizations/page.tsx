'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Pencil, Plus, Trash2 } from 'lucide-react';
import { AdminNameCell, AdminSearch, AdminTable, matchesSearch, type AdminColumn } from '@/components/admin/admin-table';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MULTI_SELECT_OPEN_ATTRIBUTE, MultiSelect } from '@/components/ui/multi-select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';

interface Named { id: string; name: string }
interface Person extends Named { email: string; role: string; isActive: boolean }
interface Organization extends Named {
    description: string | null;
    departments: Named[];
    members: Array<{ user: Person }>;
    groups: Array<{ group: Named }>;
}
interface Department extends Named { organization?: Named | null }
interface Review { token: string; departments: Array<Named & { tickets: number; from: string | null; to: string | null; gaining: string[]; losing: string[] }> }
interface Draft { id?: string; name: string; description: string; departmentIds: string[]; administratorIds: string[] }

/** The server asks for a confirmation because departments would change organization. */
class ReviewRequired extends Error { constructor(public review: Review) { super('Review required'); } }

async function send(method: string, body?: object, query = '') {
    const response = await fetch(`/api/organizations${query}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const payload = await response.json();
    if (payload.code === 'REVIEW_REQUIRED') throw new ReviewRequired(payload.review);
    if (!response.ok) throw new Error(payload.error || 'Request failed');
    return payload;
}

async function list<T>(url: string): Promise<T[]> {
    const response = await fetch(url);
    const payload = await response.json();
    if (!response.ok || !Array.isArray(payload)) throw new Error(payload.error || 'The server returned an invalid list');
    return payload;
}

const sameIds = (left: string[], right: string[]) => left.length === right.length && left.every((id) => right.includes(id));

export default function OrganizationsPage() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState<Draft | null>(null);
    const [review, setReview] = useState<Review | null>(null);
    const [deleting, setDeleting] = useState<Organization | null>(null);
    const [search, setSearch] = useRememberedState<string>('organizations', '');
    const organizations = useQuery({ queryKey: ['organizations'], queryFn: () => list<Organization>('/api/organizations') });
    const departments = useQuery({ queryKey: ['queues', 'admin'], queryFn: () => list<Department>('/api/queues?includeInactive=true') });
    const people = useQuery({ queryKey: ['users', 'organization-administrators'], queryFn: () => list<Person>('/api/users') });
    const queries = [organizations, departments, people];
    const error = queries.find((query) => query.error)?.error;
    const editing = draft?.id ? organizations.data?.find((organization) => organization.id === draft.id) : undefined;

    const refresh = () => Promise.all(['organizations', 'queues', 'users'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    const save = useMutation({
        mutationFn: async (reviewToken?: string) => {
            if (!draft) return null;
            const text = { name: draft.name, description: draft.description };
            if (!draft.id) return await send('POST', text) as Organization;
            const unchangedDepartments = sameIds(draft.departmentIds, editing?.departments.map(({ id }) => id) ?? []);
            await send('PATCH', { id: draft.id, ...text, administratorIds: draft.administratorIds, ...(unchangedDepartments ? {} : { departmentIds: draft.departmentIds }), ...(reviewToken ? { reviewToken } : {}) });
            return null;
        },
        onSuccess: async (created) => {
            await refresh();
            setReview(null);
            // A new organization is empty: go on to its departments and administrators.
            setDraft(created ? { id: created.id, name: created.name, description: created.description ?? '', departmentIds: [], administratorIds: [] } : null);
            toast({ title: created ? t('Organization created') : t('Organization updated') });
        },
        onError: (failure: Error) => {
            if (failure instanceof ReviewRequired) return setReview(failure.review);
            setReview(null);
            toast({ title: t('Organization could not be saved'), description: t(failure.message), variant: 'destructive' });
        },
    });
    const remove = useMutation({
        mutationFn: (id: string) => send('DELETE', undefined, `?id=${id}`),
        onSuccess: async () => { await refresh(); toast({ title: t('Organization deleted') }); },
        onError: (failure: Error) => toast({ title: t('Organization could not be deleted'), description: t(failure.message), variant: 'destructive' }),
        onSettled: () => setDeleting(null),
    });

    const edit = (organization: Organization) => setDraft({
        id: organization.id, name: organization.name, description: organization.description ?? '',
        departmentIds: organization.departments.map(({ id }) => id), administratorIds: organization.members.map(({ user }) => user.id),
    });
    const administrators = (people.data ?? []).filter((person) => (person.role === 'ADMIN' && person.isActive) || draft?.administratorIds.includes(person.id));
    const names = (items: string[]) => items.length ? items.join(', ') : t('Nobody');
    const departmentNames = (organization: Organization) => organization.departments.map(({ name }) => name).join(', ');
    const administratorNames = (organization: Organization) => [...organization.members.map(({ user }) => user.name), ...organization.groups.map(({ group }) => t('Group {name}', { name: group.name }))];
    const listed = (organizations.data ?? []).filter((organization) => matchesSearch(search, organization.name, organization.description, departmentNames(organization), ...administratorNames(organization)));
    const columns: AdminColumn<Organization>[] = [
        {
            id: 'name', label: t('Organization'), order: (organization) => organization.name,
            render: (organization) => <AdminNameCell name={organization.name} description={organization.description} editLabel={t('Edit')} onEdit={() => edit(organization)} />,
        },
        { id: 'departments', label: t('Departments'), order: (organization) => organization.departments.length, render: (organization) => departmentNames(organization) || <span className="text-muted-foreground">{t('None')}</span> },
        { id: 'administrators', label: t('Administrators'), order: (organization) => administratorNames(organization).length, render: (organization) => names(administratorNames(organization)) },
    ];

    return (
        <div className="space-y-5">
            <PageHeader icon={Building2} title={t('Organizations')} description={t('Group departments and choose who administers all of them, including departments added later.')}>
                <Button onClick={() => setDraft({ name: '', description: '', departmentIds: [], administratorIds: [] })}><Plus className="mr-1 h-4 w-4" />{t('Add organization')}</Button>
            </PageHeader>
            {error ? <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-destructive">{t(error.message)}<Button variant="outline" className="ml-3" onClick={() => queries.forEach((query) => void query.refetch())}>{t('Try again')}</Button></div> : null}
            {organizations.isLoading ? <p role="status">{t('Loading...')}</p> : null}
            {organizations.data?.length === 0 ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t('No organizations yet. Departments work the same with or without one.')}</div> : null}
            {organizations.data?.length ? (
                <>
                    <AdminSearch label={t('Search organizations…')} value={search} onChange={setSearch} />
                    {listed.length ? (
                        <AdminTable name="organizations" rows={listed} columns={columns} actions={(organization) => (
                            <>
                                <DropdownMenuItem onSelect={() => edit(organization)}><Pencil className="mr-2 h-4 w-4" />{t('Edit')}</DropdownMenuItem>
                                {!organization.departments.length && !organization.members.length && !organization.groups.length ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(organization)}><Trash2 className="mr-2 h-4 w-4" />{t('Delete')}</DropdownMenuItem>
                                    </>
                                ) : null}
                            </>
                        )} />
                    ) : <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t('No organizations match this search.')}</div>}
                </>
            ) : null}
            <ConfirmDestructiveAction
                open={Boolean(deleting)}
                onOpenChange={(open) => { if (!open) setDeleting(null); }}
                title={t('Delete organization?')}
                description={<>{t('The empty organization')} <strong>{deleting?.name}</strong> {t('will be permanently deleted.')}</>}
                pending={remove.isPending}
                onConfirm={() => { if (deleting) remove.mutate(deleting.id); }}
            />

            <Dialog open={Boolean(draft)} onOpenChange={(open) => { if (!open) setDraft(null); }}>
                {draft ? (
                    <DialogContent className="max-h-[90vh] overflow-y-auto"
                        onEscapeKeyDown={(event) => { if (document.querySelector(`[${MULTI_SELECT_OPEN_ATTRIBUTE}]`)) event.preventDefault(); }}>
                        <DialogHeader>
                            <DialogTitle>{draft.id ? t('Edit organization') : t('Create organization')}</DialogTitle>
                            <DialogDescription>{draft.id ? t('Administrators get the same rights as a department administrator in every department listed here.') : t('You can add its departments and administrators next.')}</DialogDescription>
                        </DialogHeader>
                        <div className="space-y-4">
                            <div className="space-y-2"><Label htmlFor="organization-name">{t('Name')}</Label><Input id="organization-name" maxLength={100} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></div>
                            <div className="space-y-2"><Label htmlFor="organization-description">{t('Description')}</Label><Textarea id="organization-description" maxLength={500} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></div>
                            {draft.id ? (
                                <>
                                    <div className="space-y-2">
                                        <Label htmlFor="organization-departments">{t('Departments')}</Label>
                                        <MultiSelect id="organization-departments" selected={draft.departmentIds} onChange={(departmentIds) => setDraft({ ...draft, departmentIds })}
                                            options={(departments.data ?? []).map((department) => ({ value: department.id, label: department.organization && department.organization.id !== draft.id ? `${department.name} (${department.organization.name})` : department.name }))}
                                            placeholder={t('Choose departments')} searchPlaceholder={t('Search departments…')} />
                                    </div>
                                    <div className="space-y-2">
                                        <Label htmlFor="organization-administrators">{t('Administrators')}</Label>
                                        <MultiSelect id="organization-administrators" selected={draft.administratorIds} onChange={(administratorIds) => setDraft({ ...draft, administratorIds })}
                                            options={administrators.map((person) => ({ value: person.id, label: `${person.name} · ${person.email}` }))}
                                            placeholder={t('Choose administrators')} searchPlaceholder={t('Search people…')} emptyText={t('Give someone the Department admin role in Users first.')} />
                                    </div>
                                </>
                            ) : null}
                        </div>
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setDraft(null)}>{t('Cancel')}</Button>
                            <Button disabled={!draft.name.trim() || save.isPending} onClick={() => save.mutate(undefined)}>{draft.id ? t('Save organization') : t('Create organization')}</Button>
                        </DialogFooter>
                    </DialogContent>
                ) : null}
            </Dialog>

            <AlertDialog open={Boolean(review)} onOpenChange={(open) => { if (!open) setReview(null); }}>
                {review ? (
                    <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
                        <AlertDialogHeader>
                            <AlertDialogTitle>{t('Move these departments?')}</AlertDialogTitle>
                            <AlertDialogDescription>{t('Administrators get or lose every ticket of the department, including old ones. Agents and requesters keep their access.')}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <ul className="space-y-3 text-sm">
                            {review.departments.map((department) => (
                                <li key={department.id} className="rounded-lg border p-3">
                                    <p className="font-medium">{department.name} <span className="font-normal text-muted-foreground">· {t(department.tickets === 1 ? '{count} ticket' : '{count} tickets', { count: department.tickets })}</span></p>
                                    <p className="text-muted-foreground">{department.from ?? t('No organization')} → {department.to ?? t('No organization')}</p>
                                    <p>{t('Becomes administrator')}: {names(department.gaining)}</p>
                                    <p>{t('Stops being administrator')}: {names(department.losing)}</p>
                                </li>
                            ))}
                        </ul>
                        <AlertDialogFooter>
                            <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
                            <Button disabled={save.isPending} onClick={() => save.mutate(review.token)}>{t('Move departments')}</Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                ) : null}
            </AlertDialog>
        </div>
    );
}
