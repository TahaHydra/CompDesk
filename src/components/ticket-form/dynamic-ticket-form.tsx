'use client';

import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, Trash2, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useLanguage } from '@/components/providers/language-provider';
import { TagChip } from '@/components/tags/tag-chip';
import { TagPicker } from '@/components/tags/tag-picker';
import { cn } from '@/lib/utils';
import { isFieldConditionVisible } from '@/lib/ticket-form/conditions';
import { ticketFormSubmissionValues } from '@/lib/ticket-form/client-submission';
import { localizedFieldText } from '@/lib/ticket-form/built-in-text';
import { formatFieldOption } from '@/lib/ticket-display';
import { PriorityBadge, SeverityBadge } from '@/components/tickets/ticket-badges';
import type { AppLanguage } from '@/lib/i18n';
import type { Role } from '@prisma/client';
import type { TicketFormFieldDefinition, UploadedFieldFile } from '@/lib/ticket-form/types';
import { RichTextEditor } from '@/components/rich-text/lazy-rich-text-editor';
import { plainTextToRichDocument, type RichDocument } from '@/lib/rich-text';

interface TagOption { id: string; name: string; color?: string }

const WIDTH_CLASSES: Record<number, string> = {
    1: 'md:col-span-1', 2: 'md:col-span-2', 3: 'md:col-span-3', 4: 'md:col-span-4',
    5: 'md:col-span-5', 6: 'md:col-span-6', 7: 'md:col-span-7', 8: 'md:col-span-8',
    9: 'md:col-span-9', 10: 'md:col-span-10', 11: 'md:col-span-11', 12: 'md:col-span-12',
};

function fieldOptions(field: TicketFormFieldDefinition, tags: TagOption[], language: AppLanguage) {
    return field.builtIn === 'TAGS'
        ? tags.map((tag) => ({ value: tag.id, label: tag.name, color: tag.color }))
        : field.options.map((option) => ({ value: option, label: formatFieldOption(field, option, language) }));
}

/** Built-in levels look the same here as in lists and ticket details. */
function OptionLabel({ field, option }: { field: TicketFormFieldDefinition; option: { value: string; label: string } }) {
    if (field.builtIn === 'PRIORITY') return <PriorityBadge value={option.value} />;
    if (field.builtIn === 'SEVERITY') return <SeverityBadge value={option.value} />;
    return option.label;
}

function fileList(value: unknown): UploadedFieldFile[] {
    return Array.isArray(value)
        ? value.filter((item): item is UploadedFieldFile => Boolean(item && typeof item === 'object' && 'url' in item))
        : [];
}

export function DynamicTicketForm({
    fields,
    values,
    role,
    errors = {},
    tags = [],
    disabled = false,
    allowUploads = true,
    onUploadingChange,
    onChange,
    descriptionRich,
    onDescriptionRichChange,
}: {
    fields: TicketFormFieldDefinition[];
    values: Record<string, unknown>;
    role: Role;
    errors?: Record<string, string>;
    tags?: TagOption[];
    disabled?: boolean;
    allowUploads?: boolean;
    onUploadingChange?: (uploading: boolean) => void;
    onChange: (fieldKey: string, value: unknown) => void;
    /** When set, the built-in description uses the formatting editor; its plain text still goes through onChange. */
    descriptionRich?: RichDocument | null;
    onDescriptionRichChange?: (document: RichDocument | null) => void;
}) {
    const { t, language } = useLanguage();
    const latestValues = useRef(values);
    latestValues.current = values;
    const [uploading, setUploading] = useState<Set<string>>(new Set());
    const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
    const conditionValues = ticketFormSubmissionValues(fields, values, role);
    const attachmentField = fields.find((field) => field.type === 'FILE' && field.editableBy.includes(role) && isFieldConditionVisible(field.conditionalRules, conditionValues));
    useEffect(() => onUploadingChange?.(uploading.size > 0), [onUploadingChange, uploading.size]);

    const uploadFiles = async (field: TicketFormFieldDefinition, selected: FileList | File[] | null) => {
        if (!selected?.length) return;
        setUploading((current) => new Set(current).add(field.fieldKey));
        setUploadErrors((current) => { const next = { ...current }; delete next[field.fieldKey]; return next; });
        try {

            for (const file of Array.from(selected)) {
                const body = new FormData();
                body.append('file', file);
                const response = await fetch('/api/upload', { method: 'POST', body });
                const payload = await response.json();
                if (!response.ok) throw new Error(payload.error ? t(payload.error) : t('Failed to upload {name}', { name: file.name }));
                const next = [...fileList(latestValues.current[field.fieldKey]), { url: payload.url, filename: payload.filename, mimetype: payload.mimetype, size: payload.size }];
                latestValues.current = { ...latestValues.current, [field.fieldKey]: next };
                onChange(field.fieldKey, next);
            }

        } catch (error) {
            setUploadErrors((current) => ({ ...current, [field.fieldKey]: error instanceof Error ? error.message : t('File upload failed') }));
        } finally {
            setUploading((current) => {
                const next = new Set(current);
                next.delete(field.fieldKey);
                return next;
            });
        }
    };

    return (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
            {fields.filter((field) => isFieldConditionVisible(field.conditionalRules, conditionValues)).map((field) => {
                const editable = field.editableBy.includes(role);
                const fieldDisabled = disabled || !editable;
                const value = values[field.fieldKey];
                const options = fieldOptions(field, tags, language);
                const text = localizedFieldText(field, t);
                const error = errors[field.fieldKey];
                const inputId = `ticket-field-${field.id}`;
                const selectedValues = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
                const descriptionIds = [text.helpText ? `${inputId}-help` : null, error ? `${inputId}-error` : null].filter(Boolean).join(' ') || undefined;
                const isUploading = uploading.has(field.fieldKey);

                return (
                    <div key={field.id} className={cn('space-y-2 md:col-span-12', WIDTH_CLASSES[field.width] ?? 'md:col-span-12')}>
                        {field.type !== 'CHECKBOX' ? <Label id={`${inputId}-label`} htmlFor={field.type === 'MULTISELECT' ? undefined : inputId} className="flex items-center gap-1.5">
                            {text.label}{field.required && editable ? <span className="text-destructive" aria-hidden="true">*</span> : null}{!editable ? <span className="text-xs font-normal text-muted-foreground">{t('(read only)')}</span> : null}
                        </Label> : <div aria-hidden="true" className="hidden h-3.5 md:block" />}

                        {field.type === 'TEXT' ? (
                            <Input id={inputId} value={typeof value === 'string' ? value : ''} placeholder={text.placeholder ?? undefined}
                                aria-invalid={Boolean(error)} aria-describedby={descriptionIds}
                                disabled={fieldDisabled} onChange={(event) => onChange(field.fieldKey, event.target.value)} />
                        ) : null}
                        {field.type === 'TEXTAREA' && field.builtIn === 'DESCRIPTION' && onDescriptionRichChange ? (
                            <RichTextEditor id={inputId} ariaLabel={text.label} ariaDescribedBy={descriptionIds} ariaInvalid={Boolean(error)}
                                initialContent={descriptionRich ?? (typeof value === 'string' && value ? plainTextToRichDocument(value) : null)}
                                placeholder={text.placeholder ?? t('Describe your request… You can paste screenshots here.')} disabled={fieldDisabled} minHeight="9rem"
                                onChange={(document, plain) => { onDescriptionRichChange(document); onChange(field.fieldKey, plain); }}
                                // The ticket does not exist yet: pasted screenshots join the form's attachments.
                                onFiles={attachmentField && allowUploads ? async (files) => { await uploadFiles(attachmentField, files); } : undefined} />
                        ) : null}
                        {field.type === 'TEXTAREA' && !(field.builtIn === 'DESCRIPTION' && onDescriptionRichChange) ? (
                            <Textarea id={inputId} value={typeof value === 'string' ? value : ''} placeholder={text.placeholder ?? undefined}
                                aria-invalid={Boolean(error)} aria-describedby={descriptionIds} rows={6} disabled={fieldDisabled}
                                onChange={(event) => onChange(field.fieldKey, event.target.value)} />
                        ) : null}
                        {field.type === 'DROPDOWN' ? (
                            <Select value={typeof value === 'string' ? value : ''} disabled={fieldDisabled}
                                onValueChange={(next) => onChange(field.fieldKey, next)}>
                                <SelectTrigger id={inputId} aria-invalid={Boolean(error)} aria-describedby={descriptionIds}><SelectValue placeholder={text.placeholder ?? t('Select an option')} /></SelectTrigger>
                                <SelectContent>{options.map((option) => <SelectItem key={option.value} value={option.value} textValue={option.label}><OptionLabel field={field} option={option} /></SelectItem>)}</SelectContent>
                            </Select>
                        ) : null}
                        {field.type === 'MULTISELECT' && field.builtIn === 'TAGS' ? (
                            <div id={inputId} role="group" aria-labelledby={`${inputId}-label`} aria-describedby={descriptionIds} className="flex min-h-10 flex-wrap items-center gap-2">
                                <TagPicker options={tags} selected={selectedValues} disabled={fieldDisabled} label={t(selectedValues.length ? 'Edit tags' : 'Add tags')}
                                    emptyText={t('No tags are available for this department or category')} onChange={(next) => onChange(field.fieldKey, next)} />
                                {tags.filter((tag) => selectedValues.includes(tag.id)).map((tag) => (
                                    <TagChip key={tag.id} tag={tag} removeLabel={t('Remove tag {name}', { name: tag.name })}
                                        onRemove={fieldDisabled ? undefined : () => onChange(field.fieldKey, selectedValues.filter((item) => item !== tag.id))} />
                                ))}
                            </div>
                        ) : null}
                        {field.type === 'MULTISELECT' && field.builtIn !== 'TAGS' ? (
                            <div id={inputId} role="group" aria-labelledby={`${inputId}-label`} aria-describedby={descriptionIds} className="flex min-h-10 flex-wrap gap-2 rounded-md border p-2">
                                {options.length === 0 ? <p className="px-1 text-xs text-muted-foreground">{t('No options available')}</p> : options.map((option) => {
                                    const selected = selectedValues.includes(option.value);
                                    return (
                                        <Button key={option.value} type="button" size="sm" variant={selected ? 'default' : 'outline'}
                                            aria-pressed={selected} disabled={fieldDisabled}
                                            onClick={() => onChange(field.fieldKey, selected ? selectedValues.filter((item) => item !== option.value) : [...selectedValues, option.value])}>
                                            {option.label}
                                        </Button>
                                    );
                                })}
                            </div>
                        ) : null}
                        {field.type === 'CHECKBOX' ? (
                            <label htmlFor={inputId} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                                <input id={inputId} type="checkbox" aria-invalid={Boolean(error)} aria-describedby={descriptionIds} checked={value === true} disabled={fieldDisabled}
                                    onChange={(event) => onChange(field.fieldKey, event.target.checked)} />
                                <span>{text.label}{field.required && editable ? <span className="ml-1 text-destructive" aria-hidden="true">*</span> : null}{!editable ? <span className="ml-1 text-muted-foreground">{t('(read only)')}</span> : null}</span>
                            </label>
                        ) : null}
                        {field.type === 'DATE' ? (
                            <Input id={inputId} type="date" value={typeof value === 'string' ? value : ''} disabled={fieldDisabled}
                                aria-invalid={Boolean(error)} aria-describedby={descriptionIds} onChange={(event) => onChange(field.fieldKey, event.target.value)} />
                        ) : null}
                        {field.type === 'FILE' ? (
                            <div className="space-y-2">
                                <label htmlFor={inputId} className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed p-4 text-sm text-muted-foreground hover:border-primary hover:text-primary">
                                    {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                                    {isUploading ? t('Uploading…') : allowUploads ? t('Choose files') : t('File input preview')}
                                </label>
                                <input id={inputId} type="file" aria-describedby={descriptionIds} aria-invalid={Boolean(error)} multiple className="sr-only" disabled={fieldDisabled || isUploading || !allowUploads}
                                    accept={field.validationRules?.allowedFileTypes?.join(',')}
                                    onChange={(event) => { void uploadFiles(field, event.target.files); event.target.value = ''; }} />
                                {fileList(value).map((file) => (
                                    <div key={file.url} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                                        <FileText className="h-4 w-4 text-muted-foreground" />
                                        <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                                        <Badge variant="outline">{t('{size} KB', { size: Math.max(1, Math.round(file.size / 1024)) })}</Badge>
                                        <Button type="button" variant="ghost" size="icon" disabled={fieldDisabled}
                                            aria-label={t('Remove {name}', { name: file.filename })}
                                            onClick={() => onChange(field.fieldKey, fileList(value).filter((item) => item.url !== file.url))}>
                                            <Trash2 className="h-4 w-4" />
                                        </Button>
                                    </div>
                                ))}
                            </div>
                        ) : null}
                        {text.helpText ? <p id={`${inputId}-help`} className="text-xs text-muted-foreground">{text.helpText}</p> : null}
                        {uploadErrors[field.fieldKey] ? <p className="text-xs font-medium text-destructive" role="alert">{uploadErrors[field.fieldKey]}</p> : null}
                        {error ? <p id={`${inputId}-error`} className="text-xs font-medium text-destructive" role="alert">{error}</p> : null}
                    </div>
                );
            })}
        </div>
    );
}
