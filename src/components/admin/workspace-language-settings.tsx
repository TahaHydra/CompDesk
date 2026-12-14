'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe2, Loader2, Save } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/use-toast';
import { LANGUAGE_LABELS, SUPPORTED_LANGUAGES, translate, type AppLanguage } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type LanguageSummary = { language: AppLanguage; following: number; chosen: number; updated?: number; yourLanguage?: AppLanguage };

async function request(method: 'GET' | 'PUT', language?: AppLanguage): Promise<LanguageSummary> {
    const response = await fetch('/api/settings/language', {
        method,
        cache: 'no-store',
        headers: language ? { 'Content-Type': 'application/json' } : undefined,
        body: language ? JSON.stringify({ language }) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Request failed');
    return payload as LanguageSummary;
}

/** Admin → Settings → Language: the workspace language for new accounts and people without a personal choice. */
export function WorkspaceLanguageSettings() {
    const router = useRouter();
    const { t, language, setLanguage } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data, isLoading } = useQuery({ queryKey: ['workspace-language'], queryFn: () => request('GET') });
    const [selected, setSelected] = useState<AppLanguage | null>(null);
    useEffect(() => { if (data && !selected) setSelected(data.language); }, [data, selected]);

    const save = useMutation({
        mutationFn: (language: AppLanguage) => request('PUT', language),
        onSuccess: (result) => {
            queryClient.setQueryData(['workspace-language'], result);
            if (result.yourLanguage) setLanguage(result.yourLanguage);
            // `t` still speaks the previous language until the next render.
            const now = result.yourLanguage ?? language;
            toast({
                title: translate(now, 'Workspace language saved'),
                description: translate(now, result.updated === 1 ? '{count} account updated. Personal choices were kept.' : '{count} accounts updated. Personal choices were kept.', { count: result.updated ?? 0 }),
            });
            router.refresh();
        },
        onError: (error: Error) => toast({ title: t('Could not save the workspace language'), description: t(error.message), variant: 'destructive' }),
    });

    if (isLoading || !data || !selected) {
        return <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t('Loading...')}</div>;
    }

    return (
        <Card className="mt-4 border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><Globe2 className="h-4 w-4 text-primary" />{t('Workspace language')}</CardTitle>
                <p className="text-sm text-muted-foreground">
                    {t('Used on the sign-in page, for new accounts, and for everyone who has not picked a language in their profile. People who picked their own language keep it.')}
                </p>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="inline-flex w-fit rounded-lg border bg-muted/40 p-1" role="group" aria-label={t('Workspace language')}>
                    {SUPPORTED_LANGUAGES.map((option) => (
                        <button
                            key={option}
                            type="button"
                            onClick={() => setSelected(option)}
                            className={cn(
                                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                                selected === option ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                            )}
                            aria-pressed={selected === option}
                        >
                            {LANGUAGE_LABELS[option]}
                        </button>
                    ))}
                </div>
                <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                    <li>{t(data.following === 1 ? '{count} account follows the workspace language.' : '{count} accounts follow the workspace language.', { count: data.following })}</li>
                    <li>{t(data.chosen === 1 ? '{count} account picked its own language and will not change.' : '{count} accounts picked their own language and will not change.', { count: data.chosen })}</li>
                </ul>
                <div className="flex justify-end">
                    <Button size="sm" className="gap-2" onClick={() => save.mutate(selected)} disabled={save.isPending || selected === data.language}>
                        {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                        {t('Save workspace language')}
                    </Button>
                </div>
            </CardContent>
        </Card>
    );
}
