import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { FEATURE_FLAGS, type FeatureFlagKey } from '@/lib/feature-flag-defaults';

export { FEATURE_FLAGS, type FeatureFlagKey };

/** `db` may be an open transaction, so a check and the change it guards see the same state. */
export async function getFeatureFlag(key: FeatureFlagKey, db: Pick<Prisma.TransactionClient, 'appSetting'> = prisma): Promise<boolean> {
    const setting = await db.appSetting.findUnique({ where: { key } });
    if (!setting) return FEATURE_FLAGS[key];
    return setting.value !== 'false';
}

export async function getAllFeatureFlags(): Promise<Record<FeatureFlagKey, boolean>> {
    const settings = await prisma.appSetting.findMany({
        where: { key: { in: Object.keys(FEATURE_FLAGS) } },
    });
    const map = Object.fromEntries(settings.map((setting) => [setting.key, setting.value !== 'false']));

    return Object.fromEntries(
        Object.entries(FEATURE_FLAGS).map(([key, defaultValue]) => [
            key,
            map[key] ?? defaultValue,
        ])
    ) as Record<FeatureFlagKey, boolean>;
}
