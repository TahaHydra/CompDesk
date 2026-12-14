import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getFeatureFlag } from '@/lib/feature-flags';
import { normalizeLanguage } from '@/lib/i18n';
import AppShell from '@/components/layout/app-shell';
import { AuthProvider } from '@/components/providers/auth-provider';
import { LanguageProvider } from '@/components/providers/language-provider';
import { LevelColorsProvider } from '@/components/providers/level-colors-provider';
import { Toaster } from '@/components/ui/toaster';
import { LEVEL_COLORS_SETTING, parseLevelColors } from '@/lib/ticket-levels';
import { APP_VERSION } from '@/lib/version';

export default async function DashboardLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const session = await auth();

    if (!session?.user?.id || !session.user.role) {
        redirect('/auth/signin');
    }

    const [preference, levelColors, organizationsEnabled] = await Promise.all([
        prisma.user.findUnique({ where: { id: session.user.id }, select: { preferredLanguage: true } }),
        prisma.appSetting.findUnique({ where: { key: LEVEL_COLORS_SETTING }, select: { value: true } }),
        session.user.role === 'SUPER_ADMIN' && getFeatureFlag('feature_organizations_enabled'),
    ]);
    const initialLanguage = normalizeLanguage(preference?.preferredLanguage);

    return (
        <AuthProvider session={session}>
            <LanguageProvider initialLanguage={initialLanguage}>
                <LevelColorsProvider initialColors={parseLevelColors(levelColors?.value)}>
                    <AppShell initialSession={session} version={APP_VERSION} organizationsEnabled={organizationsEnabled}>{children}</AppShell>
                    <Toaster />
                </LevelColorsProvider>
            </LanguageProvider>
        </AuthProvider>
    );
}