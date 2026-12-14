'use client';

import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import { groupByOrganization, type OrganizedDepartment } from '@/lib/department-groups';

type Mode = 'none' | 'all' | 'some';
interface Named { id: string; name: string }
interface Category extends Named { queueId: string; isActive: boolean }
interface Grants { departmentIds: string[]; categoryIds: string[] }
interface StaffAccess {
    user: Named & { role: string };
    grants: Grants;
    administeredDepartmentIds: string[];
    organizations: Named[];
    groups: Array<Named & Grants & { administeredDepartmentIds: string[]; organizations: Named[] }>;
}
export interface AccessDepartment extends OrganizedDepartment { isActive?: boolean }

/** One way a person already has access that is not edited here. `categoryIds: null` means the whole department. */
interface Inherited { source: string; categoryIds: string[] | null }

async function load<T>(url: string): Promise<T> {
    const response = await fetch(url, { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Request failed');
    return payload;
}

/** Chooses the departments and categories an agent handles, next to what they already get elsewhere. */
export function StaffAccessDialog({ user, departments, onClose }: { user: Named; departments: AccessDepartment[]; onClose: () => void }) {
    const { t } = useLanguage();
    const access = useQuery({ queryKey: ['users', 'access', user.id], gcTime: 0, queryFn: () => load<StaffAccess>(`/api/users/${user.id}/access`) });
    const categories = useQuery({ queryKey: ['categories', 'admin'], queryFn: () => load<Category[]>('/api/categories?includeInactive=true') });
    const error = access.error ?? categories.error;
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col">
                <DialogHeader>
                    <DialogTitle>{t('Ticket access of {name}', { name: user.name })}</DialogTitle>
                    <DialogDescription>{t('A whole department includes its future categories and its tickets without a category. Selected categories include nothing else.')}</DialogDescription>
                </DialogHeader>
                {error ? (
                    <div role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
                        {t(error.message)} <Button variant="outline" size="sm" className="ml-2" onClick={() => { void access.refetch(); void categories.refetch(); }}>{t('Try again')}</Button>
                    </div>
                ) : access.data && categories.data
                    // A refetch after a conflict starts again from the saved state.
                    ? <AccessForm key={`${access.dataUpdatedAt}-${categories.dataUpdatedAt}`} access={access.data} categories={categories.data} departments={departments} onClose={onClose}
                        onConflict={() => { void access.refetch(); void categories.refetch(); }} />
                    : <p role="status" className="py-6 text-sm text-muted-foreground">{t('Loading...')}</p>}
            </DialogContent>
        </Dialog>
    );
}

function AccessForm({ access, categories, departments, onClose, onConflict }: {
    access: StaffAccess; categories: Category[]; departments: AccessDepartment[]; onClose: () => void; onConflict: () => void;
}) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const formId = useId();
    const [search, setSearch] = useState('');
    const [categoryIds, setCategoryIds] = useState(access.grants.categoryIds);
    const [modes, setModes] = useState<Record<string, Mode>>(() => Object.fromEntries(departments.map(({ id }) => [id,
        access.grants.departmentIds.includes(id) ? 'all' : categories.some((category) => category.queueId === id && access.grants.categoryIds.includes(category.id)) ? 'some' : 'none',
    ])));
    const globalRole = access.user.role === 'SUPER_ADMIN';
    const administers = access.user.role === 'ADMIN';

    const categoriesOf = (queueId: string) => categories.filter((category) => category.queueId === queueId && (category.isActive || access.grants.categoryIds.includes(category.id)));
    const chosenIn = (queueId: string) => categoriesOf(queueId).filter((category) => categoryIds.includes(category.id));
    const inherited = (department: AccessDepartment): Inherited[] => {
        const organization = (list: Named[]) => list.find(({ id }) => id === department.organization?.id);
        const administrator = administers ? [
            ...(access.administeredDepartmentIds.includes(department.id) ? [{ source: t('Department administrator'), categoryIds: null }] : []),
            ...(organization(access.organizations) ? [{ source: t('Administrator of {name}', { name: department.organization!.name }), categoryIds: null }] : []),
        ] : [];
        return [...administrator, ...access.groups.flatMap((group): Inherited[] => {
            const source = t('Group {name}', { name: group.name });
            if (group.departmentIds.includes(department.id) || (administers && (group.administeredDepartmentIds.includes(department.id) || organization(group.organizations)))) return [{ source, categoryIds: null }];
            const granted = categories.filter((category) => category.queueId === department.id && group.categoryIds.includes(category.id)).map(({ id }) => id);
            return granted.length ? [{ source, categoryIds: granted }] : [];
        })];
    };
    const names = (ids: string[]) => categories.filter((category) => ids.includes(category.id)).map(({ name }) => name).join(', ');
    const describe = (ids: string[] | null) => ids ? names(ids) : t('Whole department');
    /** What the person will be able to open in this department once saved. */
    const effective = (department: AccessDepartment): string[] | null => {
        const others = inherited(department);
        if (modes[department.id] === 'all' || others.some((grant) => grant.categoryIds === null)) return null;
        return [...new Set([...(modes[department.id] === 'some' ? chosenIn(department.id).map(({ id }) => id) : []), ...others.flatMap((grant) => grant.categoryIds ?? [])])];
    };

    // Saving replaces every direct grant, so grants in departments this editor did not list are sent back unchanged.
    const listed = new Set(departments.map(({ id }) => id));
    const unlisted = (categoryId: string) => !listed.has(categories.find(({ id }) => id === categoryId)?.queueId ?? '');
    const grants: Grants = {
        departmentIds: [
            ...access.grants.departmentIds.filter((id) => !listed.has(id)),
            ...departments.filter(({ id }) => modes[id] === 'all').map(({ id }) => id),
        ],
        categoryIds: [
            ...access.grants.categoryIds.filter(unlisted),
            ...departments.filter(({ id }) => modes[id] === 'some').flatMap(({ id }) => chosenIn(id).map((category) => category.id)),
        ],
    };
    const incomplete = departments.filter(({ id }) => modes[id] === 'some' && !chosenIn(id).length);
    const reachable = departments.map((department) => ({ department, scope: effective(department) })).filter(({ scope }) => scope === null || scope.length);
    const shown = departments.filter((department) => (department.isActive !== false || modes[department.id] !== 'none' || inherited(department).length)
        && `${department.organization?.name ?? ''} ${department.name}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
    const groups = groupByOrganization(shown);

    const save = useMutation({
        mutationFn: async () => {
            const response = await fetch(`/api/users/${access.user.id}/access`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
                grants, expected: access.grants,
                categoryDepartments: Object.fromEntries(categories.filter(({ id }) => grants.categoryIds.includes(id)).map(({ id, queueId }) => [id, queueId])),
            }) });
            const payload = await response.json();
            if (response.status === 409) onConflict();
            if (!response.ok) throw new Error(payload.error || 'Request failed');
            return payload as { unreachableAssignments: number };
        },
        onSuccess: ({ unreachableAssignments }) => {
            void queryClient.invalidateQueries({ queryKey: ['users'] });
            toast({
                title: t('Ticket access saved'),
                description: unreachableAssignments
                    ? t(unreachableAssignments === 1 ? '{count} open ticket is still assigned to {name}, who can no longer open it. Reassign it.' : '{count} open tickets are still assigned to {name}, who can no longer open them. Reassign them.', { count: unreachableAssignments, name: access.user.name })
                    : undefined,
            });
            onClose();
        },
        onError: (error: Error) => toast({ title: t('Ticket access could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    return (
        <>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
                {globalRole ? <p className="rounded-lg border bg-muted/40 p-3 text-sm">{t('Super Admins can open every ticket. These choices decide which new tickets they are told about. If their role is lowered to Agent or Admin, these become the tickets they can open.')}</p> : (
                    <section aria-labelledby={`${formId}-effective`} className="rounded-lg border bg-muted/40 p-3 text-sm" aria-live="polite">
                        <h3 id={`${formId}-effective`} className="font-medium">{t('Can open tickets in')}</h3>
                        {reachable.length ? (
                            <ul className="mt-1 space-y-0.5 text-muted-foreground">
                                {reachable.map(({ department, scope }) => <li key={department.id}><span className="text-foreground">{department.name}</span> · {describe(scope)}</li>)}
                            </ul>
                        ) : <p className="mt-1 text-muted-foreground">{t('No department or category yet.')}</p>}
                    </section>
                )}
                {departments.length > 8 ? <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} aria-label={t('Search departments…')} placeholder={t('Search departments…')} /> : null}
                {groups.map((group) => (
                    <section key={group.id} aria-label={group.name ?? t('Other departments')}>
                        {groups.some(({ name }) => name) ? <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group.name ?? t('Other departments')}</h3> : null}
                        <ul className="divide-y rounded-lg border">
                            {group.departments.map((department) => {
                                const mode = modes[department.id];
                                const others = inherited(department);
                                const options = categoriesOf(department.id);
                                return (
                                    <li key={department.id} className="space-y-2 p-3">
                                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                                            <div className="min-w-0 flex-1">
                                                <p className="text-sm font-medium">{department.name}{department.isActive === false ? <Badge variant="inactive" className="ml-2">{t('Inactive')}</Badge> : null}</p>
                                                {others.map((grant) => (
                                                    <p key={grant.source} className="flex items-center gap-1 text-xs text-muted-foreground"><Users className="h-3 w-3 shrink-0" aria-hidden="true" />{grant.source}: {describe(grant.categoryIds)}</p>
                                                ))}
                                            </div>
                                            <Select value={mode} onValueChange={(value) => setModes((current) => ({ ...current, [department.id]: value as Mode }))}>
                                                <SelectTrigger className="h-9 sm:w-56" aria-label={t('Direct access to {name}', { name: department.name })}><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="none">{t('No direct access')}</SelectItem>
                                                    <SelectItem value="all">{t('Whole department')}</SelectItem>
                                                    <SelectItem value="some" disabled={!options.length}>{t('Selected categories')}</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        {mode === 'some' ? (
                                            <fieldset>
                                                <legend className="sr-only">{t('Categories of {name}', { name: department.name })}</legend>
                                                <div className="grid gap-x-4 sm:grid-cols-2">
                                                    {options.map((category) => (
                                                        <label key={category.id} className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1 text-sm hover:bg-muted/50">
                                                            <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={categoryIds.includes(category.id)}
                                                                onChange={(event) => setCategoryIds((current) => event.target.checked ? [...current, category.id] : current.filter((id) => id !== category.id))} />
                                                            <span className="min-w-0 truncate">{category.name}</span>
                                                            {category.isActive ? null : <Badge variant="inactive">{t('Archived')}</Badge>}
                                                        </label>
                                                    ))}
                                                </div>
                                                {chosenIn(department.id).length ? null : <p className="mt-1 text-xs text-destructive">{t('Choose at least one category.')}</p>}
                                                {others.some((grant) => grant.categoryIds === null) ? <p className="mt-1 text-xs text-muted-foreground">{t('The whole department is already open to this person, so this choice has no effect for now.')}</p> : null}
                                            </fieldset>
                                        ) : null}
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                ))}
                {shown.length ? null : <p className="text-sm text-muted-foreground">{t('No matches')}</p>}
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
                <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
                <Button onClick={() => save.mutate()} disabled={save.isPending || incomplete.length > 0}>{t('Save access')}</Button>
            </DialogFooter>
        </>
    );
}
