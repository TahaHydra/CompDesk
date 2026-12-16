import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { parseStatusMode, STATUS_MODE_SETTING, type StatusMode } from '@/lib/ticket-statuses';

export async function getStatusMode(db: Pick<Prisma.TransactionClient, 'appSetting'> = prisma): Promise<StatusMode> {
    const setting = await db.appSetting.findUnique({ where: { key: STATUS_MODE_SETTING }, select: { value: true } });
    return parseStatusMode(setting?.value);
}
