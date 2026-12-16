import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { EmailDeliveryState, EmailNotificationEvent, type Prisma } from '@prisma/client';
import { auth } from '@/lib/auth';
import { escapeLogPattern, logDateBounds, logDateFilter, logMoment, logPage, logSortDirection, logTextFilter, maxLogPage } from '@/lib/log-filters';
import { emailEventLabels, emailProviderLabels, emailReasonLabels, emailStateLabels } from '@/lib/email-log-labels';
import { translate } from '@/lib/i18n';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';

const active: EmailDeliveryState[] = ['QUEUED', 'SENDING', 'RETRYING'];
const finished: EmailDeliveryState[] = ['ACCEPTED', 'FAILED', 'SKIPPED', 'UNCERTAIN'];
const query = z.object({
    view: z.enum(['queue', 'history']).default('queue'),
    page: logPage,
    state: z.enum(EmailDeliveryState).optional(),
    provider: z.enum(['smtp', 'graph']).optional(),
    event: z.enum(EmailNotificationEvent).optional(),
    ticket: logTextFilter,
    dateFrom: logDateFilter,
    dateTo: logDateFilter,
    createdFrom: logMoment,
    createdBefore: logMoment,
    search: logTextFilter,
    sort: z.enum(['date', 'event', 'ticket', 'state', 'provider']).optional(),
    direction: logSortDirection.optional(),
    options: z.literal('tickets').optional(),
});
const pageSize = 25;
const select = {
    id: true, event: true, state: true, provider: true, reason: true, attempts: true,
    createdAt: true, nextAttemptAt: true, finishedAt: true,
    ticket: { select: { id: true, key: true } },
} satisfies Prisma.EmailDeliverySelect;

type Delivery = Prisma.EmailDeliveryGetPayload<{ select: typeof select }>;
export type EmailActivityItem = Omit<Delivery, 'createdAt' | 'nextAttemptAt' | 'finishedAt'> & {
    createdAt: string; nextAttemptAt: string; finishedAt: string | null;
};
export type EmailActivityPage = { items: EmailActivityItem[]; hasMore: boolean };

function matchingKeys<Key extends string>(labels: Readonly<Record<Key, string>>, search: string): Key[] {
    const normalize = (value: string) => value.toLocaleLowerCase().replaceAll('_', ' ');
    const term = normalize(search);
    return (Object.keys(labels) as Key[]).filter((key) =>
        [key, labels[key], translate('fr', labels[key])].some((value) => normalize(value).includes(term)));
}

function emailSearch(search: string): Prisma.EmailDeliveryWhereInput[] {
    const event = matchingKeys(emailEventLabels, search);
    const state = matchingKeys(emailStateLabels, search);
    const provider = matchingKeys(emailProviderLabels, search);
    const reason = matchingKeys(emailReasonLabels, search);
    return [
        { ticket: { is: { key: { contains: escapeLogPattern(search), mode: 'insensitive' } } } },
        ...(event.length ? [{ event: { in: event } }] : []),
        ...(state.length ? [{ state: { in: state } }] : []),
        ...(provider.length ? [{ provider: { in: provider } }] : []),
        ...(reason.length ? [{ reason: { in: reason } }] : []),
    ];
}

function json(body: unknown, status = 200) {
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(req: NextRequest) {
    const session = await auth();
    if (session?.user?.role !== 'SUPER_ADMIN') return json({ error: 'Forbidden' }, 403);
    const inputs = query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!inputs.success) return json({ error: 'Invalid filters' }, 400);
    const { view, page, state, provider, event, ticket, dateFrom, dateTo, search, options, sort, direction } = inputs.data;
    const states = view === 'queue' ? active : finished;
    if (state && !states.includes(state)) return json({ error: 'Invalid filters' }, 400);
    if (dateFrom && dateTo && dateFrom > dateTo) return json({ error: 'End date must be on or after start date' }, 400);
    const bounds = logDateBounds(inputs.data);

    try {
        if (options) {
            const tickets = await prisma.ticket.findMany({
                where: { emailDeliveries: { some: {} } },
                select: { key: true },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: 200,
            });
            return json({ tickets: tickets.map(({ key }) => key) });
        }
        const dateDirection = sort === 'date' && direction ? direction : view === 'queue' ? 'asc' : 'desc';
        const defaultOrder: Prisma.EmailDeliveryOrderByWithRelationInput[] = view === 'queue'
            ? [{ nextAttemptAt: dateDirection }, { createdAt: 'asc' }, { id: 'asc' }]
            : [{ finishedAt: dateDirection }, { id: 'desc' }];
        const columnDirection = direction ?? 'asc';
        const columns: Record<Exclude<NonNullable<typeof sort>, 'date'>, Prisma.EmailDeliveryOrderByWithRelationInput> = {
            event: { event: columnDirection },
            ticket: { ticket: { key: columnDirection } },
            state: { state: columnDirection },
            provider: { provider: { sort: columnDirection, nulls: 'last' } },
        };
        const items = await prisma.emailDelivery.findMany({
            where: {
                state: state ?? { in: states },
                ...(provider ? { provider } : {}),
                ...(event ? { event } : {}),
                ...(ticket ? { ticket: { is: { key: { contains: escapeLogPattern(ticket), mode: 'insensitive' } } } } : {}),
                ...(search ? { OR: emailSearch(search) } : {}),
                ...(view === 'queue'
                    ? (bounds ? { nextAttemptAt: bounds } : {})
                    : { finishedAt: { not: null, ...bounds } }),
            },
            orderBy: sort && sort !== 'date' ? [columns[sort], ...defaultOrder] : defaultOrder,
            skip: (page - 1) * pageSize,
            take: pageSize + 1,
            select,
        });
        return json({ items: items.slice(0, pageSize), hasMore: items.length > pageSize && page < maxLogPage });
    } catch {
        logger.error('Failed to query email activity');
        return json({ error: 'Email activity unavailable' }, 500);
    }
}
