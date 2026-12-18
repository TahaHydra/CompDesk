'use client';

import { useId } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useLanguage } from '@/components/providers/language-provider';
import { LEVEL_TONES, TONE_LABELS, type LevelTone } from '@/lib/ticket-levels';
import { cn } from '@/lib/utils';

export function TonePicker({ name, value, onChange }: { name: string; value: LevelTone; onChange: (tone: LevelTone) => void }) {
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
