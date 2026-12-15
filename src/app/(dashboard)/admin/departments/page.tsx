'use client';

import { useState } from 'react';
import { useSession } from 'next-auth/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { FolderKanban, Pencil, Plus, Tags, Ticket, Trash2 } from 'lucide-react';
import { AdminNameCell, AdminSearch, AdminTable, matchesSearch, type AdminColumn } from '@/components/admin/admin-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/components/layout/page-header';
import { useToast } from '@/components/ui/use-toast';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { groupByOrganization } from '@/lib/department-groups';
import { activationLabel } from '@/lib/i18n';
import { localizedTemplateText } from '@/lib/ticket-form/built-in-text';

interface Template { id: string; name: string; description?: string | null; isSystemDefault: boolean; archivedAt: string | null }
interface Administrator { id: string; name: string; email: string; role: string; isActive: boolean }
interface DepartmentMember { id: string; role: string; user: Administrator }
interface Department {
    id: string;
    name: string;
    description: string | null;
    isPublic: boolean;
    isActive: boolean;
    autoAssign: boolean;
    defaultTemplateId: string | null;
    defaultTemplate: { id: string; name: string } | null;
    organization: { id: string; name: string } | null;
    members: DepartmentMember[];
    _count: { tickets: number; categories: number };
}

const categoriesHref = (department: Department) => `/admin/categories?queueId=${department.id}`;
const ticketsHref = (department: Department) => `/tickets?view=all&queueId=${department.id}`;

function CountLink({ count, href }: { count: number; href: string }) {
    return count ? <Link href={href} className="tabular-nums underline-offset-4 hover:underline">{count}</Link> : <span className="tabular-nums text-muted-foreground">0</span>;
}

export default function AdminDepartmentsPage() {
    const { data: session } = useSession();
    const { t, language } = useLanguage();
    const isSuperAdmin = session?.user?.role === 'SUPER_ADMIN';
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const [dialogOpen, setDialogOpen] = useState(false);
    const [editing, setEditing] = useState<Department | null>(null);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [isPublic, setIsPublic] = useState(false);
    const [isActive, setIsActive] = useState(true);
    const [autoAssign, setAutoAssign] = useState(false);
    const [defaultTemplateId, setDefaultTemplateId] = useState('system');
    const [administratorIds, setAdministratorIds] = useState<string[]>([]);
    const [deleting, setDeleting] = useState<Department | null>(null);

    const departmentsQuery = useQuery<Department[]>({
        queryKey: ['queues', 'admin'],
        queryFn: async () => {
            const response = await fetch('/api/queues?includeInactive=true');
            if (!response.ok) throw new Error('Failed to load departments');
            const payload = await response.json();
            if (!Array.isArray(payload)) throw new Error('The server returned an invalid list');
            return payload;
        },
    });
    const templatesQuery = useQuery<Template[]>({
        queryKey: ['ticket-form-templates', 'active'],
        queryFn: async () => {
            const response = await fetch('/api/ticket-form-templates');
            if (!response.ok) throw new Error('Failed to load templates');
            const payload = await response.json();
            if (!Array.isArray(payload)) throw new Error('The server returned an invalid list');
            return payload;
        },
    });
    const administratorsQuery = useQuery<Administrator[]>({
        queryKey: ['users', 'department-administrators'],
        enabled: isSuperAdmin,
        queryFn: async () => {
            const response = await fetch('/api/users');
            if (!response.ok) throw new Error('Failed to load administrators');
            const users = await response.json() as Administrator[];
            if (!Array.isArray(users)) throw new Error('The server returned an invalid user list');
            return users.filter((user) => user.role === 'ADMIN' && user.isActive);
        },
    });
    const systemTemplate = templatesQuery.data?.find((template) => template.isSystemDefault);

    const openCreate = () => {
        setEditing(null);
        setName('');
        setDescription('');
        setIsPublic(false);
        setIsActive(true);
        setAutoAssign(false);
        setDefaultTemplateId('system');
        setAdministratorIds([]);
        setDialogOpen(true);
    };
    const openEdit = (department: Department) => {
        setEditing(department);
        setName(department.name);
        setDescription(department.description ?? '');
        setIsPublic(department.isPublic);
        setIsActive(department.isActive);
        setAutoAssign(department.autoAssign);
        setDefaultTemplateId(department.defaultTemplateId ?? 'system');
        setAdministratorIds(department.members.map((member) => member.user.id));
        setDialogOpen(true);
    };

    const save = useMutation({
        mutationFn: async () => {
            const selectedTemplateId = defaultTemplateId === 'system' ? null : defaultTemplateId;
            const body = isSuperAdmin
                ? {
                    ...(editing ? { id: editing.id } : {}),
                    name,
                    description,
                    isPublic,
                    isActive,
                    autoAssign,
                    defaultTemplateId: selectedTemplateId,
                    ...(editing ? { administratorIds } : {}),
                }
                : { id: editing?.id, defaultTemplateId: selectedTemplateId };
            const response = await fetch('/api/queues', {
                method: editing ? 'PATCH' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to save department');
        },
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ['queues'] });
            setDialogOpen(false);
            toast({ title: isSuperAdmin ? (editing ? t('Department updated') : t('Department created')) : t('Department template assigned') });
        },
        onError: (error: Error) => toast({ title: t("Department could not be saved"), description: t(error.message), variant: 'destructive' }),
    });
    const remove = useMutation({
        mutationFn: async (id: string) => {
            const response = await fetch(`/api/queues?id=${id}`, { method: 'DELETE' });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to delete department');
        },
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ['queues'] });
            toast({ title: t("Department deleted") });
        },
        onError: (error: Error) => toast({ title: t("Department could not be deleted"), description: t(error.message), variant: 'destructive' }),
        onSettled: () => setDeleting(null),
    });

    const toggleAdministrator = (userId: string, checked: boolean) => {
        setAdministratorIds((current) => checked ? [...new Set([...current, userId])] : current.filter((id) => id !== userId));
    };
    const [view, setView] = useRememberedState('departments', { search: '', organizationId: 'all' });
    const { organizationId } = view;
    const organizations = groupByOrganization(departmentsQuery.data ?? []).filter((group) => group.name);
    const filter = organizations.some((group) => group.id === organizationId) || (organizationId === 'none' && organizations.length) ? organizationId : 'all';
    const departments = (departmentsQuery.data ?? []).filter((department) => (filter === 'all' || (department.organization?.id ?? 'none') === filter)
        && matchesSearch(view.search, department.name, department.description, department.organization?.name, ...department.members.map(({ user }) => user.name)));
    const editLabel = isSuperAdmin ? t("Edit") : t("Assign template");
    const formName = (department: Department) => department.defaultTemplate?.name ?? (systemTemplate ? localizedTemplateText(systemTemplate, t).name : t("System default"));
    const administrators = (department: Department) => department.members.map(({ user }) => user.name).join(', ');
    const columns: AdminColumn<Department>[] = [
        {
            id: 'name', label: t('Department'), order: (department) => department.name,
            render: (department) => <AdminNameCell name={department.name} description={department.description} editLabel={editLabel} muted={!department.isActive} onEdit={() => openEdit(department)} />,
        },
        ...(organizations.length ? [{ id: 'organization', label: t('Organization'), className: 'md:hidden lg:table-cell', order: (department: Department) => department.organization?.name ?? '', render: (department: Department) => department.organization?.name ?? <span className="text-muted-foreground">—</span> }] : []),
        {
            id: 'status', label: t('Status'), plain: true, order: (department) => Number(!department.isActive),
            render: (department) => <span className="inline-flex gap-1.5"><Badge variant={department.isActive ? 'active' : 'inactive'}>{activationLabel(language, 'department', department.isActive)}</Badge><Badge variant="outline">{department.isPublic ? t("Public") : t('Private')}</Badge></span>,
        },
        {
            id: 'form', label: t('Ticket form'), className: 'md:hidden lg:table-cell', order: formName,
            render: (department) => <>{formName(department)}<span className="text-muted-foreground"> · {department.defaultTemplateId ? t("Explicit") : t("System fallback")}</span></>,
        },
        ...(isSuperAdmin ? [{ id: 'administrators', label: t('Administrators'), className: 'md:hidden xl:table-cell', order: administrators, render: (department: Department) => administrators(department) || <span className="text-muted-foreground">{t('Nobody')}</span> }] : []),
        { id: 'categories', label: t('Categories'), order: (department) => department._count.categories, render: (department) => <CountLink count={department._count.categories} href={categoriesHref(department)} /> },
        { id: 'tickets', label: t('Tickets'), order: (department) => department._count.tickets, render: (department) => <CountLink count={department._count.tickets} href={ticketsHref(department)} /> },
    ];

    const readQueries = [departmentsQuery, templatesQuery, administratorsQuery];
    const readError = readQueries.find((query) => query.error)?.error;
    const hasContent = departmentsQuery.data !== undefined;

    return (
        <div className="space-y-6">
            {readError ? <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-destructive">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button variant="outline" className="ml-3" onClick={() => readQueries.forEach((query) => void query.refetch())}>{t('Try again')}</Button></div> : null}
            {!hasContent && !readError && readQueries.some((query) => query.isLoading) ? <p role="status">{t('Loading...')}</p> : null}
            <PageHeader
                icon={FolderKanban}
                title={t("Departments")}
                description={isSuperAdmin
                    ? t("Manage departments, their administrators, and default ticket templates.")
                    : t("Assign the default ticket form for departments you administer.")}
            >
                {isSuperAdmin ? <Button onClick={openCreate}><Plus className="mr-1 h-4 w-4" /> {t("Add department")}</Button> : null}
            </PageHeader>

            {departmentsQuery.data?.length ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <AdminSearch label={t('Search departments…')} value={view.search} onChange={(search) => setView({ ...view, search })} />
                    {organizations.length ? (
                        <Select value={filter} onValueChange={(organizationId) => setView({ ...view, organizationId })}>
                            <SelectTrigger aria-label={t('Filter by organization')} className="sm:w-72"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">{t('All organizations')}</SelectItem>
                                {organizations.map((group) => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}
                                <SelectItem value="none">{t('No organization')}</SelectItem>
                            </SelectContent>
                        </Select>
                    ) : null}
                </div>
            ) : null}

            {!hasContent ? null : departments.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                    {departmentsQuery.data?.length ? t('No departments match these filters.') : isSuperAdmin ? t("No departments have been created.") : t("You are not assigned as an administrator of any department. Ask a super administrator to assign you.")}
                </div>
            ) : (
                <AdminTable name="departments" rows={departments} columns={columns} actions={(department) => {
                    const { tickets, categories } = department._count;
                    return (
                        <>
                            <DropdownMenuItem onSelect={() => openEdit(department)}><Pencil className="mr-2 h-4 w-4" />{editLabel}</DropdownMenuItem>
                            {categories ? <DropdownMenuItem asChild><Link href={categoriesHref(department)}><Tags className="mr-2 h-4 w-4" />{t('View categories')}</Link></DropdownMenuItem> : null}
                            {tickets ? <DropdownMenuItem asChild><Link href={ticketsHref(department)}><Ticket className="mr-2 h-4 w-4" />{t('View tickets')}</Link></DropdownMenuItem> : null}
                            {isSuperAdmin && !tickets && !categories ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(department)}><Trash2 className="mr-2 h-4 w-4" />{t('Delete')}</DropdownMenuItem>
                                </>
                            ) : null}
                        </>
                    );
                }} />
            )}
            <ConfirmDestructiveAction
                open={Boolean(deleting)}
                onOpenChange={(open) => { if (!open) setDeleting(null); }}
                title={t("Delete department?")}
                description={<>{t("The empty department")} <strong>{deleting?.name}</strong> {t("will be permanently deleted.")}</>}
                pending={remove.isPending}
                onConfirm={() => { if (deleting) remove.mutate(deleting.id); }}
            />

            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogContent className="max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{isSuperAdmin ? (editing ? t("Edit department") : t("Create department")) : `${t('Assign template')} · ${editing?.name ?? ''}`}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4">
                        {isSuperAdmin ? (
                            <>
                                <div className="space-y-2"><Label>{t("Name")}</Label><Input value={name} onChange={(event) => setName(event.target.value)} /></div>
                                <div className="space-y-2"><Label>{t("Description")}</Label><Textarea value={description} onChange={(event) => setDescription(event.target.value)} /></div>
                            </>
                        ) : null}
                        <div className="space-y-2">
                            <Label>{t("Default ticket form")}</Label>
                            <Select value={defaultTemplateId} onValueChange={setDefaultTemplateId}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="system">{t("System default (fallback)")}</SelectItem>
                                    {(templatesQuery.data ?? []).filter((template) => !template.isSystemDefault && !template.archivedAt).map((template) => (
                                        <SelectItem key={template.id} value={template.id}>{template.name}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        {isSuperAdmin ? (
                            <>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="flex items-center justify-between rounded-md border p-3">
                                        <Label htmlFor="department-active">{activationLabel(language, 'department', true)}</Label>
                                        <Switch id="department-active" variant="activation" checked={isActive} onCheckedChange={setIsActive} />
                                    </div>
                                    <div className="flex items-center justify-between rounded-md border p-3"><Label htmlFor="department-auto-assign">{t("Auto-assign")}</Label><Switch id="department-auto-assign" checked={autoAssign} onCheckedChange={setAutoAssign} /></div>
                                    <div className="flex items-center justify-between gap-4 rounded-md border p-3 sm:col-span-2">
                                        <div><Label htmlFor="department-public">{t("Public")}</Label><p id="department-public-help" className="text-xs text-muted-foreground">{t('Every requester can open tickets here. When off, only requesters given access in Users can.')}</p></div>
                                        <Switch id="department-public" aria-describedby="department-public-help" checked={isPublic} onCheckedChange={setIsPublic} />
                                    </div>
                                </div>
                                {editing ? (
                                    <div className="space-y-2">
                                        <Label>{t("Department administrators")}</Label>
                                        <p className="text-xs text-muted-foreground">{t("These ADMIN users can assign this department and its categories to any active ticket template.")}</p>
                                        <div className="max-h-48 space-y-2 overflow-y-auto rounded-md border p-3">
                                            {(administratorsQuery.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">{t("No active ADMIN users are available.")}</p> : null}
                                            {(administratorsQuery.data ?? []).map((administrator) => (
                                                <label key={administrator.id} className="flex cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-muted">
                                                    <input
                                                        type="checkbox"
                                                        className="h-4 w-4 rounded border-border accent-primary"
                                                        checked={administratorIds.includes(administrator.id)}
                                                        onChange={(event) => toggleAdministrator(administrator.id, event.target.checked)}
                                                    />
                                                    <span><span className="block text-sm font-medium">{administrator.name}</span>{administrator.email ? <span className="block text-xs text-muted-foreground">{administrator.email}</span> : null}</span>
                                                </label>
                                            ))}
                                        </div>
                                    </div>
                                ) : null}
                            </>
                        ) : null}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDialogOpen(false)}>{t("Cancel")}</Button>
                        <Button onClick={() => save.mutate()} disabled={(isSuperAdmin && !name.trim()) || !editing && !isSuperAdmin || save.isPending}>
                            {isSuperAdmin ? t("Save department") : t("Assign template")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
