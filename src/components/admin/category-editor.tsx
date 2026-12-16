'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MULTI_SELECT_OPEN_ATTRIBUTE, MultiSelect } from '@/components/ui/multi-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import type { AdminCategory, CategoryDepartment, CategoryTemplate } from '@/components/admin/category-types';
import { activationLabel } from '@/lib/i18n';
import { MAX_SUGGESTED_ARTICLES } from '@/lib/help-suggestions';
import { localizedTemplateText } from '@/lib/ticket-form/built-in-text';

interface PublishedArticle { id: string; title: string; collectionId: string; collection: { title: string } }

/** Creates a category, or edits one. Mount it with a new key for each category so its fields start fresh. */
export function CategoryEditor({ category, defaultQueueId, departments, templates, isSuperAdmin, onClose }: {
    category: AdminCategory | null;
    defaultQueueId: string;
    departments: CategoryDepartment[];
    templates: CategoryTemplate[];
    isSuperAdmin: boolean;
    onClose: () => void;
}) {
    const { t, language } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [name, setName] = useState(category?.name ?? '');
    const [description, setDescription] = useState(category?.description ?? '');
    const [queueId, setQueueId] = useState(category?.queueId ?? defaultQueueId);
    const [templateId, setTemplateId] = useState(category?.templateId ?? 'inherit');
    const [isActive, setIsActive] = useState(category?.isActive ?? true);
    const [suggestedArticleIds, setSuggestedArticleIds] = useState<string[]>((category?.suggestedArticles ?? []).map((link) => link.articleId));

    // Only published articles can be suggested; the default list is already published-only.
    const articlesQuery = useQuery<PublishedArticle[]>({
        queryKey: ['help-articles', 'published-for-suggestions'],
        enabled: Boolean(category),
        queryFn: async () => {
            const response = await fetch('/api/help/articles');
            if (!response.ok) throw new Error('Failed to load help articles');
            return response.json();
        },
    });
    const articles = articlesQuery.data ?? [];
    const chooseSuggestions = (next: string[]) => {
        if (next.length > MAX_SUGGESTED_ARTICLES) {
            toast({ title: t('Choose up to {count} articles', { count: MAX_SUGGESTED_ARTICLES }) });
            return;
        }
        setSuggestedArticleIds(next);
    };

    const save = useMutation({
        mutationFn: async () => {
            const selectedTemplateId = templateId === 'inherit' ? null : templateId;
            const body = isSuperAdmin
                ? { ...(category ? { id: category.id, suggestedArticleIds } : {}), name, description, queueId, templateId: selectedTemplateId, isActive }
                : { id: category?.id, templateId: selectedTemplateId, suggestedArticleIds };
            const response = await fetch('/api/categories', {
                method: category ? 'PATCH' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to save category');
            return payload;
        },
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ['categories'] });
            toast({ title: t(category ? 'Category updated' : 'Category created') });
            onClose();
        },
        onError: (error: Error) => toast({ title: t('Category could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    const title = !isSuperAdmin ? `${t('Category settings')} · ${category?.name ?? ''}` : category ? t('Edit category') : t('Create category');
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto"
                onEscapeKeyDown={(event) => { if (document.querySelector(`[${MULTI_SELECT_OPEN_ATTRIBUTE}]`)) event.preventDefault(); }}>
                <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
                <div className="space-y-4">
                    {isSuperAdmin ? (
                        <>
                            <div className="space-y-2">
                                <Label htmlFor="category-name">{t('Name')}</Label>
                                <Input id="category-name" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="category-description">{t('Description')}</Label>
                                <Textarea id="category-description" maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="category-department">{t('Owning department')}</Label>
                                <Select value={queueId} onValueChange={setQueueId}>
                                    <SelectTrigger id="category-department"><SelectValue placeholder={t('Select department')} /></SelectTrigger>
                                    <SelectContent>{departments.map((department) => <SelectItem key={department.id} value={department.id}>{department.name}</SelectItem>)}</SelectContent>
                                </Select>
                                {category && category._count.tickets > 0 && queueId !== category.queueId ? <p role="alert" className="text-xs text-destructive">{t('Categories with historical tickets cannot be moved.')}</p> : null}
                            </div>
                        </>
                    ) : null}
                    <div className="space-y-2">
                        <Label htmlFor="category-template">{t('Template assignment')}</Label>
                        <Select value={templateId} onValueChange={setTemplateId}>
                            <SelectTrigger id="category-template"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="inherit">{t('Inherit department template')}</SelectItem>
                                {templates.map((template) => <SelectItem key={template.id} value={template.id}>{localizedTemplateText(template, t).name}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                    {category ? (
                        <div className="space-y-2">
                            <Label htmlFor="category-suggested-articles">{t('Suggested help articles')}</Label>
                            <MultiSelect
                                id="category-suggested-articles"
                                options={articles.map((article) => ({ value: article.id, label: article.title, group: article.collectionId }))}
                                groups={[...new Map(articles.map((article) => [article.collectionId, { id: article.collectionId, label: article.collection.title }])).values()]}
                                selected={suggestedArticleIds}
                                onChange={chooseSuggestions}
                                placeholder={t('No suggestions')}
                                searchPlaceholder={t('Search articles…')}
                                emptyText={articlesQuery.isLoading ? t('Loading...') : t('No published help articles')}
                            />
                            <p className="text-xs text-muted-foreground">{t('Shown, in this order, to people who choose this category when creating a ticket. Up to {count}; unpublished articles are not shown.', { count: MAX_SUGGESTED_ARTICLES })}</p>
                        </div>
                    ) : null}
                    {isSuperAdmin ? (
                        <div className="flex items-center justify-between rounded-md border p-3">
                            <div>
                                <Label htmlFor="category-active">{activationLabel(language, 'category', true)}</Label>
                                <p className="text-xs text-muted-foreground">{t('Archived categories remain on historical tickets.')}</p>
                            </div>
                            <Switch id="category-active" checked={isActive} onCheckedChange={setIsActive} />
                        </div>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
                    <Button onClick={() => save.mutate()} disabled={(isSuperAdmin ? !name.trim() || !queueId : !category) || save.isPending}>
                        {t(!isSuperAdmin ? 'Save' : category ? 'Save category' : 'Create category')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
