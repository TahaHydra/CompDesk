'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { StatusMode } from '@/lib/ticket-statuses';
import type { StatusColors } from '@/lib/ticket-status-colors';

interface StatusModeContextValue {
    mode: StatusMode;
    setMode: (mode: StatusMode) => void;
    colors: StatusColors;
    setColors: (colors: StatusColors) => void;
}

const StatusModeContext = createContext<StatusModeContextValue>({ mode: 'classic', setMode: () => undefined, colors: {}, setColors: () => undefined });

/** The ticket statuses chosen by a Super Admin, shared by every badge, filter and history entry. */
export function StatusModeProvider({ initialMode, initialColors, children }: { initialMode: StatusMode; initialColors: StatusColors; children: React.ReactNode }) {
    const [mode, setMode] = useState(initialMode);
    const [colors, setColors] = useState(initialColors);
    useEffect(() => setMode(initialMode), [initialMode]);
    useEffect(() => setColors(initialColors), [initialColors]);
    const value = useMemo(() => ({ mode, setMode, colors, setColors }), [mode, colors]);
    return <StatusModeContext.Provider value={value}>{children}</StatusModeContext.Provider>;
}

export function useStatusMode() {
    return useContext(StatusModeContext);
}
