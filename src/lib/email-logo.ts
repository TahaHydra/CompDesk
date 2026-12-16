import path from 'path';
import { readFile } from 'fs/promises';
import sharp from 'sharp';
import type { BrandingConfig } from '@/lib/branding-schema';
import { resolveUploadRoots } from '@/lib/uploaded-image';
import { publicAssetUrl, type EmailLogo } from '@/lib/ticket-email';

/** Logo height in the email header, in CSS pixels. Wide logos are narrowed to MAX_WIDTH instead. */
export const EMAIL_LOGO_HEIGHT = 32;
const MAX_WIDTH = 140;
// Formats every common email client shows. Icons (.ico) are left out.
const EMAIL_SAFE = /^\/uploads\/branding\/[0-9a-f-]{36}\.(?:png|jpg|gif)$/;

/** The size to show a logo at, keeping its proportions. */
export function emailLogoSize(width: number, height: number): { width: number; height: number } {
    const scaledWidth = Math.round((width / height) * EMAIL_LOGO_HEIGHT);
    if (scaledWidth <= MAX_WIDTH) return { width: Math.max(1, scaledWidth), height: EMAIL_LOGO_HEIGHT };
    return { width: MAX_WIDTH, height: Math.max(1, Math.round((height / width) * MAX_WIDTH)) };
}

/**
 * The logo for the email header: the compact logo, which sits best beside the application name, then the
 * logo for light backgrounds, then the main logo. Its real dimensions are read from the uploaded file so
 * that Outlook, which ignores CSS sizing, gets explicit width and height attributes. No logo is better
 * than a stretched one, so anything that cannot be read is left out.
 */
export async function loadEmailLogo(branding: Pick<BrandingConfig, 'compactLogoUrl' | 'lightLogoUrl' | 'mainLogoUrl'>): Promise<EmailLogo | null> {
    for (const asset of [branding.compactLogoUrl, branding.lightLogoUrl, branding.mainLogoUrl]) {
        if (!asset || !EMAIL_SAFE.test(asset)) continue;
        const url = publicAssetUrl(asset);
        if (!url) return null;
        const filename = path.basename(asset);
        for (const root of resolveUploadRoots()) {
            try {
                const metadata = await sharp(await readFile(path.resolve(root, 'branding', filename))).metadata();
                if (metadata.width && metadata.height) return { url, ...emailLogoSize(metadata.width, metadata.height) };
            } catch {
                // Try the next copy of the uploads folder.
            }
        }
    }
    return null;
}
