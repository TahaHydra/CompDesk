'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_LEVEL_COLORS, type LevelColors } from '@/lib/ticket-levels';

interface LevelColorsContextValue {
    colors: LevelColors;
    setColors: (colors: LevelColors) => void;
}

const LevelColorsContext = createContext<LevelColorsContextValue>({ colors: DEFAULT_LEVEL_COLORS, setColors: () => undefined });

/** Priority and severity colors chosen by a Super Admin, shared by every badge. */
export function LevelColorsProvider({ initialColors, children }: { initialColors: LevelColors; children: React.ReactNode }) {
    const [colors, setColors] = useState(initialColors);
    useEffect(() => setColors(initialColors), [initialColors]);
    const value = useMemo(() => ({ colors, setColors }), [colors]);
    return <LevelColorsContext.Provider value={value}>{children}</LevelColorsContext.Provider>;
}

export function useLevelColors() {
    return useContext(LevelColorsContext);
}
