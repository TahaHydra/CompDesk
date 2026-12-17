import type { Prisma, Role } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { forTicketRole, ticketBuiltInVisibilityWhere } from '@/lib/ticket-search';
import type { StaffScope } from '@/lib/permissions';
import type { SortDirection, TicketOrder, TicketSort } from '@/lib/ticket-list';

const newestFirst = { createdAt: 'desc' } as const;
const byId = { id: 'asc' } as const;

/** Columns PostgreSQL can order by itself. Enums sort in their declared order, which is how a ticket progresses. */
const DATABASE_ORDER: Record<Exclude<TicketSort, TextColumn>, (direction: Prisma.SortOrder) => Prisma.TicketOrderByWithRelationInput[]> = {
    createdAt: (direction) => [{ createdAt: direction }, byId],
    updatedAt: (direction) => [{ updatedAt: direction }, byId],
    status: (direction) => [{ status: direction }, newestFirst, byId],
};

export function isTextOrder(order: TicketOrder): order is { column: TextColumn; direction: SortDirection } {
    return order.column in TEXT;
}

export function databaseOrder({ column, direction }: TicketOrder) {
    return DATABASE_ORDER[column as keyof typeof DATABASE_ORDER](direction);
}

const PRIORITY_RANK = { LOW: '0', NORMAL: '1', HIGH: '2', URGENT: '3' } as const;
const name = { select: { name: true } } as const;
interface Row {
    id: string;
    key?: string;
    title?: string;
    priority?: keyof typeof PRIORITY_RANK;
    queue?: { name: string };
    requester?: { name: string };
    assignments?: Array<{ user: { name: string } }>;
}

type TextColumn = Exclude<TicketSort, 'createdAt' | 'updatedAt' | 'status'>;
const firstAssigned = { select: { user: name }, orderBy: { assignedAt: 'asc' }, take: 1 } as const;
/** `gated` columns are form fields, which a form can hide from a role. */
const TEXT: Record<TextColumn, { select: Prisma.TicketSelect; read: (row: Row) => string | undefined; gated?: boolean }> = {
    key: { select: { key: true }, read: (row) => row.key },
    title: { select: { title: true }, read: (row) => row.title, gated: true },
    priority: { select: { priority: true }, read: (row) => row.priority && PRIORITY_RANK[row.priority], gated: true },
    department: { select: { queue: name }, read: (row) => row.queue?.name },
    requester: { select: { requester: name }, read: (row) => row.requester?.name },
    assignee: { select: { assignments: firstAssigned }, read: (row) => row.assignments?.[0]?.user.name },
};

/**
 * The tickets of one page, ordered by a text the way people read it: accents and capitals do not matter
 * and `GLPI-9` comes before `GLPI-10`. The database image has no such collation, so this reads the one
 * column for every matching ticket. Tickets without a value come last in both directions, and so do the
 * ones whose value this role may not see: their position must not give it away.
 */
export async function pageInTextOrder(where: Prisma.TicketWhereInput, { column, direction }: { column: TextColumn; direction: SortDirection }, role: Role, page: { skip: number; take: number }, scope: StaffScope): Promise<string[]> {
    const text = TEXT[column];
    const [all, visible] = await Promise.all([
        prisma.ticket.findMany({ where, select: { id: true, ...(text.gated ? {} : text.select) }, orderBy: [newestFirst, byId] }),
        text.gated ? prisma.ticket.findMany({ where: { AND: [where, forTicketRole(role, scope, (effective) => ticketBuiltInVisibilityWhere(column, effective))] }, select: { id: true, ...text.select } }) : null,
    ]) as unknown as [Row[], Row[] | null];
    const values = new Map((visible ?? all).map((row) => [row.id, text.read(row) ?? '']));
    const { compare } = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
    const sign = direction === 'asc' ? 1 : -1;
    return all
        .map(({ id }) => ({ id, value: values.get(id) ?? '' }))
        .sort((left, right) => !left.value || !right.value ? Number(!left.value) - Number(!right.value) : sign * compare(left.value, right.value))
        .slice(page.skip, page.skip + page.take)
        .map(({ id }) => id);
}
