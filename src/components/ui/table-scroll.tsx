'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLanguage } from '@/components/providers/language-provider';
import { cn } from '@/lib/utils';

/**
 * Holds a table. When the table is wider than its place it scrolls sideways, and a shade on the edge
 * tells that more columns follow.
 */
export function TableScroll({ children, className, busy }: { children: ReactNode; className?: string; busy?: boolean }) {
    const { t } = useLanguage();
    const box = useRef<HTMLDivElement>(null);
    const [hidden, setHidden] = useState({ left: false, right: false });

    useEffect(() => {
        const element = box.current;
        if (!element) return;
        const measure = () => {
            const left = element.scrollLeft > 1;
            const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
            setHidden((current) => current.left === left && current.right === right ? current : { left, right });
        };
        measure();
        element.addEventListener('scroll', measure, { passive: true });
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        if (element.firstElementChild) observer.observe(element.firstElementChild);
        return () => { element.removeEventListener('scroll', measure); observer.disconnect(); };
    }, []);

    const scrolls = hidden.left || hidden.right;
    const shade = 'pointer-events-none absolute inset-y-0 z-20 w-6 from-foreground/10 to-transparent';
    return (
        <div className="relative">
            <div ref={box} aria-busy={busy} className={cn('overflow-x-auto', className)}
                {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': t('Table, scroll sideways for more columns') } : {})}>
                {children}
            </div>
            {hidden.left ? <span aria-hidden="true" className={cn(shade, 'left-0 bg-gradient-to-r')} /> : null}
            {hidden.right ? <span aria-hidden="true" className={cn(shade, 'right-0 bg-gradient-to-l')} /> : null}
        </div>
    );
}
