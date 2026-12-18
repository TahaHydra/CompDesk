import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { translate } from '@/lib/i18n';

const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockPrisma = {
    appSetting: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn((args) => args), deleteMany: jest.fn() },
    $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() } }));
jest.mock('@/components/providers/language-provider', () => ({ useLanguage: () => ({ language: 'fr', t: (key: string, values?: Record<string, string>) => translate('fr', key, values) }) }));
const mockBranding = { applicationName: 'Acme Support', shortApplicationName: 'Acme', mainLogoUrl: '', compactLogoUrl: '', lightLogoUrl: '', darkLogoUrl: '' };
jest.mock('@/components/providers/branding-provider', () => ({ useBranding: () => mockBranding }));

import { PATCH } from '@/app/api/settings/route';
import { BrandLogo } from '@/components/branding/brand-logo';
import { parseSettingsSection, SETTINGS_GROUPS, SettingsNavigation } from '@/components/admin/settings-navigation';
import { DEFAULT_BRANDING, normalizeBranding } from '@/lib/branding';
import { DEFAULT_LEVEL_COLORS } from '@/lib/ticket-levels';

const patch = (body: unknown) => PATCH(new Request('http://localhost/api/settings', { method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
    mockPrisma.appSetting.findMany.mockResolvedValue([]);
    mockPrisma.$transaction.mockResolvedValue([]);
});

describe('settings sections', () => {
    it('keeps every earlier ?tab= link and falls back to Branding', () => {
        const earlier = ['branding', 'language', 'smtp', 'emails', 'sso', 'links', 'security', 'privacy', 'features', 'api', 'webhooks', 'updates', 'demo'];
        expect(earlier.map((tab) => parseSettingsSection(tab))).toEqual(earlier);
        expect(parseSettingsSection(null)).toBe('branding');
        expect(parseSettingsSection('../users')).toBe('branding');
    });

    it('offers the same sections as links and as a grouped select, with the current one announced', () => {
        const html = renderToStaticMarkup(React.createElement(SettingsNavigation, { current: 'sso', onSelect: () => undefined }));
        const sections = SETTINGS_GROUPS.flatMap((group) => group.sections.map((section): string => section.id));
        for (const section of sections) {
            expect(html).toContain(`href="?tab=${section}"`);
            expect(html).toContain(`<option value="${section}"`);
        }
        expect(html.match(/<optgroup/g)).toHaveLength(SETTINGS_GROUPS.length);
        expect(html).toMatch(/<a href="\?tab=sso" aria-current="page"/);
        expect(html.match(/aria-current/g)).toHaveLength(1);
        expect(html).toContain('aria-label="Sections des paramètres"');
    });
});

describe('ticket statuses', () => {
    it('saves only known status color presets for Super Admins, independently of status rules', async () => {
        const colors = { OPEN: 'violet', PENDING_AGENT: 'red' };
        mockAuth.mockResolvedValue({ user: { id: 'other', role: 'ADMIN' } });
        expect((await patch({ ticket_status_colors: colors })).status).toBe(403);
        mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
        for (const invalid of [{ OPEN: '#123456' }, { OTHER: 'blue' }, null, []]) {
            expect((await patch({ ticket_status_colors: invalid })).status).toBe(400);
        }
        expect(mockPrisma.appSetting.upsert).not.toHaveBeenCalled();
        expect((await patch({ ticket_status_colors: colors })).status).toBe(200);
        expect(mockPrisma.appSetting.upsert).toHaveBeenCalledTimes(1);
        expect(mockPrisma.appSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'ticket_status_colors' }, update: { value: JSON.stringify(colors) } }));
        expect((await patch({ ticket_status_colors: {} })).status).toBe(200);
    });

    it('restricts inactivity rules to Super Admins and validates the whole set before writing it', async () => {
        const close = { from: 'RESOLVED', to: 'CLOSED', delay: 7, unit: 'days', enabled: true };
        const save = (...rules: unknown[]) => patch({ ticket_inactivity_rules: rules });
        mockAuth.mockResolvedValue({ user: { id: 'other', role: 'ADMIN' } });
        expect((await save(close)).status).toBe(403);
        mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
        for (const invalid of [{ delay: 0 }, { unit: 'seconds' }, { from: 'WITHDRAWN' }, { to: 'RESOLVED' }, { actorId: 'other' }]) {
            expect((await save({ ...close, ...invalid })).status).toBe(400);
        }
        expect((await save(close, close)).status).toBe(400);
        expect((await save({ ...close, from: 'ALL' }, { ...close, from: 'CLOSED', to: 'OPEN' })).status).toBe(400);
        expect(mockPrisma.appSetting.upsert).not.toHaveBeenCalled();
        const rules = [close, { ...close, from: 'OPEN', to: 'RESOLVED' }];
        expect((await save(...rules)).status).toBe(200);
        expect(JSON.parse(mockPrisma.appSetting.upsert.mock.calls[0][0].update.value)).toEqual({ actorId: 'super', mode: 'classic', rules });
    });

    it('can be changed by Super Admins only, to a known set', async () => {
        mockAuth.mockResolvedValue({ user: { id: 'other', role: 'ADMIN' } });
        expect((await patch({ ticket_statuses: 'standard' })).status).toBe(403);
        mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
        for (const value of ['', 'other', null, true]) expect((await patch({ ticket_statuses: value })).status).toBe(400);
        expect(mockPrisma.appSetting.upsert).not.toHaveBeenCalled();
        expect((await patch({ ticket_statuses: 'standard' })).status).toBe(200);
        expect(mockPrisma.appSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'ticket_statuses' }, update: { value: 'standard' } }));
    });
});

describe('priority and severity colors', () => {
    it('can be changed by Super Admins only', async () => {
        for (const role of ['ADMIN', 'AGENT', 'USER']) {
            mockAuth.mockResolvedValue({ user: { id: 'other', role } });
            expect((await patch({ ticket_level_colors: DEFAULT_LEVEL_COLORS })).status).toBe(403);
        }
        expect(mockPrisma.appSetting.upsert).not.toHaveBeenCalled();
    });

    it('stores presets and records the change', async () => {
        const colors = { ...DEFAULT_LEVEL_COLORS, priority: { ...DEFAULT_LEVEL_COLORS.priority, LOW: 'green' } };
        expect((await patch({ ticket_level_colors: colors })).status).toBe(200);
        expect(mockPrisma.appSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'ticket_level_colors' }, update: { value: JSON.stringify(colors) } }));
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'settings.updated', metadata: expect.objectContaining({ keys: ['ticket_level_colors'] }) }));
    });

    it('rejects anything that is not a preset', async () => {
        for (const value of ['red', null, {}, { ...DEFAULT_LEVEL_COLORS, severity: { ...DEFAULT_LEVEL_COLORS.severity, S1: 'red; background: url(//x)' } }]) {
            expect((await patch({ ticket_level_colors: value })).status).toBe(400);
        }
        expect(mockPrisma.appSetting.upsert).not.toHaveBeenCalled();
    });
});

describe('navigation logo', () => {
    it('is shown by default, including for branding saved before the setting existed', () => {
        const { showNavigationLogo, ...earlier } = DEFAULT_BRANDING;
        expect(showNavigationLogo).toBe(true);
        expect(normalizeBranding(earlier).showNavigationLogo).toBe(true);
        expect(normalizeBranding({ ...DEFAULT_BRANDING, showNavigationLogo: false })).toEqual({ ...DEFAULT_BRANDING, showNavigationLogo: false });
    });

    it('names the application unless the name is already written beside it', () => {
        expect(renderToStaticMarkup(React.createElement(BrandLogo))).toContain('alt="Acme Support"');
        expect(renderToStaticMarkup(React.createElement(BrandLogo, { decorative: true }))).toContain('alt=""');
    });
});
