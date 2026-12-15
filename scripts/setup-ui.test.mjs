import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('./setup-ui.html', import.meta.url), 'utf8');

test('setup includes the workspace language in the form, payload and final review', () => {
    assert.match(source, /name="defaultLanguage"[^>]*><option value="en"[^>]*>English<\/option><option value="fr"[^>]*>Français/);
    assert.match(source, /defaultLanguage:value\('defaultLanguage'\)/);
    assert.match(source, /state.identity.defaultLanguage/);
});

test('installation completion remains visible and requires an explicit sign-in action', () => {
    assert.doesNotMatch(source, /location\.href\s*=/);
    assert.match(source, /Continue to sign in/);
    assert.match(source, /transitionStatus/);
    assert.match(source, /CompDesk is ready/);
});

test('one-time demo credentials can be copied and downloaded without server persistence', () => {
    assert.match(source, /Copy demo credentials/);
    assert.match(source, /Download demo credentials/);
    assert.match(source, /URL\.createObjectURL/);
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB/i);
});

test('the local password checklist covers every server policy requirement', () => {
    for (const requirement of ['passwordPolicy', 'confirmation']) {
        assert.match(source, new RegExp(requirement));
    }
    assert.match(source, /aria-live="polite"/);
});

test('the authentication step offers local, SSO, or both with provider fields and a lockout guard', () => {
    for (const mode of ['local', 'both', 'sso']) assert.match(source, new RegExp(`name="authMode" type="radio" value="${mode}"`));
    for (const provider of ['microsoft-entra-id', 'google', 'okta', 'keycloak', 'auth0', 'authentik', 'oidc']) assert.match(source, new RegExp(`<option value="${provider}">`));
    assert.match(source, /Test SSO configuration/);
    assert.match(source, /\/setup\/api\/sso\/test/);
    assert.match(source, /ssoOnlyNotice/);
    assert.match(source, /Advanced: certificates and client authentication/);
    assert.match(source, /api\/auth\/callback\/\$\{entra\?'microsoft-entra-id':'oidc'\}/);
});

test('email delivery is optional and keeps certificates behind advanced sections', () => {
    for (const provider of ['none', 'smtp', 'graph']) assert.match(source, new RegExp(`name="mailProvider" type="radio" value="${provider}"`));
    assert.match(source, /value="none" checked> Set up later in Settings/);
    assert.match(source, /Advanced: private CA and client certificate/);
    assert.equal(source.match(/Advanced: certificate instead of a client secret/g)?.length, 2);
    assert.doesNotMatch(source, /<details[^>]*\sopen/);
    for (const field of ['entraPrivateKey', 'graphPrivateKey', 'smtpClientKey']) assert.match(source, new RegExp(`<textarea name="${field}"[^>]*autocomplete="off"[^>]*></textarea>`));
});
