'use client';

import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { MULTI_SELECT_OPEN_ATTRIBUTE, MultiSelect } from '@/components/ui/multi-select';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import type { AdminCategory, CategoryDepartment } from '@/components/admin/category-types';
import type { CategoryCopy, CopyOutcome } from '@/lib/category-copy';

const OUTCOME_LABELS: Record<CopyOutcome, string> = {
    create: 'Will be created',
    exists: 'Already exists, kept as it is',
    archived: 'An archived category has this name; restore it instead',
};

async function requestCopy(body: { categoryIds: string[]; queueIds: string[]; preview: boolean }): Promise<{ copies: CategoryCopy[]; created: number }> {
    const response = await fetch('/api/categories/copy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Failed to copy categories');
    return payload;
}

/** Copies categories to other departments after showing what each department will get. */
export function CategoryCopyDialog({ initialCategoryIds, categories, departments, onClose }: {
    initialCategoryIds: string[];
    categories: AdminCategory[];
    departments: CategoryDepartment[];
    onClose: () => void;
}) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [categoryIds, setCategoryIds] = useState(initialCategoryIds);
    const [queueIds, setQueueIds] = useState<string[]>([]);
    const ready = categoryIds.length > 0 && queueIds.length > 0;
    const preview = useQuery({
        queryKey: ['category-copy-preview', categoryIds, queueIds],
        enabled: ready,
        staleTime: 0,
        placeholderData: keepPreviousData,
        queryFn: () => requestCopy({ categoryIds, queueIds, preview: true }),
    });
    const copies = ready ? preview.data?.copies ?? [] : [];
    const creating = copies.filter((copy) => copy.outcome === 'create').length;

    const copy = useMutation({
        mutationFn: () => requestCopy({ categoryIds, queueIds, preview: false }),
        onSuccess: async (result) => {
            await queryClient.invalidateQueries({ queryKey: ['categories'] });
            const skipped = result.copies.length - result.created;
            toast({
                title: t(result.created === 1 ? '{count} category created' : '{count} categories created', { count: result.created }),
                description: skipped ? t('Left unchanged because the name already exists: {count}', { count: skipped }) : undefined,
            });
            onClose();
        },
        onError: (error: Error) => toast({ title: t('Categories could not be copied'), description: t(error.message), variant: 'destructive' }),
    });

    const renderPreview = () => {
        if (!ready) return <p className="text-sm text-muted-foreground">{t('Choose categories and departments to see what will be created.')}</p>;
        if (preview.error) return <p role="alert" className="text-sm text-destructive">{t(preview.error.message)}</p>;
        if (!preview.data) return <p className="text-sm text-muted-foreground">{t('Loading...')}</p>;
        if (!copies.length) return <p className="text-sm text-muted-foreground">{t('These categories already belong to the chosen departments.')}</p>;
        return (
            <>
                <p className="text-sm font-medium">{t('{created} to create, {kept} left unchanged', { created: creating, kept: copies.length - creating })}</p>
                <ul className="max-h-60 divide-y overflow-y-auto rounded-md border text-sm">
                    {copies.map((item) => (
                        <li key={`${item.queueId}:${item.sourceId}`} className="flex flex-wrap items-baseline justify-between gap-x-4 px-3 py-1.5">
                            <span className="min-w-0 truncate"><span className="text-muted-foreground">{item.queueName} / </span>{item.name}</span>
                            <span className={item.outcome === 'create' ? 'text-xs font-medium text-emerald-700 dark:text-emerald-300' : 'text-xs text-muted-foreground'}>{t(OUTCOME_LABELS[item.outcome])}</span>
                        </li>
                    ))}
                </ul>
            </>
        );
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto"
                onEscapeKeyDown={(event) => { if (document.querySelector(`[${MULTI_SELECT_OPEN_ATTRIBUTE}]`)) event.preventDefault(); }}>
                <DialogHeader>
                    <DialogTitle>{t('Copy categories to departments')}</DialogTitle>
                    <DialogDescription>{t('Each department gets its own copy with the same description, ticket form and suggested articles. Later changes to one copy do not affect the others. Tickets are not copied.')}</DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="copy-categories">{t('Categories to copy')}</Label>
                        <MultiSelect
                            id="copy-categories"
                            options={categories.filter((category) => category.isActive).map((category) => ({ value: category.id, label: category.name, group: category.queueId }))}
                            groups={departments.map((department) => ({ id: department.id, label: department.name }))}
                            selected={categoryIds}
                            onChange={setCategoryIds}
                            placeholder={t('Choose categories')}
                            searchPlaceholder={t('Search categories…')}
                        />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="copy-departments">{t('Copy to')}</Label>
                        <MultiSelect
                            id="copy-departments"
                            options={departments.map((department) => ({ value: department.id, label: department.isActive === false ? `${department.name} (${t('Inactive')})` : department.name }))}
                            selected={queueIds}
                            onChange={setQueueIds}
                            placeholder={t('Choose departments')}
                            searchPlaceholder={t('Search departments…')}
                        />
                    </div>
                    <div aria-live="polite" className="space-y-2">{renderPreview()}</div>
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
                    <Button onClick={() => copy.mutate()} disabled={!creating || preview.isFetching || copy.isPending}>
                        {t(creating === 1 ? 'Create {count} category' : 'Create {count} categories', { count: creating })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
