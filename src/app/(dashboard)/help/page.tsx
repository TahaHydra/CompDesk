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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/layout/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { useLanguage } from '@/components/providers/language-provider';
import type { LocalizedHelpArticle, LocalizedHelpCollection } from '@/lib/help-center';
import { cn } from '@/lib/utils';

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

    const searching = Boolean(deferredSearch);
    const loading = articlesQuery.isLoading || (!searching && collectionsQuery.isLoading);
    const readError = articlesQuery.error || (!searching && collectionsQuery.error);
    const failed = articlesQuery.isLoadingError || (!searching && collectionsQuery.isLoadingError);

    return (
        <div className="space-y-5 sm:space-y-6">
            {readError ? <div role="alert" className="rounded-lg border p-4">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button className="ml-3" onClick={() => { void collectionsQuery.refetch(); void articlesQuery.refetch(); }}>{t('Try again')}</Button></div> : null}
            <PageHeader icon={BookOpen} title={t('Help Center')} description={t('Find answers and step-by-step guidance')}>
                {admin ? <Button asChild variant="outline" className="gap-2"><Link href="/admin/help"><Settings className="h-4 w-4" aria-hidden="true" />{t('Manage Help Center')}</Link></Button> : null}
            </PageHeader>
            <div className="relative w-full">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('Search the help center...')} aria-label={t('Search the help center...')} className="h-11 pl-10" />
            </div>

            {!failed && <section className="space-y-4" aria-live="polite" aria-busy={loading}>
                <div className="flex items-center justify-between gap-3">
                    <h2 className="text-lg font-semibold">{t(searching ? 'Search results' : 'Browse by topic')}</h2>
                    {loading ? <span className="sr-only">{t('Loading…')}</span> : (
                        <span className="shrink-0 text-sm text-muted-foreground">{articles.length} {t(articles.length === 1 ? 'article' : 'articles')}</span>
                    )}
                </div>
                {searching ? (
                    !loading && !articles.length ? <EmptyState icon={Search}>{t('No articles match your search.')}</EmptyState> : (
                        <ArticleList articles={articles} layout="search" loadingCount={loading ? 4 : 0} />
                    )
                ) : !collections.length && !collectionsQuery.isLoading ? (
                    <EmptyState icon={BookOpen} action={admin ? <Button asChild variant="outline"><Link href="/admin/help">{t('Manage Help Center')}</Link></Button> : null}>{t('No articles yet.')}</EmptyState>
                ) : (
                    <div className={cn('grid grid-cols-1 gap-4', collections.length >= 2 && 'md:grid-cols-2', collections.length >= 3 && 'xl:grid-cols-3')}>
                        {collectionsQuery.isLoading ? <CollectionCard articles={[]} single loading /> : collections.map((collection) => (
                            <CollectionCard key={collection.id} collection={collection} single={collections.length === 1}
                                articles={articles.filter((article) => article.collectionId === collection.id)} loading={articlesQuery.isLoading} />
                        ))}
                    </div>
                )}
            </section>}
        </div>
    );
}

function CollectionCard({ collection, articles, single, loading }: {
    collection?: LocalizedHelpCollection;
    articles: LocalizedHelpArticle[];
    single: boolean;
    loading: boolean;
}) {
    const Icon = icons[collection?.icon || 'book'] || BookOpen;
    return (
        <Card className="min-w-0">
            <CardHeader className="space-y-2 p-4 pb-3 sm:p-5 sm:pb-4">
                <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-muted/45 text-primary" aria-hidden="true">
                        <Icon className="h-5 w-5" />
                    </span>
                    {collection ? <CardTitle as="h3" className="[overflow-wrap:anywhere]">{collection.title}</CardTitle>
                        : <div className="h-5 w-40 animate-pulse rounded bg-muted" />}
                </div>
                {collection?.description ? <CardDescription className="leading-relaxed [overflow-wrap:anywhere]">{collection.description}</CardDescription> : null}
            </CardHeader>
            <CardContent className="px-4 pb-4 sm:px-5 sm:pb-5">
                <ArticleList articles={articles} layout={single ? 'cards' : 'list'}
                    loadingCount={loading ? Math.min(collection?.articleCount ?? 4, single ? 6 : 4) : 0} />
            </CardContent>
        </Card>
    );
}

function ArticleList({ articles, layout, loadingCount }: {
    articles: LocalizedHelpArticle[];
    layout: 'cards' | 'list' | 'search';
    loadingCount: number;
}) {
    const { t } = useLanguage();
    const Heading = layout === 'search' ? 'h3' : 'h4';
    if (!loadingCount && !articles.length) return <p className="py-2 text-sm text-muted-foreground">{t('No articles yet.')}</p>;
    const itemClass = cn('flex items-center justify-between gap-3', {
        cards: 'rounded-lg border p-4',
        list: 'py-3 first:pt-1 last:pb-1',
        search: 'rounded-lg p-4 sm:p-5',
    }[layout]);
    return (
        <div className={cn({
            cards: 'grid grid-cols-1 gap-3 md:grid-cols-2',
            list: 'divide-y',
            search: 'divide-y rounded-xl border bg-card',
        }[layout])}>
            {loadingCount ? Array.from({ length: loadingCount }, (_, index) => (
                <div key={index} className={itemClass} aria-hidden="true">
                    <div className="flex-1 animate-pulse space-y-2"><div className="h-4 w-2/3 rounded bg-muted" /><div className="h-3 w-5/6 rounded bg-muted" /></div>
                </div>
            )) : articles.map((article) => (
                <Link key={article.id} href={`/help/${article.slug}`} className={cn(itemClass,
                    'group transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                    layout !== 'list' && 'hover:bg-primary/5')}>
                    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                        {layout === 'search' && article.collection ? <p className="text-xs font-medium text-primary dark:text-[color:var(--primary-readable)]">{article.collection.title}</p> : null}
                        <Heading className="text-balance text-sm font-semibold leading-snug group-hover:text-primary dark:group-hover:text-[color:var(--primary-readable)]">{article.title}</Heading>
                        {article.summary?.trim() ? <p className="text-sm leading-relaxed text-muted-foreground">{article.summary}</p> : null}
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" aria-hidden="true" />
                </Link>
            ))}
        </div>
    );
}
