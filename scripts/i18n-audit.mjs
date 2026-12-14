// Finds interface text that French users would see in English:
//   - missing:   a key passed to t()/translate(), a label in a module-level table, or an error message,
//                with no French entry
//   - unwrapped: text written directly in JSX, or in a visible prop or toast, without t()
//
// `npm run i18n:check` (scripts/i18n-check.mjs) prints the findings and
// src/__tests__/localization-coverage.test.ts fails CI on them. Text that is meant to stay
// the same in every language (product names, example URLs, code) belongs in UNTRANSLATED below, or in
// a <code> or <pre> element, which the audit skips.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/** Props and object properties whose string value is shown to people or read by assistive technology. */
const VISIBLE_NAMES = new Set([
    'alt', 'aria-description', 'aria-label', 'aria-placeholder', 'aria-roledescription', 'aria-valuetext',
    'cancelLabel', 'confirmLabel', 'desc', 'description', 'detail', 'emptyText', 'help', 'helpText', 'hint', 'label',
    'pendingLabel', 'placeholder', 'searchPlaceholder', 'title', 'triggerLabel',
]);

/** Names and formats that read the same in both languages. */
const UNTRANSLATED = new Set([
    '< 1 min', 'API', 'CSV', 'CompDesk', 'CompDesk v', 'DNS', 'English', 'Français', 'GitHub', 'HTTP', 'HTTPS', 'ID', 'IMAP', 'JSON', 'Keycloak', 'MIT',
    'Microsoft', 'Microsoft 365', 'Microsoft Entra ID', 'OIDC', 'PEM', 'SMTP', 'SSO', 'STARTTLS', 'Taha Laachari', 'URL', 'UTC', 'XHydra', 'xHydra', 'xhydra.fr', 'xlsx', 'csv',
]);

const KEY_TABLE = /(?:LABELS|HINTS|DESCRIPTIONS|HELP|TEXT|DONE|ERRORS|MEASURES|MESSAGES|Labels)$/;
const TRANSLATE_FUNCTIONS = new Set(['t', 'translate']);
/** Zod checks whose last argument is the message shown when the check fails. */
const MESSAGE_CHECKS = new Set(['email', 'length', 'max', 'min', 'refine', 'regex', 'url']);
const SKIPPED_ELEMENTS = new Set(['code', 'pre', 'script', 'style']);
const MARKER = 'i18n-ignore';

/** Modules shared with the first-run setup whose messages also appear in the application. */
const SHARED_MODULES = ['scripts/auth-policy.mjs', 'scripts/microsoft-credential.mjs', 'scripts/oidc-discovery.mjs', 'scripts/oidc-policy.mjs'];

/** Errors thrown here only reach the server log. */
const LOG_ONLY = new Set([
    'src/lib/attachment-storage.ts', 'src/lib/browser-uuid.ts', 'src/lib/email-delivery-worker.ts', 'src/lib/login-throttle.ts', 'src/lib/update-service.ts', 'src/lib/webhooks.ts',
]);

function listSources(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : listSources(full);
        return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
    });
}

/** True for wording, false for identifiers, URLs, addresses, placeholders like {name}, numbers and punctuation. */
export function isInterfaceText(value) {
    if (value.trim().startsWith('-----BEGIN')) return false;
    const text = value.replace(/&[a-z]+;|&#\d+;/gi, ' ').replace(/\{[^}]*\}/g, ' ').replace(/^[\s.,:;·—-]+|[\s.,:;·—-]+$/g, '');
    if (!/\p{L}{2,}/u.test(text)) return false;
    if (UNTRANSLATED.has(text)) return false;
    if (/^(https?:\/\/|\/|#|mailto:)/.test(text)) return false;
    if (/^[^\s@]+@[^\s@]+$/.test(text)) return false;
    // Developer errors such as "useTheme must be used within a ThemeProvider".
    if (/^use[A-Z]\w+ must be used within/.test(text)) return false;
    // ticket.created, smtp_host, text-sm, tickets:read
    if (/^[a-z0-9]+(?:[._:/-][a-z0-9*]+)+$/i.test(text)) return false;
    return true;
}

function literalTexts(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return literalTexts(node.expression);
    if (ts.isConditionalExpression(node)) return [...literalTexts(node.whenTrue), ...literalTexts(node.whenFalse)];
    if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.PlusToken) {
            return [...literalTexts(node.left), ...literalTexts(node.right)];
        }
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return literalTexts(node.right);
    }
    return [];
}

/** A message the server completes with values: `Hello ${name}` becomes "Hello {}". */
function templateKey(node) {
    return ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('') : null;
}

export const withoutPlaceholderNames = (key) => key.replace(/\{[^}]*\}/g, '{}');

/** Keys written inside t(...), including both branches of t(condition ? 'A' : 'B'). */
function keyLiterals(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return keyLiterals(node.expression);
    if (ts.isConditionalExpression(node)) return [...keyLiterals(node.whenTrue), ...keyLiterals(node.whenFalse)];
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
        return [...keyLiterals(node.left), ...keyLiterals(node.right)];
    }
    return [];
}

function propertyName(node) {
    if (!node) return null;
    if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
    if (ts.isJsxNamespacedName?.(node)) return `${node.namespace.text}:${node.name.text}`;
    return null;
}

export function auditSource(file, text, { isServer = false } = {}) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const lines = text.split(/\r?\n/);
    const keys = [];
    const unwrapped = [];
    const position = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const ignored = (line) => lines[line - 1]?.includes(MARKER) || lines[line - 2]?.includes(MARKER);
    const report = (node, value) => {
        const clean = value.replace(/\s+/g, ' ').trim();
        const line = position(node);
        if (isInterfaceText(clean) && !ignored(line)) unwrapped.push({ file, line, text: clean });
    };
    const inComponent = file.endsWith('.tsx');
    const insideFunction = (node) => {
        for (let current = node.parent; current; current = current.parent) if (ts.isFunctionLike(current)) return true;
        return false;
    };
    const addKeys = (node, argument) => {
        const template = templateKey(argument);
        if (template && isInterfaceText(template) && /\s/.test(template.trim()) && !ignored(position(node))) keys.push({ file, line: position(node), text: template, generated: true });
        for (const key of keyLiterals(argument)) if (isInterfaceText(key) && /\s/.test(key.trim()) && !ignored(position(node))) keys.push({ file, line: position(node), text: key });
    };

    const collectTable = (table) => {
        if (!ts.isObjectLiteralExpression(table)) return;
        for (const property of table.properties) {
            if (!ts.isPropertyAssignment(property) || ['en', 'fr'].includes(propertyName(property.name) ?? '')) continue;
            collectTable(property.initializer);
            for (const key of keyLiterals(property.initializer)) if (isInterfaceText(key)) keys.push({ file, line: position(property), text: key });
        }
    };

    const visit = (node) => {
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
            if (TRANSLATE_FUNCTIONS.has(name)) {
                const argument = node.arguments[name === 'translate' ? 1 : 0];
                if (argument) for (const key of keyLiterals(argument)) if (isInterfaceText(key)) keys.push({ file, line: position(argument), text: key });
            }
        }
        // Error messages reach people through t(error.message).
        if (isServer && ts.isPropertyAssignment(node) && ['error', 'message'].includes(propertyName(node.name))) addKeys(node, node.initializer);
        if (isServer && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && MESSAGE_CHECKS.has(node.expression.name.text) && node.arguments.length) {
            addKeys(node, node.arguments[node.arguments.length - 1]);
        }
        if ((isServer || inComponent) && ts.isNewExpression(node) && /Error$/.test(node.expression.getText(source)) && node.arguments) {
            for (const argument of node.arguments) addKeys(node, argument);
        }
        // Functions such as ticketScopeLabel() return keys.
        if (ts.isFunctionDeclaration(node) && /Label$/.test(node.name?.text ?? '') && node.body) {
            const collectReturns = (inner) => {
                if (ts.isReturnStatement(inner) && inner.expression) addKeys(inner, inner.expression);
                ts.forEachChild(inner, collectReturns);
            };
            collectReturns(node.body);
        }
        // Tables such as STATUS_LABELS hold keys, and setters such as setMessage('...') hold text rendered later.
        if (ts.isVariableDeclaration(node) && node.initializer && KEY_TABLE.test(node.name.getText(source)) && !insideFunction(node)) collectTable(node.initializer);
        if (inComponent && ts.isCallExpression(node) && /^set\w*(?:Error|Message|Notice)$/.test(node.expression.getText(source)) && node.arguments[0]) addKeys(node, node.arguments[0]);
        if (inComponent) {
            if (ts.isJsxElement(node) && SKIPPED_ELEMENTS.has(node.openingElement.tagName.getText(source))) return;
            if (ts.isJsxText(node)) report(node, node.text);
            if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
                for (const value of literalTexts(node.expression)) report(node, value);
            }
            if (ts.isJsxAttribute(node) && VISIBLE_NAMES.has(propertyName(node.name) ?? '') && node.initializer) {
                const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
                if (value) for (const literal of literalTexts(value)) report(node, literal);
            }
            // Default values such as ({ cancelLabel = 'Cancel' }) are shown when the prop is omitted.
            if (ts.isBindingElement(node) && node.initializer && VISIBLE_NAMES.has(propertyName(node.propertyName ?? node.name) ?? '')) {
                for (const literal of literalTexts(node.initializer)) report(node, literal);
            }
            if (ts.isPropertyAssignment(node) && VISIBLE_NAMES.has(propertyName(node.name) ?? '')) {
                // Tables outside a component hold keys; the component translates them when it renders.
                if (insideFunction(node)) for (const literal of literalTexts(node.initializer)) report(node, literal);
                else for (const key of keyLiterals(node.initializer)) if (isInterfaceText(key)) keys.push({ file, line: position(node), text: key });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return { keys, unwrapped };
}

export function auditProject(root, french) {
    const generated = new Set(Object.keys(french).map(withoutPlaceholderNames));
    const missing = [];
    const unwrapped = [];
    for (const full of [...listSources(path.join(root, 'src')), ...SHARED_MODULES.map((file) => path.join(root, file))]) {
        const file = path.relative(root, full).split(path.sep).join('/');
        const result = auditSource(file, fs.readFileSync(full, 'utf8'), { isServer: /^(?:src\/(?:app\/api|lib)|scripts)\//.test(file) && !file.startsWith('src/app/api/v1/') && !LOG_ONLY.has(file) });
        missing.push(...result.keys.filter((key) => key.generated ? !generated.has(key.text) : !Object.hasOwn(french, key.text)));
        unwrapped.push(...result.unwrapped);
    }
    return { missing, unwrapped };
}

/** Reads the French dictionaries without running the application's TypeScript. */
export function readFrenchDictionary(root) {
    const entries = {};
    const duplicates = [];
    const statements = ['i18n.ts', 'i18n-french-messages.ts'].flatMap((name) => {
        const file = path.join(root, 'src', 'lib', name);
        const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
        return source.statements.map((statement) => ({ source, statement }));
    });
    for (const { source, statement } of statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
            if (!/^french\w*$/.test(declaration.name.getText(source)) || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
            for (const property of declaration.initializer.properties) {
                if (!ts.isPropertyAssignment(property) || !ts.isStringLiteralLike(property.initializer)) continue;
                const key = propertyName(property.name);
                if (Object.hasOwn(entries, key)) duplicates.push(key);
                entries[key] = property.initializer.text;
            }
        }
    }
    return { entries, duplicates };
}

/** {placeholders} must survive translation, or a value silently disappears from the French text. */
export function placeholderMismatches(entries) {
    const names = (text) => [...new Set(text.match(/\{[a-zA-Z]+\}/g) ?? [])].sort().join();
    return Object.entries(entries).filter(([english, frenchText]) => names(english) !== names(frenchText)).map(([english]) => english);
}
