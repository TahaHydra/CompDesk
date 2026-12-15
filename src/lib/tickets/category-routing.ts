import { Prisma } from '@prisma/client';
import type { TicketLocation } from '@/lib/permissions';
import { TemplateResolutionError } from '@/lib/ticket-form/service';

/**
 * Call after writing a ticket's category, in the same transaction. The foreign key then holds the
 * category row, which {@link lockCategories} needs to move it, so a ticket can never end up
 * in a category that belongs to another department.
 */
export async function assertCategoryInDepartment(tx: Prisma.TransactionClient, { queueId, categoryId }: TicketLocation) {
    if (!categoryId) return;
    const category = await tx.category.findFirst({ where: { id: categoryId, queueId }, select: { id: true } });
    if (!category) throw new TemplateResolutionError('CATEGORY_QUEUE_MISMATCH', 'The selected category does not belong to this department', 409);
}

/** Waits for tickets being filed in these categories and blocks new ones until the transaction ends. */
export async function lockCategories(tx: Prisma.TransactionClient, categoryIds: string[]) {
    // Always in the same order, so that two changes of the same categories cannot block each other.
    await tx.$queryRaw`SELECT id FROM categories WHERE id IN (${Prisma.join(categoryIds)}) ORDER BY id FOR UPDATE`;
}
