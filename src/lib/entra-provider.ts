import { customFetch } from 'next-auth';
import MicrosoftEntraID from 'next-auth/providers/microsoft-entra-id';
import { normalizeEmail } from '@/lib/email-identity';
import type { EntraRuntimeConfig } from '@/lib/entra-config';
import { microsoftClientAuthentication } from '../../scripts/microsoft-credential.mjs';

/**
 * Adds the signed assertion to the authorization-code exchange. It is attached only for Microsoft's
 * own token endpoint, so it can never be sent anywhere else.
 */
export function withCertificateAuthentication(config: EntraRuntimeConfig, next: typeof fetch): typeof fetch {
    const { credential, clientId } = config;
    return (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (credential && url.origin === 'https://login.microsoftonline.com' && init?.body instanceof URLSearchParams && init.body.get('grant_type') === 'authorization_code') {
            const parameters = microsoftClientAuthentication({ clientId, tokenEndpoint: `${url.origin}${url.pathname}`, credential });
            for (const [name, value] of Object.entries(parameters)) init.body.set(name, value);
        }
        return next(input, init);
    };
}

export function createEntraProvider(config: EntraRuntimeConfig) {
    const provider = MicrosoftEntraID({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        // With a certificate Auth.js sends no credentials; the assertion is added by customFetch below.
        ...(config.credential ? { client: { token_endpoint_auth_method: 'none' } } : {}),
        issuer: `https://login.microsoftonline.com/${config.tenantId}/v2.0`,
        authorization: {
            params: {
                scope: 'openid profile email User.Read',
            },
        },
        // Signed Microsoft email claims are mutable, not proof of local-account
        // ownership. Existing accounts link from an authenticated session, or by
        // their stored Entra object ID on a first sign-in (see entra-object-link.ts).
        allowDangerousEmailAccountLinking: false,
        profile(profile) {
            return {
                id: profile.sub,
                entraObjectId: profile.oid ?? profile.sub,
                name: profile.name ?? profile.preferred_username,
                email: normalizeEmail(profile.email ?? profile.preferred_username ?? ''),
                image: null,
            };
        },
    });
    if (!config.credential) return provider;
    // Auth.js resolves the tenant in Microsoft's discovery document through its own fetch; keep it.
    return { ...provider, [customFetch]: withCertificateAuthentication(config, provider[customFetch] ?? fetch) };
}
