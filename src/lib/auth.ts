import NextAuth, { customFetch } from 'next-auth';
import type { NextAuthConfig } from 'next-auth';
import { decode as decodeSessionJwt } from 'next-auth/jwt';
import { PrismaAdapter } from '@auth/prisma-adapter';
import Credentials from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { auditLog } from '@/lib/audit';
import type { Role } from '@prisma/client';
import { getEffectiveLoginPolicy, isLoginMethodEnabled, resolveSsoSignInRole, storedAccountProvider } from '@/lib/login-policy';
import { createOidcProvider, createProviderFetch, getRuntimeOidcConfig, type OidcSlot } from '@/lib/oidc-provider';
import { readEntraConfig } from '@/lib/entra-config';
import { createEntraProvider } from '@/lib/entra-provider';
import { decideEntraObjectIdLink, entraObjectIdForms, parseEntraGuid } from '@/lib/entra-object-link';
import logger from '@/lib/logger';
import { scheduleEntraStartupDiagnostic } from '@/lib/entra-diagnostic';
import { normalizeEmail } from '@/lib/email-identity';
import { applyLoginFailureDelay, checkLoginThrottle, clearLoginFailures, recordLoginFailure } from '@/lib/login-throttle';
import { isSessionTokenCurrent } from '@/lib/session-security';
import { requestSourceIp } from '@/lib/request-ip';
scheduleEntraStartupDiagnostic();

const SSO_PROVIDER_IDS = new Set(['microsoft-entra-id', 'oidc', 'oidc-next']);

function entraProviders() {
    try {
        const config = readEntraConfig();
        return config ? [createEntraProvider(config)] : [];
    } catch (error) {
        logger.error('Microsoft sign-in is disabled because its certificate cannot be used', { error: error instanceof Error ? error.message : 'unknown' });
        return [];
    }
}

// The active OpenID Connect slot, plus the staged slot used by SSO migration mode.
function oidcProviders(slot: OidcSlot) {
    const config = getRuntimeOidcConfig(slot);
    return config ? [{ ...createOidcProvider(config, slot), [customFetch]: createProviderFetch(config) }] : [];
}

// Both OpenID Connect slots share the issuer-scoped `oidc` account namespace, so a staged provider
// becomes active at cut-over without rewriting any account binding.
const prismaAdapter = PrismaAdapter(prisma);
const adapter: NonNullable<NextAuthConfig['adapter']> = {
    ...prismaAdapter,
    getUserByAccount: (account) => prismaAdapter.getUserByAccount!({ ...account, provider: storedAccountProvider(account.provider) }),
    linkAccount: (account) => prismaAdapter.linkAccount!({ ...account, provider: storedAccountProvider(account.provider) }),
    unlinkAccount: (account) => prismaAdapter.unlinkAccount!({ ...account, provider: storedAccountProvider(account.provider) }),
};

const DUMMY_PASSWORD_HASH = '$2b$12$VjAsOWYkTDNoqAiLrdLiKe7cDytL3er7DkCV.wXN5TQAXsF3csbLC';


declare module 'next-auth' {
    interface Session {
        user: {
            id: string;
            entraObjectId?: string | null;
            email: string;
            name: string;
            image?: string | null;
            role: Role;
            groupIds: string[];
            sessionVersion: number;
        };
    }
    interface User {
        role?: Role;
        entraObjectId?: string | null;
        sessionVersion?: number;
    }
}

declare module 'next-auth' {
    interface JWT {
        id: string;
        role: Role;
        entraObjectId?: string | null;
        groupIds: string[];
        sessionVersion: number;
    }
}

export const authConfig: NextAuthConfig = {
    adapter,
    // AUTH_SECRET is the Auth.js v5 name. NEXTAUTH_SECRET remains a
    // compatibility fallback, but both must resolve to one stable key.
    secret: process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET,
    session: { strategy: 'jwt' },
    jwt: {
        async decode(params) {
            const token = await decodeSessionJwt(params);
            if (!token) return null;
            // Auth.js also decodes cookies directly when linking OAuth accounts,
            // before the normal jwt callback checks revocation.
            const userId = typeof token.sub === 'string' ? token.sub : typeof token.id === 'string' ? token.id : null;
            if (!userId) return null;
            const user = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, sessionVersion: true, credentialsChangedAt: true } });
            return user?.isActive && isSessionTokenCurrent({
                isInitialSignIn: false,
                tokenSessionVersion: token.sessionVersion,
                tokenIssuedAtSeconds: token.iat,
                databaseSessionVersion: user.sessionVersion,
                credentialsChangedAt: user.credentialsChangedAt,
            }) ? token : null;
        },
    },
    trustHost: true,
    providers: [
        // ── Microsoft Entra ID SSO (only if configured) ─────────
        ...entraProviders(),

        // ── Generic OpenID Connect SSO (only if configured) ──────
        ...oidcProviders('OIDC'),
        ...oidcProviders('OIDC_NEXT'),

        // ── Local Credentials (email + password) ────────────────
        Credentials({
            name: 'Email & Password',
            credentials: {
                email: { label: 'Email', type: 'email', placeholder: 'you@example.com' },
                password: { label: 'Password', type: 'password' },
            },
            async authorize(credentials, request) {
                if (!credentials?.email || !credentials?.password) return null;

                const email = normalizeEmail(String(credentials.email));
                const password = String(credentials.password);
                const sourceIp = requestSourceIp(request);
                // The effective policy keeps local login available when SSO could not be used.
                if (!(await getEffectiveLoginPolicy()).localEnabled) return null;

                const throttle = await checkLoginThrottle(email, sourceIp);
                if (throttle.blocked) {
                    void auditLog({
                        action: 'auth.login_failed',
                        entity: 'auth',
                        metadata: { email, reason: 'rate_limited', method: 'credentials', retryAfterSeconds: throttle.retryAfterSeconds },
                        ipAddress: sourceIp,
                    });
                    await applyLoginFailureDelay(throttle.delayMs);
                    return null;
                }

                const user = await prisma.user.findUnique({ where: { normalizedEmail: email } });
                const isValid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
                if (!user || !user.passwordHash || !user.isActive || !isValid) {
                    const failure = await recordLoginFailure(email, sourceIp);
                    void auditLog({
                        userId: user?.id,
                        action: 'auth.login_failed',
                        entity: 'auth',
                        metadata: {
                            email,
                            reason: !user ? 'user_not_found' : !user.passwordHash ? 'no_password_set' : !user.isActive ? 'account_deactivated' : 'invalid_password',
                            method: 'credentials',
                            rateLimited: failure.blocked,
                        },
                        ipAddress: sourceIp,
                    });
                    await applyLoginFailureDelay(failure.delayMs);
                    return null;
                }

                await clearLoginFailures(email, sourceIp);
                void auditLog({
                    userId: user.id,
                    action: 'auth.login',
                    entity: 'auth',
                    metadata: { method: 'credentials', email },
                    ipAddress: sourceIp,
                });
                return {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    image: user.image,
                    role: user.role,
                    entraObjectId: user.entraObjectId,
                    sessionVersion: user.sessionVersion,
                };
            },
        }),
    ],
    callbacks: {
        async signIn({ user, account, profile }) {
            const normalizedEmail = user.email ? normalizeEmail(user.email) : null;
            if (normalizedEmail) user.email = normalizedEmail;
            const provider = account?.provider;
            if (account && provider && SSO_PROVIDER_IDS.has(provider)) {
                if (!normalizedEmail) {
                    void auditLog({ action: 'auth.login_failed', entity: 'auth', metadata: { reason: 'missing_email_claim', method: 'sso', provider } });
                    return false;
                }
                // Entra omits email_verified; generic providers that state it as false are refused
                // (some userinfo endpoints send it as the string "false").
                if (provider !== 'microsoft-entra-id' && String(profile?.email_verified) === 'false') {
                    void auditLog({ action: 'auth.login_failed', entity: 'auth', metadata: { email: normalizedEmail, reason: 'email_not_verified', method: 'sso', provider } });
                    return false;
                }
                const role = await resolveSsoSignInRole(provider);
                if (!role) {
                    void auditLog({ action: 'auth.login_failed', entity: 'auth', metadata: { email: normalizedEmail, reason: provider === 'microsoft-entra-id' ? 'microsoft_login_disabled' : 'sso_login_disabled', method: 'sso', provider } });
                    return false;
                }
                const accountKey = { provider_providerAccountId: { provider: storedAccountProvider(account.provider), providerAccountId: account.providerAccountId } };
                const linked = await prisma.account.findUnique({
                    where: accountKey,
                    select: { user: { select: { id: true, isActive: true } } },
                });
                // A migration target never creates accounts: it verifies an existing link, or links
                // the new identity to the user who is already signed in.
                if (role === 'migration' && !(await auth())?.user) {
                    if (!linked) {
                        void auditLog({ action: 'auth.login_failed', entity: 'auth', metadata: { email: normalizedEmail, reason: 'migration_link_requires_session', method: 'sso', provider } });
                        return false;
                    }
                    // Signing in (not linking) honours the SSO switch like the active provider does.
                    if (!(await isLoginMethodEnabled('login_sso_enabled'))) {
                        void auditLog({ action: 'auth.login_failed', entity: 'auth', metadata: { email: normalizedEmail, reason: 'sso_login_disabled', method: 'sso', provider } });
                        return false;
                    }
                }
                // A Microsoft identity without a stored binding may belong to a user known by Entra
                // object ID (for example imported from GLPI). E-mail is never consulted for this.
                const objectId = linked || provider !== 'microsoft-entra-id' ? null : parseEntraGuid(profile?.oid);
                const candidates = objectId ? await prisma.user.findMany({
                    // Exact matches, so the unique index is used: lowercase (Entra and the importer), uppercase,
                    // and the claim exactly as sent.
                    where: { entraObjectId: { in: entraObjectIdForms(objectId, profile?.oid) } },
                    select: { id: true, isActive: true, entraObjectId: true, accounts: { where: { provider }, select: { providerAccountId: true } } },
                    take: 2,
                }) : [];
                const decision = decideEntraObjectIdLink({
                    provider, role, claims: profile, tenantId: process.env.AZURE_AD_TENANT_ID, providerAccountId: account.providerAccountId,
                    candidates, sessionUserId: candidates.length ? (await auth())?.user?.id : undefined,
                });
                if (decision.action === 'refuse') {
                    void auditLog({ userId: decision.userId, action: 'auth.login_failed', entity: 'auth', metadata: { email: normalizedEmail, reason: decision.reason, method: 'sso', provider } });
                    // Where linking from an authenticated session is the remedy, land where Auth.js
                    // sends its own OAuthAccountNotLinked refusal.
                    return decision.reason === 'entra_identity_already_linked' || decision.reason === 'entra_object_id_owned_by_another_user' ? '/auth/signin?error=OAuthAccountNotLinked' : false;
                }
                if (decision.action === 'link') {
                    // Auth.js looks the account up again after this callback, so the sign-in completes
                    // as this user. The tokens are stored as when Auth.js links: the login policy
                    // reads the id_token to recognise a binding of the running tenant and application.
                    const { access_token, id_token, refresh_token, expires_at, scope, token_type } = account;
                    try {
                        await prisma.account.create({ data: { userId: decision.userId, type: account.type, provider, providerAccountId: account.providerAccountId, access_token, id_token, refresh_token, expires_at, scope, token_type } });
                        void auditLog({ userId: decision.userId, action: 'auth.account_linked', entity: 'auth', metadata: { provider, method: 'entra_object_id' } });
                    } catch (error) {
                        // Two first sign-ins can race: the unique (provider, providerAccountId) index lets one win.
                        const winner = await prisma.account.findUnique({ where: accountKey, select: { userId: true } });
                        if (winner?.userId !== decision.userId) throw error;
                    }
                    return true;
                }
                const existingUser = linked?.user ?? await prisma.user.findUnique({ where: { normalizedEmail }, select: { id: true, isActive: true } });
                if (existingUser) {
                    if (!existingUser.isActive) {
                        void auditLog({
                            userId: existingUser.id,
                            action: 'auth.login_failed',
                            entity: 'auth',
                            metadata: { email: normalizedEmail, reason: 'account_deactivated', method: 'sso' },
                        });
                        return false;
                    }
                }
            }
            return true;
        },
        async jwt({ token, user }) {
            const isInitialSignIn = Boolean(user);
            const userId = typeof user?.id === 'string'
                ? user.id
                : typeof token.id === 'string' ? token.id : null;
            const email = typeof user?.email === 'string'
                ? normalizeEmail(user.email)
                : typeof token.email === 'string' ? normalizeEmail(token.email) : null;
            if (!userId && !email) return null;

            const dbUser = await prisma.user.findUnique({
                where: userId ? { id: userId } : { normalizedEmail: email! },
                include: { groupMemberships: true },
            });
            if (!dbUser?.isActive) return null;
            if (!isSessionTokenCurrent({
                isInitialSignIn,
                tokenSessionVersion: token.sessionVersion,
                tokenIssuedAtSeconds: token.iat,
                databaseSessionVersion: dbUser.sessionVersion,
                credentialsChangedAt: dbUser.credentialsChangedAt,
            })) return null;

            token.id = dbUser.id;
            token.email = dbUser.email;
            token.name = dbUser.name;
            token.picture = dbUser.image;
            token.role = dbUser.role;
            token.entraObjectId = dbUser.entraObjectId;
            token.groupIds = dbUser.groupMemberships.map((membership) => membership.groupId);
            token.sessionVersion = dbUser.sessionVersion;
            return token;
        },
        async session({ session, token }) {
            if (token) {
                session.user.id = token.id as string;
                session.user.role = token.role as Role;
                session.user.entraObjectId = token.entraObjectId as string | null;
                session.user.groupIds = (token.groupIds as string[]) ?? [];
                session.user.sessionVersion = token.sessionVersion as number;
            }
            return session;
        },
    },
    events: {
        async signIn({ user, account, profile }) {
            if (!account?.provider || !SSO_PROVIDER_IDS.has(account.provider)) return;
            // This event runs after Auth.js has resolved/linked the stable provider
            // account. Never update another local identity by an email claim.
            const objectId = account.provider === 'microsoft-entra-id' && typeof profile?.oid === 'string' ? profile.oid : undefined;
            if (objectId) await prisma.user.update({ where: { id: user.id }, data: { entraObjectId: objectId } });
            void auditLog({ userId: user.id, action: 'auth.login', entity: 'auth', metadata: { method: 'sso', provider: account.provider } });
        },
        async signOut(message) {
            const userId = 'token' in message ? message.token?.id : null;
            if (typeof userId === 'string') await prisma.ticketPresence.deleteMany({ where: { userId } });
        },
        async linkAccount({ user, account }) {
            if (!SSO_PROVIDER_IDS.has(account.provider)) return;
            void auditLog({ userId: user.id, action: 'auth.account_linked', entity: 'auth', metadata: { provider: account.provider, issuer: account.provider === 'microsoft-entra-id' ? undefined : account.providerAccountId.split(' ')[0] } });
        },
    },
    pages: {
        signIn: '/auth/signin',
        error: '/auth/error',
    },
};

export const {
    handlers: { GET, POST },
    auth,
    signIn,
    signOut,
} = NextAuth(authConfig);
