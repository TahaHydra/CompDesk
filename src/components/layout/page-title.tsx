'use client';

import { useEffect } from 'react';
import { useBranding } from '@/components/providers/branding-provider';

/** Names the browser tab after the page, so that several open tabs can be told apart. */
export function TabTitle({ title }: { title: string }) {
    const { shortApplicationName } = useBranding();
    useEffect(() => {
        const wanted = `${title} — ${shortApplicationName}`;
        const apply = () => { if (document.title !== wanted) document.title = wanted; };
        apply();
        // The framework writes the title of the whole application once more after the page has loaded.
        const observer = new MutationObserver(apply);
        observer.observe(document.head, { childList: true, subtree: true, characterData: true });
        return () => observer.disconnect();
    }, [shortApplicationName, title]);
    return null;
}
