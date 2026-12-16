import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { handleLoginOrRegister } from '../node_modules/next-auth/node_modules/@auth/core/lib/actions/callback/handle-login.js';

function fixture({ linked = false, active = true, newUser = false, role = 'active', ssoEnabled = true, session = null, tenant = 'fixture', objectIdUsers = [] } = {}) {
    let config;
    const existing = { id: 'existing-local', email: 'admin@example.test', normalizedEmail: 'admin@example.test', name: 'Administrator', role: 'SUPER_ADMIN', isActive: active, entraObjectId: 'original-object-id', sessionVersion: 2, credentialsChangedAt: null };
    const updates = [];
    const links = [];
    const created = [];
    const audits = [];
    const queries = [];
    const prisma = {
        user: { findUnique: async () => newUser ? null : existing, findMany: async (args) => { queries.push(args); return objectIdUsers; }, update: async (args) => { updates.push(args); return existing; } },
        account: { findUnique: async () => linked ? { user: existing, userId: existing.id } : null, create: async (args) => { created.push(args.data); return args.data; } },
    };
    const nextAuth = (value) => { config = value; return { handlers: { GET() {}, POST() {} }, auth: async () => session }; };
    const dependencies = {
        'next-auth': nextAuth, '@auth/prisma-adapter': { PrismaAdapter: () => ({}) },
        'next-auth/jwt': { decode: async ({ token }) => token ? JSON.parse(token) : null },
        'next-auth/providers/microsoft-entra-id': (value) => ({ id: 'microsoft-entra-id', ...value }),
        'next-auth/providers/credentials': (value) => value,
        'bcryptjs': {}, '@/lib/prisma': { prisma }, '@/lib/audit': { auditLog: async (entry) => { audits.push(entry); } },
        '@/lib/login-policy': { getEffectiveLoginPolicy: async () => ({ localEnabled: true }), resolveSsoSignInRole: async () => role, isLoginMethodEnabled: async () => ssoEnabled, storedAccountProvider: (id) => id, isEntraRuntimeConfigured: () => true },
        '@/lib/oidc-provider': { getRuntimeOidcConfig: () => null, createOidcProvider() {}, createProviderFetch() {} },
        '@/lib/entra-config': { readEntraConfig: () => ({ clientId: 'fixture', clientSecret: 'synthetic', tenantId: 'fixture' }) },
        '../../scripts/microsoft-credential.mjs': {}, '@/lib/logger': { error() {} },
        '@/lib/entra-diagnostic': { scheduleEntraStartupDiagnostic() {} },
        '@/lib/email-identity': { normalizeEmail: (value) => value.trim().toLowerCase() },
        '@/lib/login-throttle': {}, '@/lib/session-security': { isSessionTokenCurrent: ({ tokenSessionVersion, databaseSessionVersion }) => tokenSessionVersion === databaseSessionVersion }, '@/lib/request-ip': {},
    };
    const load = (file) => {
        const exports = {};
        const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
        vm.runInNewContext(source, {
            exports, require: (name) => { if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`); return dependencies[name]; },
            fetch, process: { env: { AZURE_AD_CLIENT_ID: 'fixture', AZURE_AD_CLIENT_SECRET: 'synthetic', AZURE_AD_TENANT_ID: tenant } },
        });
        return exports;
    };
    // The real provider definition, so its profile mapping and linking rules are what the test exercises.
    dependencies['@/lib/entra-provider'] = load('src/lib/entra-provider.ts');
    dependencies['@/lib/entra-object-link'] = load('src/lib/entra-object-link.ts');
    load('src/lib/auth.ts');
    const provider = config.providers.find((value) => value.id === 'microsoft-entra-id');
    const profile = provider.profile({ sub: 'different-provider-subject', oid: 'different-object-id', email: existing.email, name: 'Different identity' });
    const account = { type: 'oidc', provider: 'microsoft-entra-id', providerAccountId: profile.id };
    const options = {
        adapter: {
            getUserByAccount: async () => linked ? existing : null,
            getUser: async () => existing,
            getUserByEmail: async () => newUser ? null : existing,
            createUser: async (value) => ({ ...value, id: 'new-user', role: 'USER', isActive: true }),
            linkAccount: async (value) => links.push(value),
        },
        jwt: config.jwt, events: {},
        session: { strategy: 'jwt', generateSessionToken: () => 'fixture', maxAge: 3600 },
        cookies: { sessionToken: { name: 'authjs.session-token' } },
        provider: { allowDangerousEmailAccountLinking: provider.allowDangerousEmailAccountLinking, account: (value) => value },
    };
    return { config, provider, profile, account, existing, updates, links, options, prisma, created, audits, queries };
}

const TENANT = '11111111-2222-4333-8444-555555555555';
const OBJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

// A user imported with an Entra object ID and no account row, signing in with Microsoft for the
// first time. The e-mail claim is another user's address, to show that it is never the link.
function importedFixture({ user = {}, claims = {}, ...options } = {}) {
    const imported = { id: 'imported-user', email: 'imported@example.test', name: 'Imported', role: 'USER', isActive: true, entraObjectId: OBJECT_ID, accounts: [], ...user };
    const f = fixture({ tenant: TENANT, objectIdUsers: [imported], ...options });
    const tokenClaims = { sub: 'pairwise-subject', oid: OBJECT_ID.toUpperCase(), tid: TENANT, email: f.existing.email, name: 'Imported', ...claims };
    const profile = f.provider.profile(tokenClaims);
    const account = { type: 'oidc', provider: 'microsoft-entra-id', providerAccountId: profile.id, id_token: 'header.claims.signature', access_token: 'access', expires_at: 1, scope: 'openid', token_type: 'bearer', ext_expires_in: 3600 };
    const signIn = () => f.config.callbacks.signIn({ user: profile, account, profile: tokenClaims });
    return { ...f, imported, tokenClaims, profile, account, signIn };
}

test('an anonymous different Microsoft subject cannot inherit an existing email account', async () => {
    const f = fixture();
    await f.config.callbacks.signIn({ user: f.profile, account: f.account });
    assert.equal(f.updates.length, 0, 'email claims must not overwrite an existing identity');
    await assert.rejects(handleLoginOrRegister(null, f.profile, f.account, f.options), { name: 'OAuthAccountNotLinked' });
    assert.equal(f.links.length, 0);
});

test('existing linked Microsoft accounts continue signing into the same local account', async () => {
    const f = fixture({ linked: true });
    assert.equal(await f.config.callbacks.signIn({ user: f.existing, account: f.account }), true);
    const result = await handleLoginOrRegister(null, f.profile, f.account, f.options);
    assert.equal(result.user.id, f.existing.id);
    assert.equal(result.user.role, 'SUPER_ADMIN');
    assert.equal(f.updates.length, 0);
});

test('a Microsoft identity linked to another user cannot merge into the current session', async () => {
    const f = fixture({ linked: true });
    f.options.adapter.getUser = async () => ({ ...f.existing, id: 'different-local-user' });
    await assert.rejects(handleLoginOrRegister(
        JSON.stringify({ sub: 'different-local-user', sessionVersion: 2 }), f.profile, f.account, f.options,
    ), { name: 'OAuthAccountNotLinked', message: /^The account is already associated with another user/ });
    assert.equal(f.links.length, 0);
    assert.equal(f.updates.length, 0);
});

test('deactivated linked Microsoft accounts remain denied despite a different email claim', async () => {
    const f = fixture({ linked: true, active: false });
    f.profile.email = 'changed@example.test';
    assert.equal(await f.config.callbacks.signIn({ user: f.profile, account: f.account }), false);
    assert.equal(f.updates.length, 0);
});

test('authenticated local ownership permits explicit Microsoft linking without creating a duplicate', async () => {
    const f = fixture();
    const result = await handleLoginOrRegister(JSON.stringify({ sub: f.existing.id, sessionVersion: 2 }), f.profile, f.account, f.options);
    assert.equal(result.user.id, f.existing.id);
    assert.equal(f.links[0].userId, f.existing.id);
});

test('revoked local sessions cannot link a Microsoft identity', async () => {
    const f = fixture();
    await assert.rejects(handleLoginOrRegister(JSON.stringify({ sub: f.existing.id, sessionVersion: 1 }), f.profile, f.account, f.options), { name: 'OAuthAccountNotLinked' });
    assert.equal(f.links.length, 0);
});

test('deactivated local sessions cannot link a Microsoft identity', async () => {
    const f = fixture({ active: false });
    await assert.rejects(handleLoginOrRegister(JSON.stringify({ sub: f.existing.id, sessionVersion: 2 }), f.profile, f.account, f.options), { name: 'OAuthAccountNotLinked' });
    assert.equal(f.links.length, 0);
});

test('new non-colliding Microsoft identities retain normal user registration', async () => {
    const f = fixture({ newUser: true });
    assert.equal(await f.config.callbacks.signIn({ user: f.profile, account: f.account }), true);
    const result = await handleLoginOrRegister(null, f.profile, f.account, f.options);
    assert.equal(result.user.id, 'new-user');
    assert.equal(result.user.role, 'USER');
    assert.equal(result.isNewUser, true);
    assert.equal(f.links[0].userId, 'new-user');
});

test('post-login Microsoft metadata updates only the resolved account identity', async () => {
    const f = fixture();
    await f.config.events.signIn({ user: { ...f.existing, id: 'resolved-linked-user' }, account: f.account, profile: { oid: 'verified-object' } });
    assert.equal(f.updates.length, 1);
    assert.equal(f.updates[0].where.id, 'resolved-linked-user');
    assert.deepEqual(Object.keys(f.updates[0].data), ['entraObjectId']);
    assert.equal(f.updates[0].data.entraObjectId, 'verified-object');
});

test('a migration target honours the SSO switch for sign-in but still allows authenticated linking', async () => {
    const anonymousLinked = fixture({ linked: true, role: 'migration', ssoEnabled: false });
    assert.equal(await anonymousLinked.config.callbacks.signIn({ user: anonymousLinked.profile, account: anonymousLinked.account, profile: {} }), false);
    const anonymousEnabled = fixture({ linked: true, role: 'migration', ssoEnabled: true });
    assert.equal(await anonymousEnabled.config.callbacks.signIn({ user: anonymousEnabled.profile, account: anonymousEnabled.account, profile: {} }), true);
    const anonymousUnlinked = fixture({ linked: false, role: 'migration', ssoEnabled: true });
    assert.equal(await anonymousUnlinked.config.callbacks.signIn({ user: anonymousUnlinked.profile, account: anonymousUnlinked.account, profile: {} }), false);
    const linking = fixture({ linked: false, role: 'migration', ssoEnabled: false, session: { user: { id: 'existing-local' } } });
    assert.equal(await linking.config.callbacks.signIn({ user: linking.profile, account: linking.account, profile: {} }), true);
});

test('a first Microsoft sign-in is attached to the imported user who carries the object ID, not to the e-mail owner', async () => {
    const f = importedFixture();
    assert.equal(await f.signIn(), true);
    assert.deepEqual(JSON.parse(JSON.stringify(f.queries[0].where)), { entraObjectId: { in: [OBJECT_ID, OBJECT_ID.toUpperCase()] } });
    assert.deepEqual(JSON.parse(JSON.stringify(f.created)), [{ userId: 'imported-user', type: 'oidc', provider: 'microsoft-entra-id', providerAccountId: 'pairwise-subject', access_token: 'access', id_token: 'header.claims.signature', expires_at: 1, scope: 'openid', token_type: 'bearer' }]);
    const linked = f.audits.filter((entry) => entry.action === 'auth.account_linked');
    assert.equal(linked.length, 1);
    assert.equal(linked[0].userId, 'imported-user');
    assert.equal(linked[0].metadata.method, 'entra_object_id');
    // Auth.js resolves the account again after the callback and finds the new row.
    f.options.adapter.getUserByAccount = async () => f.created.length ? f.imported : null;
    const result = await handleLoginOrRegister(null, f.profile, f.account, f.options);
    assert.equal(result.user.id, 'imported-user');
    assert.equal(result.isNewUser, false);
    assert.equal(f.links.length, 0);
    assert.equal(f.updates.length, 0, 'the stored e-mail is left alone');
});

test('a deactivated imported user is refused and gets no account row', async () => {
    const f = importedFixture({ user: { isActive: false } });
    assert.equal(await f.signIn(), false);
    assert.equal(f.created.length, 0);
    const refusal = f.audits.find((entry) => entry.action === 'auth.login_failed');
    assert.equal(refusal.userId, 'imported-user');
    assert.equal(refusal.metadata.reason, 'account_deactivated');
});

test('object ID linking refuses another tenant, a second Microsoft identity and another signed-in user', async () => {
    const foreign = importedFixture({ claims: { tid: '99999999-2222-4333-8444-555555555555' } });
    assert.equal(await foreign.signIn(), false);
    assert.equal(foreign.audits[0].metadata.reason, 'entra_tenant_unverified');
    const relinked = importedFixture({ user: { accounts: [{ providerAccountId: 'subject-from-a-previous-application' }] } });
    assert.equal(await relinked.signIn(), '/auth/signin?error=OAuthAccountNotLinked');
    assert.equal(relinked.audits[0].metadata.reason, 'entra_identity_already_linked');
    const otherSession = importedFixture({ session: { user: { id: 'existing-local' } } });
    assert.equal(await otherSession.signIn(), '/auth/signin?error=OAuthAccountNotLinked');
    assert.equal(otherSession.audits[0].metadata.reason, 'entra_object_id_owned_by_another_user');
    for (const f of [foreign, relinked, otherSession]) assert.equal(f.created.length, 0);
});

test('the signed-in owner of the object ID still links through the authenticated session', async () => {
    const f = importedFixture({ newUser: true, session: { user: { id: 'imported-user' } }, user: { accounts: [{ providerAccountId: 'subject-from-a-previous-application' }] } });
    assert.equal(await f.signIn(), true);
    assert.equal(f.created.length, 0);
    assert.equal(f.audits.length, 0);
});

test('a first sign-in that loses the race for the unique account index still signs in, once', async () => {
    const f = importedFixture();
    let lookups = 0;
    f.prisma.account.findUnique = async () => lookups++ === 0 ? null : { userId: 'imported-user' };
    f.prisma.account.create = async () => { throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }); };
    assert.equal(await f.signIn(), true);
    assert.equal(f.audits.filter((entry) => entry.action === 'auth.account_linked').length, 0);
    const taken = importedFixture();
    lookups = 0;
    taken.prisma.account.findUnique = async () => lookups++ === 0 ? null : { userId: 'someone-else' };
    taken.prisma.account.create = f.prisma.account.create;
    await assert.rejects(taken.signIn(), /Unique constraint failed/);
});

test('object IDs never link for a migration target, a malformed claim or without a matching user', async () => {
    const staged = importedFixture({ role: 'migration' });
    assert.equal(await staged.signIn(), false);
    assert.equal(staged.audits[0].metadata.reason, 'migration_link_requires_session');
    const malformed = importedFixture({ newUser: true, claims: { oid: 'not-a-guid' } });
    assert.equal(await malformed.signIn(), true);
    assert.equal(malformed.queries.length, 0);
    const unknown = importedFixture({ newUser: true });
    unknown.prisma.user.findMany = async () => [];
    assert.equal(await unknown.signIn(), true);
    for (const f of [staged, malformed, unknown]) assert.equal(f.created.length, 0);
});
