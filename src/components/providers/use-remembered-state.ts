'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useSession } from 'next-auth/react';
import { recall, remember } from '@/lib/page-memory';

/**
 * `useState` for the filters of a page: they come back when the page is opened again in this tab.
 * A saved value that no longer has the shape of `initial` is ignored.
 */
export function useRememberedState<T extends string | object>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
    const { data: session } = useSession();
    const userId = session?.user?.id;
    const [value, setValue] = useState(initial);
    const restored = useRef(false);
    const fallback = useRef(initial);
    useEffect(() => {
        if (!userId) return;
        if (restored.current) { remember(userId, name, JSON.stringify(value)); return; }
        restored.current = true;
        try {
            const saved: unknown = JSON.parse(recall(userId, name) ?? 'null');
            if (sameShape(saved, fallback.current)) setValue(saved as T);
        } catch { /* The page opens without filters. */ }
    }, [name, userId, value]);
    return [value, setValue];
}

function sameShape(saved: unknown, initial: unknown): boolean {
    if (typeof saved !== typeof initial || saved === null || Array.isArray(saved) !== Array.isArray(initial)) return false;
    if (typeof initial !== 'object' || initial === null || Array.isArray(initial)) return true;
    return Object.entries(initial).every(([key, part]) => sameShape((saved as Record<string, unknown>)[key], part));
}
