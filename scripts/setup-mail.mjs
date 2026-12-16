// First-run setup: optional email delivery through SMTP or Microsoft 365, with the certificate
// options of each. Produces the same settings the application's own Settings pages save.
import crypto from 'node:crypto';
import { loadMicrosoftCertificate, MicrosoftCredentialError, verifyMicrosoftCredentials } from './microsoft-credential.mjs';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAILBOX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });
const text = (value) => String(value ?? '').trim();
const pem = (value) => String(value ?? '').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n').trim();

/** Older clients only send `smtp.enabled`. */
export function setupMailProvider(input) {
    if (['none', 'smtp', 'graph'].includes(input.mail?.provider)) return input.mail.provider;
    return input.smtp?.enabled ? 'smtp' : 'none';
}

function parseCertificate(value, label) {
    // Certificates are stored as entered; a key pasted here would bypass the key's encryption.
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pem(value))) throw badRequest(`${label} contains a private key. Paste only the certificate here and the key in its own field.`);
    const blocks = pem(value).match(CERTIFICATE_BLOCK) ?? [];
    if (!blocks.length) throw badRequest(`${label} must contain a PEM "BEGIN CERTIFICATE" block.`);
    try { return blocks.map((block) => new crypto.X509Certificate(block)); }
    catch { throw badRequest(`${label} contains an invalid PEM certificate.`); }
}

/** Private CA and client certificate for the relay. Verification of the relay itself is never turned off. */
function smtpTlsMaterial(smtp) {
    const ca = pem(smtp.caCertificate), cert = pem(smtp.clientCertificate), key = pem(smtp.clientKey);
    if (ca) parseCertificate(ca, 'The SMTP CA certificate');
    if (Boolean(cert) !== Boolean(key)) throw badRequest('Provide both the SMTP client certificate and its private key.');
    if (cert) {
        const [certificate] = parseCertificate(cert, 'The SMTP client certificate');
        if (/-----BEGIN ENCRYPTED|Proc-Type:\s*4,ENCRYPTED/.test(key)) throw badRequest('The SMTP client private key is passphrase-protected. Provide an unencrypted PEM key.');
        let privateKey;
        try { privateKey = crypto.createPrivateKey({ key, format: 'pem' }); }
        catch { throw badRequest('The SMTP client private key is not a valid PEM private key.'); }
        if (!certificate.checkPrivateKey(privateKey)) throw badRequest('The SMTP client private key does not match its certificate.');
        if (Date.parse(certificate.validTo) <= Date.now()) throw badRequest('The SMTP client certificate has expired.');
    }
    return { ...(ca ? { ca } : {}), ...(cert ? { cert, key } : {}) };
}

/** Nodemailer options for the test buttons and for the check made before installing. */
export function smtpTransportOptions(smtp) {
    if (!smtp.host || !Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535) throw badRequest('Enter a valid SMTP host and port.');
    if (smtp.port === 465 && !smtp.secure) throw badRequest('SMTP port 465 requires implicit TLS.');
    if (smtp.port === 587 && (smtp.secure || !smtp.requireTls)) throw badRequest('SMTP port 587 requires STARTTLS with Require TLS enabled.');
    return {
        host: smtp.host,
        port: smtp.port,
        secure: smtp.port === 465,
        requireTLS: smtp.port === 465 ? false : smtp.port === 587 ? true : Boolean(smtp.requireTls),
        auth: smtp.username ? { user: smtp.username, pass: smtp.password } : undefined,
        tls: { rejectUnauthorized: true, ...smtpTlsMaterial(smtp) },
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 12000,
    };
}

/** Validates the Microsoft 365 fields and returns what is needed to sign in as the mail application. */
export function setupGraphCredentials(graph = {}) {
    const tenant = text(graph.tenantId), clientId = text(graph.clientId);
    if (!GUID.test(tenant) || !GUID.test(clientId)) throw badRequest('Enter the Microsoft 365 tenant ID and application client ID; both must be GUIDs.');
    if (!MAILBOX.test(text(graph.sender))) throw badRequest('Enter the Microsoft 365 mailbox that CompDesk sends from.');
    if (graph.authMethod !== 'certificate') {
        if (!text(graph.secret)) throw badRequest('Enter the client secret of the Microsoft 365 mail application, or choose a certificate.');
        return { tenant, clientId, clientSecret: text(graph.secret) };
    }
    try { return { tenant, clientId, credential: loadMicrosoftCertificate({ certificate: graph.certificate, privateKey: graph.privateKey }) }; }
    catch (error) {
        if (error instanceof MicrosoftCredentialError) throw badRequest(error.message);
        throw error;
    }
}

/** Asks Microsoft for a token. Sending rights on the mailbox can only be proven by a real message, after installation. */
export async function testSetupGraph(graph, options) {
    const credentials = setupGraphCredentials(graph);
    try { await verifyMicrosoftCredentials(credentials, options); }
    catch (error) {
        throw badRequest(error instanceof MicrosoftCredentialError ? error.message : 'Microsoft could not be reached. Check outbound HTTPS access to login.microsoftonline.com.');
    }
    return { success: true, stage: 'authentication', message: 'Microsoft accepted the mail application. Send a test message from Settings → Email Delivery after installation to confirm its access to the mailbox.' };
}

/** Application settings for the chosen provider. `encrypt` protects every secret and private key. */
export function setupMailSettings(input, encrypt) {
    const provider = setupMailProvider(input);
    if (provider === 'smtp') {
        const { smtp } = input;
        const { ca, cert, key } = smtpTlsMaterial(smtp);
        return {
            smtp_host: smtp.host,
            smtp_port: String(smtp.port),
            smtp_user: smtp.username || '',
            smtp_password: encrypt(smtp.password || ''),
            smtp_from: smtp.from || '',
            smtp_secure: String(smtp.port === 465),
            smtp_require_tls: String(smtp.port === 465 ? false : smtp.port === 587 ? true : Boolean(smtp.requireTls)),
            ...(ca ? { smtp_ca_certificate: ca } : {}),
            ...(cert ? { smtp_client_certificate: cert, smtp_client_key: encrypt(key) } : {}),
        };
    }
    if (provider === 'graph') {
        const { graph } = input.mail;
        const certificate = graph.authMethod === 'certificate';
        return {
            mail_provider: 'graph',
            mail_graph_tenant_id: text(graph.tenantId),
            mail_graph_client_id: text(graph.clientId),
            mail_graph_sender: text(graph.sender),
            mail_graph_auth_method: certificate ? 'certificate' : 'client_secret',
            ...(certificate
                ? { mail_graph_certificate: pem(graph.certificate), mail_graph_private_key: encrypt(pem(graph.privateKey)) }
                : { mail_graph_secret: encrypt(text(graph.secret)) }),
        };
    }
    return {};
}

/** Fields that may be kept in the resumable setup state: never a secret, certificate or key. */
export function nonSecretSetupMail(input) {
    const graph = input.mail?.graph ?? {};
    return {
        provider: setupMailProvider(input),
        graph: { tenantId: text(graph.tenantId), clientId: text(graph.clientId), sender: text(graph.sender), authMethod: graph.authMethod === 'certificate' ? 'certificate' : 'client_secret' },
    };
}
