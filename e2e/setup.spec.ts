import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

let serverProcess: ChildProcess;
let setupOrigin: string;
let bootstrapToken: string;
let stateDirectory: string;
let processOutput = '';

async function availablePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            server.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No setup test port')));
        });
    });
}

async function waitForOutput(pattern: RegExp, timeoutMs = 20_000): Promise<RegExpMatchArray> {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            clearInterval(interval);
            reject(new Error(`Process did not become ready: ${processOutput}`));
        }, timeoutMs);
        const interval = setInterval(() => {
            const match = processOutput.match(pattern);
            if (match) {
                clearTimeout(timeout);
                clearInterval(interval);
                resolve(match);
            } else if (serverProcess.exitCode !== null) {
                clearTimeout(timeout);
                clearInterval(interval);
                reject(new Error(`Process exited early: ${processOutput}`));
            }
        }, 25);
    });
}

function observeProcess(child: ChildProcess): void {
    processOutput = '';
    child.stdout?.on('data', (chunk) => { processOutput += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { processOutput += chunk.toString(); });
}

async function startSetup(): Promise<void> {
    const port = await availablePort();
    stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'compdesk-playwright-setup-'));
    setupOrigin = `http://127.0.0.1:${port}`;
    serverProcess = spawn(process.execPath, [path.join(process.cwd(), 'scripts', 'setup-bootstrap.mjs')], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            SETUP_PORT: String(port),
            SETUP_HOST: '127.0.0.1',
            SETUP_ALLOW_REMOTE: 'false',
            COMPDESK_SETUP_STATE_DIR: stateDirectory,
            COMPDESK_ENV_FILE: path.join(stateDirectory, 'compdesk.env'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    observeProcess(serverProcess);
    bootstrapToken = (await waitForOutput(/bootstrap token[^:]*:\s*(\S+)/i))[1];
}

async function stopServer(): Promise<void> {
    if (serverProcess?.exitCode === null) {
        serverProcess.kill('SIGTERM');
        await new Promise<void>((resolve) => {
            const timeout = setTimeout(() => { serverProcess.kill('SIGKILL'); resolve(); }, 3_000);
            serverProcess.once('exit', () => { clearTimeout(timeout); resolve(); });
        });
    }
}

function readGeneratedEnvironment(file: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const separator = line.indexOf('=');
        const key = line.slice(0, separator);
        const rawValue = line.slice(separator + 1);
        result[key] = rawValue.startsWith('"') ? JSON.parse(rawValue) : rawValue;
    }
    return result;
}

async function startApplication(): Promise<void> {
    await stopServer();
    const generated = readGeneratedEnvironment(path.join(stateDirectory, 'compdesk.env'));
    const port = new URL(setupOrigin).port;
    serverProcess = spawn(process.execPath, [path.join(process.cwd(), '.next', 'standalone', 'server.js')], {
        cwd: process.cwd(),
        env: { ...process.env, ...generated, PORT: port, HOSTNAME: '127.0.0.1', NODE_ENV: 'production' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    observeProcess(serverProcess);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
        if (serverProcess.exitCode !== null) throw new Error(`Application exited early: ${processOutput}`);
        try {
            const response = await fetch(`${setupOrigin}/auth/signin`, { redirect: 'manual' });
            if (response.status < 500) return;
        } catch { /* retry until the server binds */ }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Application did not start: ${processOutput}`);
}

test.beforeAll(startSetup);
test.afterAll(async () => {
    await stopServer();
    if (stateDirectory) fs.rmSync(stateDirectory, { recursive: true, force: true });
});

test('completes a clean installation and permanently retires setup', async ({ page }) => {
    test.setTimeout(120_000);
    test.skip(!process.env.E2E_DATABASE_URL, 'E2E_DATABASE_URL is required for the complete installer test.');
    const databaseUrl = new URL(process.env.E2E_DATABASE_URL!);
    const adminEmail = `release-admin-${Date.now()}@example.test`;

    await page.goto(`${setupOrigin}/dashboard`);
    await expect(page).toHaveURL(`${setupOrigin}/setup`);
    await expect(page.getByRole('heading', { name: 'First-run setup' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Where do I find the setup token?' })).toBeVisible();
    await expect(page.getByText('docker compose logs --tail=50 compdesk', { exact: true })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(bootstrapToken);

    await page.getByLabel('Bootstrap token').fill('invalid-setup-token');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toContainText('The setup token is invalid or has expired.');
    await page.getByLabel('Bootstrap token').fill(bootstrapToken);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: '1. Welcome and system check' })).toBeVisible();
    expect(page.url()).not.toContain(bootstrapToken);

    // Step 1: system check
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '2. Deployment mode' })).toBeVisible();

    // Step 2: deployment mode
    await page.getByText('Existing PostgreSQL with standalone Node.js', { exact: true }).click();
    await expect(page.locator('input[name="deploymentMode"][value="standalone"]')).toBeChecked();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '3. PostgreSQL' })).toBeVisible();

    // Step 3: PostgreSQL
    await page.locator('input[name="dbHost"]').fill(databaseUrl.hostname);
    await page.locator('input[name="dbPort"]').fill(databaseUrl.port || '5432');
    await page.locator('input[name="dbName"]').fill(decodeURIComponent(databaseUrl.pathname.slice(1)));
    await page.locator('input[name="dbUser"]').fill(decodeURIComponent(databaseUrl.username));
    await page.locator('input[name="dbPassword"]').fill(decodeURIComponent(databaseUrl.password));
    await page.locator('select[name="dbSslMode"]').selectOption(databaseUrl.searchParams.get('sslmode') || 'disable');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '4. Identity and network' })).toBeVisible();

    // Step 4: identity and network
    await expect(page.locator('input[name="applicationUrl"]')).toHaveValue(setupOrigin);
    await page.locator('input[name="applicationUrl"]').fill(setupOrigin);
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '5. First Super Admin and authentication' })).toBeVisible();

    // Step 5: first administrator
    await page.locator('input[name="adminName"]').fill('Release Administrator');
    await page.locator('input[name="adminEmail"]').fill(adminEmail);
    const password = page.locator('input[name="adminPassword"]');
    const confirmation = page.locator('input[name="adminPasswordConfirm"]');
    for (const invalid of [
        'Aa1!short',
        'UPPERCASE1234!LONG',
        'lowercase1234!long',
        'NoNumbersHere!Long',
        'NoSymbol12345678',
    ]) {
        await password.fill(invalid);
        await confirmation.fill(invalid);
        await page.getByRole('button', { name: 'Next' }).click();
        await expect(page.getByRole('heading', { name: '5. First Super Admin and authentication' })).toBeVisible();
        await expect(password).toHaveAttribute('aria-invalid', 'true');
    }
    await password.fill('ReleaseCandidate1!Secure');
    await confirmation.fill('ReleaseCandidate1!Different');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(confirmation).toHaveAttribute('aria-invalid', 'true');

    // Single sign-on only would lock out the first Super Admin (no linked SSO identity yet).
    await page.locator('input[name="authMode"][value="sso"]').check();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '5. First Super Admin and authentication' })).toBeVisible();
    await expect(page.locator('#ssoOnlyNotice')).toBeVisible();
    await page.locator('input[name="authMode"][value="both"]').check();
    await expect(page.locator('select[name="ssoProvider"]')).toBeVisible();
    await expect(page.locator('#callback')).toContainText('/api/auth/callback/microsoft-entra-id');
    await page.locator('select[name="ssoProvider"]').selectOption('keycloak');
    await expect(page.locator('#callback')).toContainText('/api/auth/callback/oidc');
    await page.locator('input[name="authMode"][value="local"]').check();
    await page.locator('input[name="adminPassword"]').fill('ReleaseCandidate1!Secure');
    await page.locator('input[name="adminPasswordConfirm"]').fill('ReleaseCandidate1!Secure');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '6. Secrets and encryption' })).toBeVisible();

    // Step 6: generated secrets
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '7. Email delivery' })).toBeVisible();

    // Step 7: optional email delivery
    await expect(page.locator('input[name="mailProvider"][value="none"]')).toBeChecked();
    await expect(page.locator('input[name="smtpHost"]')).toBeHidden();
    await page.getByRole('radio', { name: 'SMTP server' }).check();
    await expect(page.locator('input[name="smtpHost"]')).toBeVisible();
    await expect(page.locator('textarea[name="smtpClientKey"]')).toBeHidden();
    await page.getByRole('radio', { name: 'Microsoft 365 / Graph' }).check();
    await expect(page.locator('input[name="smtpHost"]')).toBeHidden();
    await page.getByText('Advanced: certificate instead of a client secret', { exact: true }).last().click();
    await page.locator('select[name="graphAuthMethod"]').selectOption('certificate');
    await expect(page.locator('input[name="graphSecret"]')).toBeHidden();
    await page.locator('input[name="graphTenantId"]').fill('11111111-1111-4111-8111-111111111111');
    await page.locator('input[name="graphClientId"]').fill('22222222-2222-4222-8222-222222222222');
    await page.locator('input[name="graphSender"]').fill('desk@example.test');
    await page.locator('textarea[name="graphCertificate"]').fill('not a certificate');
    await page.locator('textarea[name="graphPrivateKey"]').fill('not a key');
    await page.getByRole('button', { name: 'Check application sign-in' }).click();
    await expect(page.locator('#graphResult')).toContainText('not a valid PEM certificate');
    await page.getByRole('radio', { name: 'Set up later in Settings' }).check();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '8. Storage and scanning' })).toBeVisible();

    // Step 8: storage
    await page.locator('input[name="privateAttachmentDir"]').fill(path.join(stateDirectory, 'attachments'));
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '9. Demo data' })).toBeVisible();

    // Step 9: optional demo data
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: '10. Review and install' })).toBeVisible();
    await page.getByLabel(/authorize migrations and installation/i).check();
    const installResponse = page.waitForResponse((response) => response.url().endsWith('/setup/api/install'));
    await page.getByRole('button', { name: 'Install CompDesk' }).click();
    expect((await installResponse).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Installation complete' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Continue to sign in' })).toBeVisible();

    const retired = await page.request.get(`${setupOrigin}/setup`);
    expect(retired.status()).toBe(410);
    const retiredApi = await page.request.get(`${setupOrigin}/setup/api/state`);
    expect(retiredApi.status()).toBe(410);

    await startApplication();
    await expect(page.getByRole('heading', { name: 'Installation complete' })).toBeVisible();
    await Promise.all([
        page.waitForURL(/\/auth\/signin/, { waitUntil: 'domcontentloaded' }),
        page.getByRole('button', { name: 'Continue to sign in' }).click(),
    ]);
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByLabel('Email')).toBeVisible();

    await page.getByLabel('Email').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill('ReleaseCandidate1!Secure');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(`${setupOrigin}/dashboard`);

    await test.step('Open the About dialog from the account menu using the keyboard', async () => {
        const account = page.getByRole('button', { name: /Release Administrator/ });
        await account.press('ArrowDown');
        await expect(page.getByRole('menuitem', { name: 'Profile' })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(account).toBeFocused();
        await account.press('ArrowDown');
        await expect(page.getByRole('menuitem', { name: 'Profile' })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(page.getByRole('menuitem', { name: 'About' })).toBeFocused();
        await page.keyboard.press('Enter');
        const about = page.getByRole('dialog', { name: 'About CompDesk' });
        await expect(about).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(about).toBeHidden();
        await expect(account).toBeFocused();

        await account.click();
        await page.getByRole('menuitem', { name: 'About' }).click();
        await about.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(about).toBeHidden();
        await expect(account).toBeFocused();
    });

    await test.step('Scroll the sidebar to administration settings', async () => {
        await page.setViewportSize({ width: 1280, height: 480 });
        const sidebar = page.getByRole('complementary', { name: 'Primary navigation' });
        const settings = sidebar.getByRole('link', { name: 'Settings', exact: true });
        await expect(settings).not.toBeInViewport();
        await sidebar.getByRole('link', { name: 'Dashboard', exact: true }).hover();
        await page.mouse.wheel(0, 1200);
        await expect(settings).toBeInViewport();
        await settings.click();
        await expect(page).toHaveURL(`${setupOrigin}/admin/settings`);
    });

    await test.step('Start with the five standard ticket statuses', async () => {
        await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Ticket statuses', exact: true }).click();
        await expect(page.getByRole('radio', { name: /Five statuses/ })).toBeChecked();
    });

    await test.step('Save an update preference with the keyboard and reload it', async () => {
        const updates = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Updates', exact: true });
        const automatic = page.getByRole('switch', { name: 'Check for updates automatically' });
        await updates.click();
        await expect(automatic).toBeEnabled();
        const wasChecked = await automatic.isChecked();
        await automatic.press('Space');
        await expect(page.getByText('Update preference saved', { exact: true })).toBeVisible();
        await page.reload();
        await expect(updates).toHaveAttribute('aria-current', 'page');
        await expect(automatic).toBeEnabled();
        await expect(automatic).toBeChecked({ checked: !wasChecked });
    });
});
