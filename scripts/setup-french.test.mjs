import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { readFrenchDictionary } from './i18n-audit.mjs';
import { setupFrench, translateSetup } from './setup-french.mjs';

const read = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
const known = Object.keys(setupFrench);
/** Compares keys without their placeholder names. */
const shape = (text) => text.replace(/\{\w*\}/g, '{}');
const shapes = new Set(known.map(shape));
// Product names, values the person typed, and text that is the same in both languages.
const UNTRANSLATED = /^(?:CompDesk|English|Français|xhydra\.fr|GitHub|·|\.|Google|Okta|Keycloak|Auth0|authentik|OpenID Connect|PostgreSQL|ClamAV|127\.0\.0\.1|support@example\.com|Windows: .*|macOS: .*|Ubuntu\/Debian: .*|Docker Desktop: .*)$/;

function staticTexts(html) {
    const markup = html.replace(/<(script|style|pre|code)\b[\s\S]*?<\/\1>/g, '<$1>');
    const texts = [...markup.matchAll(/>([^<]+)</g)].map(([, text]) => text.trim());
    const attributes = [...markup.matchAll(/ (?:placeholder|aria-label)="([^"]+)"/g)].map(([, text]) => text);
    return [...texts, ...attributes].filter((text) => text && !text.startsWith('{{') && !UNTRANSLATED.test(text));
}

/** Sentences and labels written in a script; `${…}` becomes a placeholder. */
function scriptTexts(source, isText) {
    const file = ts.createSourceFile('setup.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const found = new Set();
    const text = (node) => {
        if (ts.isStringLiteralLike(node)) return node.text;
        if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('');
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
            const [left, right] = [text(node.left), text(node.right)];
            return left !== null && right !== null ? left + right : null;
        }
        return null;
    };
    const visit = (node) => {
        const value = text(node);
        if (value !== null) { if (isText(value, node)) found.add(value); if (!ts.isTemplateExpression(node)) return; }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return [...found];
}
const untranslated = (texts) => texts.filter((text) => !shapes.has(shape(text)));

test('every text of the setup pages has French', () => {
    assert.deepEqual(untranslated([...staticTexts(read('setup-ui.html')), ...staticTexts(read('setup-installed.html'))]), []);
});

test('every sentence the wizard writes itself has French', () => {
    const script = read('setup-ui.html').split('<script>').slice(1)
        .map((part) => part.slice(0, part.indexOf('</script>')).replace('{{TRANSLATE_FUNCTION}}', '')).join('\n');
    // A sentence starts with a capital letter and has a space; selectors, code and formats do not.
    const sentences = scriptTexts(script, (value) => /^[A-Z][^/<>=[\]]* [^=[\]]*$/.test(value) && !UNTRANSLATED.test(value));
    assert.ok(sentences.length > 40, `only ${sentences.length} sentences found`);
    assert.deepEqual(untranslated(sentences), []);
});

test('every message of the setup server has French', () => {
    const isMessage = (value, node) => {
        const { parent } = node;
        if (!/[A-Za-z]/.test(value)) return false;
        if (ts.isNewExpression(parent)) return /Error$/.test(parent.expression.getText()) && parent.arguments[0] === node;
        if (ts.isCallExpression(parent)) return /^(?:badRequest|problem)$/.test(parent.expression.getText());
        if (ts.isConditionalExpression(parent)) return isMessage(value, parent);
        if (!ts.isPropertyAssignment(parent)) return false;
        return /^(?:message|error|summary|description)$/.test(parent.name.getText()) && !/console\./.test(parent.parent.parent?.parent?.parent?.getText().slice(0, 8) ?? '');
    };
    const INTERNAL = [
        /^SETUP_PUBLIC_ORIGIN/, /^Prisma migration exited/, /^TCP timeout$/, /^The application settings encryption key must decode/, /Windows (?:account|ACL)/, // startup and log messages
        /^CompDesk is a lightweight/, // default branding, which the administrator edits
        /demo removal confirmation/, /^Quick-link configuration/, /^\{\}$/, // not reachable from setup, or only a forwarded message
    ];
    const messages = ['setup-bootstrap.mjs', 'setup-core.mjs', 'setup-sso.mjs', 'setup-mail.mjs', 'microsoft-credential.mjs', 'oidc-discovery.mjs', 'demo-data.mjs']
        .flatMap((name) => scriptTexts(read(name), isMessage))
        .filter((value) => !INTERNAL.some((pattern) => pattern.test(shape(value))) && !/^[\w-]+$/.test(value));
    assert.ok(messages.length > 100, `only ${messages.length} messages found`);
    // "Enter a valid PostgreSQL {}." exists once per field, so that each can be worded properly.
    assert.deepEqual(untranslated(messages).filter((value) => value !== 'Enter a valid PostgreSQL {}.'), []);
});

test('French keeps every placeholder and agrees with the application', () => {
    const names = (text) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join();
    assert.deepEqual(known.filter((key) => names(key) !== names(setupFrench[key])), []);
    const { entries } = readFrenchDictionary(fileURLToPath(new URL('..', import.meta.url)));
    const sentences = known.filter((key) => key.length > 40 && Object.hasOwn(entries, key));
    assert.ok(sentences.length > 25);
    assert.deepEqual(sentences.filter((key) => entries[key] !== setupFrench[key]), []);
});

test('translates values inside a message and leaves unknown text alone', () => {
    const french = (text) => translateSetup(text, setupFrench);
    assert.equal(french('The SMTP CA certificate contains an invalid PEM certificate.'), 'Le certificat d’autorité SMTP contient un certificat PEM non valide.');
    assert.equal(french('PostgreSQL rejected the supplied credentials. Correlation ID: 1-2'), 'PostgreSQL a refusé les identifiants saisis. Identifiant à rechercher dans les journaux : 1-2');
    assert.equal(french('Step 3 of 10'), 'Étape 3 sur 10');
    assert.equal(french('✓ 120 GB free'), '✓ 120 Go libres');
    assert.equal(french('Local password and single sign-on'), 'Mot de passe local et authentification unique');
    assert.equal(french('Local password and Keycloak'), 'Mot de passe local et Keycloak');
    for (const text of ['admin@example.com', 'v24.14.0', 'toString', '$& (.*) {value}']) assert.equal(french(text), text);
});
