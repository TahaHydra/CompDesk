'use client';

import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Flag, RotateCcw, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import { useLevelColors } from '@/components/providers/level-colors-provider';
import { PriorityBadge, SeverityBadge } from '@/components/tickets/ticket-badges';
import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { formatTicketValue } from '@/lib/ticket-display';
import {
    DEFAULT_LEVEL_COLORS, LEVEL_COLORS_SETTING, LEVEL_TONES, parseLevelColors, PRIORITIES, PRIORITY_DESCRIPTIONS, SEVERITIES, SEVERITY_DESCRIPTIONS, TONE_LABELS,
    type LevelColors, type LevelTone,
} from '@/lib/ticket-levels';
import { cn } from '@/lib/utils';

function TonePicker({ name, value, onChange }: { name: string; value: LevelTone; onChange: (tone: LevelTone) => void }) {
    const { t } = useLanguage();
    const group = useId();
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm" className="gap-2" aria-label={t('Change the color of {name}. Current color: {color}', { name, color: t(TONE_LABELS[value]) })}>
                    <span className={cn('tone h-4 w-4 rounded-full border', `tone-${value}`)} aria-hidden="true" />{t(TONE_LABELS[value])}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-3">
                <fieldset>
                    <legend className="mb-2 text-sm font-medium">{name}</legend>
                    <div className="grid grid-cols-3 gap-2">
                        {LEVEL_TONES.map((tone) => (
                            <label key={tone} className="cursor-pointer">
                                <input type="radio" name={group} value={tone} checked={tone === value} onChange={() => onChange(tone)} className="peer sr-only" />
                                <span className={cn('tone flex h-9 items-center justify-center gap-1 rounded-md border text-xs font-semibold peer-checked:ring-2 peer-checked:ring-ring peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2', `tone-${tone}`)}>
                                    {tone === value ? <Check className="h-3 w-3" aria-hidden="true" /> : null}{t(TONE_LABELS[tone])}
                                </span>
                            </label>
                        ))}
                    </div>
                </fieldset>
            </PopoverContent>
        </Popover>
    );
}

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
                <CardTitle className="flex items-center gap-2 text-base"><Flag className="h-4 w-4 text-primary" />{t('Priority and severity')}</CardTitle>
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
