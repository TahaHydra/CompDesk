'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleDot, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { StatusBadge } from '@/components/tickets/ticket-badges';
import { TicketInactivitySettings } from '@/components/admin/ticket-inactivity-settings';
import { INACTIVITY_SETTING } from '@/lib/ticket-inactivity';
import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { parseStatusMode, STATUS_CHOICES, STATUS_MODE_SETTING, type StatusMode } from '@/lib/ticket-statuses';
import { cn } from '@/lib/utils';

const MODES: Array<{ mode: StatusMode; title: string; rules: string[] }> = [
    {
        mode: 'standard', title: 'Five statuses',
        rules: [
            'Claiming or assigning a new ticket moves it to In progress.',
            'Everyone, including the requester, can reopen a resolved ticket.',
            'Only agents and administrators can reopen a closed ticket.',
        ],
    },
    {
        mode: 'classic', title: 'Statuses of earlier versions',
        rules: [
            'Two kinds of pending show who must answer.',
            'Claiming a ticket does not change its status.',
            'Requesters cannot reopen a ticket, and only administrators can reopen a closed one.',
        ],
    },
];

export function TicketStatusSettings() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { setMode } = useStatusMode();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const stored = settings?.[STATUS_MODE_SETTING];
    const saved = parseStatusMode(stored);
    const [draft, setDraft] = useState<StatusMode | null>(null);
    const selected = draft ?? saved;

    // A saved value replaces the draft it came from.
    useEffect(() => setDraft(null), [stored]);

    const save = useMutation({
        mutationFn: async (next: StatusMode) => { await updateSettings({ [STATUS_MODE_SETTING]: next }); return next; },
        onSuccess: async (next) => {
            setMode(next);
            await queryClient.invalidateQueries({ queryKey: ['settings'] });
            toast({ title: t('Statuses saved') });
        },
        onError: (error: Error) => toast({ title: t('Statuses could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    return <div className="space-y-6">
        <Card className="border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><CircleDot className="h-4 w-4 text-primary" />{t('Ticket statuses')}</CardTitle>
                <CardDescription>{t('Choose the statuses and the rules that everyone uses.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
                <fieldset className="grid gap-3" disabled={!settings || save.isPending}>
                    <legend className="sr-only">{t('Ticket statuses')}</legend>
                    {MODES.map(({ mode, title, rules }) => (
                        <label key={mode} className={cn('flex cursor-pointer gap-3 rounded-lg border p-4 focus-within:ring-2 focus-within:ring-ring', settings && selected === mode && 'border-primary bg-primary/5')}>
                            <input type="radio" name="status-mode" value={mode} checked={Boolean(settings) && selected === mode} onChange={() => setDraft(mode)} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />
                            <span className="min-w-0 space-y-3">
                                <span className="block text-sm font-semibold">{t(title)}</span>
                                <span className="flex flex-wrap gap-1.5">{STATUS_CHOICES[mode].map((status) => <StatusBadge key={status} value={status} mode={mode} />)}</span>
                                <span className="block space-y-1 text-sm text-muted-foreground">{rules.map((rule) => <span key={rule} className="block">{t(rule)}</span>)}</span>
                            </span>
                        </label>
                    ))}
                </fieldset>
                <p className="text-xs text-muted-foreground">{t('Switching changes names and rules only. No ticket is modified, and you can switch back at any time.')}</p>
                <div className="flex justify-end border-t pt-4">
                    <Button type="button" onClick={() => save.mutate(selected)} disabled={!settings || selected === saved || save.isPending}><Save className="mr-2 h-4 w-4" />{t('Save')}</Button>
                </div>
            </CardContent>
        </Card>
        {settings && <TicketInactivitySettings key={saved} mode={saved} value={settings[INACTIVITY_SETTING]} />}
    </div>;
}
