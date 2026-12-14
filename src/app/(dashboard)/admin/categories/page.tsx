'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, CopyPlus, Plus, RotateCcw, Search, Tags } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { PageHeader } from '@/components/layout/page-header';
import { CategoryCopyDialog } from '@/components/admin/category-copy-dialog';
import { CategoryEditor } from '@/components/admin/category-editor';
import { DepartmentOptions } from '@/components/department-options';
import { CategoryListHeader, CategorySection, type CategoryActions } from '@/components/admin/category-list';
import { groupCategories, type AdminCategory, type CategoryDepartment, type CategoryStatusFilter, type CategoryTemplate } from '@/components/admin/category-types';
import { useLanguage } from '@/components/providers/language-provider';
import { groupByOrganization } from '@/lib/department-groups';
import { localizedTemplateText } from '@/lib/ticket-form/built-in-text';

const VIEW_KEY = 'compdesk-categories-view';
const STATUS_FILTERS: Array<{ value: CategoryStatusFilter; label: string }> = [
    { value: 'all', label: 'All statuses' },
    { value: 'active', label: 'Active categories' },
    { value: 'archived', label: 'Archived categories' },
];
interface CategoryView { queueId: string; status: CategoryStatusFilter; collapsed: string[] }
type BulkRequest = { action: 'archive' | 'restore'; ids: string[] } | { action: 'assign_template'; ids: string[]; templateId: string | null };

async function fetchList<T>(url: string, failure: string): Promise<T[]> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(failure);
    const payload = await response.json();
    if (!Array.isArray(payload)) throw new Error('The server returned an invalid list');
    return payload;
}

const parseStatus = (value: unknown): CategoryStatusFilter => value === 'active' || value === 'archived' ? value : 'all';

function rememberView(view: CategoryView) {
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* The page still works without storage. */ }
}

export default function AdminCategoriesPage() {
    const { data: session } = useSession();
    const { t } = useLanguage();
    const isSuperAdmin = session?.user?.role === 'SUPER_ADMIN';
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const params = useSearchParams();
    const [queueId, setQueueId] = useState(params.get('queueId') ?? 'all');
    const [status, setStatus] = useState<CategoryStatusFilter>(parseStatus(params.get('status')));
    const [search, setSearch] = useState(params.get('search') ?? '');
    const [collapsed, setCollapsed] = useState<string[]>([]);
    const [selection, setSelection] = useState<string[]>([]);
    const [editor, setEditor] = useState<{ category: AdminCategory | null } | null>(null);
    const [copySources, setCopySources] = useState<string[] | null>(null);
    const [deleting, setDeleting] = useState<AdminCategory | null>(null);
    const [archiving, setArchiving] = useState<string[] | null>(null);

    const categoriesQuery = useQuery({ queryKey: ['categories', 'admin'], queryFn: () => fetchList<AdminCategory>('/api/categories?includeInactive=true', 'Failed to load categories') });
    const queuesQuery = useQuery({ queryKey: ['queues', 'admin'], queryFn: () => fetchList<CategoryDepartment>('/api/queues?includeInactive=true', 'Failed to load departments') });
    const templatesQuery = useQuery({ queryKey: ['ticket-form-templates', 'active'], queryFn: () => fetchList<CategoryTemplate>('/api/ticket-form-templates', 'Failed to load templates') });

    // Filters and folded departments come back on the next visit; a link that names a filter wins over them.
    useEffect(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}');
            if (Array.isArray(saved.collapsed)) setCollapsed(saved.collapsed.filter((id: unknown) => typeof id === 'string'));
            if (['queueId', 'status', 'search'].some((name) => params.get(name) !== null)) return;
            if (typeof saved.queueId === 'string') setQueueId(saved.queueId);
            setStatus(parseStatus(saved.status));
        } catch { /* Storage may be unavailable or hold an older format. */ }
        // Only the link that opened the page matters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const departments = useMemo(() => groupByOrganization(queuesQuery.data ?? []).flatMap((group) => group.departments), [queuesQuery.data]);
    const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);
    const templates = (templatesQuery.data ?? []).filter((template) => !template.archivedAt);
    // A remembered department may have been deleted or left the administrator's scope.
    const department = departments.some((item) => item.id === queueId) ? queueId : 'all';
    const groups = useMemo(() => groupCategories(departments, categories, { queueId: department, status, search }), [categories, departments, department, status, search]);
    // Bulk actions only ever touch categories that are listed.
    const selected = groups.flatMap((group) => group.categories).filter((category) => selection.includes(category.id));
    const selectedIds = new Set(selected.map((category) => category.id));
    const activeSelected = selected.filter((category) => category.isActive).map((category) => category.id);
    const archivedSelected = selected.filter((category) => !category.isActive).map((category) => category.id);

    const changeFilters = (next: Partial<Pick<CategoryView, 'queueId' | 'status'>>) => {
        const view = { queueId: next.queueId ?? department, status: next.status ?? status, collapsed };
        setQueueId(view.queueId);
        setStatus(view.status);
        rememberView(view);
    };
    const toggleCollapsed = (id: string) => {
        const next = collapsed.includes(id) ? collapsed.filter((item) => item !== id) : [...collapsed, id];
        setCollapsed(next);
        rememberView({ queueId: department, status, collapsed: next });
    };
    const select = (ids: string[], checked: boolean) => setSelection((current) => checked ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id)));

    const bulk = useMutation({
        mutationFn: async (body: BulkRequest) => {
            const response = await fetch('/api/categories/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to update categories');
            return payload as { updated: number; unchanged: number; missing: number };
        },
        onSuccess: async (result) => {
            setSelection([]);
            await queryClient.invalidateQueries({ queryKey: ['categories'] });
            toast({
                title: t(result.updated === 1 ? '{count} category updated' : '{count} categories updated', { count: result.updated }),
                description: [
                    result.unchanged ? t('Already up to date: {count}', { count: result.unchanged }) : null,
                    result.missing ? t('No longer available: {count}', { count: result.missing }) : null,
                ].filter(Boolean).join(' · ') || undefined,
            });
        },
        onError: (error: Error) => toast({ title: t('Category action failed'), description: t(error.message), variant: 'destructive' }),
        onSettled: () => setArchiving(null),
    });
    const remove = useMutation({
        mutationFn: async (category: AdminCategory) => {
            const response = await fetch(`/api/categories?id=${category.id}&mode=hard`, { method: 'DELETE' });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to remove category');
        },
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ['categories'] });
            toast({ title: t('Category deleted') });
        },
        onError: (error: Error) => toast({ title: t('Category action failed'), description: t(error.message), variant: 'destructive' }),
        onSettled: () => setDeleting(null),
    });

    const actions: CategoryActions = {
        onEdit: (category) => setEditor({ category }),
        onCopy: (category) => setCopySources([category.id]),
        onArchive: (category) => setArchiving([category.id]),
        onRestore: (category) => bulk.mutate({ action: 'restore', ids: [category.id] }),
        onDelete: setDeleting,
    };
    const readQueries = [categoriesQuery, queuesQuery, templatesQuery];
    const readError = readQueries.find((query) => query.error)?.error;
    const hasContent = categoriesQuery.data !== undefined && queuesQuery.data !== undefined;
    const archivingTickets = categories.filter((category) => archiving?.includes(category.id)).reduce((total, category) => total + category._count.tickets, 0);

    return (
        <div className="space-y-5">
            {readError ? <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-destructive">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button variant="outline" className="ml-3" onClick={() => readQueries.forEach((query) => void query.refetch())}>{t('Try again')}</Button></div> : null}
            {!hasContent && !readError && readQueries.some((query) => query.isLoading) ? <p role="status">{t('Loading...')}</p> : null}
            <PageHeader
                icon={Tags}
                title={t('Categories')}
                description={isSuperAdmin
                    ? t('Manage department-owned categories and optional ticket-form overrides.')
                    : t('Assign ticket-form overrides to categories in departments you administer.')}
            >
                {isSuperAdmin ? (
                    <>
                        <Button variant="outline" disabled={!categories.some((category) => category.isActive)} onClick={() => setCopySources([])}><CopyPlus className="mr-2 h-4 w-4" />{t('Copy existing')}</Button>
                        <Button disabled={!departments.length} onClick={() => setEditor({ category: null })}><Plus className="mr-1 h-4 w-4" />{t('Add category')}</Button>
                    </>
                ) : null}
            </PageHeader>

            {hasContent && departments.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                    {isSuperAdmin ? t('No departments or categories are available.') : t('You are not assigned as an administrator of any department.')}
                </div>
            ) : null}

            {hasContent && departments.length > 0 ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                    <div className="relative min-w-0 flex-1 sm:min-w-64">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} aria-label={t('Search categories…')} placeholder={t('Search categories…')} className="pl-9" />
                    </div>
                    {departments.length > 1 ? (
                        <Select value={department} onValueChange={(value) => changeFilters({ queueId: value })}>
                            <SelectTrigger aria-label={t('Filter by department')} className="sm:w-56"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">{isSuperAdmin ? t('All departments') : t('All managed departments')}</SelectItem>
                                <DepartmentOptions departments={departments} />
                            </SelectContent>
                        </Select>
                    ) : null}
                    <Select value={status} onValueChange={(value) => changeFilters({ status: parseStatus(value) })}>
                        <SelectTrigger aria-label={t('Filter by status')} className="sm:w-52"><SelectValue /></SelectTrigger>
                        <SelectContent>{STATUS_FILTERS.map((filter) => <SelectItem key={filter.value} value={filter.value}>{t(filter.label)}</SelectItem>)}</SelectContent>
                    </Select>
                </div>
            ) : null}

            {selected.length ? (
                <div role="region" aria-label={t('Bulk actions')} className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2 pl-4 shadow-md">
                    <p role="status" className="mr-auto text-sm font-medium">{t('{count} selected', { count: selected.length })}</p>
                    <Select value="" disabled={bulk.isPending} onValueChange={(value) => bulk.mutate({ action: 'assign_template', ids: [...selectedIds], templateId: value === 'inherit' ? null : value })}>
                        <SelectTrigger aria-label={t('Assign template')} className="h-9 w-52"><SelectValue placeholder={t('Assign template')} /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="inherit">{t('Inherit department template')}</SelectItem>
                            {templates.map((template) => <SelectItem key={template.id} value={template.id}>{localizedTemplateText(template, t).name}</SelectItem>)}
                        </SelectContent>
                    </Select>
                    {isSuperAdmin && activeSelected.length ? (
                        <>
                            <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={() => setCopySources(activeSelected)}><CopyPlus className="mr-1.5 h-4 w-4" />{t('Copy to departments')}</Button>
                            <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={() => setArchiving(activeSelected)}><Archive className="mr-1.5 h-4 w-4" />{t('Archive')}</Button>
                        </>
                    ) : null}
                    {isSuperAdmin && archivedSelected.length ? <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: 'restore', ids: archivedSelected })}><RotateCcw className="mr-1.5 h-4 w-4" />{t('Restore')}</Button> : null}
                    <Button size="sm" variant="ghost" onClick={() => setSelection([])}>{t('Clear selection')}</Button>
                </div>
            ) : null}

            {groups.length ? (
                <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
                    <CategoryListHeader />
                    {groups.map((group) => (
                        <CategorySection
                            key={group.department.id}
                            department={group.department}
                            categories={group.categories}
                            total={group.total}
                            systemTemplate={templatesQuery.data?.find((template) => template.isSystemDefault)}
                            isSuperAdmin={isSuperAdmin}
                            // A search result must never hide inside a folded department.
                            collapsed={!search.trim() && collapsed.includes(group.department.id)}
                            selected={selectedIds}
                            onToggleCollapsed={() => toggleCollapsed(group.department.id)}
                            onSelect={select}
                            actions={actions}
                        />
                    ))}
                </div>
            ) : hasContent && departments.length > 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                    <p>{t('No categories match these filters.')}</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => { setSearch(''); changeFilters({ queueId: 'all', status: 'all' }); }}>{t('Clear filters')}</Button>
                </div>
            ) : null}

            {editor ? (
                <CategoryEditor
                    key={editor.category?.id ?? 'new'}
                    category={editor.category}
                    defaultQueueId={department === 'all' ? departments[0]?.id ?? '' : department}
                    departments={departments}
                    templates={templates}
                    isSuperAdmin={isSuperAdmin}
                    onClose={() => setEditor(null)}
                />
            ) : null}
            {copySources ? <CategoryCopyDialog initialCategoryIds={copySources} categories={categories} departments={departments} onClose={() => setCopySources(null)} /> : null}
            <ConfirmDestructiveAction
                open={Boolean(deleting)}
                onOpenChange={(open) => { if (!open) setDeleting(null); }}
                title={t('Delete category?')}
                description={<>{t('The unused category')} <strong>{deleting?.name}</strong> {t('will be permanently deleted.')}</>}
                pending={remove.isPending}
                onConfirm={() => { if (deleting) remove.mutate(deleting); }}
            />
            <ConfirmDestructiveAction
                open={Boolean(archiving)}
                onOpenChange={(open) => { if (!open) setArchiving(null); }}
                title={t(archiving?.length === 1 ? 'Archive {count} category?' : 'Archive {count} categories?', { count: archiving?.length ?? 0 })}
                description={archivingTickets
                    ? t('It can no longer be chosen for new tickets. Existing tickets keep it ({count}), and you can restore it at any time.', { count: archivingTickets })
                    : t('It can no longer be chosen for new tickets. You can restore it at any time.')}
                confirmLabel={t('Archive')}
                pendingLabel={t('Please wait…')}
                actionClassName="bg-primary text-primary-foreground hover:bg-primary/90"
                pending={bulk.isPending}
                onConfirm={() => { if (archiving) bulk.mutate({ action: 'archive', ids: archiving }); }}
            />
        </div>
    );
}
