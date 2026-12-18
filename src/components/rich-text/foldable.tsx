'use client';

import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { foldedHeight, type Fold } from '@/lib/reading';
import { cn } from '@/lib/utils';

/** Opens what surrounds a fold, so that opening a quote never leaves it cut by its message. */
const Surrounding = createContext<() => void>(() => undefined);

/**
 * Shows the start of a long text and unfolds it in place. The whole text stays in the page, so a
 * screen reader reads it all, and moving into a hidden part, with the Tab key or the browser's
 * search, unfolds it.
 */
export function Foldable({ fold, more, less, children, className }: {
    fold: Fold;
    more: string;
    less: string;
    children: ReactNode;
    className?: string;
}) {
    const id = useId();
    const box = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const [cut, setCut] = useState<number | null>(null);
    const [open, setOpen] = useState(false);
    const openSurrounding = useContext(Surrounding);
    const folded = cut !== null && !open;
    const unfold = useCallback(() => { setOpen(true); openSurrounding(); }, [openSurrounding]);

    useLayoutEffect(() => {
        const element = content.current;
        if (!element) return;
        const measure = () => setCut(foldedHeight({
            height: element.offsetHeight,
            images: Array.from(element.querySelectorAll('img')).reduce((total, image) => total + image.offsetHeight, 0),
            lineHeight: parseFloat(getComputedStyle(element).lineHeight) || 0,
        }, fold));
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [fold]);

    const focusInside = (event: FocusEvent) => {
        if (folded && box.current && event.target.getBoundingClientRect().bottom > box.current.getBoundingClientRect().bottom) unfold();
    };
    const toggle = () => {
        if (!open) { unfold(); return; }
        setOpen(false);
        // Folding a long text from its end would otherwise leave the reader far below it.
        requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'nearest' }));
    };

    return (
        <div className={className}>
            <div ref={box} id={id} onFocusCapture={focusInside}
                onScroll={(event) => { if (folded && event.currentTarget.scrollTop > 0) { event.currentTarget.scrollTop = 0; unfold(); } }}
                style={folded ? { maxHeight: cut } : undefined}
                className={cn(folded && 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)] print:!max-h-none print:[mask-image:none]')}>
                <Surrounding.Provider value={unfold}><div ref={content}>{children}</div></Surrounding.Provider>
            </div>
            {cut !== null ? (
                <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={id} onClick={toggle} className="-ml-3 mt-1 h-auto min-h-8 gap-1 whitespace-normal text-left text-primary hover:text-primary print:hidden">
                    <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} aria-hidden="true" />{open ? less : more}
                </Button>
            ) : null}
        </div>
    );
}
