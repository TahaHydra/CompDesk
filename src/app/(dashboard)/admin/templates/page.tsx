'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Copy, FileText, Pencil, Plus, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { AdminNameCell, AdminSearch, AdminTable, matchesSearch, type AdminColumn } from '@/components/admin/admin-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { PageHeader } from '@/components/layout/page-header';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { TemplateEditor } from '@/components/admin/template-editor';
import { useLanguage } from '@/components/providers/language-provider';
import { useRememberedState } from '@/components/providers/use-remembered-state';
import { activationLabel } from '@/lib/i18n';
import { localizedTemplateText } from '@/lib/ticket-form/built-in-text';
import { formatDateMinute } from '@/lib/dates';
import type { TicketFormTemplateDefinition } from '@/lib/ticket-form/types';

interface TemplateListItem extends TicketFormTemplateDefinition {
    updatedAt: string;
    usage: {
        departments: Array<{ id: string; name: string }>;
        categories: Array<{ id: string; name: string; queue: { name: string } }>;
        historicalTickets: number;
    };
}

export default function AdminTemplatesPage() {
    const { t, language } = useLanguage();
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const [createOpen, setCreateOpen] = useState(false);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [editing, setEditing] = useState<TicketFormTemplateDefinition | null>(null);
    const [deleting, setDeleting] = useState<TemplateListItem | null>(null);
    const [view, setView] = useRememberedState('templates', { search: '', status: 'all' });

    const templatesQuery = useQuery<TemplateListItem[]>({
        queryKey: ['ticket-form-templates', 'all'],
        queryFn: async () => {
            const response = await fetch('/api/ticket-form-templates?includeArchived=true');
            if (!response.ok) throw new Error('Failed to load ticket templates');
            return response.json();
        },
    });

    const refresh = () => queryClient.invalidateQueries({ queryKey: ['ticket-form-templates'] });
    const createTemplate = useMutation({
        mutationFn: async (input: { name: string; description?: string | null; sourceTemplateId?: string }) => {
            const response = await fetch('/api/ticket-form-templates', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to create template');
            return payload;
        },
        onSuccess: async (template) => {
            await refresh();
            setCreateOpen(false); setName(''); setDescription('');
            toast({ title: t('Template created') });
            setEditing(template);
        },
        onError: (error: Error) => toast({ title: t('Template could not be created'), description: t(error.message), variant: 'destructive' }),
    });
    const lifecycle = useMutation({
        mutationFn: async ({ template, action }: { template: TemplateListItem; action: 'archive' | 'restore' | 'delete' }) => {
            const endpoint = action === 'restore'
                ? `/api/ticket-form-templates/${template.id}?action=restore`
                : `/api/ticket-form-templates/${template.id}?mode=${action === 'delete' ? 'hard' : 'archive'}`;
            const response = await fetch(endpoint, { method: action === 'restore' ? 'POST' : 'DELETE' });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Template action failed');
            return { action };
        },
        onSuccess: async ({ action }) => { await refresh(); toast({ title: t(action === 'delete' ? 'Template deleted' : action === 'restore' ? 'Template restored' : 'Template archived') }); },
        onError: (error: Error) => toast({ title: t('Template action failed'), description: t(error.message), variant: 'destructive' }),
        onSettled: () => setDeleting(null),
    });

    const templates = templatesQuery.data ?? [];
    const text = (template: TemplateListItem) => localizedTemplateText(template, t);
    const places = ({ usage }: TemplateListItem) => [...usage.departments.map(({ name }) => name), ...usage.categories.map((category) => `${category.queue.name} / ${category.name}`)];
    const listed = templates.filter((template) => (view.status === 'all' || Boolean(template.archivedAt) === (view.status === 'archived'))
        && matchesSearch(view.search, text(template).name, text(template).description, ...places(template)));
    const columns: AdminColumn<TemplateListItem>[] = [
        {
            id: 'name', label: t('Ticket form'), order: (template) => text(template).name,
            render: (template) => <AdminNameCell name={text(template).name} description={text(template).description} editLabel={t('Edit')} muted={Boolean(template.archivedAt)} onEdit={() => setEditing(template)}
                badge={template.isSystemDefault ? <span title={t('Protected default')}><ShieldCheck className="h-4 w-4 shrink-0 text-primary" role="img" aria-label={t('Protected default')} /></span> : null} />,
        },
        { id: 'status', label: t('Status'), plain: true, order: (template) => Number(Boolean(template.archivedAt)), render: (template) => <Badge variant={template.archivedAt ? 'inactive' : 'active'}>{activationLabel(language, 'template', !template.archivedAt)}</Badge> },
        {
            id: 'used', label: t('Used by'), className: 'md:max-w-60', order: (template) => places(template).length,
            render: (template) => places(template).length ? <span className="md:block md:truncate" title={places(template).join('\n')}>{places(template).join(', ')}</span> : <span className="text-muted-foreground">—</span>,
        },
        { id: 'fields', label: t('Fields'), className: 'md:hidden lg:table-cell', order: (template) => template.fields.length, render: (template) => template.fields.length },
        { id: 'tickets', label: t('Tickets'), order: (template) => template.usage.historicalTickets, render: (template) => template.usage.historicalTickets },
        {
            id: 'updated', label: t('Updated'), date: true, className: 'md:hidden xl:table-cell xl:whitespace-nowrap', order: (template) => template.updatedAt,
            render: (template) => <span className="text-xs tabular-nums text-muted-foreground">{formatDateMinute(template.updatedAt, language)} · v{template.version}</span>,
        },
    ];
    return (
        <div className="space-y-6">
            <PageHeader icon={FileText} title={t('Ticket Templates')} description={t('Build reusable forms and assign them to departments or category overrides.')}>
                <Button onClick={() => setCreateOpen(true)} className="gap-2"><Plus className="h-4 w-4" /> {t('New template')}</Button>
            </PageHeader>

            {templatesQuery.isLoading ? <div className="rounded-lg border p-10 text-center text-muted-foreground">{t('Loading templates…')}</div> : null}
            {templatesQuery.isError ? <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-destructive">{t(templatesQuery.error.message)}</div> : null}
            {!templatesQuery.isLoading && templates.length === 0 ? <div className="rounded-lg border border-dashed p-10 text-center text-muted-foreground">{t('No ticket templates are available yet.')}</div> : null}

            {templates.length ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <AdminSearch label={t('Search forms…')} value={view.search} onChange={(search) => setView({ ...view, search })} />
                    <Select value={view.status} onValueChange={(status) => setView({ ...view, status })}>
                        <SelectTrigger aria-label={t('Filter by status')} className="sm:w-52"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">{t('All statuses')}</SelectItem>
                            <SelectItem value="active">{activationLabel(language, 'template', true)}</SelectItem>
                            <SelectItem value="archived">{activationLabel(language, 'template', false)}</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            ) : null}
            {listed.length ? (
                <AdminTable name="templates" rows={listed} columns={columns} actions={(template) => (
                    <>
                        <DropdownMenuItem onSelect={() => setEditing(template)}><Pencil className="mr-2 h-4 w-4" />{t('Edit')}</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => createTemplate.mutate({ sourceTemplateId: template.id, name: t('{name} (copy)', { name: text(template).name }), description: text(template).description })}><Copy className="mr-2 h-4 w-4" />{t('Duplicate')}</DropdownMenuItem>
                        {template.isSystemDefault ? null : (
                            <>
                                <DropdownMenuSeparator />
                                {template.archivedAt
                                    ? <DropdownMenuItem onSelect={() => lifecycle.mutate({ template, action: 'restore' })}><RotateCcw className="mr-2 h-4 w-4" />{t('Restore')}</DropdownMenuItem>
                                    : <DropdownMenuItem onSelect={() => lifecycle.mutate({ template, action: 'archive' })}><Archive className="mr-2 h-4 w-4" />{t('Archive')}</DropdownMenuItem>}
                                {!places(template).length && !template.usage.historicalTickets ? <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(template)}><Trash2 className="mr-2 h-4 w-4" />{t('Delete')}</DropdownMenuItem> : null}
                            </>
                        )}
                    </>
                )} />
            ) : templates.length ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t('No forms match these filters.')}</div> : null}
            <ConfirmDestructiveAction
                open={Boolean(deleting)}
                onOpenChange={(open) => { if (!open) setDeleting(null); }}
                title={t('Delete template?')}
                description={<>{t('The unused template')} <strong>{deleting?.name}</strong> {t('will be permanently deleted.')}</>}
                pending={lifecycle.isPending}
                onConfirm={() => { if (deleting) lifecycle.mutate({ template: deleting, action: 'delete' }); }}
            />

            <Dialog open={createOpen} onOpenChange={setCreateOpen}>
                <DialogContent><DialogHeader><DialogTitle>{t('Create Ticket Template')}</DialogTitle></DialogHeader><div className="space-y-4"><div className="space-y-2"><Label>{t('Name')}</Label><Input value={name} onChange={(event) => setName(event.target.value)} autoFocus /></div><div className="space-y-2"><Label>{t('Description')}</Label><Textarea value={description} onChange={(event) => setDescription(event.target.value)} /></div><p className="text-sm text-muted-foreground">{t('The new template will clone the current protected system default and can then be customized.')}</p></div><DialogFooter><Button variant="outline" onClick={() => setCreateOpen(false)}>{t('Cancel')}</Button><Button disabled={!name.trim() || createTemplate.isPending} onClick={() => createTemplate.mutate({ name, description: description || null })}>{t('Create and edit')}</Button></DialogFooter></DialogContent>
            </Dialog>
            <TemplateEditor template={editing} open={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(null); }} onSaved={() => void refresh()} />
        </div>
    );
}
