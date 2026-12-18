'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, RotateCcw, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { TonePicker } from '@/components/admin/tone-picker';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import { useLevelColors } from '@/components/providers/level-colors-provider';
import { PriorityBadge, SeverityBadge } from '@/components/tickets/ticket-badges';
import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { formatTicketValue } from '@/lib/ticket-display';
import {
    DEFAULT_LEVEL_COLORS, LEVEL_COLORS_SETTING, parseLevelColors, PRIORITIES, PRIORITY_DESCRIPTIONS, SEVERITIES, SEVERITY_DESCRIPTIONS,
    type LevelColors,
} from '@/lib/ticket-levels';

export function TicketLevelSettings() {
    const { t, language } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { setColors } = useLevelColors();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const stored = settings?.[LEVEL_COLORS_SETTING];
    const [draft, setDraft] = useState<LevelColors | null>(null);
    const saved = parseLevelColors(stored);
    const colors = draft ?? saved;
    const changed = JSON.stringify(colors) !== JSON.stringify(saved);

    // A saved value replaces the draft it came from.
    useEffect(() => setDraft(null), [stored]);

    const save = useMutation({
        mutationFn: async (next: LevelColors) => { await updateSettings({ [LEVEL_COLORS_SETTING]: next }); return next; },
        onSuccess: async (next) => {
            setColors(next);
            await queryClient.invalidateQueries({ queryKey: ['settings'] });
            toast({ title: t('Colors saved') });
        },
        onError: (error: Error) => toast({ title: t('Colors could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    return (
        <Card className="border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><Flag className="h-4 w-4 text-primary" />{t('Priority and severity')}</CardTitle>
                <CardDescription>{t('Priority is how quickly support should act. Severity is how serious the impact is. A minor problem can be urgent, and a serious one can have a low priority once a workaround exists.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
                <section aria-labelledby="priority-levels">
                    <h3 id="priority-levels" className="mb-1 text-sm font-semibold">{t('Priority')}</h3>
                    <ul className="divide-y rounded-lg border">
                        {PRIORITIES.map((level) => (
                            <li key={level} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
                                <span className="w-32"><PriorityBadge value={level} tone={colors.priority[level]} /></span>
                                <span className="min-w-40 flex-1 text-sm text-muted-foreground">{t(PRIORITY_DESCRIPTIONS[level])}</span>
                                <TonePicker name={formatTicketValue(level, language)} value={colors.priority[level]} onChange={(tone) => setDraft({ ...colors, priority: { ...colors.priority, [level]: tone } })} />
                            </li>
                        ))}
                    </ul>
                </section>
                <section aria-labelledby="severity-levels">
                    <h3 id="severity-levels" className="mb-1 text-sm font-semibold">{t('Severity')}</h3>
                    <ul className="divide-y rounded-lg border">
                        {SEVERITIES.map((level) => (
                            <li key={level} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
                                <span className="w-32"><SeverityBadge value={level} tone={colors.severity[level]} /></span>
                                <span className="min-w-40 flex-1 text-sm text-muted-foreground">{t(SEVERITY_DESCRIPTIONS[level])}</span>
                                <TonePicker name={formatTicketValue(level, language)} value={colors.severity[level]} onChange={(tone) => setDraft({ ...colors, severity: { ...colors.severity, [level]: tone } })} />
                            </li>
                        ))}
                    </ul>
                </section>
                <p className="text-xs text-muted-foreground">{t('Every color stays readable in the light and dark themes. Changing a color does not change any ticket.')}</p>
                <div className="flex flex-wrap items-center gap-3 border-t pt-4">
                    <Button type="button" variant="outline" onClick={() => setDraft(DEFAULT_LEVEL_COLORS)} disabled={!settings || save.isPending || JSON.stringify(colors) === JSON.stringify(DEFAULT_LEVEL_COLORS)}><RotateCcw className="mr-2 h-4 w-4" />{t('Restore defaults')}</Button>
                    <Button type="button" className="ml-auto" onClick={() => save.mutate(colors)} disabled={!settings || !changed || save.isPending}><Save className="mr-2 h-4 w-4" />{t('Save colors')}</Button>
                </div>
            </CardContent>
        </Card>
    );
}
