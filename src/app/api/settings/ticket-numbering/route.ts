import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { SettingsValidationError } from '@/lib/settings-validation';
import { parseTicketNumberingChange, previewTicketNumbering } from '@/lib/ticket-counter';

const NO_STORE = { 'Cache-Control': 'no-store' };

// GET /api/settings/ticket-numbering: the key of the next ticket (Super Admin only). Query parameters named like
// the numbering settings preview unsaved values, validated as PATCH /api/settings would. Nothing is saved.
export async function GET(req: NextRequest) {
    const session = await auth();
    if (!session?.user || session.user.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    try {
        const change = parseTicketNumberingChange((key) => req.nextUrl.searchParams.get(key) ?? undefined);
        const { nextKey, minimum } = await previewTicketNumbering(prisma, change);
        return NextResponse.json({ nextKey, minimumNextNumber: minimum }, { headers: NO_STORE });
    } catch (error) {
        if (error instanceof SettingsValidationError) return NextResponse.json({ error: error.message }, { status: 400 });
        throw error;
    }
}
