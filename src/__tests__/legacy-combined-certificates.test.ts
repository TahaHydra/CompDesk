// Earlier versions accepted a combined certificate and private key in a certificate field. Those
// installations must keep working after an upgrade, but the key must never reach a browser.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockRows: Array<{ key: string; value: string }> = [];
jest.mock('@/lib/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } }) }));
jest.mock('@/lib/audit', () => ({ auditLog: jest.fn() }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('@/lib/prisma', () => ({ prisma: { appSetting: {
    findMany: jest.fn(async () => mockRows),
    findUnique: jest.fn(async ({ where }: { where: { key: string } }) => mockRows.find((row) => row.key === where.key) ?? null),
} } }));

import { GET as readSettings } from '@/app/api/settings/route';
import { getSmtpConfig, hasSmtpAuthentication } from '@/lib/email';
import { readOidcConfig } from '@/lib/oidc-provider';
import { encryptSettingSecret } from '@/lib/settings-secret';
import { certificatesForDisplay, parseCertificates } from '@/lib/tls-material';

const originalEnv = { ...process.env };
let directory: string;
let certificate: string;
let privateKey: string;
let combined: string;

beforeAll(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'compdesk-combined-'));
    const file = (name: string) => path.join(directory, name);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=legacy', '-keyout', file('key'), '-out', file('crt')], { stdio: 'ignore' });
    const read = (name: string) => fs.readFileSync(file(name), 'utf8').replace(/\r\n/g, '\n').trim();
    certificate = read('crt');
    privateKey = read('key');
    combined = `${privateKey}\n${certificate}`;
});
beforeEach(() => {
    process.env = { ...originalEnv, COMPDESK_CONFIG_DIR: directory, APP_SETTINGS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64') };
    mockRows.length = 0;
});
afterAll(() => {
    process.env = originalEnv;
    fs.rmSync(directory, { recursive: true, force: true });
});

it('keeps SMTP and OpenID Connect working with a combined file saved by an earlier version', async () => {
    mockRows.push(
        { key: 'smtp_host', value: 'relay.example.com' }, { key: 'smtp_from', value: 'desk@example.com' },
        { key: 'smtp_ca_certificate', value: combined }, { key: 'smtp_client_certificate', value: combined }, { key: 'smtp_client_key', value: encryptSettingSecret(privateKey) },
    );
    const smtp = await getSmtpConfig({} as never);
    expect(smtp!.tls).toEqual({ ca: combined, cert: combined, key: privateKey });
    expect(hasSmtpAuthentication(smtp!)).toBe(true);

    const oidc = readOidcConfig({ OIDC_ISSUER: 'https://sso.example.com', OIDC_CLIENT_ID: 'desk', OIDC_CLIENT_AUTH_METHOD: 'private_key_jwt',
        OIDC_CLIENT_PRIVATE_KEY: privateKey, OIDC_CLIENT_CERTIFICATE: combined, OIDC_CA_CERTIFICATE: combined } as unknown as NodeJS.ProcessEnv);
    expect(oidc).toMatchObject({ authMethod: 'private_key_jwt' });
});

it('returns the certificates of every field to Settings without the private key', async () => {
    mockRows.push({ key: 'smtp_ca_certificate', value: combined }, { key: 'smtp_client_certificate', value: combined }, { key: 'smtp_client_key', value: encryptSettingSecret(privateKey) });
    // Single-line values are how the managed environment file stores them.
    const singleLine = combined.replace(/\n/g, '\\n');
    Object.assign(process.env, {
        AZURE_AD_CLIENT_CERTIFICATE: singleLine,
        OIDC_CLIENT_CERTIFICATE: combined, OIDC_CA_CERTIFICATE: singleLine, OIDC_NEXT_CLIENT_CERTIFICATE: combined, OIDC_NEXT_CA_CERTIFICATE: combined,
    });
    const response = await readSettings();
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain('PRIVATE KEY');
    // Nor any line of the key itself, whatever surrounds it.
    expect(privateKey.split('\n').slice(1, -1).filter((line) => body.includes(line))).toEqual([]);
    const settings = JSON.parse(body);
    for (const key of ['smtp_ca_certificate', 'smtp_client_certificate', 'azure_ad_client_certificate', 'oidc_client_certificate', 'oidc_ca_certificate', 'oidc_next_client_certificate', 'oidc_next_ca_certificate']) {
        expect([key, settings[key]]).toEqual([key, certificate]);
    }
    expect(settings.smtp_client_key_configured).toBe('true');
    expect(settings.smtp_client_certificate_summary).toContain('legacy');
});

it('shows only complete certificates', () => {
    expect(certificatesForDisplay(`${certificate}\nsubject=/CN=legacy\n${privateKey}\n${certificate}`)).toBe(`${certificate}\n${certificate}`);
    expect(certificatesForDisplay(privateKey)).toBe('');
    expect(certificatesForDisplay(undefined)).toBe('');
    // A truncated certificate must not stretch over the key up to the next one.
    const truncated = certificate.split('\n').slice(0, 4).join('\n');
    expect(certificatesForDisplay(`${truncated}\n${privateKey}\n${certificate}`)).toBe(certificate);
    expect(parseCertificates(certificatesForDisplay(combined))).toHaveLength(1);
});
