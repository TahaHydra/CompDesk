'use client';

import { useDeferredValue, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { useQuery } from '@tanstack/react-query';
import {
    ArrowRight,
    BookOpen,
    Headphones,
    Search,
    Settings,
    ShieldCheck,
    TicketCheck,
    UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/layout/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { useLanguage } from '@/components/providers/language-provider';
import type { LocalizedHelpArticle, LocalizedHelpCollection } from '@/lib/help-center';

const icons: Record<string, LucideIcon> = {
    book: BookOpen,
    ticket: TicketCheck,
    user: UserRound,
    agent: Headphones,
    settings: Settings,
    shield: ShieldCheck,
};

async function readJson<T>(url: string): Promise<T> {
    const response = await fetch(url);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Failed to load help content');
    if (!Array.isArray(payload)) throw new Error('The server returned an invalid help list');
    return payload as T;
}

export default function HelpCenterPage() {
    const { data: session } = useSession();
    const { t, language } = useLanguage();
    const [search, setSearch] = useState('');
    const deferredSearch = useDeferredValue(search.trim());
    const admin = session?.user?.role === 'ADMIN' || session?.user?.role === 'SUPER_ADMIN';
    const collectionsQuery = useQuery({
        queryKey: ['help-collections', language],
        queryFn: () => readJson<LocalizedHelpCollection[]>('/api/help/collections'),
    });
    const articlesQuery = useQuery({
        queryKey: ['help-articles', language, deferredSearch],
        queryFn: () => readJson<LocalizedHelpArticle[]>(`/api/help/articles${deferredSearch ? `?q=${encodeURIComponent(deferredSearch)}` : ''}`),
    });

    const collections = collectionsQuery.data ?? [];
    const articles = articlesQuery.data ?? [];

    const readError = collectionsQuery.error || articlesQuery.error;
    if (readError && !collectionsQuery.data && !articlesQuery.data) return <div role="alert" className="rounded-lg border p-6">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button className="ml-3" onClick={() => { void collectionsQuery.refetch(); void articlesQuery.refetch(); }}>{t('Try again')}</Button></div>;

    return (
        <div className="space-y-6">
            {readError ? <div role="alert" className="rounded-lg border p-4">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button className="ml-3" onClick={() => { void collectionsQuery.refetch(); void articlesQuery.refetch(); }}>{t('Try again')}</Button></div> : null}
            <PageHeader icon={BookOpen} title={t('Help Center')} description={t('Find answers and step-by-step guidance')}>
                {admin ? <Button asChild variant="outline" className="gap-2"><Link href="/admin/help"><Settings className="h-4 w-4" aria-hidden="true" />{t('Manage Help Center')}</Link></Button> : null}
            </PageHeader>
            <div className="relative max-w-2xl">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('Search the help center...')} aria-label={t('Search the help center...')} className="pl-9" />
            </div>

            {deferredSearch ? (
                <section className="space-y-4" aria-live="polite">
                    <div className="flex items-end justify-between gap-4">
                        <h2 className="text-lg font-semibold">{t('Search results')}</h2>
                        <span className="text-sm text-muted-foreground">{articles.length} {t(articles.length === 1 ? 'article' : 'articles')}</span>
                    </div>
                    {articlesQuery.isLoading ? <LoadingRows /> : articles.length ? (
                        <div className="divide-y rounded-xl border bg-card">
                            {articles.map((article) => (
                                <Link key={article.id} href={`/help/${article.slug}`} className="group flex items-start justify-between gap-4 p-5 transition-colors hover:bg-muted/35">
                                    <div>
                                        <p className="text-xs font-medium text-primary">{article.collection?.title}</p>
                                        <h3 className="mt-1 font-semibold group-hover:text-primary">{article.title}</h3>
                                        {article.summary ? <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{article.summary}</p> : null}
                                    </div>
                                    <ArrowRight className="mt-2 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                                </Link>
                            ))}
                        </div>
                    ) : (
                        <EmptyState icon={Search}>{t('No articles match your search.')}</EmptyState>
                    )}
                </section>
            ) : (
                <section className="space-y-5">
                    <div className="flex items-end justify-between gap-4">
                        <h2 className="text-lg font-semibold">{t('Browse by topic')}</h2>
                        <span className="text-sm text-muted-foreground">{articles.length} {t(articles.length === 1 ? 'article' : 'articles')}</span>
                    </div>
                    {collectionsQuery.isLoading || articlesQuery.isLoading ? <LoadingGrid /> : !collections.length ? (
                        <EmptyState icon={BookOpen} action={admin ? <Button asChild variant="outline"><Link href="/admin/help">{t('Manage Help Center')}</Link></Button> : null}>{t('No articles yet.')}</EmptyState>
                    ) : (
                        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                            {collections.map((collection) => {
                                const Icon = icons[collection.icon || 'book'] || BookOpen;
                                const collectionArticles = articles.filter((article) => article.collectionId === collection.id);
                                return (
                                    <Card key={collection.id} className="border shadow-sm">
                                        <CardHeader className="pb-3">
                                            <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg border bg-muted/45">
                                                <Icon className="h-4.5 w-4.5 text-primary" />
                                            </div>
                                            <CardTitle as="h3">{collection.title}</CardTitle>
                                            {collection.description ? <p className="text-sm leading-relaxed text-muted-foreground">{collection.description}</p> : null}
                                        </CardHeader>
                                        <CardContent className="space-y-1">
                                            {collectionArticles.map((article) => (
                                                <Link key={article.id} href={`/help/${article.slug}`} className="group flex items-center justify-between gap-3 rounded-md px-2 py-2 text-sm hover:bg-muted/50">
                                                    <span className="line-clamp-1 group-hover:text-primary">{article.title}</span>
                                                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                                </Link>
                                            ))}
                                            {!collectionArticles.length ? <p className="px-2 py-2 text-sm text-muted-foreground">{t('No articles yet.')}</p> : null}
                                        </CardContent>
                                    </Card>
                                );
                            })}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}

function LoadingRows() {
    return <div className="space-y-2">{Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-24 animate-pulse rounded-xl bg-muted" />)}</div>;
}

function LoadingGrid() {
    return <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, index) => <div key={index} className="h-56 animate-pulse rounded-xl bg-muted" />)}</div>;
}
