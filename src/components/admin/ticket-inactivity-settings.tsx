'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Timer, Trash2 } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/use-toast';
import { updateSettings } from '@/lib/settings-client';
import { formatTicketValue } from '@/lib/ticket-display';
import { destinations, INACTIVITY_SETTING, readInactivitySettings, ruleError, type InactivityRule } from '@/lib/ticket-inactivity';
import { STATUS_CHOICES, type StatusMode } from '@/lib/ticket-statuses';

function Choice<T extends string>({ label, value, options, name, onChange }: {
    label: string; value: T; options: readonly T[]; name: (option: T) => string; onChange: (option: T) => void;
}) {
    return (
        <Select value={value} onValueChange={(next) => onChange(next as T)}>
            <SelectTrigger aria-label={label} className="min-w-0"><SelectValue /></SelectTrigger>
            <SelectContent>{options.map((option) => <SelectItem key={option} value={option}>{name(option)}</SelectItem>)}</SelectContent>
        </Select>
    );
}

export function TicketInactivitySettings({ value, mode }: { value?: string; mode: StatusMode }) {
    const { language, t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const saved = readInactivitySettings(value);
    const paused = Boolean(saved && saved.mode !== mode);
    const [draft, setDraft] = useState<InactivityRule[] | null>(null);
    const rules = draft ?? saved?.rules ?? [];
    const sources: InactivityRule['from'][] = [...STATUS_CHOICES[mode].filter((s) => s !== 'WITHDRAWN'), 'ALL'];
    const next = (['RESOLVED', ...sources] as const).find((s) => !rules.some((r) => r.from === s));
    const error = ruleError(rules, mode);
    const name = (s: string) => s === 'ALL' ? t('All statuses') : formatTicketValue(s, language, mode);
    const change = (index: number, patch: Partial<InactivityRule>) =>
        setDraft(rules.map((rule, i) => i === index ? { ...rule, ...patch } : rule));
    const save = useMutation({
        mutationFn: () => updateSettings({ [INACTIVITY_SETTING]: rules }),
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ['settings'] });
            setDraft(null);
            toast({ title: t('Inactivity rules saved') });
        },
        onError: (e: Error) => toast({ title: t(e.message), variant: 'destructive' }),
    });
    const add = () => {
        if (!next) return;
        const to = next === 'CLOSED' ? 'OPEN' : 'CLOSED';
        setDraft([...rules, { from: next, to, delay: 7, unit: 'days', enabled: false }]);
    };
    return (
        <Card className="border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><Timer className="h-4 w-4 text-primary" />{t('Inactivity rules')}</CardTitle>
                <CardDescription>{t('Change a ticket’s status after a period without edits, replies, notes or attachment changes.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {paused && <p role="status" className="text-sm">{t('Rules paused after a status mode change. Review and save them to resume.')}</p>}
                {rules.map((rule, i) => {
                    const number = i + 1;
                    const targets = destinations(rule.from, mode);
                    return (
                        <fieldset key={i} disabled={save.isPending} className="min-w-0 space-y-3 rounded-lg border p-3">
                            <legend className="sr-only">{t('Rule {number}', { number })}</legend>
                            <div className="flex items-center gap-2">
                                <Switch aria-label={t('Enable rule {number}', { number })} checked={rule.enabled} onCheckedChange={(enabled) => change(i, { enabled })} />
                                <span className="text-sm font-medium">{t('Rule {number}', { number })}</span>
                                <Button size="icon" variant="ghost" className="ml-auto h-8 w-8 text-muted-foreground hover:text-destructive" aria-label={t('Remove rule {number}', { number })} onClick={() => setDraft(rules.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4" /></Button>
                            </div>
                            <div className="grid gap-3 text-xs font-medium lg:grid-cols-3">
                                <div className="min-w-0 space-y-1.5">
                                    <span>{t('Starting status')}</span>
                                    <Choice label={t('Starting status')} value={rule.from} options={sources} name={name} onChange={(from) => {
                                        const options = destinations(from, mode);
                                        change(i, { from, to: options.includes(rule.to) ? rule.to : options[0] });
                                    }} />
                                </div>
                                <div className="min-w-0 space-y-1.5">
                                    <span>{t('Inactive for')}</span>
                                    <div className="flex gap-2">
                                        <Input aria-label={t('Inactive for')} className="w-[45%]" type="number" min={1} max={3650} value={rule.delay || ''} onChange={(e) => change(i, { delay: Number(e.target.value) })} />
                                        <Choice label={t('Time unit')} value={rule.unit} options={['hours', 'days'] as const} name={(unit) => unit === 'days' ? t('Days') : t('Hours')} onChange={(unit) => change(i, { unit })} />
                                    </div>
                                </div>
                                <div className="min-w-0 space-y-1.5">
                                    <span>{t('New status')}</span>
                                    <Choice label={t('New status')} value={rule.to} options={targets} name={name} onChange={(to) => change(i, { to })} />
                                </div>
                            </div>
                        </fieldset>
                    );
                })}
                {rules.length > 0 && <p className="text-xs leading-relaxed text-muted-foreground">{t('Rules cover existing tickets in every department. Checks run every five minutes. A specific status takes priority over All statuses. Withdrawn tickets never change.')}</p>}
                {rules.some((r) => r.enabled && (r.from === 'ALL' || r.from === 'CLOSED') && r.to !== 'CLOSED') &&
                    <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-400">{t('This rule can reopen closed tickets.')}</p>}
                {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button type="button" variant="outline" disabled={!next || save.isPending} onClick={add}><Plus className="mr-2 h-4 w-4" />{t('Add rule')}</Button>
                    {(draft || paused) && <Button type="button" disabled={Boolean(error) || save.isPending} onClick={() => save.mutate()}>{t('Save rules')}</Button>}
                </div>
            </CardContent>
        </Card>
    );
}
