/* eslint-disable @next/next/no-img-element */
'use client';

import { useState } from 'react';
import Image from 'next/image';
import { Shield } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useBranding } from '@/components/providers/branding-provider';

/** Minimal footer when the full project credits are hidden. */
export function CompDeskLink() {
    return (
        <a href="https://xhydra.fr" target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center text-xs font-medium text-muted-foreground underline-offset-4 hover:text-primary hover:underline">
            CompDesk
        </a>
    );
}

export function BrandLogo({
    compact = false,
    decorative = false,
    className,
}: {
    compact?: boolean;
    /** Set when the application name is already written next to the logo. */
    decorative?: boolean;
    className?: string;
}) {
    const branding = useBranding();
    const alt = decorative ? '' : branding.applicationName;
    const [defaultIconFailed, setDefaultIconFailed] = useState(false);
    const fallback = compact ? branding.compactLogoUrl : branding.mainLogoUrl;
    const lightLogo = compact ? branding.compactLogoUrl : (branding.lightLogoUrl || fallback || branding.darkLogoUrl);
    const darkLogo = compact ? branding.compactLogoUrl : (branding.darkLogoUrl || fallback || branding.lightLogoUrl);

    if (lightLogo || darkLogo) {
        return (
            <span className={cn('inline-flex items-center justify-center overflow-hidden', className)}>
                {lightLogo ? <img src={lightLogo} alt={alt} className="h-full w-full object-contain dark:hidden" /> : null}
                {darkLogo ? <img src={darkLogo} alt={alt} className="hidden h-full w-full object-contain dark:block" /> : null}
            </span>
        );
    }

    // Fresh installs with no tenant-uploaded logo fall back to the xHydra app
    // icon (compact or full) rather than the generic shield; the shield
    // remains the last resort if that asset itself fails to load.
    if (!defaultIconFailed) {
        return (
            <span className={cn('inline-flex items-center justify-center overflow-hidden', className)}>
                <Image
                    src="/brand/xhydra-app-icon.png"
                    alt={alt}
                    width={128}
                    height={128}
                    className="h-full w-full object-contain"
                    onError={() => setDefaultIconFailed(true)}
                />
            </span>
        );
    }

    return (
        <span className={cn('brand-gradient inline-flex items-center justify-center text-white', className)}>
            <Shield className="h-1/2 w-1/2" aria-hidden="true" />
            {alt ? <span className="sr-only">{alt}</span> : null}
        </span>
    );
}
