import { Prisma, type Role } from '@prisma/client';

/**
 * Call first in a transaction that relies on someone's access, then check that access with the same
 * transaction. Saving a role, an activation or someone's grants writes the same account row, so the
 * two wait for each other and no change is saved on access that was just removed. Department and
 * organization administrators are changed without that row: their access is read again, not held.
 * Accounts that are no longer active are left out of the result.
 */
export async function holdAccounts(tx: Prisma.TransactionClient, userIds: string[]): Promise<Map<string, Role>> {
    const accounts = await tx.$queryRaw<Array<{ id: string; role: Role }>>`SELECT id, role FROM users WHERE id IN (${Prisma.join(userIds)}) AND is_active ORDER BY id FOR SHARE`;
    return new Map(accounts.map(({ id, role }) => [id, role]));
}
