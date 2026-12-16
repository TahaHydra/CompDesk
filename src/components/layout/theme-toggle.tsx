'use client';

import { Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/components/providers/theme-provider';
import { useLanguage } from '@/components/providers/language-provider';

export function ThemeToggle() {
    const { theme, setTheme } = useTheme();
    const { t } = useLanguage();
    const dark = theme === 'dark';
    const label = t(dark ? 'Switch to light mode' : 'Switch to dark mode');

    return (
        <Button variant="ghost" size="icon" aria-label={label} title={label} onClick={() => setTheme(dark ? 'light' : 'dark')}>
            {dark ? <Moon className="h-5 w-5" aria-hidden="true" /> : <Sun className="h-5 w-5" aria-hidden="true" />}
        </Button>
    );
}
