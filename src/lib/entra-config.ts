import { decryptSettingSecret } from '@/lib/settings-secret';
import { readPemSource } from '@/lib/tls-material';
import { loadMicrosoftCertificate, type MicrosoftCertificate } from '../../scripts/microsoft-credential.mjs';

/** How an Entra application proves its identity: the sign-in app and the Microsoft 365 mail app each choose one. */
export const MICROSOFT_AUTH_METHODS = ['client_secret', 'certificate'] as const;
export type MicrosoftAuthMethod = (typeof MICROSOFT_AUTH_METHODS)[number];

export interface EntraRuntimeConfig {
    tenantId: string;
    clientId: string;
    clientSecret?: string;
    credential?: MicrosoftCertificate;
}

export function entraAuthMethod(env: NodeJS.ProcessEnv = process.env): MicrosoftAuthMethod {
    return env.AZURE_AD_CLIENT_AUTH_METHOD?.trim() === 'certificate' ? 'certificate' : 'client_secret';
}

/** Returns null when Microsoft sign-in is not configured; throws when its certificate cannot be used. */
export function readEntraConfig(env: NodeJS.ProcessEnv = process.env): EntraRuntimeConfig | null {
    const clientId = env.AZURE_AD_CLIENT_ID;
    const tenantId = env.AZURE_AD_TENANT_ID;
    if (!clientId || !tenantId) return null;
    if (entraAuthMethod(env) === 'client_secret') return env.AZURE_AD_CLIENT_SECRET ? { clientId, tenantId, clientSecret: env.AZURE_AD_CLIENT_SECRET } : null;
    const certificate = readPemSource(env.AZURE_AD_CLIENT_CERTIFICATE, env.AZURE_AD_CLIENT_CERTIFICATE_FILE);
    const storedKey = env.AZURE_AD_CLIENT_PRIVATE_KEY;
    const privateKey = readPemSource(storedKey ? decryptSettingSecret(storedKey, env) : undefined, env.AZURE_AD_CLIENT_PRIVATE_KEY_FILE);
    if (!certificate && !privateKey) return null;
    return { clientId, tenantId, credential: loadMicrosoftCertificate({ certificate, privateKey }) };
}

/**
 * Whether Microsoft sign-in can work in this process. An expired or unreadable certificate counts as
 * not configured, so the login policy keeps local sign-in available instead of locking everyone out.
 */
export function isEntraConfigUsable(env: NodeJS.ProcessEnv = process.env): boolean {
    try { return readEntraConfig(env) !== null; } catch { return false; }
}
