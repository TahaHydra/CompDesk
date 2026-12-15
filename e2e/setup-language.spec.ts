import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Walks through the wizard in French without installing anything; setup.spec.ts completes an installation.
let setup: ChildProcess;
let origin: string;
let token: string;
let directory: string;

test.beforeAll(async () => {
    const port = await new Promise<number>((resolve, reject) => {
        const server = net.createServer().once('error', reject);
        server.listen(0, '127.0.0.1', () => { const { port } = server.address() as net.AddressInfo; server.close(() => resolve(port)); });
    });
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'compdesk-playwright-language-'));
    origin = `http://127.0.0.1:${port}`;
    let output = '';
    setup = spawn(process.execPath, [path.join('scripts', 'setup-bootstrap.mjs')], {
        env: { ...process.env, SETUP_PORT: String(port), SETUP_HOST: '127.0.0.1', SETUP_ALLOW_REMOTE: 'false', COMPDESK_SETUP_STATE_DIR: directory, COMPDESK_ENV_FILE: path.join(directory, 'compdesk.env') },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    for (const stream of [setup.stdout, setup.stderr]) stream?.on('data', (chunk) => { output += chunk.toString(); });
    await expect(() => { token = output.match(/bootstrap token[^:]*:\s*(\S+)/i)![1]; }).toPass({ timeout: 20_000 });
});
test.afterAll(async () => {
    if (setup && setup.exitCode === null) { const exited = new Promise((resolve) => setup.once('exit', resolve)); setup.kill(); await exited; }
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
});

/** Texts anywhere in the page, hidden steps included, that are still in English although French exists. */
async function englishLeft(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const french = JSON.parse(document.getElementById('french')!.textContent!) as Record<string, string>;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const texts: string[] = [];
        while (walker.nextNode()) if (!walker.currentNode.parentElement!.closest('script,style,pre,code,[translate="no"]')) texts.push(walker.currentNode.textContent!.trim());
        document.querySelectorAll('[placeholder],[aria-label]').forEach((element) => texts.push(element.getAttribute('placeholder') ?? '', element.getAttribute('aria-label') ?? ''));
        return texts.filter((text) => Object.hasOwn(french, text) && french[text] !== text);
    });
}

test('setup offers the language first and speaks French throughout', async ({ browser }) => {
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    await page.goto(`${origin}/setup`);
    await expect(page.getByRole('heading', { name: 'First-run setup' })).toBeVisible();
    await page.getByRole('button', { name: 'Français' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Première configuration' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page).toHaveTitle('Première configuration de CompDesk');
    expect(await englishLeft(page)).toEqual([]);

    await page.getByRole('textbox', { name: 'Jeton de configuration' }).fill('wrong');
    await page.getByRole('button', { name: 'Continuer' }).click();
    await expect(page.getByRole('alert')).toContainText('Le jeton de configuration n’est pas valide ou a expiré.');
    // Messages already on the page follow the language too.
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('alert')).toContainText('The setup token is invalid or has expired.');
    await page.getByRole('button', { name: 'Français' }).click();

    await page.getByRole('textbox', { name: 'Jeton de configuration' }).fill(token);
    await page.getByRole('button', { name: 'Continuer' }).click();
    await expect(page.getByRole('heading', { name: '1. Bienvenue et vérification du système' })).toBeVisible();
    await expect(page.getByText('Étape 1 sur 10')).toBeVisible();
    await expect(page.locator('#system')).toContainText('Système d’exploitation');
    expect(await englishLeft(page)).toEqual([]);

    await page.getByRole('button', { name: 'Suivant' }).click();
    await page.getByRole('button', { name: 'Suivant' }).click();
    await page.locator('input[name="dbPort"]').fill('1');
    await page.locator('input[name="dbPassword"]').fill('wrong');
    await page.getByRole('button', { name: 'Tester PostgreSQL' }).click();
    await expect(page.locator('#databaseResult')).toContainText('Le serveur PostgreSQL a refusé la connexion TCP. Identifiant à rechercher dans les journaux :', { timeout: 15_000 });
    // The chosen language is proposed for the application as well.
    await expect(page.locator('select[name="defaultLanguage"]')).toHaveValue('fr');
    await context.close();
});

test('setup opens in French for a French browser', async ({ browser }) => {
    const context = await browser.newContext({ locale: 'fr-FR' });
    const page = await context.newPage();
    await page.goto(`${origin}/setup`);
    await expect(page.getByRole('button', { name: 'Français' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('heading', { name: 'Autoriser la configuration' })).toBeVisible();
    await context.close();
});
