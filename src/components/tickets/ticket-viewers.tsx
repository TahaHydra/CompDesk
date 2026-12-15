'use client';

import { useEffect, useRef, useState } from 'react';
import { initials } from '@/components/people/person-name';
import { useLanguage } from '@/components/providers/language-provider';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

interface Viewer { id: string; name: string }

const CLOSE_DELAY = 150;

/**
 * A small eye: closed while nobody else has this ticket open, otherwise blinking and looking around.
 * Hovering, tapping or pressing Enter shows who is there. It always takes the same space, so people
 * coming and going never move the buttons beside it.
 */
export function TicketViewers({ viewers, currentUserId, className }: { viewers?: Viewer[]; currentUserId?: string; className?: string }) {
    const { t } = useLanguage();
    const [open, setOpen] = useState(false);
    const timer = useRef<number | null>(null);
    const clearTimer = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
    useEffect(() => clearTimer, []);

    const others = (viewers ?? []).filter((viewer) => viewer.id !== currentUserId);
    const watched = others.length > 0;
    const show = (event: React.PointerEvent) => { if (event.pointerType === 'mouse') { clearTimer(); setOpen(true); } };
    const hide = (event: React.PointerEvent) => { if (event.pointerType === 'mouse') { clearTimer(); timer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY); } };
    // The list also opens on hover, so it must not take focus from a reply being written.
    const keepFocus = (event: Event) => event.preventDefault();

    return (
        <Popover open={open} onOpenChange={(next) => { clearTimer(); setOpen(next); }}>
            <PopoverTrigger asChild>
                <button type="button" onPointerEnter={show} onPointerLeave={hide}
                    // A mouse click would otherwise close what hovering has just opened.
                    onClick={(event) => { if (open && event.detail > 0) event.preventDefault(); }}
                    aria-label={watched ? t('Viewing now: {names}', { names: others.map((viewer) => viewer.name).join(', ') }) : t('Nobody else is viewing this ticket')}
                    className={cn('relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', watched ? 'text-primary hover:bg-primary/10' : 'text-muted-foreground hover:bg-accent', className)}>
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {watched ? (
                            <g className="viewer-eye-lid">
                                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                                <circle className="viewer-eye-pupil" cx="12" cy="12" r="2.5" fill="currentColor" />
                            </g>
                        ) : <path d="M2 10c2.3 3.3 5.7 5 10 5s7.7-1.7 10-5M12 15v3.5M6.6 13.8l-1.6 3M17.4 13.8l1.6 3" />}
                    </svg>
                    {others.length > 1 ? <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">{others.length}</span> : null}
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" collisionPadding={8} className="w-60 p-3 text-sm" onPointerEnter={show} onPointerLeave={hide} onOpenAutoFocus={keepFocus} onCloseAutoFocus={keepFocus}>
                {watched ? (
                    <>
                        <p className="font-medium">{t('Viewing this ticket now')}</p>
                        <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
                            {others.map((viewer) => (
                                <li key={viewer.id} className="flex items-center gap-2">
                                    <Avatar className="h-6 w-6"><AvatarFallback className="text-[10px]">{initials(viewer.name)}</AvatarFallback></Avatar>
                                    <span className="min-w-0 truncate">{viewer.name}</span>
                                </li>
                            ))}
                        </ul>
                        <p className="mt-2 text-xs text-muted-foreground">{t('The ticket is not locked. Everyone can keep working on it.')}</p>
                    </>
                ) : <p>{t('Nobody else is viewing this ticket')}</p>}
            </PopoverContent>
        </Popover>
    );
}
