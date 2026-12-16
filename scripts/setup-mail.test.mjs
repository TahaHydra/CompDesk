import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { saveNonSecretState } from './setup-core.mjs';
import { setupGraphCredentials, setupMailProvider, setupMailSettings, smtpTransportOptions, testSetupGraph } from './setup-mail.mjs';
import { normalizeSetupAuthentication, setupSsoEnvironment, testSetupSso, validateSetupSso } from './setup-sso.mjs';

const TENANT = '11111111-1111-4111-8111-111111111111', CLIENT = '22222222-2222-4222-8222-222222222222';
const GRAPH = { tenantId: TENANT, clientId: CLIENT, sender: 'desk@example.com' };
const SMTP = { enabled: true, host: 'relay.example.com', port: 587, username: 'desk', password: 'smtp-secret', from: 'desk@example.com', secure: false, requireTls: true };
const encrypt = (value) => `sealed(${value.length})`;
let directory, first, second;

// Node cannot issue certificates, so the suite uses the openssl binary of CI runners and Git for Windows.
function issue(name) {
    const file = (extension) => path.join(directory, `${name}.${extension}`);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-keyout', file('key'), '-out', file('crt')], { stdio: 'ignore' });
    const read = (extension) => fs.readFileSync(file(extension), 'utf8').replace(/\r\n/g, '\n');
    return { certificate: read('crt'), privateKey: read('key') };
}
before(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'compdesk-setup-mail-'));
    first = issue('first');
    second = issue('second');
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const refusal = (pattern) => (error) => error.statusCode === 400 && pattern.test(error.message) && !/BEGIN/.test(error.message.replace('"BEGIN CERTIFICATE"', ''));

test('email delivery stays optional and understands requests saved before Microsoft 365 was offered', () => {
    assert.equal(setupMailProvider({}), 'none');
    assert.equal(setupMailProvider({ smtp: { enabled: true } }), 'smtp');
    assert.equal(setupMailProvider({ mail: { provider: 'none' }, smtp: { enabled: true } }), 'none');
    assert.deepEqual(setupMailSettings({ mail: { provider: 'none' } }, encrypt), {});
    assert.deepEqual(setupMailSettings({ smtp: SMTP }, encrypt), {
        smtp_host: 'relay.example.com', smtp_port: '587', smtp_user: 'desk', smtp_password: 'sealed(11)', smtp_from: 'desk@example.com', smtp_secure: 'false', smtp_require_tls: 'true',
    });
});

test('SMTP accepts a private CA and a client certificate without relaxing verification', () => {
    const smtp = { ...SMTP, caCertificate: second.certificate, clientCertificate: first.certificate, clientKey: first.privateKey };
    const { tls } = smtpTransportOptions(smtp);
    assert.equal(tls.rejectUnauthorized, true);
    assert.equal(tls.ca, second.certificate.trim());
    assert.equal(tls.cert, first.certificate.trim());
    assert.equal(smtpTransportOptions(SMTP).tls.rejectUnauthorized, true);

    const settings = setupMailSettings({ mail: { provider: 'smtp' }, smtp }, encrypt);
    assert.equal(settings.smtp_ca_certificate, second.certificate.trim());
    assert.match(settings.smtp_client_key, /^sealed/);
    assert.doesNotMatch(JSON.stringify(settings), /PRIVATE KEY/);
});

test('SMTP certificate mistakes are explained before installation', () => {
    for (const [change, pattern] of [
        [{ caCertificate: 'nonsense' }, /CA certificate/],
        [{ clientCertificate: first.certificate }, /both/],
        [{ clientCertificate: first.certificate, clientKey: second.privateKey }, /does not match/],
        [{ clientCertificate: first.certificate, clientKey: 'nonsense' }, /valid PEM private key/],
        [{ clientCertificate: first.certificate, clientKey: '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA' }, /passphrase/],
        [{ port: 465 }, /implicit TLS/],
        [{ requireTls: false }, /STARTTLS/],
    ]) assert.throws(() => smtpTransportOptions({ ...SMTP, ...change }), refusal(pattern));
});

test('Microsoft 365 accepts a client secret or a certificate and seals both', () => {
    const secret = setupMailSettings({ mail: { provider: 'graph', graph: { ...GRAPH, secret: 'graph-secret' } } }, encrypt);
    assert.equal(secret.mail_graph_auth_method, 'client_secret');
    assert.equal(secret.mail_graph_secret, 'sealed(12)');
    const certificate = setupMailSettings({ mail: { provider: 'graph', graph: { ...GRAPH, authMethod: 'certificate', ...first, secret: 'left-over' } } }, encrypt);
    assert.equal(certificate.mail_graph_certificate, first.certificate.trim());
    assert.match(certificate.mail_graph_private_key, /^sealed/);
    assert.doesNotMatch(JSON.stringify(certificate), /PRIVATE KEY|left-over/);

    assert.throws(() => setupGraphCredentials({ ...GRAPH, tenantId: 'contoso' }), refusal(/GUID/));
    assert.throws(() => setupGraphCredentials({ ...GRAPH, sender: 'desk' }), refusal(/mailbox/));
    assert.throws(() => setupGraphCredentials(GRAPH), refusal(/client secret/));
    assert.throws(() => setupGraphCredentials({ ...GRAPH, authMethod: 'certificate', certificate: first.certificate, privateKey: second.privateKey }), refusal(/does not match/));
});

test('the Microsoft 365 check signs in with the certificate and never sends the private key', async () => {
    const requests = [];
    const accept = async (url, init) => { requests.push({ url: String(url), body: String(init.body) }); return Response.json({ access_token: 'token', expires_in: 3600 }); };
    const graph = { ...GRAPH, authMethod: 'certificate', ...first };
    const result = await testSetupGraph(graph, { fetchImpl: accept });
    assert.equal(result.success, true);
    assert.equal(requests[0].url, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
    assert.match(requests[0].body, /client_assertion=/);
    assert.doesNotMatch(requests[0].body, /PRIVATE|client_secret/);

    await assert.rejects(testSetupGraph(graph, { fetchImpl: async () => Response.json({ error: 'invalid_client', error_codes: [700027] }, { status: 401 }) }), refusal(/./));
    await assert.rejects(testSetupGraph(graph, { fetchImpl: async () => { throw new TypeError('fetch failed'); } }), refusal(/./));
});

test('Entra sign-in accepts a certificate, stores an encrypted key and drops an unused secret', async () => {
    const authentication = (extra) => normalizeSetupAuthentication({ mode: 'both', tenantId: TENANT, clientId: CLIENT, entraAuthMethod: 'certificate', ...extra });
    const valid = authentication({ entraCertificate: first.certificate, entraPrivateKey: first.privateKey, clientSecret: 'left-over' });
    assert.doesNotThrow(() => validateSetupSso(valid));
    const environment = setupSsoEnvironment(valid, encrypt);
    assert.equal(environment.AZURE_AD_CLIENT_AUTH_METHOD, 'certificate');
    assert.match(environment.AZURE_AD_CLIENT_PRIVATE_KEY, /^sealed/);
    assert.doesNotMatch(JSON.stringify(environment), /PRIVATE KEY-|left-over/);

    assert.throws(() => validateSetupSso(authentication({ entraCertificate: first.certificate, entraPrivateKey: second.privateKey })), refusal(/does not match/));
    assert.throws(() => validateSetupSso(authentication({})), refusal(/./));
    let diagnosed;
    const result = await testSetupSso(valid, { applicationUrl: 'https://desk.example.com', diagnoseEntra: async (auth) => { diagnosed = auth.entraAuthMethod; } });
    assert.equal(diagnosed, 'certificate');
    assert.match(result.message, /certificate/);
});

test('an interrupted setup resumes without any secret, certificate or key on disk', () => {
    const target = path.join(directory, 'state.json');
    saveNonSecretState(target, {
        identity: {}, database: { password: 'db-secret' },
        authentication: { adminPassword: 'admin-secret', mode: 'both', tenantId: TENANT, clientId: CLIENT, entraAuthMethod: 'certificate', entraCertificate: first.certificate, entraPrivateKey: first.privateKey },
        smtp: { ...SMTP, caCertificate: second.certificate, clientCertificate: first.certificate, clientKey: first.privateKey },
        mail: { provider: 'graph', graph: { ...GRAPH, authMethod: 'certificate', secret: 'graph-secret', ...first } },
    });
    const stored = fs.readFileSync(target, 'utf8');
    assert.doesNotMatch(stored, /-----BEGIN|smtp-secret|graph-secret|db-secret|admin-secret/);
    const state = JSON.parse(stored);
    assert.deepEqual(state.mail, { provider: 'graph', graph: { ...GRAPH, authMethod: 'certificate' } });
    assert.equal(state.authentication.entraAuthMethod, 'certificate');
    assert.equal(state.smtp.enabled, false);
});
