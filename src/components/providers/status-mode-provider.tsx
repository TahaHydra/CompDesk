'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { StatusMode } from '@/lib/ticket-statuses';

interface StatusModeContextValue {
    mode: StatusMode;
    setMode: (mode: StatusMode) => void;
}

const StatusModeContext = createContext<StatusModeContextValue>({ mode: 'classic', setMode: () => undefined });

/** The ticket statuses chosen by a Super Admin, shared by every badge, filter and history entry. */
export function StatusModeProvider({ initialMode, children }: { initialMode: StatusMode; children: React.ReactNode }) {
    const [mode, setMode] = useState(initialMode);
    useEffect(() => setMode(initialMode), [initialMode]);
    const value = useMemo(() => ({ mode, setMode }), [mode]);
    return <StatusModeContext.Provider value={value}>{children}</StatusModeContext.Provider>;
}

export function useStatusMode() {
    return useContext(StatusModeContext);
}
