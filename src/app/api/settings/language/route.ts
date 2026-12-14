import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { auditLog } from '@/lib/audit';
import { normalizeLanguage, SUPPORTED_LANGUAGES } from '@/lib/i18n';
import { prisma } from '@/lib/prisma';
import { requestSourceIp } from '@/lib/request-ip';

const NO_STORE = { 'Cache-Control': 'no-store' };
const SETTING_KEY = 'default_language';
const bodySchema = z.object({ language: z.enum(SUPPORTED_LANGUAGES) }).strict();

async function summary() {
    const [setting, following, chosen] = await Promise.all([
        prisma.appSetting.findUnique({ where: { key: SETTING_KEY }, select: { value: true } }),
        prisma.user.count({ where: { languageChosenAt: null } }),
        prisma.user.count({ where: { languageChosenAt: { not: null } } }),
    ]);
    return { language: normalizeLanguage(setting?.value), following, chosen };
}

// GET /api/settings/language: the workspace language and how many people follow it (Super Admin only).
export async function GET() {
    const session = await auth();
    if (!session?.user || session.user.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    return NextResponse.json(await summary(), { headers: NO_STORE });
}

// PUT /api/settings/language: changes the workspace language for new accounts and for everyone
// who has not picked a language in their profile. Personal choices are kept.
export async function PUT(req: NextRequest) {
    const session = await auth();
    if (!session?.user || session.user.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Choose English or French' }, { status: 400 });

    const { language } = parsed.data;
    const { previous, updated } = await prisma.$transaction(async (tx) => {
        const current = await tx.appSetting.findUnique({ where: { key: SETTING_KEY }, select: { value: true } });
        await tx.appSetting.upsert({ where: { key: SETTING_KEY }, update: { value: language }, create: { key: SETTING_KEY, value: language } });
        const result = await tx.user.updateMany({
            where: { languageChosenAt: null, preferredLanguage: { not: language } },
            data: { preferredLanguage: language },
        });
        return { previous: normalizeLanguage(current?.value), updated: result.count };
    });
    await auditLog({
        userId: session.user.id,
        action: 'settings.default_language_updated',
        entity: 'setting',
        entityId: SETTING_KEY,
        metadata: { previousLanguage: previous, language, accountsUpdated: updated },
        ipAddress: requestSourceIp(req),
        userAgent: req.headers.get('user-agent') || undefined,
    });
    const self = await prisma.user.findUnique({ where: { id: session.user.id }, select: { preferredLanguage: true } });
    return NextResponse.json({ ...(await summary()), updated, yourLanguage: normalizeLanguage(self?.preferredLanguage) }, { headers: NO_STORE });
}
