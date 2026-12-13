import { useState } from 'react';
import { useLanguage } from '@/components/providers/language-provider';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { ActivityBucket } from '@/lib/statistics';
import { cn } from '@/lib/utils';

export function ActivityChart({ buckets, monthly, personal = false }: { buckets: ActivityBucket[]; monthly: boolean; personal?: boolean }) {
    const { t, language } = useLanguage();
    const [selected, setSelected] = useState(buckets.length - 1);
    const current = buckets[Math.min(selected, buckets.length - 1)];
    const locale = language === 'fr' ? 'fr-FR' : 'en-GB';
    const date = new Intl.DateTimeFormat(locale, {
        timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
    });
    const tickDate = new Intl.DateTimeFormat(locale, {
        timeZone: 'UTC', day: monthly ? undefined : 'numeric', month: 'short',
    });
    const number = new Intl.NumberFormat(language).format;
    const range = (start: string, end: string) => date.formatRange(new Date(start), new Date(end));
    const daysPerBar = (Date.parse(current.end) - Date.parse(current.start)) / 86_400_000 + 1;
    const peak = Math.max(...buckets.map((bucket) => Math.max(bucket.received, bucket.resolved)));
    const step = Math.ceil(peak / 4);
    const maximum = step * 4;
    const series = [
        { key: 'received', label: t(personal ? 'Public replies' : 'Received'), color: 'bg-primary' },
        { key: 'resolved', label: t('Resolved'), color: 'bg-emerald-600 dark:bg-emerald-400' },
    ] as const;

    return (
        <Card className="min-w-0 xl:col-span-2">
            <CardHeader>
                <CardTitle className="text-lg">{t(personal ? 'My activity' : 'Ticket activity')}</CardTitle>
                <p className="text-sm text-muted-foreground">
                    {range(buckets[0].start, buckets[buckets.length - 1].end)} · UTC · {monthly ? t('Monthly totals') : daysPerBar === 1 ? t('Daily totals') : t('{count}-day totals', { count: daysPerBar })}
                </p>
            </CardHeader>
            <CardContent>
                {!peak ? (
                    <div className="flex h-56 items-center justify-center rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                        {t(personal ? 'No public replies or resolutions during this period.' : 'No tickets were received or resolved during this period.')}
                    </div>
                ) : (
                    <>
                        <div className="flex gap-2 pt-2">
                            <div aria-hidden className="relative h-44 text-right text-xs tabular-nums text-muted-foreground">
                                <span className="invisible">{number(maximum)}</span>
                                {[0, 1, 2, 3, 4].map((tick) => (
                                    <span key={tick} style={{ bottom: tick * 25 + '%' }} className="absolute right-0 translate-y-1/2">{number(tick * step)}</span>
                                ))}
                            </div>
                            <div className="relative flex h-44 min-w-0 flex-1">
                                {[0, 1, 2, 3, 4].map((tick) => (
                                    <div key={tick} style={{ bottom: tick * 25 + '%' }} className="pointer-events-none absolute inset-x-0 border-b border-dashed" />
                                ))}
                                {buckets.map((bucket, index) => (
                                    <button key={bucket.start} type="button" aria-pressed={selected === index}
                                        aria-label={[range(bucket.start, bucket.end), ...series.map((item) => item.label + ' ' + number(bucket[item.key]))].join(', ')}
                                        className={cn('relative flex min-w-0 flex-1 items-end justify-center gap-0.5 rounded-t-md focus-visible:z-10 focus-visible:outline-ring sm:gap-1',
                                            selected === index && 'bg-muted/70')}
                                        onMouseEnter={() => setSelected(index)} onFocus={() => setSelected(index)} onClick={() => setSelected(index)}>
                                        {series.map((item) => (
                                            <span key={item.key} aria-hidden className={cn('w-[34%] max-w-5 rounded-t-sm', item.color, bucket[item.key] && 'min-h-0.5')}
                                                style={{ height: bucket[item.key] / maximum * 100 + '%' }} />
                                        ))}
                                        <span aria-hidden className={cn(
                                            'absolute top-full mt-2 whitespace-nowrap text-xs text-muted-foreground',
                                            index % 3 !== 0 && 'hidden', index % 2 === 0 ? 'sm:inline' : 'sm:hidden',
                                            index === 0 && 'left-0 sm:left-auto', index === buckets.length - 1 && 'right-0 sm:right-auto',
                                        )}>
                                            {tickDate.format(new Date(bucket.start))}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-4 text-sm tabular-nums">
                            <span className="mr-auto w-full font-medium sm:w-auto">{range(current.start, current.end)}</span>
                            {series.map(({ key, label, color }) => (
                                <span key={key} className="inline-flex items-center gap-1.5">
                                    <span className={cn('h-2.5 w-2.5 rounded-sm', color)} />
                                    {label} <strong>{number(current[key])}</strong>
                                </span>
                            ))}
                        </div>
                    </>
                )}
            </CardContent>
        </Card>
    );
}
