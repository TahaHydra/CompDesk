import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getFeatureFlag } from '@/lib/feature-flags';
import { normalizeLanguage } from '@/lib/i18n';
import AppShell from '@/components/layout/app-shell';
import { AuthProvider } from '@/components/providers/auth-provider';
import { LanguageProvider } from '@/components/providers/language-provider';
import { LevelColorsProvider } from '@/components/providers/level-colors-provider';
import { StatusModeProvider } from '@/components/providers/status-mode-provider';
import { Toaster } from '@/components/ui/toaster';
import { LEVEL_COLORS_SETTING, parseLevelColors } from '@/lib/ticket-levels';
import { getStatusMode } from '@/lib/ticket-statuses-server';
import { parseStatusColors, STATUS_COLORS_SETTING } from '@/lib/ticket-status-colors';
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

    const [preference, colors, statusMode, organizationsEnabled, statisticsEnabled] = await Promise.all([
        prisma.user.findUnique({ where: { id: session.user.id }, select: { preferredLanguage: true } }),
        prisma.appSetting.findMany({ where: { key: { in: [LEVEL_COLORS_SETTING, STATUS_COLORS_SETTING] } }, select: { key: true, value: true } }),
        getStatusMode(),
        session.user.role === 'SUPER_ADMIN' && getFeatureFlag('feature_organizations_enabled'),
        session.user.role !== 'USER' || getFeatureFlag('feature_requester_statistics_enabled'),
    ]);
    const initialLanguage = normalizeLanguage(preference?.preferredLanguage);
    const setting = (key: string) => colors.find((row) => row.key === key)?.value;

    return (
        <AuthProvider session={session}>
            <LanguageProvider initialLanguage={initialLanguage}>
                <LevelColorsProvider initialColors={parseLevelColors(setting(LEVEL_COLORS_SETTING))}>
                    <StatusModeProvider initialMode={statusMode} initialColors={parseStatusColors(setting(STATUS_COLORS_SETTING))}>
                        <AppShell initialSession={session} version={APP_VERSION} organizationsEnabled={organizationsEnabled} statisticsEnabled={statisticsEnabled}>{children}</AppShell>
                        <Toaster />
                    </StatusModeProvider>
                </LevelColorsProvider>
            </LanguageProvider>
        </AuthProvider>
    );
}
