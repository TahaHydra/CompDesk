'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Loader2, Route, Send, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { BackToListLink } from '@/components/tickets/back-to-list';
import { DynamicTicketForm } from '@/components/ticket-form/dynamic-ticket-form';
import type { RichDocument } from '@/lib/rich-text';
import { HelpSuggestionsPanel } from '@/components/help/help-suggestions-panel';
import { defaultSharing, NewTicketSharing, useMyTeams } from '@/components/tickets/team-sharing';
import { DepartmentOptions } from '@/components/department-options';
import { useLanguage } from '@/components/providers/language-provider';
import { createBrowserUuid } from '@/lib/browser-uuid';
import { localizedFieldText, localizedTemplateText } from '@/lib/ticket-form/built-in-text';
import type { FieldIssue } from '@/lib/ticket-form/validation';
import { missingRequiredTicketFields, ticketFormSubmissionValues } from '@/lib/ticket-form/client-submission';
import type { Role } from '@prisma/client';
import type { TicketFormFieldDefinition, TicketFormTemplateDefinition, TemplateResolutionSource } from '@/lib/ticket-form/types';

interface Department { id: string; name: string; description?: string | null; organization?: { id: string; name: string } | null; /** False when only some of its categories are open to this person. */ wholeDepartment?: boolean }
interface Category { id: string; name: string; description?: string | null }
interface TagOption { id: string; name: string; color?: string }
interface ResolvedResponse {
    role: Role;
    template: TicketFormTemplateDefinition;
    fields: TicketFormFieldDefinition[];
    source: TemplateResolutionSource;
    queue: { id: string; name: string };
    category: { id: string; name: string } | null;
}

function hasMeaningfulValues(values: Record<string, unknown>, fields: TicketFormFieldDefinition[] = []) {
    return Object.entries(values).some(([key, value]) => {
        const configured = fields.find((field) => field.fieldKey === key)?.defaultValue;
        if (JSON.stringify(value) === JSON.stringify(configured)) return false;
        if (value === undefined || value === null || value === '') return false;
        if (Array.isArray(value)) return value.length > 0;
        return typeof value === 'boolean' ? value : true;
    });
}

function compatibleValues(current: Record<string, unknown>, previousFields: TicketFormFieldDefinition[], nextFields: TicketFormFieldDefinition[]) {
    const previous = new Map(previousFields.map((field) => [field.fieldKey, field]));
    return Object.fromEntries(nextFields.flatMap((field) => {
        const oldField = previous.get(field.fieldKey);
        if (oldField?.type === field.type && Object.prototype.hasOwnProperty.call(current, field.fieldKey)) {
            const value = current[field.fieldKey];
            if (field.type === 'DROPDOWN' && !field.options.includes(String(value))) return [];
            if (field.type === 'MULTISELECT' && field.builtIn !== 'TAGS' && Array.isArray(value)) return [[field.fieldKey, value.filter((item) => field.options.includes(item))]];
            return [[field.fieldKey, value]];
        }
        return field.defaultValue === undefined || field.defaultValue === null ? [] : [[field.fieldKey, field.defaultValue]];
    }));
}

export default function NewTicketPage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const { t } = useLanguage();
    const [idempotencyKey] = useState(createBrowserUuid);
    const previousFields = useRef<TicketFormFieldDefinition[]>([]);
    const routingApplied = useRef(false);
    const categoryApplied = useRef(false);
    const [queueId, setQueueId] = useState('');
    const [categoryId, setCategoryId] = useState('');
    const [values, setValues] = useState<Record<string, unknown>>({});
    const [descriptionRich, setDescriptionRich] = useState<RichDocument | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [filesUploading, setFilesUploading] = useState(false);
    const [routingMessage, setRoutingMessage] = useState('');
    const [sharedTeamIds, setSharedTeamIds] = useState<string[]>();
    const requestedQueueId = searchParams.get('queueId')?.trim() ?? '';
    const requestedCategoryId = searchParams.get('categoryId')?.trim() ?? '';

    const departmentsQuery = useQuery<Department[]>({
        queryKey: ['queues', 'ticket-routing'],
        queryFn: async () => { const response = await fetch('/api/queues?accessible=true'); if (!response.ok) throw new Error('Failed to load departments'); return response.json(); },
    });
    const categoriesQuery = useQuery<Category[]>({
        queryKey: ['categories', queueId], enabled: Boolean(queueId),
        queryFn: async () => { const response = await fetch(`/api/categories?queueId=${encodeURIComponent(queueId)}`); if (!response.ok) throw new Error('Failed to load categories'); return response.json(); },
    });
    useEffect(() => {
        if (routingApplied.current || !departmentsQuery.data) return;
        routingApplied.current = true;
        if (!requestedQueueId) {
            if (requestedCategoryId) setRoutingMessage('A category preselection requires a valid department. Please choose the routing below.');
            // Nothing to choose when only one department accepts this person's requests.
            if (departmentsQuery.data.length === 1) setQueueId(departmentsQuery.data[0].id);
            return;
        }
        const department = departmentsQuery.data.find((item) => item.id === requestedQueueId);
        if (!department) {
            setRoutingMessage('The requested department is inactive or not available to your account. Please choose an authorized department.');
            return;
        }
        setQueueId(department.id);
    }, [departmentsQuery.data, requestedCategoryId, requestedQueueId]);

    useEffect(() => {
        if (categoryApplied.current || !routingApplied.current || !requestedCategoryId || !queueId || !categoriesQuery.data) return;
        categoryApplied.current = true;
        const category = categoriesQuery.data.find((item) => item.id === requestedCategoryId);
        if (!category) {
            setRoutingMessage('The requested category is inactive or does not belong to the selected department. The department remains selected; choose a valid category.');
            return;
        }
        setCategoryId(category.id);
    }, [categoriesQuery.data, queueId, requestedCategoryId]);
    const myTeams = useMyTeams(Boolean(queueId), queueId).data?.teams ?? [];
    // What the form shows is what is sent: teams that could not be loaded are not shared with.
    const sharedIds = sharedTeamIds ?? defaultSharing(myTeams);
    const department = departmentsQuery.data?.find((item) => item.id === queueId);
    const noUsableCategory = categoriesQuery.data?.length === 0 && department?.wholeDepartment === false;
    const routeComplete = Boolean(queueId && categoriesQuery.data && !noUsableCategory && (categoriesQuery.data.length === 0 || categoryId));
    // Only tags that fit the chosen department and category are offered (the server enforces the same rule).
    const tagsQuery = useQuery<TagOption[]>({
        queryKey: ['tags', 'new-ticket', queueId, categoryId], enabled: routeComplete,
        queryFn: async () => { const response = await fetch(`/api/tags?${new URLSearchParams({ queueId, categoryId })}`); return response.ok ? response.json() : []; },
    });
    const templateQuery = useQuery<ResolvedResponse>({
        queryKey: ['ticket-form-resolution', queueId, categoryId], enabled: routeComplete,
        queryFn: async () => {
            const params = new URLSearchParams({ queueId });
            if (categoryId) params.set('categoryId', categoryId);
            const response = await fetch(`/api/ticket-form/resolve?${params}`);
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to resolve ticket form');
            return payload;
        },
    });

    useEffect(() => {
        const fields = templateQuery.data?.fields;
        if (!fields) return;
        setValues((current) => compatibleValues(current, previousFields.current, fields));
        // The formatted description goes with its field, like any other value the new form does not have.
        if (!fields.some((field) => field.builtIn === 'DESCRIPTION')) setDescriptionRich(null);
        setErrors({});
        previousFields.current = fields;
    }, [templateQuery.data?.template.id, templateQuery.data?.template.version, templateQuery.data?.fields]);

    // Changing department or category drops selected tags that no longer fit, instead of failing on submit.
    useEffect(() => {
        const tagField = templateQuery.data?.fields.find((field) => field.builtIn === 'TAGS');
        if (!tagField || !tagsQuery.data) return;
        const available = new Set(tagsQuery.data.map((tag) => tag.id));
        setValues((current) => {
            const selected = current[tagField.fieldKey];
            if (!Array.isArray(selected) || selected.every((tagId) => available.has(tagId))) return current;
            return { ...current, [tagField.fieldKey]: selected.filter((tagId) => available.has(tagId)) };
        });
    }, [templateQuery.data?.fields, tagsQuery.data]);

    const visibleRequiredErrors = useMemo(() => {
        const next: Record<string, string> = {};
        const resolved = templateQuery.data;
        if (!resolved) return next;
        for (const field of missingRequiredTicketFields(resolved.fields, values, resolved.role)) {
            next[field.fieldKey] = t('{field} is required', { field: localizedFieldText(field, t).label });
        }
        return next;
    }, [t, templateQuery.data, values]);

    const confirmRoutingChange = () => !hasMeaningfulValues(values, templateQuery.data?.fields) || window.confirm(t('Changing the department or category can change the ticket form. Compatible values will be kept, but other entered values may be removed. Continue?'));
    const changeDepartment = (nextQueueId: string) => {
        if (nextQueueId === queueId || !confirmRoutingChange()) return;
        // Another department has its own teams and defaults.
        setQueueId(nextQueueId); setCategoryId(''); setErrors({}); setSharedTeamIds(undefined);
    };
    const changeCategory = (nextCategoryId: string) => {
        if (nextCategoryId === categoryId || !confirmRoutingChange()) return;
        setCategoryId(nextCategoryId); setErrors({});
    };

    // "This solved it": leave without creating a ticket, confirming first if anything was entered.
    const leaveSolved = () => {
        if (hasMeaningfulValues(values, templateQuery.data?.fields) && !window.confirm(t('Discard this request? What you entered will not be saved.'))) return;
        toast({ title: t('Glad that helped') });
        router.push('/dashboard');
    };

    const createTicket = useMutation({
        mutationFn: async () => {
            const resolved = templateQuery.data;
            if (!resolved) throw new Error('The ticket form is not loaded');
            const submittedValues = ticketFormSubmissionValues(resolved.fields, values, resolved.role);
            // A description hidden by a condition is not submitted, so neither is its formatted version.
            const formatted = descriptionRich && typeof submittedValues.description === 'string' ? { descriptionRich } : {};
            const response = await fetch('/api/tickets', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ idempotencyKey, queueId, categoryId: categoryId || undefined, values: submittedValues, ...formatted, sharedTeamIds: sharedIds }),
            });
            const payload = await response.json();
            if (!response.ok) {
                const error = new Error(payload.error || 'Failed to create ticket') as Error & { issues?: Record<string, FieldIssue> };
                if (payload.issues && typeof payload.issues === 'object') error.issues = payload.issues;
                throw error;
            }
            return payload;
        },
        onSuccess: (ticket) => {
            void queryClient.invalidateQueries({ queryKey: ['tickets'] });
            void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
            toast({ title: t('Ticket created'), description: t('{key} was submitted successfully.', { key: ticket.key }) });
            router.push(`/tickets/${ticket.id}`);
        },
        onError: (error: Error & { issues?: Record<string, FieldIssue> }) => {
            if (error.issues) {
                const labels = new Map((templateQuery.data?.fields ?? []).map((field) => [field.fieldKey, localizedFieldText(field, t).label]));
                setErrors(Object.fromEntries(Object.entries(error.issues).map(([key, issue]) => [
                    key,
                    t(issue.message, { ...issue.values, ...(labels.has(key) ? { field: labels.get(key)! } : {}) }),
                ])));
            }
            toast({ title: t('Ticket could not be created'), description: t(error.message), variant: 'destructive' });
        },
    });

    const submit = () => {
        if (filesUploading) { toast({ title: t('Wait for file uploads to finish'), variant: 'destructive' }); return; }
        if (Object.keys(visibleRequiredErrors).length) { setErrors(visibleRequiredErrors); toast({ title: t('Complete the required fields'), variant: 'destructive' }); return; }
        createTicket.mutate();
    };

    return (
        <div className="mx-auto max-w-3xl space-y-6">
            <div className="flex items-start gap-3">
                <Button asChild variant="ghost" size="icon"><BackToListLink aria-label={t('Back to tickets')}><ArrowLeft className="h-4 w-4" /></BackToListLink></Button>
                <div><h1 className="text-3xl font-bold tracking-tight">{t('New Ticket')}</h1><p className="mt-1 text-muted-foreground">{t('Choose where the request belongs, then complete the resolved form.')}</p></div>
            </div>

            {departmentsQuery.isError || categoriesQuery.isError ? <div role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm">{t('Routing options could not be loaded')} <Button variant="outline" onClick={() => { void departmentsQuery.refetch(); if (queueId) void categoriesQuery.refetch(); }}>{t('Retry')}</Button></div> : null}
            {routingMessage ? <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{t(routingMessage)}</div> : null}
            {departmentsQuery.data?.length === 0 ? <div role="status" className="rounded-lg border p-4 text-sm text-muted-foreground">{t('No department accepts requests from your account yet. Ask an administrator for access.')}</div> : null}
            <Card className="border shadow-sm">
                <CardHeader><CardTitle className="flex items-center gap-2 text-lg"><Route className="h-5 w-5 text-primary" />{t('1. Route the request')}</CardTitle></CardHeader>
                <CardContent className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                        <Label htmlFor="ticket-department">{t('Department')} <span className="text-destructive">*</span></Label>
                        <Select value={queueId} onValueChange={changeDepartment} disabled={departmentsQuery.isLoading}><SelectTrigger id="ticket-department"><SelectValue placeholder={t('Select a department')} /></SelectTrigger><SelectContent><DepartmentOptions departments={departmentsQuery.data ?? []} /></SelectContent></Select>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="ticket-category">{t('Category')}{(categoriesQuery.data?.length ?? 0) > 0 ? <span className="text-destructive"> *</span> : null}</Label>
                        <Select value={categoryId} onValueChange={changeCategory} disabled={!queueId || categoriesQuery.isLoading || categoriesQuery.data?.length === 0}><SelectTrigger id="ticket-category"><SelectValue placeholder={!queueId ? t('Select a department first') : categoriesQuery.data?.length === 0 ? t('No categories in this department') : t('Select a category')} /></SelectTrigger><SelectContent>{(categoriesQuery.data ?? []).map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}</SelectContent></Select>
                        {queueId && categoriesQuery.data?.length === 0 ? <p className="text-xs text-muted-foreground">{t(noUsableCategory ? 'None of your categories in this department accepts new tickets.' : 'This department has no active categories. Its default ticket template will be used.')}</p> : null}
                    </div>
                </CardContent>
            </Card>

            {routeComplete && categoryId ? <HelpSuggestionsPanel categoryId={categoryId} onSolved={leaveSolved} /> : null}

            {routeComplete ? (
                <Card className="border shadow-sm">
                    <CardHeader><div className="flex flex-wrap items-center justify-between gap-2"><CardTitle className="flex items-center gap-2 text-lg"><Sparkles className="h-5 w-5 text-primary" />{t('2. Complete the form')}</CardTitle>{templateQuery.data ? <Badge variant="outline" className="gap-1"><CheckCircle2 className="h-3.5 w-3.5" />{localizedTemplateText(templateQuery.data.template, t).name} · {t(templateQuery.data.source === 'category' ? 'Category override' : templateQuery.data.source === 'department' ? 'Department default' : 'System default')}</Badge> : null}</div></CardHeader>
                    <CardContent className="space-y-6">
                        {templateQuery.isLoading ? <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" />{t('Loading ticket form…')}</div> : null}
                        {templateQuery.isError ? <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{t(templateQuery.error.message)}</div> : null}
                        {templateQuery.data ? <DynamicTicketForm fields={templateQuery.data.fields} values={values} role={templateQuery.data.role} errors={errors} tags={tagsQuery.data ?? []} disabled={createTicket.isPending} onUploadingChange={setFilesUploading} descriptionRich={descriptionRich} onDescriptionRichChange={setDescriptionRich} onChange={(key, value) => { setValues((current) => ({ ...current, [key]: value })); setErrors((current) => { const next = { ...current }; delete next[key]; return next; }); }} /> : null}
                        {templateQuery.data ? <NewTicketSharing teams={myTeams} selected={sharedIds} onChange={setSharedTeamIds} /> : null}
                        <div className="flex flex-col-reverse gap-3 border-t pt-5 sm:flex-row sm:justify-end"><Button asChild variant="outline"><BackToListLink>{t('Cancel')}</BackToListLink></Button><Button onClick={submit} disabled={!templateQuery.data || createTicket.isPending || filesUploading}>{createTicket.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}{t('Submit Ticket')}</Button></div>
                    </CardContent>
                </Card>
            ) : (
                <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t((categoriesQuery.data?.length ?? 0) > 0 ? 'Select a department and category to load the correct ticket form.' : 'Select a department to load the correct ticket form.')}</div>
            )}
        </div>
    );
}
