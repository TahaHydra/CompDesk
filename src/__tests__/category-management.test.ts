import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { translate } from '@/lib/i18n';

const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockAdministered = jest.fn();
const mockPrisma = {
    category: { findMany: jest.fn(), updateMany: jest.fn(), createManyAndReturn: jest.fn() },
    queue: { findMany: jest.fn() },
    ticketFormTemplate: { findFirst: jest.fn() },
    categoryHelpArticle: { createMany: jest.fn() },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@/lib/permissions', () => ({ isAdminRole: (role: string) => role === 'ADMIN' || role === 'SUPER_ADMIN', getAdministeredQueueIds: mockAdministered }));
jest.mock('@/components/providers/language-provider', () => ({ useLanguage: () => ({ language: 'fr', t: (key: string, values?: Record<string, string | number>) => translate('fr', key, values) }) }));

import { NextRequest } from 'next/server';
import { POST as bulk } from '@/app/api/categories/bulk/route';
import { POST as copy } from '@/app/api/categories/copy/route';
import { CategorySection } from '@/components/admin/category-list';
import { groupCategories, type AdminCategory } from '@/components/admin/category-types';
import { planCategoryCopies } from '@/lib/category-copy';

const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const IT = uuid(1), HR = uuid(2), FINANCE = uuid(3);
const ACCESS = uuid(11), LEAVE = uuid(12), FORM = uuid(21);
const post = (handler: (request: NextRequest) => Promise<Response>, body: unknown) => handler(new NextRequest('http://localhost/api/categories', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }));
const signIn = (role: string) => mockAuth.mockResolvedValue({ user: { id: `${role}-1`, role } });

beforeEach(() => {
    jest.resetAllMocks();
    signIn('SUPER_ADMIN');
    mockAdministered.mockResolvedValue([IT]);
    mockPrisma.$transaction.mockImplementation((callback: (tx: typeof mockPrisma) => unknown) => callback(mockPrisma));
    mockPrisma.ticketFormTemplate.findFirst.mockResolvedValue({ id: FORM });
});

describe('planning category copies', () => {
    const sources = [{ id: ACCESS, queueId: IT, name: 'Access' }, { id: LEAVE, queueId: HR, name: 'Leave' }];
    const departments = [{ id: IT, name: 'IT' }, { id: HR, name: 'HR' }, { id: FINANCE, name: 'Finance' }];

    it('never copies a category into its own department and never replaces an existing name', () => {
        const plan = planCategoryCopies(sources, departments, [
            { queueId: FINANCE, name: ' access ', archivedAt: null },
            { queueId: IT, name: 'Leave', archivedAt: new Date() },
        ]);
        expect(plan.map(({ name, queueName, outcome }) => `${queueName}/${name}: ${outcome}`)).toEqual([
            'IT/Leave: archived', 'HR/Access: create', 'Finance/Access: exists', 'Finance/Leave: create',
        ]);
    });

    it('creates one category when two sources share a name, and nothing on a second run', () => {
        const twins = [{ id: ACCESS, queueId: IT, name: 'Access' }, { id: LEAVE, queueId: HR, name: 'ACCESS' }];
        const first = planCategoryCopies(twins, [{ id: FINANCE, name: 'Finance' }], []);
        expect(first.map((item) => item.outcome)).toEqual(['create', 'exists']);
        const again = planCategoryCopies(twins, [{ id: FINANCE, name: 'Finance' }], [{ queueId: FINANCE, name: 'Access', archivedAt: null }]);
        expect(again.map((item) => item.outcome)).toEqual(['exists', 'exists']);
    });
});

describe('POST /api/categories/copy', () => {
    const source = (overrides = {}) => ({
        id: ACCESS, queueId: IT, name: 'Access', description: 'Badges', templateId: FORM, archivedAt: null, isActive: true,
        template: { isActive: true, archivedAt: null }, suggestedArticles: [{ articleId: uuid(31), sortOrder: 0 }], ...overrides,
    });
    beforeEach(() => {
        mockPrisma.category.findMany.mockResolvedValueOnce([source()]).mockResolvedValueOnce([]);
        mockPrisma.queue.findMany.mockResolvedValue([{ id: HR, name: 'HR' }]);
        mockPrisma.category.createManyAndReturn.mockResolvedValue([{ id: uuid(41), queueId: HR, name: 'Access' }]);
    });

    it.each(['ADMIN', 'AGENT', 'USER'])('refuses %s', async (role) => {
        signIn(role);
        expect((await post(copy, { categoryIds: [ACCESS], queueIds: [HR] })).status).toBe(403);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('previews without writing', async () => {
        const response = await post(copy, { categoryIds: [ACCESS], queueIds: [HR], preview: true });
        expect(await response.json()).toEqual({ created: 0, copies: [expect.objectContaining({ queueName: 'HR', name: 'Access', outcome: 'create' })] });
        expect(mockPrisma.category.createManyAndReturn).not.toHaveBeenCalled();
        expect(mockAudit).not.toHaveBeenCalled();
    });

    it('creates an independent copy with its suggestions and records it', async () => {
        const response = await post(copy, { categoryIds: [ACCESS, ACCESS], queueIds: [HR] });
        expect((await response.json()).created).toBe(1);
        expect(mockPrisma.category.createManyAndReturn).toHaveBeenCalledWith(expect.objectContaining({
            data: [{ queueId: HR, name: 'Access', description: 'Badges', templateId: FORM }], skipDuplicates: true,
        }));
        expect(mockPrisma.categoryHelpArticle.createMany).toHaveBeenCalledWith({ data: [{ categoryId: uuid(41), articleId: uuid(31), sortOrder: 0 }] });
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'category.copied', metadata: { count: 1, created: [{ id: uuid(41), sourceId: ACCESS, queueId: HR }] } }));
    });

    it('does not hand on a form that has been archived', async () => {
        mockPrisma.category.findMany.mockReset().mockResolvedValueOnce([source({ template: { isActive: true, archivedAt: new Date() } })]).mockResolvedValueOnce([]);
        await post(copy, { categoryIds: [ACCESS], queueIds: [HR] });
        expect(mockPrisma.category.createManyAndReturn.mock.calls[0][0].data[0].templateId).toBeNull();
    });

    it('rejects archived sources, unknown departments and malformed requests', async () => {
        mockPrisma.category.findMany.mockReset().mockResolvedValue([source({ isActive: false, archivedAt: new Date() })]);
        expect((await post(copy, { categoryIds: [ACCESS], queueIds: [HR] })).status).toBe(409);
        mockPrisma.category.findMany.mockResolvedValue([source()]);
        mockPrisma.queue.findMany.mockResolvedValue([]);
        expect((await post(copy, { categoryIds: [ACCESS], queueIds: [HR] })).status).toBe(404);
        expect((await post(copy, { categoryIds: [], queueIds: [HR] })).status).toBe(400);
        expect((await post(copy, { categoryIds: ['nope'], queueIds: [HR] })).status).toBe(400);
        expect(mockPrisma.category.createManyAndReturn).not.toHaveBeenCalled();
    });
});

describe('POST /api/categories/bulk', () => {
    const rows = [
        { id: ACCESS, queueId: IT, isActive: true, templateId: null },
        { id: LEAVE, queueId: HR, isActive: false, templateId: FORM },
    ];
    beforeEach(() => mockPrisma.category.findMany.mockResolvedValue(rows));

    it('archives only active categories and reports the rest', async () => {
        const response = await post(bulk, { action: 'archive', ids: [ACCESS, LEAVE, uuid(99)] });
        expect(await response.json()).toEqual({ updated: 1, unchanged: 1, missing: 1 });
        expect(mockPrisma.category.updateMany).toHaveBeenCalledWith({ where: { id: { in: [ACCESS] } }, data: { isActive: false, archivedAt: expect.any(Date) } });
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'category.bulk_archived', metadata: { count: 1, categoryIds: [ACCESS] } }));
    });

    it('restores archived categories', async () => {
        await post(bulk, { action: 'restore', ids: [ACCESS, LEAVE] });
        expect(mockPrisma.category.updateMany).toHaveBeenCalledWith({ where: { id: { in: [LEAVE] } }, data: { isActive: true, archivedAt: null } });
    });

    it('lets department admins assign a form only inside their departments', async () => {
        signIn('ADMIN');
        expect((await post(bulk, { action: 'assign_template', ids: [ACCESS, LEAVE], templateId: FORM })).status).toBe(403);
        expect(mockPrisma.category.updateMany).not.toHaveBeenCalled();
        mockPrisma.category.findMany.mockResolvedValue([rows[0]]);
        expect((await post(bulk, { action: 'assign_template', ids: [ACCESS], templateId: FORM })).status).toBe(200);
        expect(mockPrisma.category.updateMany).toHaveBeenCalledWith({ where: { id: { in: [ACCESS] } }, data: { templateId: FORM } });
    });

    it('keeps archiving and restoring with Super Admins', async () => {
        for (const role of ['ADMIN', 'AGENT', 'USER']) {
            signIn(role);
            expect((await post(bulk, { action: 'archive', ids: [ACCESS] })).status).toBe(403);
            expect((await post(bulk, { action: 'restore', ids: [ACCESS] })).status).toBe(403);
        }
        expect(mockPrisma.category.updateMany).not.toHaveBeenCalled();
    });

    it('rejects inactive forms and unexpected fields', async () => {
        mockPrisma.ticketFormTemplate.findFirst.mockResolvedValue(null);
        expect((await post(bulk, { action: 'assign_template', ids: [ACCESS], templateId: FORM })).status).toBe(400);
        expect((await post(bulk, { action: 'archive', ids: [ACCESS], queueId: HR })).status).toBe(400);
        expect((await post(bulk, { action: 'delete', ids: [ACCESS] })).status).toBe(400);
    });
});

describe('category list', () => {
    const departments = [{ id: IT, name: 'IT', defaultTemplate: { id: FORM, name: 'IT form' } }, { id: HR, name: 'HR', isActive: false }];
    const category = (id: string, queueId: string, name: string, overrides: Partial<AdminCategory> = {}): AdminCategory => ({
        id, queueId, name, description: null, templateId: null, template: null, isActive: true, archivedAt: null, _count: { tickets: 0 }, ...overrides,
    });
    const categories = [category(ACCESS, IT, 'Access', { isActive: false, archivedAt: '2026-01-01' }), category(uuid(13), IT, 'VPN', { description: 'Remote access', _count: { tickets: 12 } })];

    it('groups by department, lists archived categories last and drops empty groups only while filtering', () => {
        const all = groupCategories(departments, categories, { queueId: 'all', status: 'all', search: '' });
        expect(all.map((group) => [group.department.name, group.categories.map((item) => item.name)])).toEqual([['IT', ['VPN', 'Access']], ['HR', []]]);
        const found = groupCategories(departments, categories, { queueId: 'all', status: 'all', search: ' REMOTE ' });
        expect(found.map((group) => [group.department.name, group.total, group.categories.map((item) => item.name)])).toEqual([['IT', 2, ['VPN']]]);
        expect(groupCategories(departments, categories, { queueId: HR, status: 'all', search: '' }).map((group) => group.department.name)).toEqual(['HR']);
        expect(groupCategories(departments, categories, { queueId: 'all', status: 'archived', search: '' })[0].categories.map((item) => item.name)).toEqual(['Access']);
    });

    it('names status, form, inheritance and tickets in text', () => {
        const html = renderToStaticMarkup(React.createElement(CategorySection, {
            department: { ...departments[0], isActive: false }, categories, total: 5, isSuperAdmin: true, collapsed: false, selected: new Set([ACCESS]),
            onToggleCollapsed: () => undefined, onSelect: () => undefined, actions: { onEdit: jest.fn(), onCopy: jest.fn(), onArchive: jest.fn(), onRestore: jest.fn(), onDelete: jest.fn() },
        }));
        for (const text of ['Département inactif', '2 sur 5 catégories', 'Active', 'Archivée', 'IT form', 'celui du département', '12 tickets', 'Aucun ticket']) expect(html).toContain(text);
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain(`aria-controls="categories-${IT}"`);
        expect(html).toContain('aria-label="Actions pour VPN"');
        expect(html).toContain('aria-label="Sélectionner Access"');
    });
});
