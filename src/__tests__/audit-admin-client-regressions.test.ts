import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { pureModules } from './helpers/pure-modules';
import * as i18n from '@/lib/i18n';
import { NO_FILTERS } from '@/lib/ticket-list';

function harness(file: string, values: any[] = [], initialUrl = '', deferTimers = false, overrides: Record<string, any> = {}) {
    const state: any[] = [], refs: any[] = [], dependencies: any[][] = [];
    let cursor = 0, refCursor = 0, effectCursor = 0, queryCursor = 0, mutationCursor = 0;
    let effects: Array<() => void> = [];
    const timers = new Map<number, () => void>();
    const cleanups: Array<void | (() => void)> = [];
    let nextTimerId = 0;
    const params = new URLSearchParams(initialUrl), queries: any[] = [], mutations: any[] = [], queryErrors: any[] = [];
    const replace = jest.fn(), invalidateQueries = jest.fn(), fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    const react = {
        createElement: (type: any, props: any, ...children: any[]) => ({ type, props: { ...props, children } }),
        useState: (initial: any) => { const i = cursor++; if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial; return [state[i], (value: any) => { state[i] = typeof value === 'function' ? value(state[i]) : value; }]; },
        useRef: (initial: any) => { const i = refCursor++; return refs[i] ?? (refs[i] = { current: initial }); },
        useEffect: (effect: () => void | (() => void), deps: any[]) => { const i = effectCursor++; if (!dependencies[i] || deps.some((value, index) => value !== dependencies[i][index])) { dependencies[i] = deps; effects.push(() => { const cleanup = cleanups[i]; if (cleanup) cleanup(); cleanups[i] = effect(); }); } },
        useMemo: (factory: () => unknown) => factory(), useCallback: (callback: unknown) => callback, useId: () => 'id', useDeferredValue: (value: any) => value,
    };
    const router = { replace, push: jest.fn(), refresh: jest.fn() };
    const imports: Record<string, any> = {
        react, 'next/navigation': { useSearchParams: () => params, useParams: () => ({ slug: 'guide' }), useRouter: () => router },
        'next-auth/react': { useSession: () => ({ data: { user: { id: 'admin-1', role: 'SUPER_ADMIN' } } }) },
        '@tanstack/react-query': { useQuery: (options: any) => { const i = queryCursor++; queries[i] = options; return { data: values[i], isLoading: false, error: queryErrors[i], isError: Boolean(queryErrors[i]), refetch: jest.fn() }; }, useMutation: (options: any) => { mutations[mutationCursor++] = options; options.mutateSpy = jest.fn(); return { mutate: options.mutateSpy, isPending: false }; }, useQueryClient: () => ({ invalidateQueries }) },
        '@/components/ui/use-toast': { useToast: () => ({ toast: jest.fn() }) },
        '@/components/providers/language-provider': { useLanguage: () => ({ language: 'fr', t: (text: string) => text, setLanguage: jest.fn() }) },
        '@/components/providers/branding-provider': { useBranding: () => ({ shortApplicationName: 'CompDesk' }) },
        '@/components/help/markdown-article': { extractHelpHeadings: () => [], MarkdownArticle: 'MarkdownArticle' },
        '@/lib/utils': { cn: (...values: unknown[]) => values.filter(Boolean).join(' ') },
        ...pureModules,
        '@/lib/i18n': i18n,
        '@/components/providers/use-remembered-state': { useRememberedState: (_name: string, initial: unknown) => react.useState(initial) },
        '@/components/admin/admin-table': { AdminTable: 'AdminTable', AdminSearch: 'AdminSearch', AdminNameCell: 'AdminNameCell', matchesSearch: () => true },
        '@/lib/help-center': { HELP_ICON_KEYS: [], helpContentLanguages: () => ['en'], localizedHelpTitle: () => 'Help' },
        ...overrides,
    };
    const compiledModule = { exports: {} as any };
    const code = ts.transpileModule(fs.readFileSync(path.join(process.cwd(), file), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
    vm.runInNewContext(code, { module: compiledModule, exports: compiledModule.exports, require: (name: string) => imports[name] ?? new Proxy({}, { get: (_, key) => key === '__esModule' ? true : String(key) }), React: react, URLSearchParams, Error, fetch: fetchMock, localStorage: { getItem: () => null, setItem: jest.fn() }, window: { setTimeout: (callback: () => void) => { const id = ++nextTimerId; timers.set(id, callback); if (!deferTimers) effects.push(() => { if (timers.delete(id)) callback(); }); return id; }, clearTimeout: (id: number) => timers.delete(id) }, console });
    const render = (exportName = 'default', props = {}) => { cursor = refCursor = effectCursor = queryCursor = mutationCursor = 0; return compiledModule.exports[exportName](props); };
    const settle = () => { for (let i = 0; i < 4; i++) { render(); const pending = effects; effects = []; pending.forEach((effect) => effect()); } return render(); };
    return { render, settle, flushEffects: () => { const pending = effects; effects = []; pending.forEach((effect) => effect()); }, flushTimers: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach((callback) => callback()); }, params, queries, mutations, queryErrors, replace, invalidateQueries, fetchMock };
}
/** The cells an administration table draws. */
function cells(tree: any) {
    const table = find(tree, (node) => node.type === 'AdminTable');
    return table ? table.props.rows.map((row: any) => table.props.columns.map((column: any) => column.render(row))) : tree;
}
function find(tree: any, predicate: (node: any) => boolean): any {
    if (!tree || typeof tree !== 'object') return;
    if (predicate(tree)) return tree;
    for (const child of Array.isArray(tree) ? tree : tree.props?.children ?? []) { const found = find(child, predicate); if (found) return found; }
}

test('the user list sums up agent access and leaves administration and covered categories out of it', () => {
    const category = (id: string, queueId: string) => ({ category: { id, name: id, queueId } });
    const h = harness('src/app/(dashboard)/admin/users/page.tsx', [{ total: 1, users: [{ id: 'staff', name: 'Staff', role: 'ADMIN', isActive: true,
        queueMemberships: [{ queueId: 'dual', role: 'admin' }, { queueId: 'dual', role: 'agent' }, { queueId: 'archive', role: 'agent' }, { queueId: 'admin-dept', role: 'admin' }],
        categoryMemberships: [category('vpn', 'it'), category('email', 'it'), category('covered', 'dual')] }] },
    [{ id: 'dual', name: 'Dual', isActive: true }, { id: 'archive', name: 'Archive', isActive: false }, { id: 'admin-dept', name: 'Management' }, { id: 'it', name: 'IT' }]]);
    const open = () => find(h.render(), (node) => node.type === 'Button' && String(node.props['aria-label']).startsWith('Ticket access of'));
    expect(open().props.children).toEqual(['{count} departments, {count} categories']);
    expect(find(h.render(), (node) => node.type === 'StaffAccessDialog')).toBeUndefined();
    open().props.onClick();
    expect(find(h.render(), (node) => node.type === 'StaffAccessDialog').props.user).toEqual({ id: 'staff', name: 'Staff' });
    expect(h.queries[1].queryKey).not.toEqual(['queues']);
});

test('changing the department filter loads another list of users', () => {
    const h = harness('src/app/(dashboard)/admin/users/page.tsx', [{ total: 0, users: [] }, [{ id: 'it', name: 'IT' }]]);
    const key = () => { h.render(); return JSON.stringify(h.queries[0].queryKey); };
    const before = key();
    find(h.render(), (node) => node.type === 'Select' && node.props.value === 'all' && JSON.stringify(node.props.children).includes('Filter by department')).props.onValueChange('it');
    expect(key()).not.toBe(before);
});

test.each([
    ['departments', 'Actif', 'Inactif'],
    ['templates', 'Actif', 'Archivé'],
    ['users', 'Actif', 'Désactivé'],
])('%s distinguishes active and inactive records without relying on color', (page, activeText, inactiveText) => {
    const records = [true, false].map((isActive) => ({
        id: String(isActive), name: 'Example', role: 'AGENT', queueId: 'it', members: [], isActive,
        _count: { tickets: 0, categories: 0 }, archivedAt: isActive ? null : '2025-01-01',
        usage: { departments: [], categories: [], historicalTickets: 0 }, fields: [],
    }));
    const data = page === 'users' ? [{ total: 2, users: records }, []]
        : [records, [], []];
    const tree = cells(harness(`src/app/(dashboard)/admin/${page}/page.tsx`, data).render());
    for (const [variant, label] of [['active', activeText], ['inactive', inactiveText]]) {
        const badge = find(tree, (node) => node.type === 'Badge' && node.props.variant === variant);
        expect(badge?.props.children).toContain(label);
    }
});

const categoryEditor = { category: null, defaultQueueId: 'dept', departments: [], templates: [], isSuperAdmin: true, onClose: jest.fn() };

test.each([
    ['departments', 'src/app/(dashboard)/admin/departments/page.tsx', 'default', {}],
    ['categories', 'src/components/admin/category-editor.tsx', 'CategoryEditor', categoryEditor],
])('%s explicitly serializes a cleared description', async (_name, file, component, props) => {
    const h = harness(file, [[], [], []]);
    h.render(component, props);
    await h.mutations[0].mutationFn();
    expect(JSON.parse(h.fetchMock.mock.calls[0][1].body).description).toBe('');
});

test('help edits and deletions invalidate previously visited article detail caches', async () => {
    const h = harness('src/components/admin/help-center-manager.tsx', [[], []]);
    h.render('HelpCenterManager');
    await h.mutations[0].onSuccess();
    expect(h.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['help-article'] });
});

test.each([['src/app/(dashboard)/help/page.tsx', undefined], ['src/app/(dashboard)/help/[slug]/page.tsx', undefined]])('localized queries include effective language: %s', (file) => {
    const h = harness(file, file.includes('[slug]') ? [undefined] : [[], []]);
    h.render();
    expect(h.queries.every((q) => q.queryKey.includes('fr'))).toBe(true);
});

function dashboardList() {
    const filters = { ...NO_FILTERS }, reset = jest.fn();
    const value = { filters, reset, role: 'SUPER_ADMIN', view: 'all', filterCount: 0 };
    return { filters, reset, value, imports: { '@/components/tickets/use-ticket-list': { useTicketList: () => value } } };
}

test('dashboard card drilldowns include NEW and exclude completed urgent tickets', () => {
    const list = dashboardList();
    const h = harness('src/app/(dashboard)/dashboard/page.tsx', [{ stats: { total: 2, new: 1, open: 1, pending: 0, resolved: 1, urgent: 1 }, customLinks: [] }], '', false, list.imports);
    const press = (label: string) => find(h.render(), (node) => node.type === 'button' && JSON.stringify(node.props.children).includes(`"${label}"`)).props.onClick();
    press('Open');
    expect(list.reset).toHaveBeenLastCalledWith({ statuses: ['NEW', 'OPEN'], priorities: [] });
    press('Urgent');
    expect(list.reset).toHaveBeenLastCalledWith({ statuses: ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT'], priorities: ['URGENT'] });
    // Pressing the card that is already shown goes back to every ticket.
    Object.assign(list.filters, { statuses: ['NEW', 'OPEN'] });
    list.value.filterCount = 1;
    press('Open');
    expect(list.reset).toHaveBeenLastCalledWith({});
});


test.each(['src/app/(dashboard)/admin/users/page.tsx', 'src/app/(dashboard)/admin/departments/page.tsx', 'src/app/(dashboard)/admin/categories/page.tsx', 'src/app/(dashboard)/help/page.tsx'])('malformed success lists are rejected by %s', async (file) => {
    const h = harness(file, [[], [], []]); h.render();
    h.fetchMock.mockResolvedValue({ ok: true, json: async () => ({ error: 'invalid array' }) });
    await expect(h.queries[0].queryFn()).rejects.toThrow();
});

test('dashboard failed read shows an actionable error instead of zero-count cards', () => {
    const h = harness('src/app/(dashboard)/dashboard/page.tsx', [], '', false, dashboardList().imports); h.queryErrors[0] = new Error('Offline');
    const tree = h.render(); expect(find(tree, (node) => node.props?.role === 'alert')).toBeDefined();
    expect(find(tree, (node) => node.type === 'Button' && node.props.children.includes('Try again'))).toBeDefined();
    expect(find(tree, (node) => node.type === 'button')).toBeUndefined();
});

test('help detail keeps cached content alongside a refresh error', () => {
    const h = harness('src/app/(dashboard)/help/[slug]/page.tsx', [{ id: 'article', title: 'Guide', content: 'Instructions', collection: { title: 'Help', articles: [] } }]);
    h.queryErrors[0] = new Error('Offline');
    const tree = h.render(); expect(find(tree, (node) => node.props?.role === 'alert')).toBeDefined();
    expect(find(tree, (node) => node.type === 'MarkdownArticle' && node.props.content === 'Instructions')).toBeDefined();
});

test('saving language invalidates localized list and article caches', async () => {
    const h = harness('src/components/profile-language-preference.tsx');
    const tree = h.render('LanguagePreference', { initialLanguage: 'en' });
    h.fetchMock.mockResolvedValue({ ok: true, json: async () => ({ preferredLanguage: 'en' }) });
    await find(tree, (node) => node.type === 'Button').props.onClick();
    for (const key of ['help-collections', 'help-articles', 'help-article']) expect(h.invalidateQueries).toHaveBeenCalledWith({ queryKey: [key] });
});


test('ticket lists reject malformed responses', async () => {
    const h = harness('src/components/tickets/use-ticket-list.ts');
    h.render('useTicketList', { path: '/tickets', defaultOrder: { column: 'createdAt', direction: 'desc' }, defaultView: () => 'my' });
    h.fetchMock.mockResolvedValue({ ok: true, json: async () => ({ tickets: {} }) });
    await expect(h.queries[0].queryFn()).rejects.toThrow();
});


test.each(['departments', 'categories'])('%s edits clear an existing saved description', async (page) => {
    const record = { id: 'item', name: 'Item', description: 'Previously saved', isActive: true, members: [], queueId: 'dept', queue: { id: 'dept', name: 'Department' }, _count: { tickets: 0, categories: 0 } };
    const isCategory = page === 'categories';
    const h = harness(isCategory ? 'src/components/admin/category-editor.tsx' : 'src/app/(dashboard)/admin/departments/page.tsx', isCategory ? [[]] : [[record], [], []]);
    const render = () => isCategory ? h.render('CategoryEditor', { ...categoryEditor, category: record }) : h.render();
    let tree = render();
    if (!isCategory) find(cells(tree), (node) => node.type === 'AdminNameCell').props.onEdit();
    tree = render();
    find(tree, (node) => node.type === 'Textarea' && node.props.value === 'Previously saved').props.onChange({ target: { value: '' } });
    render(); await h.mutations[0].mutationFn();
    const [, request] = h.fetchMock.mock.calls[0];
    expect(request.method).toBe('PATCH'); expect(JSON.parse(request.body)).toMatchObject({ id: 'item', description: '' });
});


test('a deleted help article hides its old cached body after the server returns 404', async () => {
    const h = harness('src/app/(dashboard)/help/[slug]/page.tsx', [{ id: 'article', title: 'Guide', content: 'Old deleted instructions', collection: { title: 'Help', articles: [] } }]);
    h.render(); h.fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Article not found' }) });
    try { await h.queries[0].queryFn(); } catch (error) { h.queryErrors[0] = error; }
    const tree = h.render();
    expect(find(tree, (node) => node.type === 'MarkdownArticle')).toBeUndefined();
    expect(find(tree, (node) => node.type === 'Button' && node.props.children.includes('Try again'))).toBeDefined();
});


test('a filter keeps what is being typed when the list answers an earlier version, and follows a link', () => {
    const h = harness('src/components/tickets/ticket-filters.tsx', [], '', true);
    const onChange = jest.fn();
    let value = '';
    const render = () => { h.render('FilterInput', { value, onChange }); h.flushEffects(); return h.render('FilterInput', { value, onChange }); };
    const type = (text: string) => { find(render(), (node) => node.type === 'Input').props.onChange({ target: { value: text } }); render(); };
    type('printer');
    h.flushTimers();
    expect(onChange).toHaveBeenLastCalledWith('printer');
    // Typing goes on before the list has taken the first text.
    type('printer is');
    value = 'printer';
    expect(find(render(), (node) => node.type === 'Input').props.value).toBe('printer is');
    h.flushTimers();
    expect(onChange).toHaveBeenLastCalledWith('printer is');
    value = 'from a link';
    render();
    expect(find(render(), (node) => node.type === 'Input').props.value).toBe('from a link');
});
