jest.mock('@/lib/prisma', () => ({ prisma: {} }));

import { buildTicketVisibilityWhere } from '@/lib/ticket-search';
import { departmentScope, GLOBAL_SCOPE } from './helpers/staff-scope';

const personal = { OR: [{ assignments: { some: { userId: 'u' } } }, { requesterId: 'u' }] };
test.each(['AGENT', 'ADMIN'] as const)('staff %s my-ticket scope retains department authorization', (role) => {
    expect(buildTicketVisibilityWhere('u', role, 'my', departmentScope('allowed'))).toEqual({ AND: [{ queueId: { in: ['allowed'] } }, personal] });
});
test('revoked staff access cannot be regained by having requested a ticket', () => {
    expect(buildTicketVisibilityWhere('u', 'AGENT', 'my', departmentScope())).toHaveProperty('AND.0.queueId.in', []);
});
test('requester and super-admin scopes retain existing behavior', () => {
    expect(buildTicketVisibilityWhere('u', 'USER', 'my', departmentScope())).toEqual({ requesterId: 'u' });
    expect(buildTicketVisibilityWhere('u', 'SUPER_ADMIN', 'my', GLOBAL_SCOPE)).toEqual({ AND: [{}, personal] });
    expect(buildTicketVisibilityWhere('u', 'SUPER_ADMIN', 'all', GLOBAL_SCOPE)).toEqual({});
});
