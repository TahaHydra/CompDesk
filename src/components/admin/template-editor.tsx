'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { DynamicTicketForm } from '@/components/ticket-form/dynamic-ticket-form';
import { copyTemplateFieldForEditing, createBlankTemplateField } from '@/lib/ticket-form/client-field-draft';
import { canShowInDetails } from '@/lib/ticket-form/answers';
import type { ConditionalOperator, TicketFormFieldDefinition, TicketFormTemplateDefinition } from '@/lib/ticket-form/types';
import { BUILT_IN_FIELD_TEXT, localizedFieldText, localizedTemplateText, usesShippedLabel } from '@/lib/ticket-form/built-in-text';
import { PRIORITIES, SEVERITIES } from '@/lib/ticket-levels';
import { formatFieldOption, formatRole } from '@/lib/ticket-display';
import type { BuiltInTicketField, FormFieldType, Role } from '@prisma/client';
import { useLanguage } from '@/components/providers/language-provider';

const FIELD_TYPES: Array<{ value: FormFieldType; label: string }> = [
    { value: 'TEXT', label: 'Single-line text' }, { value: 'TEXTAREA', label: 'Multiline text' },
    { value: 'DROPDOWN', label: 'Dropdown' }, { value: 'MULTISELECT', label: 'Multi-select' },
    { value: 'CHECKBOX', label: 'Checkbox' }, { value: 'DATE', label: 'Date' }, { value: 'FILE', label: 'File' },
];
const ROLES: Role[] = ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'];
const BUILT_INS: Array<{ value: BuiltInTicketField; key: string; type: FormFieldType; options?: readonly string[] }> = [
    { value: 'TITLE', key: 'title', type: 'TEXT' },
    { value: 'DESCRIPTION', key: 'description', type: 'TEXTAREA' },
    { value: 'PRIORITY', key: 'priority', type: 'DROPDOWN', options: PRIORITIES },
    { value: 'SEVERITY', key: 'severity', type: 'DROPDOWN', options: SEVERITIES },
    { value: 'ATTACHMENTS', key: 'attachments', type: 'FILE' },
    { value: 'TAGS', key: 'tags', type: 'MULTISELECT' },
];

export function TemplateEditor({
    template,
    open,
    onOpenChange,
    onSaved,
}: {
    template: TicketFormTemplateDefinition | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSaved: () => void;
}) {
    const { t, language } = useLanguage();
    const { toast } = useToast();
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [fields, setFields] = useState<TicketFormFieldDefinition[]>([]);
    const [fieldDialogOpen, setFieldDialogOpen] = useState(false);
    const [draft, setDraft] = useState<TicketFormFieldDefinition | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [previewRole, setPreviewRole] = useState<Role>('USER');
    const [previewValues, setPreviewValues] = useState<Record<string, unknown>>({});
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!template) return;
        const text = localizedTemplateText(template, t);
        setName(text.name);
        setDescription(text.description ?? '');
        setFields(template.fields.map((field) => ({ ...field, visibleTo: [...field.visibleTo], editableBy: [...field.editableBy] })));
        setPreviewValues({});
        // Reloading the draft when only the language changes would discard unsaved edits.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [template]);

    const previewFields = useMemo(() => fields.filter((field) => field.isActive && field.visibleTo.includes(previewRole)), [fields, previewRole]);
    const availableDependencies = draft ? fields.filter((field) => field.id !== draft.id) : [];
    const draftLevels = BUILT_INS.find((item) => item.value === draft?.builtIn)?.options;
    const updateDraft = (update: (current: TicketFormFieldDefinition) => TicketFormFieldDefinition) => {
        setDraft((current) => current ? update(current) : null);
    };

    const openNewField = () => {
        setEditingId(null);
        setDraft(createBlankTemplateField((fields.length + 1) * 10));
        setFieldDialogOpen(true);
    };
    const openEditField = (field: TicketFormFieldDefinition) => {
        setEditingId(field.id);
        setDraft(copyTemplateFieldForEditing(field));
        setFieldDialogOpen(true);
    };
    const chooseBuiltIn = (value: string) => {
        if (value === 'custom') {
            updateDraft((current) => ({ ...current, builtIn: null, fieldKey: '', label: '', type: 'TEXT', options: [] }));
            return;
        }
        const builtIn = BUILT_INS.find((candidate) => candidate.value === value);
        if (!builtIn) return;
        updateDraft((current) => ({ ...current, builtIn: builtIn.value, fieldKey: builtIn.key, label: BUILT_IN_FIELD_TEXT[builtIn.value].label, type: builtIn.type, options: [...(builtIn.options ?? [])] }));
    };
    // Built-in levels keep their stored values and order; only which ones are offered can change.
    const toggleLevel = (levels: readonly string[], level: string) => {
        updateDraft((current) => {
            const selected = levels.filter((item) => item === level ? !current.options.includes(item) : current.options.includes(item));
            return selected.length ? { ...current, options: selected } : current;
        });
    };
    const toggleRole = (property: 'visibleTo' | 'editableBy', role: Role) => {
        updateDraft((current) => {
            const selected = current[property].includes(role);
            let next = selected ? current[property].filter((item) => item !== role) : [...current[property], role];
            if (next.length === 0) next = [role];
            const update: Partial<TicketFormFieldDefinition> = { [property]: next };
            if (property === 'visibleTo' && selected) update.editableBy = current.editableBy.filter((item) => item !== role);
            if (property === 'editableBy' && !selected && !current.visibleTo.includes(role)) update.visibleTo = [...current.visibleTo, role];
            return { ...current, ...update };
        });
    };
    const commitField = () => {
        if (!draft) return;
        if (!draft.label.trim() || !/^[a-z_][a-z0-9_]*$/.test(draft.fieldKey)) {
            toast({ title: t('Enter a valid label and snake_case field key'), variant: 'destructive' });
            return;
        }
        if (fields.some((field) => field.id !== editingId && field.fieldKey === draft.fieldKey)) {
            toast({ title: t('Field keys must be unique'), variant: 'destructive' });
            return;
        }
        const committed = {
            ...draft,
            options: draft.options.map((option) => option.trim()).filter(Boolean),
            validationRules: draft.validationRules ? {
                ...draft.validationRules,
                allowedFileTypes: draft.validationRules.allowedFileTypes?.map((type) => type.trim()).filter(Boolean),
            } : null,
        };
        setFields((current) => editingId ? current.map((field) => field.id === editingId ? committed : field) : [...current, committed]);
        setFieldDialogOpen(false);
        setDraft(null);
    };
    const moveField = (index: number, direction: -1 | 1) => {
        const destination = index + direction;
        if (destination < 0 || destination >= fields.length) return;
        setFields((current) => {
            const next = [...current];
            [next[index], next[destination]] = [next[destination], next[index]];
            return next.map((field, position) => ({ ...field, sortOrder: (position + 1) * 10 }));
        });
    };
    const save = async () => {
        if (!template || !name.trim() || fields.length === 0) return;
        setSaving(true);
        // Untouched system text is saved back in its stored form, not in the administrator's language.
        const shown = localizedTemplateText(template, t);
        const storedName = name === shown.name ? template.name : name;
        const storedDescription = description === (shown.description ?? '') ? template.description : description || null;
        try {
            const response = await fetch(`/api/ticket-form-templates/${template.id}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: storedName, description: storedDescription, fields }),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to save template');
            toast({ title: t('Template saved'), description: t('Version {version}', { version: payload.version }) });
            onSaved();
            onOpenChange(false);
        } catch (error) {
            toast({ title: t('Template could not be saved'), description: error instanceof Error ? t(error.message) : t('Unknown error'), variant: 'destructive' });
        } finally { setSaving(false); }
    };

    return (
        <>
            <Dialog open={open} onOpenChange={onOpenChange}>
                <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto">
                    <DialogHeader><DialogTitle>{t('Edit Ticket Template')}</DialogTitle></DialogHeader>
                    {template ? <div className="space-y-6">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <div className="space-y-2"><Label htmlFor="template-name">{t('Name')}</Label><Input id="template-name" value={name} onChange={(event) => setName(event.target.value)} /></div>
                            <div className="space-y-2"><Label htmlFor="template-description">{t('Description')}</Label><Input id="template-description" value={description} onChange={(event) => setDescription(event.target.value)} /></div>
                        </div>
                        <div className="space-y-3">
                            <div className="flex items-center justify-between gap-3"><div><h3 className="font-semibold">{t('Form Fields')}</h3><p className="text-sm text-muted-foreground">{t('Routing controls are resolved before these fields and cannot be removed.')}</p></div><Button type="button" size="sm" onClick={openNewField}><Plus className="mr-1 h-4 w-4" /> {t('Add field')}</Button></div>
                            <div className="space-y-2">{fields.map((field, index) => {
                                const { label } = localizedFieldText(field, t);
                                const type = FIELD_TYPES.find((item) => item.value === field.type);
                                return <div key={field.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
                                    <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{label}</span><Badge variant="secondary">{type ? t(type.label) : field.type}</Badge>{field.builtIn ? <Badge variant="outline">{t('Built-in')}</Badge> : null}{field.required ? <Badge variant="outline">{t('Required')}</Badge> : null}{field.showInDetails && canShowInDetails(field) ? <Badge variant="outline">{t('In details')}</Badge> : null}{!field.isActive ? <Badge variant="inactive">{t('Hidden')}</Badge> : null}</div><p className="mt-1 text-xs text-muted-foreground">{field.fieldKey} · {t('{count}/12 columns', { count: field.width })} · {field.visibleTo.map((role) => formatRole(role, language)).join(', ')}</p></div>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('Move {name} up', { name: label })} disabled={index === 0} onClick={() => moveField(index, -1)}><ArrowUp className="h-4 w-4" /></Button>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('Move {name} down', { name: label })} disabled={index === fields.length - 1} onClick={() => moveField(index, 1)}><ArrowDown className="h-4 w-4" /></Button>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('Edit {name}', { name: label })} onClick={() => openEditField(field)}><Pencil className="h-4 w-4" /></Button>
                                    <Button type="button" variant="ghost" size="icon" aria-label={t('Remove {name}', { name: label })} className="text-destructive" onClick={() => setFields((current) => current.filter((item) => item.id !== field.id))}><Trash2 className="h-4 w-4" /></Button>
                                </div>;
                            })}</div>
                        </div>
                        <div className="space-y-3 rounded-lg border p-4">
                            <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="flex items-center gap-2 font-semibold"><Eye className="h-4 w-4" /> {t('Preview')}</h3><div className="flex flex-wrap gap-1">{ROLES.map((role) => <Button key={role} type="button" size="sm" variant={previewRole === role ? 'default' : 'outline'} onClick={() => { setPreviewRole(role); setPreviewValues({}); }}>{formatRole(role, language)}</Button>)}</div></div>
                            <DynamicTicketForm fields={previewFields} values={previewValues} role={previewRole} allowUploads={false} onChange={(key, value) => setPreviewValues((current) => ({ ...current, [key]: value }))} />
                        </div>
                    </div> : null}
                    <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button><Button onClick={() => void save()} disabled={saving || !name.trim() || fields.length === 0}><Save className="mr-1 h-4 w-4" /> {saving ? t('Saving…') : t('Save template')}</Button></DialogFooter>
                </DialogContent>
            </Dialog>

            {draft ? <Dialog open={fieldDialogOpen} onOpenChange={(nextOpen) => { setFieldDialogOpen(nextOpen); if (!nextOpen) setDraft(null); }}>
                <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
                    <DialogHeader><DialogTitle>{editingId ? t('Edit form field') : t('Add form field')}</DialogTitle></DialogHeader>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2"><Label>{t('Field kind')}</Label><Select value={draft.builtIn ?? 'custom'} onValueChange={chooseBuiltIn}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="custom">{t('Custom field')}</SelectItem>{BUILT_INS.filter((item) => !fields.some((field) => field.id !== editingId && field.builtIn === item.value)).map((item) => <SelectItem key={item.value} value={item.value}>{t(BUILT_IN_FIELD_TEXT[item.value].label)}</SelectItem>)}</SelectContent></Select></div>
                        <div className="space-y-2"><Label>{t('Type')}</Label><Select value={draft.type} disabled={Boolean(draft.builtIn)} onValueChange={(value) => updateDraft((current) => ({ ...current, type: value as FormFieldType }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{FIELD_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{t(type.label)}</SelectItem>)}</SelectContent></Select></div>
                        <div className="space-y-2"><Label>{t('Label')}</Label><Input value={draft.label} onChange={(event) => updateDraft((current) => ({ ...current, label: event.target.value, fieldKey: current.builtIn ? current.fieldKey : event.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^\d/, '_$&') }))} />{usesShippedLabel(draft) ? <p className="text-xs text-muted-foreground">{t('Standard label, shown as “{label}” in your language. If you change it, everyone sees your wording.', { label: localizedFieldText(draft, t).label })}</p> : null}</div>
                        <div className="space-y-2"><Label>{t('Stable key')}</Label><Input value={draft.fieldKey} disabled={Boolean(draft.builtIn)} onChange={(event) => updateDraft((current) => ({ ...current, fieldKey: event.target.value }))} /></div>
                        <div className="space-y-2"><Label>{t('Placeholder')}</Label><Input value={draft.placeholder ?? ''} onChange={(event) => updateDraft((current) => ({ ...current, placeholder: event.target.value || null }))} /></div>
                        <div className="space-y-2"><Label>{t('Help text')}</Label><Input value={draft.helpText ?? ''} onChange={(event) => updateDraft((current) => ({ ...current, helpText: event.target.value || null }))} /></div>
                        <div className="space-y-2"><Label>{t('Width')}</Label><Select value={String(draft.width)} onValueChange={(value) => updateDraft((current) => ({ ...current, width: Number(value) }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{[4,6,8,12].map((width) => <SelectItem key={width} value={String(width)}>{t('{count}/12 columns', { count: width })}</SelectItem>)}</SelectContent></Select></div>
                        <div className="flex items-center justify-between rounded-md border p-3"><Label>{t('Required')}</Label><Switch checked={draft.required} onCheckedChange={(required) => updateDraft((current) => ({ ...current, required }))} /></div>
                        <div className="flex items-center justify-between rounded-md border p-3"><Label htmlFor="field-active">{t('Active / visible')}</Label><Switch id="field-active" variant="activation" checked={draft.isActive} onCheckedChange={(isActive) => updateDraft((current) => ({ ...current, isActive }))} /></div>
                        {canShowInDetails(draft) ? (
                            <div className="flex items-center justify-between gap-4 rounded-md border p-3 sm:col-span-2">
                                <div><Label htmlFor="field-details">{t('Show in ticket details')}</Label><p id="field-details-help" className="text-xs text-muted-foreground">{t('Lists the answer in the Details panel, next to the requester and the department, on two lines at most. Existing tickets follow too.')}</p></div>
                                <Switch id="field-details" aria-describedby="field-details-help" checked={Boolean(draft.showInDetails)} onCheckedChange={(showInDetails) => updateDraft((current) => ({ ...current, showInDetails }))} />
                            </div>
                        ) : null}
                        {draftLevels ? <div className="space-y-2 sm:col-span-2"><Label id="field-levels">{t('Offered options')}</Label><div role="group" aria-labelledby="field-levels" className="flex flex-wrap gap-2">{draftLevels.map((level) => <Button key={level} type="button" size="sm" variant={draft.options.includes(level) ? 'default' : 'outline'} aria-pressed={draft.options.includes(level)} onClick={() => toggleLevel(draftLevels, level)}>{formatFieldOption(draft, level, language)}</Button>)}</div></div> : null}
                        {(draft.type === 'DROPDOWN' || draft.type === 'MULTISELECT') && !draft.builtIn ? <div className="space-y-2 sm:col-span-2"><Label>{t('Options (one per line)')}</Label><Textarea value={draft.options.join('\n')} onChange={(event) => updateDraft((current) => ({ ...current, options: event.target.value.split('\n') }))} /></div> : null}
                        <div className="grid gap-3 sm:col-span-2 sm:grid-cols-3"><div className="space-y-2"><Label>{t('Minimum length')}</Label><Input type="number" min="0" value={draft.validationRules?.minLength ?? ''} onChange={(event) => updateDraft((current) => ({ ...current, validationRules: { ...current.validationRules, minLength: event.target.value ? Number(event.target.value) : undefined } }))} /></div><div className="space-y-2"><Label>{t('Maximum length')}</Label><Input type="number" min="1" value={draft.validationRules?.maxLength ?? ''} onChange={(event) => updateDraft((current) => ({ ...current, validationRules: { ...current.validationRules, maxLength: event.target.value ? Number(event.target.value) : undefined } }))} /></div><div className="space-y-2"><Label>{t('Regular expression')}</Label><Input value={draft.validationRules?.regex ?? ''} onChange={(event) => updateDraft((current) => ({ ...current, validationRules: { ...current.validationRules, regex: event.target.value || undefined } }))} /></div></div>
                        {draft.type === 'FILE' ? <div className="space-y-2 sm:col-span-2"><Label>{t('Allowed MIME types (comma-separated)')}</Label><Input value={draft.validationRules?.allowedFileTypes?.join(',') ?? ''} onChange={(event) => updateDraft((current) => ({ ...current, validationRules: { ...current.validationRules, allowedFileTypes: event.target.value.split(',') } }))} /></div> : null}
                        <div className="space-y-2 sm:col-span-2"><Label>{t('Conditional visibility')}</Label><div className="grid gap-2 sm:grid-cols-3"><Select value={draft.conditionalRules?.fieldKey ?? 'none'} onValueChange={(value) => updateDraft((current) => ({ ...current, conditionalRules: value === 'none' ? null : { fieldKey: value, operator: 'equals', value: '' } }))}><SelectTrigger><SelectValue placeholder={t('Always visible')} /></SelectTrigger><SelectContent><SelectItem value="none">{t('Always visible')}</SelectItem>{availableDependencies.map((field) => <SelectItem key={field.fieldKey} value={field.fieldKey}>{localizedFieldText(field, t).label}</SelectItem>)}</SelectContent></Select>{draft.conditionalRules ? <><Select value={draft.conditionalRules.operator ?? 'equals'} onValueChange={(operator) => updateDraft((current) => ({ ...current, conditionalRules: current.conditionalRules ? { ...current.conditionalRules, operator: operator as ConditionalOperator } : null }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="equals">{t('Equals')}</SelectItem><SelectItem value="notEquals">{t('Does not equal')}</SelectItem><SelectItem value="contains">{t('Contains')}</SelectItem><SelectItem value="truthy">{t('Is truthy')}</SelectItem></SelectContent></Select><Input disabled={draft.conditionalRules.operator === 'truthy'} value={typeof draft.conditionalRules.value === 'string' ? draft.conditionalRules.value : ''} onChange={(event) => updateDraft((current) => ({ ...current, conditionalRules: current.conditionalRules ? { ...current.conditionalRules, value: event.target.value } : null }))} /></> : null}</div></div>
                        <div className="space-y-2 sm:col-span-2"><Label>{t('Visible to roles')}</Label><div className="flex flex-wrap gap-2">{ROLES.map((role) => <Button key={role} type="button" size="sm" variant={draft.visibleTo.includes(role) ? 'default' : 'outline'} onClick={() => toggleRole('visibleTo', role)}>{formatRole(role, language)}</Button>)}</div></div>
                        <div className="space-y-2 sm:col-span-2"><Label>{t('Editable by roles')}</Label><div className="flex flex-wrap gap-2">{ROLES.map((role) => <Button key={role} type="button" size="sm" variant={draft.editableBy.includes(role) ? 'default' : 'outline'} onClick={() => toggleRole('editableBy', role)}>{formatRole(role, language)}</Button>)}</div></div>
                    </div>
                    <DialogFooter><Button variant="outline" onClick={() => { setFieldDialogOpen(false); setDraft(null); }}>{t('Cancel')}</Button><Button onClick={commitField}>{editingId ? t('Apply changes') : t('Add field')}</Button></DialogFooter>
                </DialogContent>
            </Dialog> : null}
        </>
    );
}
