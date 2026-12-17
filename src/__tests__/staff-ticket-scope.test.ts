jest.mock('@/lib/prisma', () => ({ prisma: {} }));

import { buildTicketVisibilityWhere } from '@/lib/ticket-search';
import { departmentScope, GLOBAL_SCOPE } from './helpers/staff-scope';

const own = { requesterId: 'u' };
const assigned = { assignments: { some: { userId: 'u' } } };
test.each(['AGENT', 'ADMIN'] as const)('staff %s my-ticket scope retains department authorization', (role) => {
    expect(buildTicketVisibilityWhere('u', role, 'my', departmentScope('allowed'))).toEqual({ OR: [own, { AND: [{ queueId: { in: ['allowed'] } }, assigned] }] });
});
test('losing staff access leaves only personal requests', () => {
    expect(buildTicketVisibilityWhere('u', 'AGENT', 'my', departmentScope())).toEqual({ OR: [own, { AND: [{ queueId: { in: [] } }, assigned] }] });
});
test('requester and super-admin scopes retain existing behavior', () => {
    expect(buildTicketVisibilityWhere('u', 'USER', 'my', departmentScope())).toEqual({ requesterId: 'u' });
    expect(buildTicketVisibilityWhere('u', 'SUPER_ADMIN', 'my', GLOBAL_SCOPE)).toEqual({ OR: [own, { AND: [{}, assigned] }] });
    expect(buildTicketVisibilityWhere('u', 'SUPER_ADMIN', 'all', GLOBAL_SCOPE)).toEqual({});
});
