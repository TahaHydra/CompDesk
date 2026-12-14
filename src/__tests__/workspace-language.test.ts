const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockPrisma = {
    appSetting: { findUnique: jest.fn(), upsert: jest.fn() },
    user: { count: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
};
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
import { NextRequest } from 'next/server';
import { GET, PUT } from '@/app/api/settings/language/route';
import { PATCH as updatePreferences } from '@/app/api/profile/preferences/route';
import { getSignInErrorMessage } from '@/lib/sso-signin';
import { translate } from '@/lib/i18n';

const put = (body: unknown) => PUT(new NextRequest('http://localhost/api/settings/language', { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
    mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
    mockPrisma.appSetting.findUnique.mockResolvedValue({ value: 'en' });
    mockPrisma.user.count.mockResolvedValue(4);
    mockPrisma.user.updateMany.mockResolvedValue({ count: 3 });
    mockPrisma.user.findUnique.mockResolvedValue({ preferredLanguage: 'fr' });
});

test('only super admins can read or change the workspace language', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'admin', role: 'ADMIN' } });
    expect((await GET()).status).toBe(403);
    expect((await put({ language: 'fr' })).status).toBe(403);
});

test('rejects unsupported languages', async () => {
    expect((await put({ language: 'de' })).status).toBe(400);
    expect(mockPrisma.appSetting.upsert).not.toHaveBeenCalled();
});

test('changing the default updates only accounts without a personal choice', async () => {
    const response = await put({ language: 'fr' });
    expect(response.status).toBe(200);
    expect(mockPrisma.appSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'default_language' }, update: { value: 'fr' } }));
    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
        where: { languageChosenAt: null, preferredLanguage: { not: 'fr' } },
        data: { preferredLanguage: 'fr' },
    });
    expect(await response.json()).toEqual(expect.objectContaining({ language: 'en', updated: 3, yourLanguage: 'fr' }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'settings.default_language_updated', metadata: { previousLanguage: 'en', language: 'fr', accountsUpdated: 3 } }));
});

test('saving a language in the profile records it as a personal choice', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'agent', role: 'AGENT' } });
    mockPrisma.user.findUnique.mockResolvedValue({ preferredLanguage: 'en', jobTitle: null });
    mockPrisma.user.update.mockResolvedValue({ preferredLanguage: 'fr', jobTitle: null });
    await updatePreferences(new NextRequest('http://localhost/api/profile/preferences', { method: 'PATCH', body: JSON.stringify({ preferredLanguage: 'fr' }), headers: { 'Content-Type': 'application/json' } }));
    expect(mockPrisma.user.update.mock.calls[0][0].data).toEqual({ preferredLanguage: 'fr', languageChosenAt: expect.any(Date) });
});

test('the account-not-linked sign-in error is translated for every provider', () => {
    const message = getSignInErrorMessage('OAuthAccountNotLinked', true, 'Okta', (key, values) => translate('fr', key, values));
    expect(message).toContain('La connexion Okta');
    expect(message).not.toContain('{provider}');
});
