const mockQueues = jest.fn();
const mockCategories = jest.fn();
jest.mock('@/lib/prisma', () => ({ prisma: { queue: { findMany: mockQueues, findFirst: mockQueues }, category: { findMany: mockCategories } } }));

import { Prisma } from '@prisma/client';
import {
    canAccessTicket, canAdministerQueue, canDeleteTicket, canNavigateQueue, isAdminRole, isAgentRole, isEmptyScope, loadStaffScope,
    navigableCategoryWhere, scopeCovers, scopeWithin, ticketScopeSql, ticketScopeWhere, type StaffScope,
} from '@/lib/permissions';
import { fakeDepartments, GLOBAL_SCOPE } from './helpers/staff-scope';

beforeEach(() => {
    jest.clearAllMocks();
    mockQueues.mockImplementation(fakeDepartments({}));
    mockCategories.mockResolvedValue([]);
});

describe('roles', () => {
    it('orders administrators, agents and requesters', () => {
        expect((['SUPER_ADMIN', 'ADMIN', 'AGENT', 'USER'] as const).map(isAdminRole)).toEqual([true, true, false, false]);
        expect((['SUPER_ADMIN', 'ADMIN', 'AGENT', 'USER'] as const).map(isAgentRole)).toEqual([true, true, true, false]);
    });

    it('lets a Super Admin act everywhere without reading grants', async () => {
        expect(await loadStaffScope('root', 'SUPER_ADMIN')).toEqual(GLOBAL_SCOPE);
        expect(await canAdministerQueue('root', 'SUPER_ADMIN', 'any')).toBe(true);
        expect(await canAccessTicket('root', 'SUPER_ADMIN', { requesterId: 'x', queueId: 'any', categoryId: null })).toBe(true);
        expect(mockQueues).not.toHaveBeenCalled();
    });

    it('gives requesters their own tickets and no staff scope', async () => {
        expect(await canAccessTicket('ann', 'USER', { requesterId: 'ann', queueId: 'it', categoryId: null })).toBe(true);
        expect(await canAccessTicket('ann', 'USER', { requesterId: 'bob', queueId: 'it', categoryId: null })).toBe(false);
        expect(isEmptyScope(await loadStaffScope('ann', 'USER'))).toBe(true);
        expect(await canAdministerQueue('ann', 'AGENT', 'it')).toBe(false);
        expect(mockQueues).not.toHaveBeenCalled();
    });

    it('adds administered and agent departments, and drops categories they already cover', async () => {
        mockQueues.mockImplementation(fakeDepartments({ admin: ['hr', 'shared'], agent: ['it', 'shared'] }));
        mockCategories.mockResolvedValue([{ id: 'vpn', queueId: 'it' }, { id: 'network', queueId: 'ops' }]);
        expect(await loadStaffScope('adam', 'ADMIN')).toEqual({
            global: false, departmentIds: ['hr', 'shared', 'it'], categories: [{ id: 'network', queueId: 'ops' }], administeredDepartmentIds: ['hr', 'shared'],
        });
    });
});

describe('staff scope', () => {
    const scope: StaffScope = { global: false, departmentIds: ['hr'], categories: [{ id: 'vpn', queueId: 'it' }], administeredDepartmentIds: ['hr'] };

    it('covers whole departments and single categories, and nothing beside them', () => {
        const covers = (queueId: string, categoryId: string | null) => scopeCovers(scope, { queueId, categoryId });
        expect([covers('hr', null), covers('hr', 'payroll'), covers('it', 'vpn')]).toEqual([true, true, true]);
        expect([covers('it', null), covers('it', 'hardware'), covers('ops', 'vpn'), covers('ops', null)]).toEqual([false, false, false, false]);
    });

    it('fails closed when a lookup forgot the category', () => {
        expect(scopeCovers(scope, { queueId: 'it' } as never)).toBe(false);
    });

    it('says the same to Prisma and to PostgreSQL', () => {
        expect(ticketScopeWhere(scope)).toEqual({ OR: [{ queueId: { in: ['hr'] } }, { queueId: 'it', categoryId: { in: ['vpn'] } }] });
        expect(ticketScopeSql(scope).values).toEqual(['hr', 'it', 'vpn']);
        expect(ticketScopeWhere(GLOBAL_SCOPE)).toEqual({});
        expect(ticketScopeSql(GLOBAL_SCOPE).sql).toBe('TRUE');
        // Each category matches only in its own department, never a sibling department's category.
        const crossed = { ...scope, departmentIds: [], categories: [{ id: 'vpn', queueId: 'it' }, { id: 'payroll', queueId: 'hr' }] };
        expect(ticketScopeWhere(crossed)).toEqual({ OR: [{ queueId: { in: [] } }, { queueId: 'it', categoryId: { in: ['vpn'] } }, { queueId: 'hr', categoryId: { in: ['payroll'] } }] });
        expect(scopeCovers(crossed, { queueId: 'hr', categoryId: 'vpn' })).toBe(false);
        const nothing = { ...scope, departmentIds: [], categories: [] };
        expect(ticketScopeWhere(nothing)).toEqual({ queueId: { in: [] } });
        expect(ticketScopeSql(nothing)).toEqual(Prisma.sql`FALSE`);
    });

    it('can show a department without opening its tickets', () => {
        expect([canNavigateQueue(scope, 'it'), canNavigateQueue(scope, 'ops')]).toEqual([true, false]);
        expect(navigableCategoryWhere(scope, 'it')).toEqual({ queueId: 'it', id: { in: ['vpn'] } });
        expect(navigableCategoryWhere(scope, 'hr')).toEqual({ queueId: 'hr' });
        expect(navigableCategoryWhere(scope, 'ops')).toEqual({ queueId: 'ops', id: { in: ['vpn'] } });
    });

    it('never widens when narrowed to one department', () => {
        expect(scopeWithin(scope, 'it')).toEqual({ global: false, departmentIds: [], categories: [{ id: 'vpn', queueId: 'it' }], administeredDepartmentIds: [] });
        expect(isEmptyScope(scopeWithin(scope, 'ops'))).toBe(true);
        expect(scopeWithin(GLOBAL_SCOPE, 'ops')).toMatchObject({ global: false, departmentIds: ['ops'] });
    });
});

describe('withdrawing a ticket', () => {
    it('is open to Super Admins, and to requesters until someone is assigned', () => {
        expect(canDeleteTicket('root', 'SUPER_ADMIN', { requesterId: 'ann', assignmentCount: 1 })).toBe(true);
        for (const role of ['USER', 'AGENT', 'ADMIN'] as const) {
            expect(canDeleteTicket('ann', role, { requesterId: 'ann', assignmentCount: 0 })).toBe(true);
            expect(canDeleteTicket('ann', role, { requesterId: 'ann', assignmentCount: 1 })).toBe(false);
            expect(canDeleteTicket('bob', role, { requesterId: 'ann', assignmentCount: 0 })).toBe(false);
        }
    });
});
