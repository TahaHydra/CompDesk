'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import { AdminNameCell, AdminTable, type AdminColumn } from '@/components/admin/admin-table';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { MarkdownArticle } from '@/components/help/markdown-article';
import { useLanguage } from '@/components/providers/language-provider';
import { HELP_ICON_KEYS, helpContentLanguages, localizedHelpTitle } from '@/lib/help-center';
import type { AppLanguage } from '@/lib/i18n';

interface RawCollection {
    id: string;
    slug: string;
    titleEn: string;
    titleFr: string;
    descriptionEn: string | null;
    descriptionFr: string | null;
    icon: string | null;
    sortOrder: number;
    isPublished: boolean;
    _count: { articles: number };
}

interface RawArticle {
    id: string;
    collectionId: string;
    slug: string;
    titleEn: string;
    titleFr: string;
    summaryEn: string | null;
    summaryFr: string | null;
    contentEn: string;
    contentFr: string;
    sortOrder: number;
    isPublished: boolean;
    collection: RawCollection;
}

type CollectionDraft = Omit<RawCollection, 'id' | '_count'> & { id?: string };
type ArticleDraft = Omit<RawArticle, 'id' | 'collection'> & { id?: string };

const emptyCollection = (): CollectionDraft => ({
    slug: '', titleEn: '', titleFr: '', descriptionEn: '', descriptionFr: '', icon: 'book', sortOrder: 0, isPublished: true,
});
const emptyArticle = (collectionId = ''): ArticleDraft => ({
    collectionId, slug: '', titleEn: '', titleFr: '', summaryEn: '', summaryFr: '', contentEn: '', contentFr: '', sortOrder: 0, isPublished: true,
});

async function requestJson(url: string, options?: RequestInit) {
    const response = await fetch(url, options);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Request failed');
    return payload;
}

export function HelpCenterManager() {
    const { language, t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const searchParams = useSearchParams();
    const [collectionDialog, setCollectionDialog] = useState(false);
    const [articleDialog, setArticleDialog] = useState(false);
    const [collectionDraft, setCollectionDraft] = useState<CollectionDraft>(emptyCollection());
    const [articleDraft, setArticleDraft] = useState<ArticleDraft>(emptyArticle());
    const [collectionFilter, setCollectionFilter] = useState('all');
    const [collectionLanguages, setCollectionLanguages] = useState<AppLanguage[]>([language]);
    const [articleLanguages, setArticleLanguages] = useState<AppLanguage[]>([language]);
    const [deletingArticle, setDeletingArticle] = useState<{ id: string; name: string } | null>(null);
    const openedArticleId = useRef<string | null>(null);

    const collectionsQuery = useQuery({
        queryKey: ['help-admin-collections'],
        queryFn: async () => { const payload = await requestJson('/api/help/collections?includeDrafts=true&raw=true'); if (!Array.isArray(payload)) throw new Error('The server returned an invalid help list'); return payload as RawCollection[]; },
    });
    const articlesQuery = useQuery({
        queryKey: ['help-admin-articles'],
        queryFn: async () => { const payload = await requestJson('/api/help/articles?includeDrafts=true&raw=true'); if (!Array.isArray(payload)) throw new Error('The server returned an invalid help list'); return payload as RawArticle[]; },
    });
    const collections = useMemo(() => collectionsQuery.data ?? [], [collectionsQuery.data]);
    const articles = useMemo(() => articlesQuery.data ?? [], [articlesQuery.data]);
    const visibleArticles = useMemo(() => collectionFilter === 'all' ? articles : articles.filter((article) => article.collectionId === collectionFilter), [articles, collectionFilter]);

    useEffect(() => {
        const articleId = searchParams.get('article');
        if (!articleId) { openedArticleId.current = null; return; }
        if (!articles.length || articleDialog || openedArticleId.current === articleId) return;
        const article = articles.find((item) => item.id === articleId);
        if (article) {
            openedArticleId.current = articleId;
            setArticleDraft({
                id: article.id, collectionId: article.collectionId, slug: article.slug, titleEn: article.titleEn, titleFr: article.titleFr,
                summaryEn: article.summaryEn, summaryFr: article.summaryFr, contentEn: article.contentEn, contentFr: article.contentFr,
                sortOrder: article.sortOrder, isPublished: article.isPublished,
            });
            setArticleLanguages(helpContentLanguages(article, language));
            setArticleDialog(true);
        }
    }, [articleDialog, articles, language, searchParams]);

    const refresh = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['help-admin-collections'] }),
            queryClient.invalidateQueries({ queryKey: ['help-admin-articles'] }),
            queryClient.invalidateQueries({ queryKey: ['help-collections'] }),
            queryClient.invalidateQueries({ queryKey: ['help-articles'] }),
            queryClient.invalidateQueries({ queryKey: ['help-article'] }),
        ]);
    };

    const saveCollection = useMutation({
        mutationFn: () => requestJson('/api/help/collections', {
            method: collectionDraft.id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectionDraft),
        }),
        onSuccess: async () => { await refresh(); setCollectionDialog(false); toast({ title: t('Help collection saved') }); },
        onError: (error: Error) => toast({ title: t('Help content could not be saved'), description: t(error.message), variant: 'destructive' }),
    });
    const saveArticle = useMutation({
        mutationFn: () => requestJson('/api/help/articles', {
            method: articleDraft.id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(articleDraft),
        }),
        onSuccess: async () => { await refresh(); setArticleDialog(false); toast({ title: t('Help article saved') }); },
        onError: (error: Error) => toast({ title: t('Help content could not be saved'), description: t(error.message), variant: 'destructive' }),
    });
    const deleteCollection = useMutation({
        mutationFn: (id: string) => requestJson(`/api/help/collections?id=${id}`, { method: 'DELETE' }),
        onSuccess: refresh,
        onError: (error: Error) => toast({ title: t('Help content could not be saved'), description: t(error.message), variant: 'destructive' }),
    });
    const deleteArticle = useMutation({
        mutationFn: (id: string) => requestJson(`/api/help/articles?id=${id}`, { method: 'DELETE' }),
        onSuccess: refresh,
        onError: (error: Error) => toast({ title: t('Help content could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    const editCollection = (collection: RawCollection) => {
        setCollectionDraft({ id: collection.id, slug: collection.slug, titleEn: collection.titleEn, titleFr: collection.titleFr, descriptionEn: collection.descriptionEn, descriptionFr: collection.descriptionFr, icon: collection.icon, sortOrder: collection.sortOrder, isPublished: collection.isPublished });
        setCollectionLanguages(helpContentLanguages(collection, language));
        setCollectionDialog(true);
    };
    const editArticle = (article: RawArticle) => {
        setArticleDraft({ id: article.id, collectionId: article.collectionId, slug: article.slug, titleEn: article.titleEn, titleFr: article.titleFr, summaryEn: article.summaryEn, summaryFr: article.summaryFr, contentEn: article.contentEn, contentFr: article.contentFr, sortOrder: article.sortOrder, isPublished: article.isPublished });
        setArticleLanguages(helpContentLanguages(article, language));
        setArticleDialog(true);
    };
    const createCollection = () => {
        setCollectionDraft(emptyCollection());
        setCollectionLanguages([language]);
        setCollectionDialog(true);
    };
    const createArticle = () => {
        setArticleDraft(emptyArticle(collections[0]?.id));
        setArticleLanguages([language]);
        setArticleDialog(true);
    };

    const readError = collectionsQuery.error || articlesQuery.error;
    if (readError && !collectionsQuery.data && !articlesQuery.data) return <div role="alert" className="rounded-lg border p-6">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button className="ml-3" onClick={() => { void collectionsQuery.refetch(); void articlesQuery.refetch(); }}>{t('Try again')}</Button></div>;

    const listed = visibleArticles.map((article) => ({ ...article, name: localizedHelpTitle(article, language) }));
    const columns: AdminColumn<typeof listed[number]>[] = [
        { id: 'name', label: t('Article'), order: (article) => article.name, render: (article) => <AdminNameCell name={article.name} editLabel={t('Edit')} onEdit={() => editArticle(article)} /> },
        { id: 'collection', label: t('Collection'), order: (article) => localizedHelpTitle(article.collection, language), render: (article) => localizedHelpTitle(article.collection, language) },
        { id: 'status', label: t('Status'), plain: true, order: (article) => Number(!article.isPublished), render: (article) => <Badge variant={article.isPublished ? 'active' : 'outline'}>{t(article.isPublished ? 'Published' : 'Draft')}</Badge> },
    ];

    return (
        <Tabs defaultValue="articles" className="space-y-5">
            {readError ? <div role="alert" className="rounded-lg border p-4">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button className="ml-3" onClick={() => { void collectionsQuery.refetch(); void articlesQuery.refetch(); }}>{t('Try again')}</Button></div> : null}
            <TabsList><TabsTrigger value="articles">{t('Articles')} ({articles.length})</TabsTrigger><TabsTrigger value="collections">{t('Collections')} ({collections.length})</TabsTrigger></TabsList>

            <TabsContent value="articles" className="space-y-4">
                {collections.length ? <><div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <Select value={collectionFilter} onValueChange={setCollectionFilter}>
                        <SelectTrigger aria-label={t('Collections')} className="sm:w-64"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="all">{t('All collections')}</SelectItem>{collections.map((collection) => <SelectItem key={collection.id} value={collection.id}>{localizedHelpTitle(collection, language)}</SelectItem>)}</SelectContent>
                    </Select>
                    <Button onClick={createArticle}><Plus className="mr-2 h-4 w-4" />{t('Create article')}</Button>
                </div>
                {listed.length ? (
                    <AdminTable name="help-articles" rows={listed} columns={columns} actions={(article) => (
                        <>
                            <DropdownMenuItem onSelect={() => editArticle(article)}><Pencil className="mr-2 h-4 w-4" />{t('Edit')}</DropdownMenuItem>
                            <DropdownMenuItem asChild><Link href={`/help/${article.slug}`}><BookOpen className="mr-2 h-4 w-4" />{t('View article')}</Link></DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeletingArticle(article)}><Trash2 className="mr-2 h-4 w-4" />{t('Delete')}</DropdownMenuItem>
                        </>
                    )} />
                ) : <EmptyState icon={BookOpen}>{t('No articles yet.')}</EmptyState>}
                <ConfirmDestructiveAction open={Boolean(deletingArticle)} onOpenChange={(open) => { if (!open) setDeletingArticle(null); }} title={t('Delete article?')}
                    description={<>{t('The article')} <strong>{deletingArticle?.name}</strong> {t('will be permanently deleted.')}</>}
                    pending={deleteArticle.isPending} onConfirm={() => { if (deletingArticle) deleteArticle.mutate(deletingArticle.id, { onSettled: () => setDeletingArticle(null) }); }} />
                </> : <EmptyState icon={BookOpen} title={t('Create your first help collection')} action={<Button onClick={createCollection}><Plus className="mr-2 h-4 w-4" />{t('Create collection')}</Button>}>{t('Collections organize related articles. Create one before adding your first article.')}</EmptyState>}
            </TabsContent>

            <TabsContent value="collections" className="space-y-4">
                <div className="flex justify-end"><Button onClick={createCollection}><Plus className="mr-2 h-4 w-4" />{t('Create collection')}</Button></div>
                <div className="grid gap-4 md:grid-cols-2">
                    {collections.map((collection) => (
                        <Card key={collection.id} className="shadow-sm"><CardHeader className="pb-3"><div className="flex items-start justify-between gap-3"><div><CardTitle className="flex items-center gap-2"><BookOpen className="h-4 w-4 text-primary" />{localizedHelpTitle(collection, language)}</CardTitle>{collection.titleEn && collection.titleFr ? <p className="mt-1 text-sm text-muted-foreground">{language === 'fr' ? collection.titleEn : collection.titleFr}</p> : null}</div><Badge variant={collection.isPublished ? 'secondary' : 'outline'}>{collection.isPublished ? t('Published') : t('Draft')}</Badge></div></CardHeader><CardContent className="flex items-center justify-between"><span className="text-sm text-muted-foreground">{collection._count.articles} {t(collection._count.articles === 1 ? 'article' : 'articles')}</span><div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => editCollection(collection)}><Pencil className="mr-1 h-3.5 w-3.5" />{t('Edit')}</Button><ConfirmDestructiveAction title={t('Delete collection?')} description={<>{t('The empty collection')} <strong>{localizedHelpTitle(collection, language)}</strong> {t('will be permanently deleted.')}</>} pending={deleteCollection.isPending} disabled={collection._count.articles > 0} onConfirm={() => deleteCollection.mutate(collection.id)} trigger={<Button size="sm" variant="ghost" className="text-destructive" disabled={collection._count.articles > 0} aria-label={t('Delete {name}', { name: localizedHelpTitle(collection, language) })}><Trash2 className="h-3.5 w-3.5" /></Button>} /></div></CardContent></Card>
                    ))}
                    {!collections.length ? <EmptyState icon={BookOpen} className="md:col-span-2">{t('No collections yet.')}</EmptyState> : null}
                </div>
            </TabsContent>

            <CollectionDialog open={collectionDialog} onOpenChange={setCollectionDialog} draft={collectionDraft} setDraft={setCollectionDraft} languages={collectionLanguages} setLanguages={setCollectionLanguages} save={() => saveCollection.mutate()} saving={saveCollection.isPending} />
            <ArticleDialog open={articleDialog} onOpenChange={setArticleDialog} draft={articleDraft} setDraft={setArticleDraft} collections={collections} languages={articleLanguages} setLanguages={setArticleLanguages} language={language} save={() => saveArticle.mutate()} saving={saveArticle.isPending} />
        </Tabs>
    );
}

interface LanguageProps {
    languages: AppLanguage[];
    setLanguages: (languages: AppLanguage[]) => void;
}

function LanguageSelector({ languages, setLanguages }: LanguageProps) {
    const { t } = useLanguage();
    const addLanguage = (language: AppLanguage) => {
        if (!languages.includes(language)) setLanguages([...languages, language].sort());
    };
    const missingLanguage = (['en', 'fr'] as const).find((item) => !languages.includes(item));
    return <div className="space-y-2"><Label>{t('Content languages')}</Label><div className="flex flex-wrap gap-2" aria-label={t('Content languages')}>{languages.map((item) => <Badge key={item} variant="secondary">{item === 'en' ? 'English' : 'Français'}</Badge>)}{missingLanguage ? <Button type="button" size="sm" variant="outline" onClick={() => addLanguage(missingLanguage)}><Plus className="mr-1 h-3.5 w-3.5" />{missingLanguage === 'en' ? t('Add English translation') : t('Add French translation')}</Button> : null}</div><p className="text-xs text-muted-foreground">{t('Your primary language is selected first. Add the other translation whenever it is ready.')}</p></div>;
}

function CollectionFields({ language, draft, setDraft }: { language: AppLanguage; draft: CollectionDraft; setDraft: (draft: CollectionDraft) => void }) {
    const { t } = useLanguage();
    const french = language === 'fr';
    return <div className="space-y-4"><Field label={t('Title')}><Input value={french ? draft.titleFr : draft.titleEn} onChange={(event) => setDraft({ ...draft, [french ? 'titleFr' : 'titleEn']: event.target.value })} /></Field><Field label={french ? t('Description') : t('Description')}><Textarea value={(french ? draft.descriptionFr : draft.descriptionEn) ?? ''} onChange={(event) => setDraft({ ...draft, [french ? 'descriptionFr' : 'descriptionEn']: event.target.value })} /></Field></div>;
}

function CollectionDialog({ open, onOpenChange, draft, setDraft, languages, setLanguages, save, saving }: { open: boolean; onOpenChange: (open: boolean) => void; draft: CollectionDraft; setDraft: (draft: CollectionDraft) => void; save: () => void; saving: boolean } & LanguageProps) {
    const { t } = useLanguage();
    const translations = languages.length === 2
        ? <Tabs defaultValue={languages[0]}><TabsList><TabsTrigger value="en">English</TabsTrigger><TabsTrigger value="fr">Français</TabsTrigger></TabsList><TabsContent value="en"><CollectionFields language="en" draft={draft} setDraft={setDraft} /></TabsContent><TabsContent value="fr"><CollectionFields language="fr" draft={draft} setDraft={setDraft} /></TabsContent></Tabs>
        : <CollectionFields language={languages[0]} draft={draft} setDraft={setDraft} />;
    const titleValid = languages.every((language) => (language === 'fr' ? draft.titleFr : draft.titleEn).trim().length >= 2);
    return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{t(draft.id ? 'Edit collection' : 'Create collection')}</DialogTitle></DialogHeader><div className="grid gap-4 sm:grid-cols-2"><Field label={t('Slug')}><Input value={draft.slug} onChange={(event) => setDraft({ ...draft, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} /></Field><Field label={t('Order')}><Input type="number" value={draft.sortOrder} onChange={(event) => setDraft({ ...draft, sortOrder: Number(event.target.value) })} /></Field><div className="sm:col-span-2"><LanguageSelector languages={languages} setLanguages={setLanguages} /></div><div className="sm:col-span-2">{translations}</div><Field label={t('Icon')}><Select value={draft.icon || 'book'} onValueChange={(icon) => setDraft({ ...draft, icon })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{HELP_ICON_KEYS.map((icon) => <SelectItem key={icon} value={icon}>{icon}</SelectItem>)}</SelectContent></Select></Field><div className="flex items-center justify-between rounded-md border p-3"><Label>{t('Published')}</Label><Switch checked={draft.isPublished} onCheckedChange={(isPublished) => setDraft({ ...draft, isPublished })} /></div></div><DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button><Button onClick={save} disabled={saving || !draft.slug || !titleValid}>{t(draft.id ? 'Save' : 'Create collection')}</Button></DialogFooter></DialogContent></Dialog>;
}

function ArticleFields({ language, draft, setDraft }: { language: AppLanguage; draft: ArticleDraft; setDraft: (draft: ArticleDraft) => void }) {
    const { t } = useLanguage();
    const french = language === 'fr';
    return <div className="space-y-4"><Field label={t('Title')}><Input value={french ? draft.titleFr : draft.titleEn} onChange={(event) => setDraft({ ...draft, [french ? 'titleFr' : 'titleEn']: event.target.value })} /></Field><Field label={t('Summary')}><Textarea rows={2} value={(french ? draft.summaryFr : draft.summaryEn) ?? ''} onChange={(event) => setDraft({ ...draft, [french ? 'summaryFr' : 'summaryEn']: event.target.value })} /></Field><ContentEditor value={french ? draft.contentFr : draft.contentEn} onChange={(content) => setDraft({ ...draft, [french ? 'contentFr' : 'contentEn']: content })} /></div>;
}

function ArticleDialog({ open, onOpenChange, draft, setDraft, collections, languages, setLanguages, language, save, saving }: { open: boolean; onOpenChange: (open: boolean) => void; draft: ArticleDraft; setDraft: (draft: ArticleDraft) => void; collections: RawCollection[]; language: AppLanguage; save: () => void; saving: boolean } & LanguageProps) {
    const { t } = useLanguage();
    const translations = languages.length === 2
        ? <Tabs defaultValue={languages.includes(language) ? language : languages[0]}><TabsList><TabsTrigger value="en">English</TabsTrigger><TabsTrigger value="fr">Français</TabsTrigger></TabsList><TabsContent value="en"><ArticleFields language="en" draft={draft} setDraft={setDraft} /></TabsContent><TabsContent value="fr"><ArticleFields language="fr" draft={draft} setDraft={setDraft} /></TabsContent></Tabs>
        : <ArticleFields language={languages[0]} draft={draft} setDraft={setDraft} />;
    const translationsValid = languages.every((item) => (item === 'fr' ? draft.titleFr.trim().length >= 2 && draft.contentFr.trim().length >= 20 : draft.titleEn.trim().length >= 2 && draft.contentEn.trim().length >= 20));
    return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-5xl"><DialogHeader><DialogTitle>{t(draft.id ? 'Edit article' : 'Create article')}</DialogTitle></DialogHeader><div className="grid gap-4 sm:grid-cols-3"><Field label={t('Collections')}><Select value={draft.collectionId} onValueChange={(collectionId) => setDraft({ ...draft, collectionId })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{collections.map((collection) => <SelectItem key={collection.id} value={collection.id}>{localizedHelpTitle(collection, language)}</SelectItem>)}</SelectContent></Select></Field><Field label={t('Slug')}><Input value={draft.slug} onChange={(event) => setDraft({ ...draft, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} /></Field><Field label={t('Order')}><Input type="number" value={draft.sortOrder} onChange={(event) => setDraft({ ...draft, sortOrder: Number(event.target.value) })} /></Field></div><LanguageSelector languages={languages} setLanguages={setLanguages} />{translations}<div className="flex items-center justify-between rounded-md border p-3"><div><Label>{t('Published')}</Label><p className="text-xs text-muted-foreground">{t('Draft articles are visible only to administrators.')}</p></div><Switch checked={draft.isPublished} onCheckedChange={(isPublished) => setDraft({ ...draft, isPublished })} /></div><DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button><Button onClick={save} disabled={saving || !draft.collectionId || !draft.slug || !translationsValid}>{t(draft.id ? 'Save' : 'Create article')}</Button></DialogFooter></DialogContent></Dialog>;
}

function ContentEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
    const { t } = useLanguage();
    return <div className="grid gap-4 lg:grid-cols-2"><Field label={t('Markdown content')}><Textarea className="min-h-80 font-mono text-sm" value={value} onChange={(event) => onChange(event.target.value)} placeholder={'## Heading\n\nWrite clear guidance here.\n\n- First step\n- Second step'} /></Field><div className="min-h-80 rounded-lg border bg-card p-5"><p className="mb-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t('Preview')}</p>{value ? <MarkdownArticle content={value} /> : <p className="text-sm text-muted-foreground">{t('Nothing to preview yet.')}</p>}</div></div>;
}

function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
    return <div className={`space-y-2 ${wide ? 'sm:col-span-2' : ''}`}><Label>{label}</Label>{children}</div>;
}
