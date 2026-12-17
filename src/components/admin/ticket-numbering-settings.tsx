'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Save } from 'lucide-react';
import { useSettingsDraft } from '@/components/admin/use-settings-draft';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { TICKET_NUMBERING_KEYS } from '@/lib/ticket-numbering';

type Preview = { nextKey: string; minimumNextNumber: number };

async function loadPreview(values: Record<string, string>): Promise<Preview> {
    const response = await fetch(`/api/settings/ticket-numbering?${new URLSearchParams(values)}`, { cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Request failed');
    return payload;
}

/** Admin → Settings → Ticket numbering: the keys of new tickets. */
export function TicketNumberingSettings() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const { draft, set, markSaved, changes } = useSettingsDraft(settings, TICKET_NUMBERING_KEYS);
    const sequential = draft.ticket_key_style === 'sequential';
    // The server validates what is typed and answers with the key the next ticket would get.
    const typed = Object.fromEntries(TICKET_NUMBERING_KEYS.filter((key) => draft[key]).map((key) => [key, draft[key]]));
    const preview = useQuery({ queryKey: ['ticket-numbering', typed], queryFn: () => loadPreview(typed), enabled: Boolean(settings), placeholderData: keepPreviousData, retry: false });

    const save = useMutation({
        mutationFn: async () => {
            const payload = changes();
            if (Object.keys(payload).length) await updateSettings(payload);
            markSaved(Object.keys(payload));
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['settings'] }), queryClient.invalidateQueries({ queryKey: ['ticket-numbering'] })]);
        },
        onSuccess: () => toast({ title: t('Ticket numbering saved') }),
        onError: (error: Error) => toast({ title: t('Ticket numbering could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    return (
        <Card className="border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><Hash className="h-4 w-4 text-primary" />{t('Ticket numbering')}</CardTitle>
                <CardDescription>{t('The key given to each new ticket. Existing tickets keep theirs, and a new ticket never takes a key that is already in use.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                        <Label htmlFor="ticket-key-style">{t('Key format')}</Label>
                        <Select value={draft.ticket_key_style ?? ''} onValueChange={(value) => { set('ticket_key_style', value); if (value !== 'sequential') set('ticket_key_next_number', ''); }}>
                            <SelectTrigger id="ticket-key-style"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="yearly">{t('Prefix, year and number, restarting every year')}</SelectItem>
                                <SelectItem value="sequential">{t('Prefix and number, never restarting')}</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="ticket-key-prefix">{t('Prefix')}</Label>
                        <Input id="ticket-key-prefix" className="font-mono" maxLength={16} value={draft.ticket_key_prefix ?? ''} onChange={(event) => set('ticket_key_prefix', event.target.value.toUpperCase())} />
                        <p className="text-xs text-muted-foreground">{t('2 to 16 letters and digits, starting with a letter. Single hyphens may separate groups.')}</p>
                    </div>
                </div>
                {sequential ? (
                    <div className="space-y-2 sm:w-1/2 sm:pr-2">
                        <Label htmlFor="ticket-key-next-number">{t('Next number (optional)')}</Label>
                        <Input id="ticket-key-next-number" inputMode="numeric" maxLength={10} value={draft.ticket_key_next_number ?? ''} onChange={(event) => set('ticket_key_next_number', event.target.value)} />
                        <p className="text-xs text-muted-foreground">{t('Leave empty to continue the numbering.')} {preview.data ? t('Lowest number allowed: {number}', { number: preview.data.minimumNextNumber }) : null}</p>
                    </div>
                ) : null}
                <div role="status" className={`rounded-lg border p-3 text-sm ${preview.isError ? 'border-destructive/30 bg-destructive/5 text-destructive' : 'bg-muted/30'}`}>
                    {preview.isError ? t(preview.error.message) : <><span className="text-muted-foreground">{t('Next ticket')}</span> <span className="font-mono font-semibold">{preview.data?.nextKey ?? '…'}</span></>}
                </div>
                <div className="flex justify-end border-t pt-4">
                    <Button type="button" onClick={() => save.mutate()} disabled={!settings || save.isPending || preview.isError}><Save className="mr-2 h-4 w-4" />{t('Save ticket numbering')}</Button>
                </div>
            </CardContent>
        </Card>
    );
}
