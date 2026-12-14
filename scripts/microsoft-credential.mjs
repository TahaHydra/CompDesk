// Certificate credentials for Microsoft Entra applications, shared by the application (sign-in and
// Microsoft 365 mail) and the first-run setup. The private key signs a short-lived assertion that
// replaces the client secret; the key itself never leaves this server.
// https://learn.microsoft.com/entra/identity-platform/certificate-credentials
import crypto from 'node:crypto';

const MAX_PEM_BYTES = 64 * 1024;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const ASSERTION_SECONDS = 300;

/** Messages are safe to show: they never contain key or certificate content. */
export class MicrosoftCredentialError extends Error {}

const normalizePem = (value) => String(value ?? '').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n').trim();

/**
 * Checks that a PEM certificate and private key can authenticate an Entra application: readable,
 * matching, RSA of at least 2048 bits (Microsoft verifies PS256 signatures) and currently valid.
 * When the PEM holds a chain, the first certificate is the application's own.
 */
export function loadMicrosoftCertificate({ certificate, privateKey }, now = Date.now()) {
    const certificatePem = normalizePem(certificate);
    const keyPem = normalizePem(privateKey);
    if (!certificatePem || !keyPem) throw new MicrosoftCredentialError('Provide both the application certificate and its private key.');
    if (Buffer.byteLength(certificatePem) > MAX_PEM_BYTES || Buffer.byteLength(keyPem) > MAX_PEM_BYTES) {
        throw new MicrosoftCredentialError('The application certificate and its private key must each be 64 KB or smaller.');
    }
    // The certificate is stored as entered and shown again, unlike the key, which is encrypted.
    if (PRIVATE_KEY_BLOCK.test(certificatePem)) {
        throw new MicrosoftCredentialError('The application certificate contains a private key. Paste only the certificate here and the key in its own field.');
    }
    let x509;
    try { x509 = new crypto.X509Certificate(certificatePem.match(CERTIFICATE_BLOCK)?.[0] ?? ''); }
    catch { throw new MicrosoftCredentialError('The application certificate is not a valid PEM certificate.'); }
    if (/-----BEGIN ENCRYPTED|Proc-Type:\s*4,ENCRYPTED/.test(keyPem)) {
        throw new MicrosoftCredentialError('The application private key is passphrase-protected. Provide an unencrypted PEM key.');
    }
    let key;
    try { key = crypto.createPrivateKey({ key: keyPem, format: 'pem' }); }
    catch { throw new MicrosoftCredentialError('The application private key is not a valid PEM private key.'); }
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
        throw new MicrosoftCredentialError('Microsoft application certificates must use an RSA key of 2048 bits or more.');
    }
    if (!x509.checkPrivateKey(key)) throw new MicrosoftCredentialError('The application private key does not match the certificate.');
    const expiresAt = Date.parse(x509.validTo);
    if (expiresAt <= now) throw new MicrosoftCredentialError('The application certificate has expired.');
    if (Date.parse(x509.validFrom) > now) throw new MicrosoftCredentialError('The application certificate is not valid yet.');
    return { key, thumbprint: crypto.createHash('sha256').update(x509.raw).digest('base64url'), expiresAt };
}

/** `tenant` is a tenant ID or verified domain; the origin is always Microsoft's. */
export function microsoftTokenEndpoint(tenant) {
    return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
}

export function createMicrosoftAssertion({ clientId, tokenEndpoint, credential }, now = Date.now()) {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const issuedAt = Math.floor(now / 1000);
    const input = `${encode({ alg: 'PS256', typ: 'JWT', 'x5t#S256': credential.thumbprint })}.${encode({
        aud: tokenEndpoint, iss: clientId, sub: clientId, jti: crypto.randomUUID(), nbf: issuedAt, iat: issuedAt, exp: issuedAt + ASSERTION_SECONDS,
    })}`;
    const signature = crypto.sign('sha256', Buffer.from(input), {
        key: credential.key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    });
    return `${input}.${signature.toString('base64url')}`;
}

/** Token request parameters that authenticate the application: a signed assertion, or its client secret. */
export function microsoftClientAuthentication({ clientId, tokenEndpoint, credential, clientSecret }) {
    return credential
        ? { client_assertion_type: ASSERTION_TYPE, client_assertion: createMicrosoftAssertion({ clientId, tokenEndpoint, credential }) }
        : { client_secret: clientSecret };
}

const TOKEN_ERRORS = {
    7000215: 'Microsoft rejected the client secret. Copy the secret value, not its ID, into CompDesk.',
    7000222: 'The client secret has expired. Create a new one in the app registration.',
    700016: 'Microsoft found no application with this client ID in the tenant. Check both IDs.',
    700024: 'Microsoft rejected the signed request because of its time. Check this server’s clock.',
    700027: 'Microsoft does not recognize this certificate. Upload its public part to the app registration, then retry.',
    7000229: 'The application has no enterprise application in this tenant. Grant admin consent first.',
    90002: 'Microsoft found no tenant with this ID.',
    900023: 'Microsoft found no tenant with this ID.',
};

/** Turns Microsoft's numeric error codes into a next step. Returns null when the code is not one administrators can act on. */
export function describeMicrosoftError(payload) {
    const codes = Array.isArray(payload?.error_codes) ? payload.error_codes : [];
    for (const code of codes) if (TOKEN_ERRORS[code]) return TOKEN_ERRORS[code];
    return null;
}

/** Asks Microsoft for an application token to prove that the saved credentials work. The token is discarded. */
export async function verifyMicrosoftCredentials({ tenant, clientId, credential, clientSecret }, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
    const tokenEndpoint = microsoftTokenEndpoint(tenant);
    const response = await fetchImpl(tokenEndpoint, {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
        body: new URLSearchParams({
            grant_type: 'client_credentials', client_id: clientId, scope: 'https://graph.microsoft.com/.default',
            ...microsoftClientAuthentication({ clientId, tokenEndpoint, credential, clientSecret }),
        }),
    });
    if (response.ok) return;
    const payload = await response.json().catch(() => null);
    throw new MicrosoftCredentialError(describeMicrosoftError(payload) ?? `Microsoft refused the application credentials (HTTP ${response.status}).`);
}
