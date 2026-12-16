import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

const mockAuth = jest.fn();
const mockAudit = jest.fn();
const mockLogger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
const mockPrisma = {
    appSetting: { findMany: jest.fn(), upsert: jest.fn((args) => args), deleteMany: jest.fn((args) => args) },
    $transaction: jest.fn(),
};
const mockCustomFetch = Symbol('custom-fetch');
jest.mock('next-auth', () => ({ __esModule: true, default: jest.fn(), customFetch: mockCustomFetch }));
jest.mock('next-auth/providers/microsoft-entra-id', () => ({ __esModule: true, default: (options: object) => ({ id: 'microsoft-entra-id', options }) }));
jest.mock('@/lib/auth', () => ({ auth: mockAuth }));
jest.mock('@/lib/audit', () => ({ auditLog: mockAudit }));
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/logger', () => ({ __esModule: true, default: mockLogger }));
jest.mock('@/lib/database-rate-limit', () => ({ consumeDatabaseRateLimit: jest.fn().mockResolvedValue({ allowed: true }) }));

import { NextRequest } from 'next/server';
import { GET as readMail, PATCH as saveMail, POST as testMail } from '@/app/api/settings/mail/route';
import { createSmtpTransport } from '@/lib/email';
import { isEntraConfigUsable, readEntraConfig } from '@/lib/entra-config';
import { diagnoseEntraRuntime } from '@/lib/entra-diagnostic';
import { createEntraProvider, withCertificateAuthentication } from '@/lib/entra-provider';
import { graphMailConfig, resetGraphMailTokenCache, sendGraphMail } from '@/lib/graph-mail';
import { readManagedEnvironment, updateManagedEnvironment } from '@/lib/managed-env';
import { decryptSettingSecret, encryptSettingSecret } from '@/lib/settings-secret';
import { applyEntraSettings, normalizeEntraSetting, ssoSettingsSummary } from '@/lib/sso-settings';
import { createMicrosoftAssertion, loadMicrosoftCertificate, microsoftTokenEndpoint } from '../../scripts/microsoft-credential.mjs';

const TENANT = '11111111-1111-4111-8111-111111111111';
const CLIENT = '22222222-2222-4222-8222-222222222222';
const DAY = 24 * 60 * 60 * 1000;
const PRIVATE_BLOCK = /PRIVATE KEY-----/;

let directory: string;
let first: { certificate: string; privateKey: string };
let second: { certificate: string; privateKey: string };
let elliptic: { certificate: string; privateKey: string };
const originalEnv = { ...process.env };

// Node cannot issue certificates, so the suite uses the openssl binary of CI runners and Git for Windows.
function issue(name: string, algorithm: string[]) {
    const file = (extension: string) => path.join(directory, `${name}.${extension}`);
    execFileSync('openssl', ['req', '-x509', '-newkey', ...algorithm, '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=DNS:localhost', '-keyout', file('key'), '-out', file('crt')], { stdio: 'ignore' });
    const read = (extension: string) => fs.readFileSync(file(extension), 'utf8').replace(/\r\n/g, '\n');
    return { certificate: read('crt'), privateKey: read('key') };
}

beforeAll(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'compdesk-microsoft-'));
    first = issue('first', ['rsa:2048']);
    second = issue('second', ['rsa:2048']);
    elliptic = issue('elliptic', ['ec', '-pkeyopt', 'ec_paramgen_curve:P-256']);
});
afterAll(() => {
    process.env = originalEnv;
    fs.rmSync(directory, { recursive: true, force: true });
});
beforeEach(() => {
    jest.clearAllMocks();
    resetGraphMailTokenCache();
    process.env = { ...originalEnv, APP_SETTINGS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), COMPDESK_CONFIG_DIR: directory };
    fs.rmSync(path.join(directory, 'secrets'), { recursive: true, force: true });
    mockAuth.mockResolvedValue({ user: { id: 'super', role: 'SUPER_ADMIN' } });
    mockPrisma.appSetting.findMany.mockResolvedValue([]);
});

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
function verifyAssertion(assertion: string, certificate: string) {
    const [header, claims, signature] = assertion.split('.');
    const valid = crypto.verify('sha256', Buffer.from(`${header}.${claims}`), {
        key: new crypto.X509Certificate(certificate).publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    }, Buffer.from(signature, 'base64url'));
    return { header: decode(header), claims: decode(claims), valid };
}

describe('application certificates', () => {
    it('signs the assertion Microsoft documents', () => {
        const credential = loadMicrosoftCertificate(first);
        const tokenEndpoint = microsoftTokenEndpoint(TENANT);
        const now = Date.now();
        const { header, claims, valid } = verifyAssertion(createMicrosoftAssertion({ clientId: CLIENT, tokenEndpoint, credential }, now), first.certificate);
        expect(valid).toBe(true);
        expect(header).toEqual({ alg: 'PS256', typ: 'JWT', 'x5t#S256': crypto.createHash('sha256').update(new crypto.X509Certificate(first.certificate).raw).digest('base64url') });
        expect(claims).toMatchObject({ aud: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, iss: CLIENT, sub: CLIENT, nbf: Math.floor(now / 1000) });
        expect(claims.exp - claims.nbf).toBeLessThanOrEqual(600);
        const again = verifyAssertion(createMicrosoftAssertion({ clientId: CLIENT, tokenEndpoint, credential }), first.certificate);
        expect(again.claims.jti).not.toBe(claims.jti);
    });

    it('refuses pairs that cannot work, without repeating their content', () => {
        const cases: Array<[object, number | undefined, string]> = [
            [{ certificate: first.certificate, privateKey: second.privateKey }, undefined, 'does not match'],
            [{ certificate: first.certificate }, undefined, 'Provide both'],
            [{ certificate: 'nonsense', privateKey: first.privateKey }, undefined, 'not a valid PEM certificate'],
            [{ certificate: first.certificate, privateKey: 'nonsense' }, undefined, 'not a valid PEM private key'],
            [{ certificate: first.certificate, privateKey: '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----' }, undefined, 'passphrase'],
            [elliptic, undefined, 'RSA key'],
            // A combined file would store the key in the plain, visible certificate field.
            [{ certificate: `${first.certificate}\n${first.privateKey}`, privateKey: first.privateKey }, undefined, 'contains a private key'],
            [first, Date.now() + 3 * DAY, 'expired'],
            [first, Date.now() - 3 * DAY, 'not valid yet'],
        ];
        for (const [pair, now, message] of cases) {
            let failure: unknown;
            try { loadMicrosoftCertificate(pair, now); } catch (error) { failure = error; }
            expect((failure as Error).message).toContain(message);
            expect((failure as Error).message).not.toMatch(/BEGIN|AAAA/);
        }
    });

    it('accepts single-line values from an environment file', () => {
        const singleLine = { certificate: first.certificate.replace(/\n/g, '\\n'), privateKey: first.privateKey.replace(/\n/g, '\\n') };
        expect(loadMicrosoftCertificate(singleLine).thumbprint).toBe(loadMicrosoftCertificate(first).thumbprint);
    });
});

describe('first-run setup', () => {
    it('writes certificates in the form the running application reads', () => {
        const { encryptEnvelope } = jest.requireActual('../../scripts/setup-core.mjs');
        const { setupMailSettings } = jest.requireActual('../../scripts/setup-mail.mjs');
        const { normalizeSetupAuthentication, setupSsoEnvironment } = jest.requireActual('../../scripts/setup-sso.mjs');
        const encrypt = (value: string) => encryptEnvelope(value, process.env.APP_SETTINGS_ENCRYPTION_KEY);
        const thumbprint = loadMicrosoftCertificate(first).thumbprint;

        const graph = { tenantId: TENANT, clientId: CLIENT, sender: 'desk@example.com', authMethod: 'certificate', ...first };
        const settings = setupMailSettings({ mail: { provider: 'graph', graph } }, encrypt);
        expect(JSON.stringify(settings)).not.toMatch(PRIVATE_BLOCK);
        expect(graphMailConfig(settings).credential?.thumbprint).toBe(thumbprint);

        const authentication = normalizeSetupAuthentication({ mode: 'both', tenantId: TENANT, clientId: CLIENT, entraAuthMethod: 'certificate', entraCertificate: first.certificate, entraPrivateKey: first.privateKey });
        const environment = setupSsoEnvironment(authentication, encrypt);
        expect(JSON.stringify(environment)).not.toMatch(PRIVATE_BLOCK);
        expect(readEntraConfig({ ...process.env, ...environment })?.credential?.thumbprint).toBe(thumbprint);
    });
});

describe('Microsoft sign-in', () => {
    const base = { AZURE_AD_CLIENT_ID: CLIENT, AZURE_AD_TENANT_ID: TENANT };
    const certificateEnv = () => ({ ...base, AZURE_AD_CLIENT_AUTH_METHOD: 'certificate', AZURE_AD_CLIENT_CERTIFICATE: first.certificate, AZURE_AD_CLIENT_PRIVATE_KEY: first.privateKey }) as unknown as NodeJS.ProcessEnv;

    it('keeps client-secret installations unchanged', () => {
        const env = { ...base, AZURE_AD_CLIENT_SECRET: 'secret' } as unknown as NodeJS.ProcessEnv;
        const config = readEntraConfig(env)!;
        expect(config).toEqual({ clientId: CLIENT, tenantId: TENANT, clientSecret: 'secret' });
        const provider = createEntraProvider(config) as any;
        expect(provider.options).toMatchObject({ clientSecret: 'secret', issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`, allowDangerousEmailAccountLinking: false });
        expect(provider.options.client).toBeUndefined();
        expect(provider[mockCustomFetch]).toBeUndefined();
        // A certificate saved for later does not take over until it is selected.
        expect(readEntraConfig({ ...env, AZURE_AD_CLIENT_CERTIFICATE: first.certificate } as unknown as NodeJS.ProcessEnv)).toEqual(config);
    });

    it('reads an encrypted key, and file paths for container secrets', () => {
        const encrypted = { ...certificateEnv(), AZURE_AD_CLIENT_PRIVATE_KEY: encryptSettingSecret(first.privateKey), APP_SETTINGS_ENCRYPTION_KEY: process.env.APP_SETTINGS_ENCRYPTION_KEY } as NodeJS.ProcessEnv;
        expect(readEntraConfig(encrypted)?.credential?.thumbprint).toBe(loadMicrosoftCertificate(first).thumbprint);
        const files = { ...base, AZURE_AD_CLIENT_AUTH_METHOD: 'certificate', AZURE_AD_CLIENT_CERTIFICATE_FILE: path.join(directory, 'second.crt'), AZURE_AD_CLIENT_PRIVATE_KEY_FILE: path.join(directory, 'second.key') } as unknown as NodeJS.ProcessEnv;
        expect(readEntraConfig(files)?.credential?.thumbprint).toBe(loadMicrosoftCertificate(second).thumbprint);
    });

    it('stops counting as available once the certificate expires, so local sign-in stays open', () => {
        const env = certificateEnv();
        expect(isEntraConfigUsable(env)).toBe(true);
        const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * DAY);
        expect(isEntraConfigUsable(env)).toBe(false);
        clock.mockRestore();
        expect(isEntraConfigUsable({ ...base, AZURE_AD_CLIENT_AUTH_METHOD: 'certificate', AZURE_AD_CLIENT_SECRET: 'secret' } as unknown as NodeJS.ProcessEnv)).toBe(false);
    });

    it('adds the assertion only to Microsoft’s code exchange', async () => {
        const config = readEntraConfig(certificateEnv())!;
        const provider = createEntraProvider(config) as any;
        expect(provider.options.client).toEqual({ token_endpoint_auth_method: 'none' });
        expect(provider.options.clientSecret).toBeUndefined();
        expect(provider[mockCustomFetch]).toEqual(expect.any(Function));

        const next = jest.fn().mockResolvedValue(new Response('{}'));
        const send = withCertificateAuthentication(config, next);
        const exchange = (grant: string) => new URLSearchParams({ grant_type: grant, client_id: CLIENT, code: 'code' });
        await send(microsoftTokenEndpoint(TENANT), { method: 'POST', body: exchange('authorization_code') });
        const body: URLSearchParams = next.mock.calls[0][1].body;
        expect(body.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
        expect(verifyAssertion(body.get('client_assertion')!, first.certificate)).toMatchObject({ valid: true, claims: { aud: microsoftTokenEndpoint(TENANT) } });
        expect(body.has('client_secret')).toBe(false);

        await send('https://login.microsoftonline.com.evil.example/token', { method: 'POST', body: exchange('authorization_code') });
        await send(microsoftTokenEndpoint(TENANT), { method: 'POST', body: exchange('refresh_token') });
        await send(`https://login.microsoftonline.com/${TENANT}/v2.0/.well-known/openid-configuration`);
        for (const [, init] of next.mock.calls.slice(1)) expect(init?.body?.has('client_assertion') ?? false).toBe(false);
    });

    it('encrypts the key in the managed file and never returns it', async () => {
        await updateManagedEnvironment({ azure_ad_client_id: CLIENT, azure_ad_tenant_id: TENANT, azure_ad_client_secret: 'kept-secret' });
        const submitted = new Map([
            ['azure_ad_client_auth_method', normalizeEntraSetting('azure_ad_client_auth_method', 'certificate')],
            ['azure_ad_client_certificate', normalizeEntraSetting('azure_ad_client_certificate', first.certificate)],
            ['azure_ad_client_private_key', normalizeEntraSetting('azure_ad_client_private_key', first.privateKey)],
        ]);
        expect(await applyEntraSettings(submitted, {})).toBe(true);
        const file = fs.readFileSync(path.join(directory, 'secrets', 'runtime.env'), 'utf8');
        expect(file).not.toMatch(PRIVATE_BLOCK);
        expect(file).toContain('AZURE_AD_CLIENT_SECRET="kept-secret"');
        const saved = await readManagedEnvironment();
        expect(decryptSettingSecret(saved.azure_ad_client_private_key)).toBe(first.privateKey.trim());
        const summary = await ssoSettingsSummary({});
        expect(summary).toMatchObject({ azure_ad_client_auth_method: 'certificate', azure_ad_client_private_key: '', azure_ad_client_private_key_configured: 'true', azure_ad_restart_required: 'true' });
        expect(JSON.stringify(summary)).not.toMatch(PRIVATE_BLOCK);
        expect(JSON.stringify(summary)).not.toContain('enc:v1:');
    });

    it('keeps the working pair when a replacement is wrong, and can go back to the secret', async () => {
        await updateManagedEnvironment({ azure_ad_client_id: CLIENT, azure_ad_tenant_id: TENANT, azure_ad_client_secret: 'kept-secret' });
        await applyEntraSettings(new Map([['azure_ad_client_auth_method', 'certificate'], ['azure_ad_client_certificate', first.certificate], ['azure_ad_client_private_key', first.privateKey]]), {});
        const before = await readManagedEnvironment();
        await expect(applyEntraSettings(new Map([['azure_ad_client_certificate', second.certificate]]), {})).rejects.toThrow('does not match');
        await expect(applyEntraSettings(new Map([['azure_ad_client_certificate', null]]), {})).rejects.toThrow('Provide both');
        expect(await readManagedEnvironment()).toEqual(before);

        await applyEntraSettings(new Map([['azure_ad_client_certificate', second.certificate], ['azure_ad_client_private_key', second.privateKey]]), {});
        expect((await readManagedEnvironment()).azure_ad_client_certificate.trim()).toBe(second.certificate.trim());
        await applyEntraSettings(new Map([['azure_ad_client_auth_method', 'client_secret']]), {});
        expect(await readManagedEnvironment()).toMatchObject({ azure_ad_client_auth_method: 'client_secret', azure_ad_client_secret: 'kept-secret' });
    });

    it('reports whether Microsoft knows the certificate', async () => {
        const env = { ...certificateEnv(), AUTH_URL: 'https://support.example.com', AUTH_SECRET: 'auth-secret' } as NodeJS.ProcessEnv;
        const metadata = { issuer: 'https://a.example', authorization_endpoint: 'https://a.example', token_endpoint: 'https://a.example', jwks_uri: 'https://a.example' };
        const fetchImpl = jest.fn().mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(Response.json({ access_token: 'discarded-token' }));
        const accepted = await diagnoseEntraRuntime({ env, fetchImpl });
        expect(accepted).toMatchObject({ success: true, stage: 'success' });
        expect(JSON.stringify(accepted)).not.toContain('discarded-token');
        for (const [code, message] of [[700027, 'does not recognize this certificate'], [700016, 'no application with this client ID'], [90002, 'no tenant']] as const) {
            fetchImpl.mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(Response.json({ error: 'invalid_client', error_codes: [code], error_description: 'raw detail' }, { status: 401 }));
            const refused = await diagnoseEntraRuntime({ env, fetchImpl });
            expect(refused).toMatchObject({ success: false, stage: 'client_authentication' });
            expect(refused.message).toContain(message);
            expect(JSON.stringify(refused)).not.toContain('raw detail');
        }
        const broken = await diagnoseEntraRuntime({ env: { ...env, AZURE_AD_CLIENT_PRIVATE_KEY: second.privateKey }, fetchImpl: jest.fn() });
        expect(broken).toMatchObject({ success: false, stage: 'client_authentication', message: 'The application private key does not match the certificate.' });
    });
});

describe('Microsoft 365 mail', () => {
    const settings = () => ({
        mail_provider: 'graph', mail_graph_tenant_id: TENANT, mail_graph_client_id: CLIENT, mail_graph_sender: 'desk@example.test',
        mail_graph_auth_method: 'certificate', mail_graph_certificate: first.certificate, mail_graph_private_key: encryptSettingSecret(first.privateKey),
    });
    const store = (values: Record<string, string>) => mockPrisma.appSetting.findMany.mockResolvedValue(Object.entries(values).map(([key, value]) => ({ key, value })));
    const patch = (body: object) => saveMail(new NextRequest('http://localhost/api/settings/mail', { method: 'PATCH', body: JSON.stringify({ provider: 'graph', tenantId: TENANT, clientId: CLIENT, sender: 'desk@example.test', ...body }) }));
    const mail = { to: 'one@example.test', subject: 'Ticket', html: '<p>Hi</p>' };

    it('sends with a signed assertion instead of a secret', async () => {
        const fetchMock = jest.fn().mockResolvedValueOnce(Response.json({ access_token: 'token', expires_in: 3600 })).mockResolvedValue(new Response(null, { status: 202 }));
        global.fetch = fetchMock;
        await sendGraphMail(mail, graphMailConfig(settings()));
        const body: URLSearchParams = fetchMock.mock.calls[0][1].body;
        expect(body.has('client_secret')).toBe(false);
        expect(verifyAssertion(body.get('client_assertion')!, first.certificate)).toMatchObject({ valid: true, claims: { iss: CLIENT } });
        // A renewed certificate must not reuse a token obtained with the old one.
        fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'renewed', expires_in: 3600 }));
        await sendGraphMail(mail, graphMailConfig({ ...settings(), mail_graph_certificate: second.certificate, mail_graph_private_key: encryptSettingSecret(second.privateKey) }));
        expect(verifyAssertion(fetchMock.mock.calls[2][1].body.get('client_assertion'), second.certificate).valid).toBe(true);
    });

    it('explains refused credentials and missing mailbox access', async () => {
        const fetchMock = jest.fn();
        global.fetch = fetchMock;
        store(settings());
        const post = async () => (await (await testMail(new NextRequest('http://localhost/api/settings/mail', { method: 'POST', body: JSON.stringify({ recipient: 'one@example.test' }) }))).json()).error;
        fetchMock.mockResolvedValueOnce(Response.json({ error_codes: [700027], error_description: 'raw detail' }, { status: 401 }));
        expect(await post()).toContain('does not recognize this certificate');
        fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'token', expires_in: 3600 })).mockResolvedValueOnce(Response.json({ error: { code: 'ErrorAccessDenied' } }, { status: 403 }));
        expect(await post()).toContain('Application Mail.Send');
    });

    it('stores the key encrypted, reports only public details and logs nothing sensitive', async () => {
        expect((await patch({ authMethod: 'certificate', certificate: first.certificate, privateKey: first.privateKey })).status).toBe(200);
        const saved = Object.fromEntries(mockPrisma.appSetting.upsert.mock.calls.map(([args]) => [args.where.key, args.create.value]));
        expect(saved.mail_graph_private_key).toMatch(/^enc:v1:/);
        expect(decryptSettingSecret(saved.mail_graph_private_key)).toBe(first.privateKey.trim());
        store(settings());
        const read = await (await readMail()).json();
        expect(read).toMatchObject({ authMethod: 'certificate', privateKeyConfigured: true, certificate: { subject: 'CN=first', expired: false } });
        const visible = JSON.stringify([read, mockAudit.mock.calls, ...Object.values(mockLogger).map((log) => log.mock.calls)]);
        expect(visible).not.toMatch(PRIVATE_BLOCK);
        expect(visible).not.toContain('enc:v1:');
    });

    it('refuses a mismatched rotation and keeps blank fields as they were', async () => {
        store(settings());
        const refused = await patch({ authMethod: 'certificate', certificate: second.certificate, privateKey: '' });
        expect(refused.status).toBe(400);
        expect((await refused.json()).error).toContain('does not match');
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        expect((await patch({ authMethod: 'certificate', certificate: '', privateKey: '' })).status).toBe(200);
        expect(mockPrisma.appSetting.upsert.mock.calls.map(([args]) => args.where.key)).not.toContain('mail_graph_private_key');
    });

    it('will not save a key without its certificate', async () => {
        store({});
        const alone = await patch({ authMethod: 'certificate', privateKey: first.privateKey });
        expect(alone.status).toBe(400);
        expect((await alone.json()).error).toContain('together with its private key');
        store(settings());
        expect((await patch({ certificate: null, privateKey: second.privateKey })).status).toBe(400);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('will not remove the certificate while it is in use', async () => {
        store(settings());
        expect((await patch({ certificate: null })).status).toBe(400);
        store({ ...settings(), mail_graph_auth_method: 'client_secret', mail_graph_secret: encryptSettingSecret('secret') });
        expect((await patch({ certificate: null })).status).toBe(200);
        expect(mockPrisma.appSetting.deleteMany).toHaveBeenCalledWith({ where: { key: { in: ['mail_graph_certificate', 'mail_graph_private_key'] } } });
    });
});

describe('SMTP mutual TLS', () => {
    // A relay that speaks just enough SMTP over TLS and lets in only clients it knows.
    let relay: tls.Server;
    let port: number;
    beforeAll(async () => {
        relay = tls.createServer({ cert: first.certificate, key: first.privateKey, ca: second.certificate, requestCert: true, rejectUnauthorized: true }, (socket) => {
            socket.on('error', () => undefined);
            socket.write('220 relay.test ESMTP\r\n');
            socket.on('data', (data) => socket.write(/^QUIT/i.test(data.toString()) ? '221 Bye\r\n' : '250 relay.test\r\n'));
        });
        relay.on('tlsClientError', () => undefined);
        await new Promise<void>((resolve) => { relay.listen(0, '127.0.0.1', resolve); });
        port = (relay.address() as { port: number }).port;
    });
    afterAll(() => new Promise((resolve) => { relay.close(resolve); }));

    const connect = (material: { ca?: string; cert?: string; key?: string }) => {
        const transport = createSmtpTransport({ host: 'localhost', port, secure: true, requireTLS: false, from: 'desk@example.test', user: 'user', pass: undefined, tls: material });
        return transport.verify().finally(() => transport.close());
    };

    it('connects with the private CA and client certificate', async () => {
        await expect(connect({ ca: first.certificate, cert: second.certificate, key: second.privateKey })).resolves.toBe(true);
    });

    it('never trusts an unknown relay, and an unknown client is turned away', async () => {
        await expect(connect({ cert: second.certificate, key: second.privateKey })).rejects.toThrow(/self.signed|certificate/i);
        await expect(connect({ ca: first.certificate, cert: first.certificate, key: first.privateKey })).rejects.toThrow();
    });
});
