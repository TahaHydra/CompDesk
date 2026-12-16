import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import type { MicrosoftAuthMethod } from '@/lib/entra-config';
import { decryptSettingSecret } from '@/lib/settings-secret';
import { readPemSource } from '@/lib/tls-material';
import { describeMicrosoftError, loadMicrosoftCertificate, microsoftClientAuthentication, microsoftTokenEndpoint, type MicrosoftCertificate } from '../../scripts/microsoft-credential.mjs';

const graphAddressSchema = z.object({ tenantId: z.guid(), clientId: z.guid(), sender: z.string().email().max(320) });
const graphSecretSchema = graphAddressSchema.extend({ secret: z.string().min(1).max(4096) });
/** The mail application authenticates with its client secret or with a certificate, never both. */
export type GraphMailConfig = z.infer<typeof graphAddressSchema> & { secret?: string; credential?: MicrosoftCertificate };
type Mail = { to: string; subject: string; html: string; text?: string };
export class GraphMailError extends Error {
    readonly httpStatus?: number;
    readonly retryAfterMs?: number;

    constructor(message: string, readonly graphPhase: 'token' | 'submit', response?: Response, cause?: unknown) {
        super(message, { cause });
        this.httpStatus = response?.status;
        const header = response?.status === 429 ? response.headers.get('Retry-After')?.trim() : undefined;
        if (header && /^\d+$/.test(header)) {
            const delay = Number(header) * 1000;
            if (Number.isSafeInteger(delay) && Number.isFinite(new Date(Date.now() + delay).getTime())) this.retryAfterMs = delay;
        }
    }
}
let cached: { key: string; expiresAt: number; token: string } | undefined;
let pending: { key: string; promise: Promise<string> } | undefined;
export function resetGraphMailTokenCache() { cached = pending = undefined; }

export async function getMailSettings(): Promise<Record<string, string>> {
    const values = await prisma.appSetting.findMany({ where: { key: { startsWith: 'mail_' } } });
    return Object.fromEntries(values.map(({ key, value }) => [key, value]));
}
export function mailProvider(settings: Record<string, string>): 'smtp' | 'graph' {
    return (process.env.COMPDESK_MAIL_PROVIDER || settings.mail_provider) === 'graph' ? 'graph' : 'smtp';
}
export function graphAuthMethod(settings: Record<string, string>): MicrosoftAuthMethod {
    return (process.env.COMPDESK_GRAPH_AUTH_METHOD || settings.mail_graph_auth_method) === 'certificate' ? 'certificate' : 'client_secret';
}
/** Certificate and private key always come from the same place, so a pair is never mixed. */
export function graphCertificatePair(settings: Record<string, string>): { certificate?: string; privateKey?: string } {
    if (settings.mail_graph_certificate) {
        return { certificate: settings.mail_graph_certificate, privateKey: settings.mail_graph_private_key ? decryptSettingSecret(settings.mail_graph_private_key) : undefined };
    }
    return {
        certificate: readPemSource(process.env.COMPDESK_GRAPH_CLIENT_CERTIFICATE, process.env.COMPDESK_GRAPH_CLIENT_CERTIFICATE_FILE),
        privateKey: readPemSource(process.env.COMPDESK_GRAPH_CLIENT_PRIVATE_KEY, process.env.COMPDESK_GRAPH_CLIENT_PRIVATE_KEY_FILE),
    };
}
export function graphMailConfig(settings: Record<string, string>): GraphMailConfig {
    const address = { tenantId: process.env.COMPDESK_GRAPH_TENANT_ID || settings.mail_graph_tenant_id, clientId: process.env.COMPDESK_GRAPH_CLIENT_ID || settings.mail_graph_client_id, sender: process.env.COMPDESK_GRAPH_SENDER || settings.mail_graph_sender };
    if (graphAuthMethod(settings) === 'certificate') return { ...graphAddressSchema.parse(address), credential: loadMicrosoftCertificate(graphCertificatePair(settings)) };
    return graphSecretSchema.parse({ ...address, secret: process.env.COMPDESK_GRAPH_CLIENT_SECRET || (settings.mail_graph_secret ? decryptSettingSecret(settings.mail_graph_secret) : '') });
}
async function token(config: GraphMailConfig): Promise<string> {
    const key = createHash('sha256').update(JSON.stringify([config.tenantId, config.clientId, config.credential?.thumbprint ?? config.secret])).digest('hex');
    if (cached?.key === key && cached.expiresAt > Date.now()) return cached.token;
    if (pending?.key === key) return pending.promise;
    const promise = (async () => {
        const tokenEndpoint = microsoftTokenEndpoint(config.tenantId);
        const body = new URLSearchParams({
            grant_type: 'client_credentials', client_id: config.clientId, scope: 'https://graph.microsoft.com/.default',
            ...microsoftClientAuthentication({ clientId: config.clientId, tokenEndpoint, credential: config.credential, clientSecret: config.secret }),
        });
        const response = await fetch(tokenEndpoint, { method: 'POST', body, signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store' });
        if (!response.ok) {
            const hint = describeMicrosoftError(await response.json().catch(() => null));
            throw new GraphMailError(hint ?? `Microsoft 365 authentication failed (HTTP ${response.status}).`, 'token', response);
        }
        const data = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() }).parse(await response.json());
        cached = { key, token: data.access_token, expiresAt: Date.now() + Math.max(0, Math.min(data.expires_in, 86400) - 60) * 1000 };
        return data.access_token;
    })();
    pending = { key, promise };
    try { return await promise; } finally { if (pending?.promise === promise) pending = undefined; }
}
/** 202 is provider acceptance, not proof of delivery. One recipient per message. */
export async function sendGraphMail(mail: Mail, input: GraphMailConfig): Promise<void> {
    const config: GraphMailConfig = input.credential ? { ...graphAddressSchema.parse(input), credential: input.credential } : graphSecretSchema.parse(input);
    const accessToken = await token(config).catch((error: unknown) => {
        if (error instanceof GraphMailError) throw error;
        throw new GraphMailError('Microsoft 365 authentication could not be completed.', 'token', undefined, error);
    });
    const response = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(config.sender)}/sendMail`, {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { subject: mail.subject, body: { contentType: 'HTML', content: mail.html }, toRecipients: [{ emailAddress: { address: mail.to } }] }, saveToSentItems: true }),
    });
    if (response.status !== 202) {
        if (response.status === 401) resetGraphMailTokenCache();
        const message = response.status === 403 ? 'Microsoft 365 refused to send from this mailbox (HTTP 403). Give the application the Exchange “Application Mail.Send” role for it.'
            : response.status === 404 ? 'Microsoft 365 has no mailbox with this sender address (HTTP 404).'
                : `Microsoft 365 mail was not accepted (HTTP ${response.status}).`;
        throw new GraphMailError(message, 'submit', response);
    }
}
