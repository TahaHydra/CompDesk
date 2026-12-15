import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { PrismaClient } from '@prisma/client';
import { PrismaAdapter } from '@auth/prisma-adapter';
import { handleLoginOrRegister } from '../node_modules/next-auth/node_modules/@auth/core/lib/actions/callback/handle-login.js';

const databaseUrl = process.env.ENTRA_LINK_TEST_DATABASE_URL || process.env.DATABASE_URL;
const integrationTest = databaseUrl ? test : test.skip;

integrationTest('requires authenticated local ownership to link Entra and reuses the linked identity', async () => {
    const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    const adapter = PrismaAdapter(prisma);
    const suffix = crypto.randomUUID();
    const normalizedEmail = `entra-link-${suffix}@example.test`;
    const providerAccountId = `entra-object-${suffix}`;
    let localUserId;
    let otherUserId;
    try {
        const localUser = await prisma.user.create({
            data: {
                email: normalizedEmail,
                normalizedEmail,
                name: 'Existing Local User',
                role: 'USER',
                isActive: true,
                passwordHash: 'local-password-hash-placeholder',
            },
        });
        localUserId = localUser.id;
        const options = {
            adapter,
            jwt: { decode: async () => ({ sub: localUser.id }) },
            events: {},
            session: { strategy: 'jwt', generateSessionToken: () => crypto.randomUUID(), maxAge: 3600 },
            cookies: { sessionToken: { name: 'authjs.session-token' } },
            provider: {
                allowDangerousEmailAccountLinking: false,
                account: (tokenSet) => tokenSet,
            },
        };
        const profile = { id: providerAccountId, name: 'Entra User', email: normalizedEmail, image: null };
        const account = { type: 'oidc', provider: 'microsoft-entra-id', providerAccountId };

        await assert.rejects(handleLoginOrRegister(null, profile, account, options), { name: 'OAuthAccountNotLinked' });
        assert.equal(await prisma.account.count({ where: { provider: 'microsoft-entra-id', providerAccountId } }), 0);
        const firstLogin = await handleLoginOrRegister('authenticated-local-session', profile, account, options);
        assert.equal(firstLogin.user.id, localUser.id);
        assert.equal(firstLogin.isNewUser, false);
        assert.equal(await prisma.user.count({ where: { normalizedEmail } }), 1);
        const linked = await prisma.account.findMany({ where: { provider: 'microsoft-entra-id', providerAccountId } });
        assert.equal(linked.length, 1);
        assert.equal(linked[0].userId, localUser.id);

        const subsequentLogin = await handleLoginOrRegister(null, profile, account, options);
        assert.equal(subsequentLogin.user.id, localUser.id);
        assert.equal(await prisma.user.count({ where: { normalizedEmail } }), 1);
        assert.equal(await prisma.account.count({ where: { provider: 'microsoft-entra-id', providerAccountId } }), 1);

        const otherUser = await prisma.user.create({ data: {
            email: `other-${normalizedEmail}`, name: 'Different local user', role: 'USER', isActive: true,
        } });
        otherUserId = otherUser.id;
        options.jwt.decode = async () => ({ sub: otherUser.id });
        await assert.rejects(handleLoginOrRegister('different-authenticated-session', profile, account, options), {
            name: 'OAuthAccountNotLinked',
        });
        const unchanged = await prisma.account.findUnique({ where: { provider_providerAccountId: { provider: 'microsoft-entra-id', providerAccountId } } });
        assert.equal(unchanged.userId, localUser.id, 'A different local session must never take ownership of the linked identity');
    } finally {
        if (otherUserId) await prisma.user.delete({ where: { id: otherUserId } }).catch(() => undefined);
        if (localUserId) await prisma.user.delete({ where: { id: localUserId } }).catch(() => undefined);
        await prisma.$disconnect();
    }
});

const TENANT = '11111111-2222-4333-8444-555555555555';

// The real signIn callback of src/lib/auth.ts on this database. Sign-in policy and audit are stubbed.
function loadSignInCallback(prisma, audits) {
    let config;
    const dependencies = {
        'next-auth': (value) => { config = value; return { handlers: { GET() {}, POST() {} }, auth: async () => null }; },
        '@auth/prisma-adapter': { PrismaAdapter }, 'next-auth/jwt': { decode: async () => null },
        'next-auth/providers/credentials': (value) => value,
        'bcryptjs': {}, '@/lib/prisma': { prisma }, '@/lib/audit': { auditLog: async (entry) => { audits.push(entry); } },
        '@/lib/login-policy': { getEffectiveLoginPolicy: async () => ({ localEnabled: true }), resolveSsoSignInRole: async () => 'active', isLoginMethodEnabled: async () => true, storedAccountProvider: (id) => id },
        '@/lib/oidc-provider': { getRuntimeOidcConfig: () => null, createOidcProvider() {}, createProviderFetch() {} },
        '@/lib/entra-config': { readEntraConfig: () => null }, '@/lib/entra-provider': { createEntraProvider() {} },
        '@/lib/logger': { error() {} }, '@/lib/entra-diagnostic': { scheduleEntraStartupDiagnostic() {} },
        '@/lib/email-identity': { normalizeEmail: (value) => value.trim().toLowerCase() },
        '@/lib/login-throttle': {}, '@/lib/session-security': {}, '@/lib/request-ip': {},
    };
    const load = (file) => {
        const exports = {};
        const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
        // Run in this realm, so the Prisma client receives ordinary objects as query arguments.
        vm.runInThisContext(`(function (exports, require, process) {${source}\n})`)(
            exports, (name) => { if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`); return dependencies[name]; }, { env: { AZURE_AD_TENANT_ID: TENANT } },
        );
        return exports;
    };
    dependencies['@/lib/entra-object-link'] = load('src/lib/entra-object-link.ts');
    load('src/lib/auth.ts');
    return config.callbacks.signIn;
}

integrationTest('attaches a first Microsoft sign-in to the user who carries the Entra object ID', async () => {
    const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    const audits = [];
    const signIn = loadSignInCallback(prisma, audits);
    const suffix = crypto.randomUUID();
    const userIds = [];
    const createUser = async (label, data = {}) => {
        const email = `entra-oid-${label}-${suffix}@example.test`;
        const user = await prisma.user.create({ data: { email, normalizedEmail: email, name: `Imported ${label}`, role: 'USER', isActive: true, entraObjectId: crypto.randomUUID(), ...data } });
        userIds.push(user.id);
        return user;
    };
    // Entra sends the object ID in lowercase; uppercase here exercises the case-insensitive match.
    const attempt = (user, subject, claims = {}) => {
        const tokenClaims = { sub: subject, oid: user.entraObjectId.toUpperCase(), tid: TENANT, email: user.email, ...claims };
        const profile = { id: subject, name: user.name, email: tokenClaims.email, image: null };
        const account = { type: 'oidc', provider: 'microsoft-entra-id', providerAccountId: subject, id_token: 'header.claims.signature', access_token: 'access', expires_at: 1, scope: 'openid profile email', token_type: 'bearer', ext_expires_in: 3600 };
        return { profile, account, result: signIn({ user: { ...profile }, account, profile: tokenClaims }) };
    };
    const accountsOf = (user) => prisma.account.findMany({ where: { userId: user.id } });
    const reasons = () => audits.filter((entry) => entry.action === 'auth.login_failed').map((entry) => entry.metadata.reason);
    try {
        const imported = await createUser('imported');
        const bystander = await createUser('bystander');
        const subject = `entra-subject-${suffix}`;
        const options = {
            adapter: PrismaAdapter(prisma),
            jwt: { decode: async () => null },
            events: {},
            session: { strategy: 'jwt', generateSessionToken: () => crypto.randomUUID(), maxAge: 3600 },
            cookies: { sessionToken: { name: 'authjs.session-token' } },
            provider: { allowDangerousEmailAccountLinking: false, account: (tokenSet) => tokenSet },
        };

        // The e-mail claim is another user's address: the object ID decides, never the e-mail.
        const first = attempt(imported, subject, { email: bystander.email });
        assert.equal(await first.result, true);
        const linked = await accountsOf(imported);
        assert.equal(linked.length, 1);
        assert.equal(linked[0].provider, 'microsoft-entra-id');
        assert.equal(linked[0].providerAccountId, subject);
        assert.equal(linked[0].id_token, 'header.claims.signature');
        assert.equal((await accountsOf(bystander)).length, 0);
        assert.deepEqual(audits.filter((entry) => entry.action === 'auth.account_linked').map((entry) => [entry.userId, entry.metadata.method]), [[imported.id, 'entra_object_id']]);
        const login = await handleLoginOrRegister(null, first.profile, first.account, options);
        assert.equal(login.user.id, imported.id);
        assert.equal(login.isNewUser, false);
        assert.equal((await prisma.user.findUnique({ where: { id: imported.id } })).email, imported.email, 'The stored e-mail must not follow the e-mail claim');

        assert.equal(await attempt(imported, subject).result, true);
        assert.equal((await accountsOf(imported)).length, 1);
        assert.equal(audits.filter((entry) => entry.action === 'auth.account_linked').length, 1);

        assert.equal(await attempt(imported, `entra-other-subject-${suffix}`).result, '/auth/signin?error=OAuthAccountNotLinked');
        assert.equal((await accountsOf(imported)).length, 1, 'A second Microsoft identity must never be added by object ID');
        assert.deepEqual(reasons(), ['entra_identity_already_linked']);

        const disabled = await createUser('disabled', { isActive: false });
        assert.equal(await attempt(disabled, `entra-disabled-${suffix}`).result, false);
        const foreign = await createUser('foreign');
        assert.equal(await attempt(foreign, `entra-foreign-${suffix}`, { tid: crypto.randomUUID() }).result, false);
        assert.equal((await accountsOf(disabled)).length + (await accountsOf(foreign)).length, 0);
        assert.deepEqual(reasons(), ['entra_identity_already_linked', 'account_deactivated', 'entra_tenant_unverified']);

        const racing = await createUser('racing');
        const racingSubject = `entra-racing-${suffix}`;
        assert.deepEqual(await Promise.all([attempt(racing, racingSubject).result, attempt(racing, racingSubject).result]), [true, true]);
        assert.equal((await accountsOf(racing)).length, 1, 'Two simultaneous first sign-ins must leave exactly one binding');
    } finally {
        if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
        await prisma.$disconnect();
    }
});
