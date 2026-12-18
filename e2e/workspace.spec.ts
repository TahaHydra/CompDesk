import { Prisma, PrismaClient, type Role } from '@prisma/client';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import bcrypt from 'bcryptjs';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Runs the production build against its own database, beside the one the installer test fills.
const PASSWORD = `E2e-${crypto.randomBytes(12).toString('base64url')}!7`;
const people = {
    superAdmin: { name: 'Sonia Super', email: 'super@example.test', role: 'SUPER_ADMIN' },
    admin: { name: 'Adam Admin', email: 'admin@example.test', role: 'ADMIN' },
    agent: { name: 'Anna Agent', email: 'agent@example.test', role: 'AGENT' },
    requester: { name: 'Rosa Requester', email: 'requester@example.test', role: 'USER' },
} as const satisfies Record<string, { name: string; email: string; role: Role }>;

let application: ChildProcess;
let origin: string;
let output = '';
let directory: string;
let prisma: PrismaClient;
let adminUrl: URL;
let databaseName: string;
const queues: Record<'it' | 'hr', string> = { it: '', hr: '' };

const freePort = () => new Promise<number>((resolve, reject) => {
    const server = net.createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as net.AddressInfo;
        server.close(() => resolve(port));
    });
});

async function administerDatabase(statement: string) {
    const client = new PrismaClient({ datasourceUrl: adminUrl.toString() });
    try { await client.$executeRawUnsafe(statement); } finally { await client.$disconnect(); }
}

async function seed() {
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    for (const person of Object.values(people)) await prisma.user.create({ data: { ...person, passwordHash, preferredLanguage: 'en' } });
    queues.it = (await prisma.queue.create({ data: { name: 'IT Support', isPublic: false } })).id;
    queues.hr = (await prisma.queue.create({ data: { name: 'Human Resources', isPublic: false } })).id;
    const requester = await prisma.user.findUniqueOrThrow({ where: { email: people.requester.email } });
    await prisma.queueMember.create({ data: { queueId: queues.it, userId: requester.id, role: 'requester' } });
    await prisma.category.createMany({
        data: [
            ...['Hardware', 'Network', 'Software'].map((name) => ({ name, queueId: queues.it })),
            { name: 'Payroll', queueId: queues.hr },
        ],
    });
}

test.beforeAll(async () => {
    test.skip(!process.env.E2E_DATABASE_URL, 'E2E_DATABASE_URL is required for the workspace tests.');
    test.setTimeout(120_000);
    adminUrl = new URL(process.env.E2E_DATABASE_URL!);
    adminUrl.searchParams.delete('schema');
    databaseName = `compdesk_workspace_${crypto.randomBytes(4).toString('hex')}`;
    await administerDatabase(`CREATE DATABASE "${databaseName}"`);
    const databaseUrl = new URL(adminUrl);
    databaseUrl.pathname = `/${databaseName}`;
    databaseUrl.searchParams.set('schema', 'public');

    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'compdesk-playwright-workspace-'));
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    const env = {
        ...process.env,
        NODE_ENV: 'production' as const,
        DATABASE_URL: databaseUrl.toString(),
        AUTH_URL: origin,
        AUTH_TRUST_HOST: 'true',
        AUTH_SECRET: crypto.randomBytes(32).toString('base64'),
        APP_SETTINGS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
        ATTACHMENT_STORAGE_DIR: path.join(directory, 'attachments'),
        COMPDESK_ENV_FILE: path.join(directory, 'compdesk.env'),
        PORT: String(port),
        HOSTNAME: '127.0.0.1',
    };
    execFileSync(process.execPath, [path.join('node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'], { env, stdio: 'pipe' });
    prisma = new PrismaClient({ datasourceUrl: databaseUrl.toString() });
    await seed();

    application = spawn(process.execPath, [path.join('.next', 'standalone', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    for (const stream of [application.stdout, application.stderr]) stream?.on('data', (chunk) => { output += chunk.toString(); });
    await expect(async () => {
        if (application.exitCode !== null) throw new Error(`The application exited early: ${output}`);
        expect((await fetch(`${origin}/auth/signin`)).status).toBe(200);
    }).toPass({ timeout: 30_000 });
});

// Tests reuse saved sessions, but each person's pages and background polling belong to one test.
test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map((context) => context.close()));
});

test.afterAll(async () => {
    if (application && application.exitCode === null) {
        const exited = new Promise((resolve) => application.once('exit', resolve));
        application.kill();
        await exited;
    }
    await prisma?.$disconnect();
    if (databaseName) await administerDatabase(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
});

const sessions = new Map<string, Awaited<ReturnType<BrowserContext['storageState']>>>();

/** Opens the workspace as one person. The saved session is reused; the language is set for each test. */
async function openAs(browser: Browser, person: keyof typeof people, language: 'en' | 'fr' = 'en', viewport = { width: 1280, height: 800 }): Promise<Page> {
    const { email } = people[person];
    await prisma.user.update({ where: { email }, data: { preferredLanguage: language, languageChosenAt: new Date() } });
    const context = await browser.newContext({ baseURL: origin, viewport, storageState: sessions.get(person) });
    const page = await context.newPage();
    if (!sessions.has(person)) {
        await signIn(page, email);
        sessions.set(person, await context.storageState());
    }
    return page;
}

/** Files a ticket, so that a test does not depend on the ones before it. One person may file ten a minute, so tests that do not need the requester use someone else. */
async function fileTicket(browser: Browser, title: string, category: string, priority = 'NORMAL', person: keyof typeof people = 'requester'): Promise<string> {
    const requester = await openAs(browser, person);
    const { id } = await prisma.category.findFirstOrThrow({ where: { name: category, queueId: queues.it } });
    const response = await requester.request.post('/api/tickets', { data: { title, description: 'Please help.', priority, queueId: queues.it, categoryId: id }, headers: { Origin: origin } });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).id;
}

async function signIn(page: Page, email: string) {
    await page.goto('/auth/signin');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard$/);
}

/** Fails on the WCAG A and AA rules that can be checked automatically. */
async function expectAccessible(page: Page) {
    // A half-faded dialog has no meaningful contrast yet.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished)));
    await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
    const violations = await page.evaluate(async () => {
        const { axe } = window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Array<{ id: string; nodes: Array<{ html: string }> }> }> } };
        const result = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
        return result.violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.html.slice(0, 160)).join('\n    ')}`);
    });
    expect(violations).toEqual([]);
}

test('a language choice applies at once, survives a reload and follows the person to another browser', async ({ browser }) => {
    const page = await openAs(browser, 'requester');
    await page.goto('/profile');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.getByRole('button', { name: 'Français' }).click();
    await page.getByRole('button', { name: 'Save preference' }).click();

    const navigation = page.getByRole('complementary');
    await expect(navigation.getByRole('link', { name: 'Tableau de bord' })).toBeVisible();
    await expect(page.getByText('Langue de l’interface')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await page.reload();
    await expect(navigation.getByRole('link', { name: 'Tableau de bord' })).toBeVisible();

    const elsewhere = await browser.newContext({ baseURL: origin });
    const second = await elsewhere.newPage();
    await signIn(second, people.requester.email);
    await expect(second.getByRole('complementary').getByRole('link', { name: 'Tableau de bord' })).toBeVisible();

    await page.getByRole('button', { name: 'English' }).click();
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).and(page.locator(':enabled')).click();
    await expect(navigation.getByRole('link', { name: 'Dashboard' })).toBeVisible();
});

test('the theme is light until someone switches it, then stays as they left it', async ({ browser }) => {
    // The computer prefers dark, which no longer decides.
    const context = await browser.newContext({ baseURL: origin, colorScheme: 'dark' });
    const page = await context.newPage();
    const html = page.locator('html');
    await page.goto('/auth/signin');
    await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
    await expect(html).not.toHaveClass(/dark/);
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(html).toHaveClass(/dark/);
    await expect(page.getByRole('menu')).toHaveCount(0);

    await prisma.user.update({ where: { email: people.agent.email }, data: { preferredLanguage: 'en', languageChosenAt: new Date() } });
    await signIn(page, people.agent.email);
    await expect(html).toHaveClass(/dark/);
    await page.reload();
    await expect(html).toHaveClass(/dark/);
    await context.clearCookies();
    await page.goto('/auth/signin');
    await expect(html).toHaveClass(/dark/);

    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
    await expect(html).not.toHaveClass(/dark/);
});

for (const { language, text } of [
    { language: 'en', text: { heading: 'New Ticket', title: /^Title/, required: 'Title is required', submit: 'Submit Ticket', category: 'Category', priority: /^Priority/, levels: ['Low', 'Normal', 'High', 'Urgent'], chosen: 'High' } },
    { language: 'fr', text: { heading: 'Nouveau ticket', title: /^Titre/, required: 'Le champ Titre est obligatoire', submit: 'Envoyer le ticket', category: 'Catégorie', priority: /^Priorité/, levels: ['Faible', 'Normale', 'Haute', 'Urgente'], chosen: 'Haute' } },
] as const) {
    test(`a requester submits the built-in form in ${language} from their only department`, async ({ browser }) => {
        const page = await openAs(browser, 'requester', language);
        await page.goto('/tickets/new');
        await expect(page.getByRole('heading', { level: 1, name: text.heading })).toBeVisible();

        // The only accessible department is chosen, and nothing of the other one is offered.
        await expect(page.getByRole('combobox').first()).toHaveText('IT Support');
        await page.getByRole('combobox', { name: text.category }).click();
        await expect(page.getByRole('option')).toHaveText(['Hardware', 'Network', 'Software']);
        await page.getByRole('option', { name: 'Network' }).click();

        const title = page.getByRole('textbox', { name: text.title });
        await expect(title).toBeVisible();
        await page.getByRole('button', { name: text.submit }).click();
        await expect(page.getByText(text.required)).toBeVisible();

        const subject = `Wi-Fi ${language} ${Date.now()}`;
        await title.fill(subject);
        const priority = page.getByRole('combobox', { name: text.priority });
        await priority.click();
        await expect(page.getByRole('option')).toHaveText([...text.levels]);
        await page.getByRole('option', { name: text.chosen }).click();
        await expectAccessible(page);
        for (const editor of await page.locator('[contenteditable="true"], textarea').all()) await editor.fill('No signal on the second floor.');
        await page.getByRole('button', { name: text.submit }).click();
        await page.waitForURL(/\/tickets\/(?!new)/);
        await expect(page.getByText(text.chosen, { exact: true }).first()).toBeVisible();

        // The interface language never reaches the stored values.
        expect(await prisma.ticket.findFirstOrThrow({ where: { title: subject } })).toMatchObject({ priority: 'HIGH', queueId: queues.it });
    });
}

test('a long list is searched by typing any part of a name, and pages name themselves once', async ({ browser }) => {
    const options = Array.from({ length: 20 }, (_, index) => `Cabinet ${String.fromCharCode(65 + index)}`);
    const template = await prisma.ticketFormTemplate.create({ data: { name: 'Long list', fields: { create: [
        { fieldKey: 'title', label: 'Title', type: 'TEXT', builtIn: 'TITLE', required: true, sortOrder: 1 },
        { fieldKey: 'cabinet', label: 'Cabinet', type: 'DROPDOWN', options: [...options, 'Cabinet Évreux'], required: true, sortOrder: 2 },
    ] } } });
    await prisma.category.updateMany({ where: { name: 'Software', queueId: queues.it }, data: { templateId: template.id } });
    try {
        const page = await openAs(browser, 'requester', 'fr');
        await page.goto('/tickets/new');
        await expect(page).toHaveTitle(/^Nouveau ticket — /);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        await expect(page.getByRole('complementary').locator('[aria-current="page"]')).toHaveText('Nouveau ticket');
        await page.getByRole('combobox', { name: 'Catégorie' }).click();
        await page.getByRole('option', { name: 'Software' }).click();
        // A requester never reads the name of the form.
        await expect(page.getByRole('textbox', { name: /^Titre/ })).toBeVisible();
        await expect(page.locator('main')).not.toContainText('Long list');

        const cabinet = page.getByRole('combobox', { name: /^Cabinet/ });
        await cabinet.click();
        await expect(page.getByRole('option')).toHaveCount(21);
        await page.getByRole('searchbox', { name: 'Rechercher…' }).fill('evre');
        await expect(page.getByRole('option')).toHaveText(['Cabinet Évreux']);
        await expectAccessible(page);
        await page.keyboard.press('Enter');
        await expect(cabinet).toHaveText('Cabinet Évreux');
        await expect(cabinet).toBeFocused();
        const subject = `Cabinet ${Date.now()}`;
        await page.getByRole('textbox', { name: /^Titre/ }).fill(subject);
        await page.getByRole('button', { name: 'Envoyer le ticket' }).click();
        await page.waitForURL(/\/tickets\/(?!new)/);
        expect((await prisma.ticket.findFirstOrThrow({ where: { title: subject } })).submittedFormValues).toMatchObject({ cabinet: 'Cabinet Évreux' });
    } finally {
        await prisma.category.updateMany({ where: { templateId: template.id }, data: { templateId: null } });
    }
});

test('lists and menus of the administration fit small screens and stay reachable', async ({ browser }) => {
    // This covers 39 page loads, each waiting for network idle before measuring the layout.
    test.slow();
    for (const width of [360, 768, 1024]) {
        const page = await openAs(browser, 'superAdmin', 'fr', { width, height: 768 });
        for (const route of ['/dashboard', '/tickets', '/queue', '/statistics', '/help', '/admin/departments', '/admin/categories', '/admin/templates', '/admin/tags', '/admin/users', '/admin/help', '/admin/logs', '/profile']) {
            await page.goto(route);
            await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
            await page.waitForLoadState('networkidle');
            const overflow = await page.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth);
            expect(overflow, `${route} at ${width}px`).toBeLessThanOrEqual(0);
        }
        await page.goto('/admin/users');
        const actions = page.getByRole('button', { name: 'Actions pour Anna Agent' });
        await actions.click();
        await page.getByRole('menuitem', { name: 'Accès aux tickets' }).click();
        await expect(page.getByRole('dialog', { name: 'Accès aux tickets de Anna Agent' })).toBeVisible();
        await page.context().close();
    }
});

test('a request is accepted after switching to a form without a description', async ({ browser }) => {
    const template = await prisma.ticketFormTemplate.create({ data: { name: 'Title only', fields: { create: { fieldKey: 'title', label: 'Title', type: 'TEXT', builtIn: 'TITLE', required: true, visibleTo: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'], editableBy: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'], sortOrder: 10 } } } });
    await prisma.category.updateMany({ where: { name: 'Software', queueId: queues.it }, data: { templateId: template.id } });
    try {
        const page = await openAs(browser, 'requester');
        page.on('dialog', (dialog) => void dialog.accept());
        const choose = async (category: string) => {
            await page.getByRole('combobox', { name: 'Category' }).click();
            await page.getByRole('option', { name: category }).click();
        };
        const subject = `Badge ${Date.now()}`;
        await page.goto('/tickets/new');
        await choose('Hardware');
        const description = page.getByRole('textbox', { name: /^Description/ });
        await description.fill('Typed for the first form.');
        await page.getByRole('textbox', { name: /^Title/ }).fill(subject);

        // Back and forth: text removed with the field does not come back as if it were still filled in.
        await choose('Software');
        await expect(description).toHaveCount(0);
        await choose('Hardware');
        await expect(description).toHaveText('');
        await choose('Software');
        await expect(description).toHaveCount(0);
        await page.getByRole('button', { name: 'Submit Ticket' }).click();
        await expect(page).toHaveURL(/\/tickets\/(?!new)/);
        expect(await prisma.ticket.findFirstOrThrow({ where: { title: subject } })).toMatchObject({ description: null, descriptionRich: null });
    } finally {
        await prisma.category.updateMany({ where: { templateId: template.id }, data: { templateId: null } });
    }
});

test('each role only reaches its own administration, in the interface and the API', async ({ browser }) => {
    const requester = await openAs(browser, 'requester');
    for (const route of ['/admin/settings', '/admin/categories', '/admin/users']) {
        await requester.goto(route);
        await expect(requester).not.toHaveURL(new RegExp(route));
    }
    const category = await prisma.category.findFirstOrThrow({ where: { name: 'Payroll' } });
    const archive = { data: { action: 'archive', ids: [category.id] }, headers: { Origin: origin } };
    const copy = { data: { categoryIds: [category.id], queueIds: [queues.it] }, headers: { Origin: origin } };
    const ticket = (queueId: string, categoryId: string) => ({ data: { title: 'Salary question', description: 'Please check my payslip.', priority: 'NORMAL', queueId, categoryId }, headers: { Origin: origin } });
    expect((await requester.request.post('/api/tickets', ticket(queues.hr, category.id))).status()).toBe(403);
    const own = await prisma.category.findFirstOrThrow({ where: { name: 'Software' } });
    const accepted = await requester.request.post('/api/tickets', ticket(queues.it, own.id));
    expect(accepted.status(), await accepted.text()).toBe(201);
    expect(await (await requester.request.get('/api/categories')).text()).not.toContain('Payroll');

    const admin = await openAs(browser, 'admin');
    await admin.goto('/admin/settings');
    await expect(admin).not.toHaveURL(/admin\/settings/);
    for (const page of [requester, admin]) {
        expect((await page.request.post('/api/categories/bulk', archive)).status()).toBe(403);
        expect((await page.request.post('/api/categories/copy', copy)).status()).toBe(403);
        expect((await page.request.get('/api/settings/mail')).status()).toBe(403);
    }
    expect(await prisma.category.count({ where: { name: 'Payroll', isActive: true } })).toBe(1);
});

test('an agent limited to one category only meets that category', async ({ browser }) => {
    const filed = { Hardware: await fileTicket(browser, 'Hardware request', 'Hardware'), Software: await fileTicket(browser, 'Software request', 'Software') };

    const page = await openAs(browser, 'superAdmin', 'fr');
    await page.goto('/admin/users');
    await page.getByRole('button', { name: 'Accès aux tickets de Anna Agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'Accès aux tickets de Anna Agent' });
    await expect(dialog).toContainText('Aucun département ni catégorie pour le moment.');
    await dialog.getByRole('combobox', { name: 'Accès direct à IT Support' }).click();
    await page.getByRole('option', { name: 'Catégories choisies' }).click();
    // Nothing is chosen yet, so there is nothing to save.
    await expect(dialog.getByRole('button', { name: 'Enregistrer l’accès' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'Software' }).press('Space');
    await expect(dialog.getByRole('region', { name: 'Peut ouvrir les tickets de' })).toContainText('IT Support · Software');
    await expectAccessible(page);
    await dialog.getByRole('button', { name: 'Enregistrer l’accès' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('main')).toContainText('IT Support · Software');

    // The department filter finds people through a category too.
    await page.getByRole('combobox', { name: 'Filtrer par département' }).click();
    await page.getByRole('option', { name: 'Human Resources' }).click();
    await expect(page.getByText('Anna Agent')).toBeHidden();
    await page.getByRole('combobox', { name: 'Filtrer par département' }).click();
    await page.getByRole('option', { name: 'IT Support' }).click();
    await expect(page.getByText('Anna Agent')).toBeVisible();

    const agent = await openAs(browser, 'agent');
    await agent.goto('/tickets?view=all');
    await expect(agent.locator('main')).toContainText('Software request');
    await expect(agent.locator('main')).not.toContainText('Hardware request');
    expect((await agent.request.get(`/api/tickets/${filed.Hardware}`)).status()).toBe(403);
    await agent.goto(`/tickets/${filed.Hardware}`);
    await expect(agent.locator('main')).not.toContainText('Hardware request');
    await agent.goto(`/tickets/${filed.Software}`);
    await expect(agent.getByRole('heading', { name: 'Software request' })).toBeVisible();

    await agent.goto('/tickets/new');
    await expect(agent.getByRole('combobox', { name: 'Department' })).toHaveText('IT Support');
    await agent.getByRole('combobox', { name: 'Category' }).click();
    await expect(agent.getByRole('option')).toHaveText(['Software']);
});

test('the eye on a ticket shows who else is there without moving the buttons', async ({ browser }) => {
    const id = await fileTicket(browser, 'Shared ticket', 'Hardware', 'NORMAL', 'superAdmin');
    const page = await openAs(browser, 'superAdmin');
    await page.goto(`/tickets/${id}`);
    const claim = page.getByRole('button', { name: 'Claim Ticket' });
    await expect(page.getByRole('button', { name: 'Nobody else is viewing this ticket' })).toBeVisible();
    const before = await claim.boundingBox();

    for (const person of [people.agent, people.admin]) {
        const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email: person.email } });
        await prisma.ticketPresence.create({ data: { ticketId: id, userId, lastSeenAt: new Date() } });
    }
    await page.reload();
    const eye = page.getByRole('button', { name: /^Viewing now: .*Anna Agent/ });
    await eye.hover();
    await expect(page.getByRole('dialog')).toContainText('Anna Agent');
    await expect(page.getByRole('dialog')).toContainText('Adam Admin');
    expect(await claim.boundingBox()).toEqual(before);
    // Hovering must not take the cursor away from a reply.
    await expect(eye).not.toBeFocused();
    await page.mouse.move(0, 0);
    await expect(page.getByRole('dialog')).toBeHidden();
    await eye.press('Enter');
    await expect(page.getByRole('dialog')).toContainText('Anna Agent');
});

/** Lets the administrator handle the tickets of IT Support while `action` runs. */
async function withItAdministrator(action: () => Promise<void>) {
    const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email: people.admin.email } });
    const { id } = await prisma.queueMember.create({ data: { queueId: queues.it, userId, role: 'admin' } });
    try { await action(); } finally { await prisma.queueMember.delete({ where: { id } }); }
}

/** What sticks out of the page or out of its own card, which makes a phone scroll sideways. */
async function stickingOut(page: Page): Promise<string[]> {
    return await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const scrollsInside = (element: Element) => {
            for (let parent = element.parentElement; parent && parent !== main; parent = parent.parentElement) if (getComputedStyle(parent).overflowX !== 'visible') return true;
            return false;
        };
        const edge = main.getBoundingClientRect().left + main.clientWidth;
        const found = [...main.querySelectorAll('*')].filter((element) => {
            const box = element.getBoundingClientRect();
            if (!box.width || scrollsInside(element)) return false;
            const card = element.parentElement?.closest('.rounded-xl');
            return box.right > edge + 1 || box.left < 0 || Boolean(card && box.right > card.getBoundingClientRect().right + 1);
        }).map((element) => `${element.tagName.toLowerCase()} "${(element.textContent ?? '').trim().slice(0, 40)}"`);
        return main.scrollWidth > main.clientWidth ? [`the page is ${main.scrollWidth - main.clientWidth}px too wide`, ...found] : found;
    });
}

test('a ticket fits a phone, whatever it contains', async ({ browser }) => {
    const id = await fileTicket(browser, 'Écran', 'Hardware', 'URGENT', 'superAdmin');
    const word = 'Impossibledouvrirlapplicationdecomptabilitedepuislamiseajour';
    const link = `https://intranet.example.com/${'documents/'.repeat(12)}procedure.pdf`;
    const superAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN' } });
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id } });
    const snapshot = ticket.formSchemaSnapshot as { fields: Array<Record<string, unknown>> };
    const field = { ...snapshot.fields[0], id: 'long-answer', fieldKey: 'long_answer', label: `Question ${word}`, type: 'TEXT', builtIn: null, visibleTo: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] };
    await prisma.ticket.update({ where: { id }, data: {
        title: `Panne ${word}`, description: `Voir ${link}`, escalationLevel: 1,
        formSchemaSnapshot: { ...snapshot, fields: [...snapshot.fields, field] } as object, submittedFormValues: { long_answer: link },
        assignments: { create: { userId: superAdmin.id, assignedById: superAdmin.id } },
        timeline: { create: [{ type: 'COMMENT', userId: superAdmin.id, content: link }, { type: 'INTERNAL_NOTE', userId: superAdmin.id, content: word }] },
        attachments: { create: { filename: `${word}.pdf`, mimetype: 'application/pdf', detectedMimetype: 'application/pdf', size: 2048, path: 'missing', sha256: 'x', uploaderId: superAdmin.id } },
    } });
    for (const width of [390, 320]) {
        for (const [person, language] of [['superAdmin', 'fr'], ['superAdmin', 'en']] as const) {
            const phone = await openAs(browser, person, language, { width, height: 800 });
            await phone.goto(`/tickets/${id}`);
            await expect(phone.getByRole('button', { name: language === 'fr' ? 'Réponses enregistrées' : 'Saved replies' })).toBeVisible();
            await phone.getByRole('button', { name: language === 'fr' ? /^Historique/ : /^Timeline|^History/ }).click();
            expect(await stickingOut(phone), `${language}, ${width}px`).toEqual([]);
            await phone.close();
        }
    }
});

test('a form field can be shown in the details of tickets, existing ones included', async ({ browser }) => {
    const template = await prisma.ticketFormTemplate.create({ data: { name: 'Cabinet request', fields: { create: [
        { fieldKey: 'title', label: 'Title', type: 'TEXT', builtIn: 'TITLE', required: true, sortOrder: 10 },
        { fieldKey: 'cabinet', label: 'Cabinet', type: 'TEXT', sortOrder: 20 },
        { fieldKey: 'reason', label: 'Reason', type: 'TEXTAREA', sortOrder: 30 },
    ] } } });
    const category = await prisma.category.create({ data: { name: 'Cabinets', queueId: queues.it, templateId: template.id } });
    const requester = await openAs(browser, 'requester');
    const response = await requester.request.post('/api/tickets', { data: { queueId: queues.it, categoryId: category.id, values: { title: 'Door stuck', cabinet: 'Cabinet B12', reason: 'It does not open.' } }, headers: { Origin: origin } });
    expect(response.status(), await response.text()).toBe(201);
    const { id } = await response.json();
    const staff = await openAs(browser, 'superAdmin');
    const card = (page: Page, title: string) => page.locator('main .rounded-xl').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

    await staff.goto(`/tickets/${id}`);
    // The form gives its name to the answers; its version is only shown on hover.
    await expect(card(staff, 'Cabinet request')).toContainText('Cabinet B12');
    await expect(card(staff, 'Details')).not.toContainText('Cabinet B12');
    await expect(staff.locator('main')).not.toContainText(/Cabinet request v1|version 1/i);
    await expect(card(staff, 'Details').getByTitle('Cabinet request · Version 1')).toHaveText('Cabinet request');

    await staff.goto('/admin/templates');
    await staff.getByRole('button', { name: 'Edit: Cabinet request' }).click();
    await staff.getByRole('button', { name: 'Edit Reason' }).click();
    await expect(staff.getByRole('switch', { name: 'Show in ticket details' })).toHaveCount(0);
    await staff.getByRole('button', { name: 'Cancel' }).last().click();
    await staff.getByRole('button', { name: 'Edit Cabinet' }).click();
    await staff.getByRole('switch', { name: 'Show in ticket details' }).click();
    await staff.getByRole('button', { name: 'Apply changes' }).click();
    await staff.getByRole('button', { name: 'Save template' }).click();
    await expect.poll(() => prisma.ticketFormTemplateField.count({ where: { templateId: template.id, showInDetails: true } })).toBe(1);

    for (const page of [staff, requester]) {
        await page.goto(`/tickets/${id}`);
        await expect(card(page, 'Details')).toContainText('Cabinet B12');
        // Requesters do not read the name of the form.
        const answers = page === staff ? 'Cabinet request' : 'Form answers';
        await expect(card(page, answers)).not.toContainText('Cabinet B12');
        await expect(card(page, answers)).toContainText('It does not open.');
        await page.goto('/tickets?search=Door+stuck');
        await page.getByRole('link', { name: 'Door stuck', exact: true }).hover();
        const preview = page.getByRole('dialog', { name: 'Ticket preview' });
        await expect(preview.getByRole('definition')).toHaveText('Cabinet B12');
        await expect(preview).not.toContainText('It does not open.');
    }
    // Other tests count the categories of this department.
    await prisma.ticket.delete({ where: { id } });
    await prisma.category.delete({ where: { id: category.id } });
});

test('leaving a ticket by any way is reported at once to the others', async ({ browser }) => {
    // The others ask every five seconds, and this waits for them six times.
    test.setTimeout(60_000);
    const id = await fileTicket(browser, 'Watched ticket', 'Software', 'NORMAL', 'superAdmin');
    const staff = await openAs(browser, 'superAdmin');
    await staff.goto(`/tickets/${id}`);
    const nobody = staff.getByRole('button', { name: 'Nobody else is viewing this ticket' });
    const watched = staff.getByRole('button', { name: 'Viewing now: Adam Admin' });
    await expect(nobody).toBeVisible();

    const colleague = await openAs(browser, 'admin');
    // The sidebar loads a new document, which never runs the page's own cleanup.
    const ways: Array<() => Promise<unknown>> = [
        () => colleague.getByRole('complementary').getByRole('link', { name: 'Dashboard' }).click(),
        () => colleague.getByRole('link', { name: 'Back to tickets' }).click(),
        () => colleague.close(),
    ];
    await withItAdministrator(async () => {
        for (const leave of ways) {
            await colleague.goto(`/tickets/${id}`);
            await expect(watched).toBeVisible({ timeout: 8_000 });
            await leave();
            await expect(nobody).toBeVisible({ timeout: 8_000 });
        }
    });
});

test('signing out leaves the ticket too', async ({ browser }) => {
    const id = await fileTicket(browser, 'Signed out', 'Software', 'NORMAL', 'superAdmin');
    const context = await browser.newContext({ baseURL: origin });
    const page = await context.newPage();
    await prisma.user.update({ where: { email: people.admin.email }, data: { preferredLanguage: 'en', languageChosenAt: new Date() } });
    await signIn(page, people.admin.email);
    const present = () => prisma.ticketPresence.count({ where: { ticketId: id } });
    await withItAdministrator(async () => {
        await page.goto(`/tickets/${id}`);
        await expect.poll(present).toBe(1);
        await page.getByRole('button', { name: /Adam Admin/ }).first().click();
        await page.getByRole('menuitem', { name: 'Sign out' }).click();
        await expect(page).toHaveURL(/signin/);
        await expect.poll(present).toBe(0);
    });
});

test('table headings cycle through both directions and restore the default without a marker', async ({ browser }) => {
    const page = await openAs(browser, 'superAdmin');
    for (const [path, label, first] of [
        ['/dashboard', 'Title', 'ascending'],
        ['/tickets', 'Created', 'descending'],
        ['/admin/departments', 'Department', 'ascending'],
        ['/admin/logs', 'Date', 'descending'],
        ['/admin/logs?view=email', 'Event', 'ascending'],
        ['/statistics/agents', 'Agent', 'ascending'],
    ]) {
        await page.goto(path);
        const button = page.getByRole('button', { name: 'Sort ' + label, exact: true });
        const heading = page.getByRole('columnheader').filter({ has: button });
        await expect(button).toBeVisible();
        await expect(page.locator('th[aria-sort]')).toHaveCount(0);
        await button.click();
        await expect(heading).toHaveAttribute('aria-sort', first);
        await button.click();
        await expect(heading).toHaveAttribute('aria-sort', first === 'ascending' ? 'descending' : 'ascending');
        await button.press('Enter');
        await expect(page.locator('th[aria-sort]')).toHaveCount(0);
        await expect(button.locator('svg')).toHaveCount(0);
    }
});

test('a list keeps its filters and order when a ticket is opened, on every way back', async ({ browser }) => {
    const id = await fileTicket(browser, 'Zebra printer', 'Network', 'URGENT', 'superAdmin');
    await fileTicket(browser, 'Alpha printer', 'Network', 'URGENT', 'superAdmin');
    await fileTicket(browser, 'Calm printer', 'Network', 'LOW', 'superAdmin');
    const page = await openAs(browser, 'superAdmin');
    const titles = () => page.locator('tbody a').allInnerTexts();
    await page.goto('/queue');
    await page.getByRole('button', { name: 'Filter by Priority' }).click();
    await page.getByRole('checkbox', { name: 'Urgent' }).check();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Filter by Title' }).click();
    await page.getByRole('searchbox', { name: 'Title contains' }).fill('printer');
    await expect(page).toHaveURL(/title=printer/);
    await page.keyboard.press('Escape');
    // One press orders by the column, the next one reverses it.
    await page.getByRole('button', { name: 'Sort Title' }).click();
    await expect.poll(titles).toEqual(['Alpha printer', 'Zebra printer']);
    await page.getByRole('button', { name: 'Sort Title' }).click();
    await expect.poll(titles).toEqual(['Zebra printer', 'Alpha printer']);
    await expect(page.getByRole('columnheader', { name: /Title/ })).toHaveAttribute('aria-sort', 'descending');
    const { search } = new URL(page.url());
    // Day, hour and minute.
    await expect(page.locator('tbody tr').first()).toContainText(/\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}/);
    await expectAccessible(page);

    const open = async () => { await page.getByRole('link', { name: 'Zebra printer' }).click(); await expect(page).toHaveURL(new RegExp(id)); };
    const expectList = async () => {
        await expect(page).toHaveURL(`${origin}/queue${search}`);
        await expect.poll(titles).toEqual(['Zebra printer', 'Alpha printer']);
    };
    await open();
    await page.getByRole('link', { name: 'Back to tickets' }).click();
    await expectList();
    await open();
    await page.goBack();
    await expectList();
    await open();
    await page.getByRole('complementary').getByRole('link', { name: 'Department Inbox' }).click();
    await expectList();

    // The third press clears only the explicit sort, including after navigating away.
    await page.getByRole('button', { name: 'Sort Title' }).click();
    await expect(page).not.toHaveURL(/[?&](sort|direction)=/);
    await expect(page).toHaveURL(/title=printer/);
    await expect(page).toHaveURL(/priority=URGENT/);
    await expect.poll(titles).toEqual(['Alpha printer', 'Zebra printer']);

    await page.getByRole('button', { name: 'Reset filters' }).first().click();
    await expect(page).not.toHaveURL(/priority=/);
    await page.reload();
    await expect(page.locator('main')).toContainText('Calm printer');

    // The calendar applies a period once both days are chosen, in any order, also with the keyboard.
    await page.getByRole('button', { name: 'Filter by Created' }).click();
    await expectAccessible(page);
    const day = (offset: number) => { const date = new Date(); date.setDate(date.getDate() + offset); return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-'); };
    await page.locator(`[data-day="${day(0)}"]`).click();
    expect(page.url()).not.toContain('from=');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator(`[data-day="${day(-7)}"]`)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`from=${day(-7)}&to=${day(0)}`));
    await expect(page.locator('main')).toContainText('Calm printer');
    const urgent = page.getByRole('group', { name: 'Quick filters' }).getByRole('button', { name: 'Urgent or high' });
    await urgent.click();
    await expect(page).toHaveURL(/priority=HIGH%2CURGENT.*from=/);
    await expect(page.locator('main')).not.toContainText('Calm printer');
    await expect(urgent).toHaveAttribute('aria-pressed', 'true');
    await urgent.click();
    await expect(page.locator('main')).toContainText('Calm printer');

    // On a phone a ticket is a card, and one window holds every filter.
    const phone = await openAs(browser, 'superAdmin', 'en', { width: 390, height: 800 });
    await phone.goto('/tickets?view=all&search=printer&sort=title&direction=asc');
    await expect(phone.getByRole('columnheader')).toHaveCount(0);
    await phone.getByRole('button', { name: /^Filters/ }).click();
    await phone.getByRole('checkbox', { name: 'Low' }).check();
    await phone.getByRole('combobox', { name: 'Order by' }).click();
    await phone.getByRole('option', { name: 'Default order' }).click();
    await expect(phone).not.toHaveURL(/[?&](sort|direction)=/);
    await expectAccessible(phone);
    await phone.getByRole('button', { name: 'Show 1 ticket' }).click();
    await expect(phone.getByRole('link', { name: 'Calm printer' })).toBeVisible();
    await expect(phone.getByRole('link', { name: 'Zebra printer' })).toHaveCount(0);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('a team lets a requester read and answer a colleague ticket, as its requester chose', async ({ browser }) => {
    const staff = await openAs(browser, 'superAdmin');
    await staff.goto('/admin/users');
    await expect(staff.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
    await expect(staff.getByRole('navigation', { name: 'Users and teams' })).toHaveCount(0);
    const colleague = await prisma.user.create({ data: { name: 'Casey Colleague', email: 'casey@example.test', normalizedEmail: 'casey@example.test', role: 'USER' } });
    const requester = await prisma.user.findFirstOrThrow({ where: { email: people.requester.email } });
    const source = await prisma.ticket.findUniqueOrThrow({ where: { id: await fileTicket(browser, 'Invoice form', 'Software', 'NORMAL', 'superAdmin') } });
    await staff.goto('/admin/settings?tab=features');
    await staff.getByRole('switch', { name: 'Teams' }).click();
    await expect(staff.getByRole('switch', { name: 'Teams' })).toBeChecked();

    await staff.goto('/admin/users');
    await staff.getByRole('navigation', { name: 'Users and teams' }).getByRole('link', { name: 'Teams' }).click();
    await staff.getByRole('button', { name: 'Create team' }).click();
    const dialog = staff.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('Finance');
    for (const email of [colleague.email, requester.email]) {
        await dialog.getByRole('searchbox', { name: 'Add people' }).fill(email);
        await dialog.getByRole('button', { name: new RegExp(email) }).click();
    }
    await dialog.getByRole('combobox', { name: `Right of ${requester.name}` }).click();
    await staff.getByRole('option', { name: 'Sees and replies' }).click();
    await dialog.getByRole('button', { name: 'Departments whose tickets are shared' }).click();
    await dialog.getByRole('option', { name: 'IT Support' }).click();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog.getByText(`${requester.name} can see the tickets shared with this team.`)).toBeVisible();
    await expectAccessible(staff);
    await dialog.getByRole('button', { name: 'Create team' }).click();
    await expect(staff.getByRole('cell', { name: requester.name })).toBeVisible();

    const team = await prisma.team.findFirstOrThrow({ where: { name: 'Finance' } });
    const copy = async (name: string, shared: boolean) => prisma.ticket.create({ data: {
        key: `TEAM-${name}`, title: `${name} invoice`, description: 'Body', queueId: queues.it, requesterId: colleague.id, resolvedTemplateId: source.resolvedTemplateId, resolvedTemplateVersion: source.resolvedTemplateVersion,
        formSchemaSnapshot: source.formSchemaSnapshot as Prisma.InputJsonValue, submittedFormValues: {}, teamShares: { create: { teamId: team.id, shared } },
    } });
    const [shared, kept] = [await copy('Shared', true), await copy('Private', false)];
    const page = await openAs(browser, 'requester');
    await page.goto('/tickets');
    await expect(page.getByRole('link', { name: 'Shared invoice' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'My team' }).click();
    await expect(page.getByRole('link', { name: 'Shared invoice' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Private invoice' })).toHaveCount(0);
    expect((await page.request.get(`/api/tickets/${kept.id}`)).status()).toBe(403);
    await page.getByRole('link', { name: 'Shared invoice' }).click();
    await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
    for (const name of ['Withdraw', 'Reopen', 'Claim Ticket', 'Remind me']) await expect(page.getByRole('button', { name })).toHaveCount(0);
    await page.getByRole('textbox', { name: 'Reply' }).fill('I can confirm this invoice.');
    await page.getByRole('button', { name: 'Send Reply' }).click();
    await expect(page.locator('[data-conversation-author="self"]')).toContainText('I can confirm this invoice.');
    const unfollow = page.getByRole('button', { name: 'Unfollow', exact: true });
    await expect(unfollow).toBeVisible();
    await unfollow.click();
    await page.getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(unfollow).toBeVisible();
    await expectAccessible(page);

    // The final message visibility, not the team right, controls newly claimed attachments.
    const addReplyFile = async (filename: string, isInternal: boolean) => {
        const headers = { Origin: origin };
        const upload = await staff.request.post('/api/upload', {
            headers,
            multipart: { file: { name: filename, mimeType: 'text/plain', buffer: Buffer.from(filename) } },
        });
        expect(upload.ok(), await upload.text()).toBe(true);
        const { temporaryId } = await upload.json();
        expect((await page.request.get(`/api/upload/${temporaryId}`)).status()).toBe(404);
        const response = await staff.request.post(`/api/tickets/${shared.id}/comments`, {
            headers,
            data: { content: filename, isInternal, temporaryAttachmentIds: [temporaryId] },
        });
        expect(response.status(), await response.text()).toBe(201);
        return prisma.attachment.findUniqueOrThrow({ where: { id: temporaryId } });
    };
    const publicFile = await addReplyFile('team-public.txt', false);
    const internalFile = await addReplyFile('team-confidential.txt', true);
    expect(publicFile.isInternal).toBe(false);
    expect(internalFile.isInternal).toBe(true);
    const expectTeamFilesPrivate = async () => {
        const response = await page.request.get(`/api/tickets/${shared.id}`);
        expect(response.status()).toBe(200);
        const ticket = await response.json();
        expect(ticket.attachments.map(({ id }: { id: string }) => id)).toContain(publicFile.id);
        expect(JSON.stringify(ticket)).not.toContain(internalFile.id);
        expect(JSON.stringify(ticket)).not.toContain('team-confidential.txt');
        expect((await page.request.get(`/api/upload/${publicFile.id}`)).status()).toBe(200);
        for (const suffix of ['', '/preview?size=large']) {
            expect((await page.request.get(`/api/upload/${internalFile.id}${suffix}`)).status()).toBe(403);
        }
    };
    await expectTeamFilesPrivate(); // REPLY

    // Lowering the right takes effect on the open page, then turning teams off closes the ticket.
    await prisma.teamMember.update({ where: { teamId_userId: { teamId: team.id, userId: requester.id } }, data: { access: 'READ' } });
    await page.reload();
    await expect(page.getByText(/You can read this ticket because it is shared with your team/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send Reply' })).toHaveCount(0);
    await expectTeamFilesPrivate(); // READ
    await staff.goto('/admin/settings?tab=features');
    await staff.getByRole('switch', { name: 'Teams' }).click();
    await expect.poll(async () => (await page.request.get(`/api/tickets/${shared.id}`)).status()).toBe(403);
    await page.goto('/tickets?view=team');
    await expect(page.getByRole('tab', { name: 'My team' })).toHaveCount(0);
    await expect(page).not.toHaveURL(/view=team/);
    await prisma.ticket.deleteMany({ where: { id: { in: [shared.id, kept.id] } } });
    await prisma.team.deleteMany({});
    await prisma.user.delete({ where: { id: colleague.id } });
});

test('requesters have no statistics, and the project links can be hidden from them', async ({ browser }) => {
    const page = await openAs(browser, 'requester');
    const navigation = page.getByRole('complementary');
    await page.goto('/dashboard');
    await expect(navigation.getByRole('link', { name: 'Help Center' })).toBeVisible();
    await expect(navigation.getByRole('link', { name: 'Statistics' })).toHaveCount(0);
    await page.goto('/statistics');
    await expect(page).toHaveURL(/\/profile$/);
    expect((await page.request.get('/api/statistics?days=30')).status()).toBe(403);
    await expect(navigation.getByRole('link', { name: 'Built by xHydra' })).toBeVisible();

    const staff = await openAs(browser, 'superAdmin');
    await staff.goto('/admin/settings?tab=branding');
    await staff.getByRole('combobox', { name: 'xHydra and GitHub links' }).click();
    await staff.getByRole('option', { name: 'Hidden from requesters' }).click();
    await expectAccessible(staff);
    await staff.getByRole('button', { name: 'Save branding' }).click();
    await expect.poll(async () => (await (await staff.request.get('/api/branding/admin')).json()).projectLinks).toBe('staff');
    await page.goto('/dashboard');
    await expect(navigation.getByRole('link', { name: 'Help Center' })).toBeVisible();
    await expect(navigation.getByRole('link', { name: /xHydra|GitHub/ })).toHaveCount(0);
    const checkBrand = async (viewer: Page) => {
        const sidebar = viewer.getByRole('complementary');
        const link = sidebar.locator('a[href="https://xhydra.fr"]');
        await expect(link).toBeVisible();
        await expect(link).toHaveText('CompDesk');
        await expect(sidebar).not.toContainText(/xHydra|GitHub|v\d|Open source|MIT/);
    };
    await checkBrand(page);
    await staff.reload();
    await expect(staff.getByRole('complementary').getByRole('link', { name: 'Built by xHydra' })).toBeVisible();
    const visitor = await (await browser.newContext({ baseURL: origin })).newPage();
    await visitor.goto('/auth/signin');
    await expect(visitor.locator('#email')).toBeVisible();
    await expect(visitor.getByRole('link', { name: 'xHydra' })).toHaveCount(0);
    await expect(visitor.locator('a[href="https://xhydra.fr"]')).toHaveText('CompDesk');

    await staff.getByRole('combobox', { name: 'xHydra and GitHub links' }).click();
    await staff.getByRole('option', { name: 'Hidden from everyone' }).click();
    await staff.getByRole('button', { name: 'Save branding' }).click();
    await expect.poll(async () => (await (await staff.request.get('/api/branding/admin')).json()).projectLinks).toBe('nobody');
    await staff.reload();
    await checkBrand(staff);
});

test('an upgraded installation keeps its statuses until a Super Admin switches to the five standard ones', async ({ browser }) => {
    // This database never chose its statuses, like one upgraded from an earlier version.
    const staff = await openAs(browser, 'superAdmin', 'fr');
    const claim = staff.getByRole('button', { name: 'Prendre en charge' });
    const options = async () => {
        await staff.getByRole('combobox', { name: 'Statut' }).click();
        const names = await staff.getByRole('option').allInnerTexts();
        await staff.keyboard.press('Escape');
        return names;
    };
    const id = await fileTicket(browser, 'Keyboard', 'Hardware');
    const status = async () => (await prisma.ticket.findUniqueOrThrow({ where: { id } })).status;
    await staff.goto(`/tickets/${id}`);
    expect(await options()).toEqual(['Nouveau', 'Ouvert', 'En attente de l’utilisateur', 'En attente de l’agent', 'Résolu', 'Fermé']);
    await claim.click();
    await expect(claim).toHaveCount(0);
    expect(await status()).toBe('NEW');
    await staff.getByRole('button', { name: 'Attribué · Me retirer' }).click();
    await expect(claim).toBeVisible();

    await staff.goto('/admin/settings?tab=statuses');
    await expect(staff.getByRole('radio', { name: /Statuts des versions précédentes/ })).toBeChecked();
    await staff.getByRole('radio', { name: /Cinq statuts/ }).check();
    await expectAccessible(staff);
    await staff.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(staff.getByText('Statuts enregistrés').first()).toBeVisible();
    try {
        // Switching modifies no ticket; the new rules apply from the next action.
        expect(await status()).toBe('NEW');
        await staff.goto(`/tickets/${id}`);
        expect(await options()).toEqual(['Nouveau', 'En cours (Attribué)', 'En attente', 'Résolu', 'Clos']);
        await claim.click();
        await expect(staff.getByRole('combobox', { name: 'Statut' })).toHaveText('En cours (Attribué)');
        expect(await status()).toBe('OPEN');
        const choose = async (name: string) => {
            await staff.getByRole('combobox', { name: 'Statut' }).click();
            await staff.getByRole('option', { name, exact: true }).click();
            await expect(staff.getByRole('combobox', { name: 'Statut' })).toHaveText(name);
        };
        await choose('Résolu');
        await expectAccessible(staff);

        // The requester reopens a resolved ticket, but not a closed one.
        const requester = await openAs(browser, 'requester', 'fr');
        await requester.goto(`/tickets/${id}`);
        await requester.getByRole('button', { name: 'Rouvrir' }).click();
        await expect.poll(status).toBe('OPEN');
        await staff.reload();
        await choose('Clos');
        await requester.reload();
        await expect(requester.getByText('Clos', { exact: true }).first()).toBeVisible();
        await expect(requester.getByRole('button', { name: 'Rouvrir' })).toHaveCount(0);
        const { version } = await prisma.ticket.findUniqueOrThrow({ where: { id } });
        expect((await requester.request.patch(`/api/tickets/${id}`, { data: { status: 'OPEN', expectedVersion: version }, headers: { Origin: origin } })).status()).toBe(400);
        await staff.getByRole('button', { name: 'Rouvrir' }).click();
        await expect.poll(status).toBe('OPEN');

        // The dashboard counts new tickets and tickets in progress apart; their cards filter the table below them.
        await staff.goto('/dashboard');
        const [fresh, started] = await Promise.all((['NEW', 'OPEN'] as const).map((value) => prisma.ticket.count({ where: { status: value } })));
        await expect(staff.getByRole('button', { name: `Nouveaux ${fresh}` })).toBeVisible();
        const card = staff.getByRole('button', { name: `En cours ${started}` });
        await card.click();
        await expect(staff).toHaveURL(/\/dashboard\?status=OPEN$/);
        await expect(card).toHaveAttribute('aria-pressed', 'true');
        await expect(staff.getByRole('table')).toContainText('Keyboard');
        await expect(staff.getByRole('table')).not.toContainText('Nouveau');
        await expect(staff.getByRole('link', { name: 'Tout afficher' })).toHaveAttribute('href', '/tickets?view=all&status=OPEN');
        await card.click();
        await expect(staff).toHaveURL(/\/dashboard$/);
        await expect(staff.getByRole('button', { name: /^Urgents? \d/ })).toHaveCount(0);

        await staff.goto('/tickets?view=all&status=PENDING_AGENT');
        await staff.getByRole('button', { name: /^Filtrer par Statut/ }).click();
        await expect(staff.getByRole('checkbox', { name: 'En attente' })).toBeChecked();
        await expect(staff.getByRole('checkbox', { checked: true })).toHaveCount(1);
    } finally {
        await prisma.appSetting.deleteMany({ where: { key: 'ticket_statuses' } });
    }
});

test('organizations appear only once enabled, and departments move after a review', async ({ browser }) => {
    const page = await openAs(browser, 'superAdmin');
    await page.goto('/admin/settings?tab=features');
    const navigation = page.getByRole('complementary');
    await expect(navigation.getByRole('link', { name: 'Departments' })).toBeVisible();
    await expect(navigation.getByRole('link', { name: 'Organizations' })).toBeHidden();
    const toggle = page.getByRole('switch', { name: 'Organizations' });
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
    await navigation.getByRole('link', { name: 'Organizations' }).click();

    await page.getByRole('button', { name: 'Create organization' }).click();
    const creator = page.getByRole('dialog', { name: 'Create organization' });
    await creator.getByLabel('Name').fill('North branch');
    await creator.getByRole('button', { name: 'Create organization' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit organization' });
    await editor.getByText('Choose departments').click();
    await page.getByRole('option', { name: 'Human Resources' }).click();
    await page.keyboard.press('Escape');
    await editor.getByText('Choose administrators').click();
    await page.getByRole('option', { name: /Adam Admin/ }).click();
    await page.keyboard.press('Escape');
    await editor.getByRole('button', { name: 'Save organization' }).click();
    const review = page.getByRole('alertdialog', { name: 'Move these departments?' });
    await expect(review).toContainText('Becomes administrator: Adam Admin');
    expect(await prisma.queue.count({ where: { organizationId: { not: null } } })).toBe(0);
    await expectAccessible(page);
    await review.getByRole('button', { name: 'Move departments' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'North branch' })).toContainText('Human Resources');
    await expectAccessible(page);

    const admin = await openAs(browser, 'admin');
    await admin.goto('/admin/categories');
    await expect(admin.getByRole('region', { name: 'Human Resources' })).toBeVisible();
    await expect(admin.getByRole('region', { name: 'IT Support' })).toBeHidden();
    await admin.goto('/admin/organizations');
    await expect(admin).not.toHaveURL(/organizations/);

    // Still in use, so it stays on.
    await page.goto('/admin/settings?tab=features');
    await expect(page.getByRole('switch', { name: 'Organizations' })).toBeChecked();
    await page.getByRole('switch', { name: 'Organizations' }).press('Space');
    await expect(page.getByRole('listitem').filter({ hasText: 'Remove every department and administrator from your organizations' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('switch', { name: 'Organizations' })).toBeChecked();
});

test('categories are searched, selected with the keyboard, archived and copied as separate objects', async ({ browser }) => {
    const page = await openAs(browser, 'superAdmin', 'fr');
    await page.goto('/admin/categories');
    const support = page.getByRole('region', { name: 'IT Support' });
    await expect(support.getByRole('listitem')).toHaveCount(3);
    await expectAccessible(page);

    const toggle = support.getByRole('button', { name: /IT Support/ });
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(support.getByRole('listitem')).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Rechercher une catégorie…' }).fill('soft');
    await expect(support.getByRole('listitem')).toHaveCount(1);
    await page.getByRole('searchbox', { name: 'Rechercher une catégorie…' }).fill('');
    await toggle.press('Enter');

    await support.getByRole('checkbox', { name: 'Sélectionner Network' }).press('Space');
    const bulk = page.getByRole('region', { name: 'Actions groupées' });
    await bulk.getByRole('button', { name: 'Archiver' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Archiver' }).click();
    await expect.poll(() => prisma.category.count({ where: { name: 'Network', isActive: false } })).toBe(1);
    await expect(bulk.getByRole('button', { name: 'Restaurer' }).or(support.getByRole('listitem').first())).toBeVisible();

    if (await bulk.isVisible()) await bulk.getByRole('button', { name: 'Effacer la sélection' }).click();
    await support.getByRole('checkbox', { name: 'Sélectionner Hardware' }).check();
    await bulk.getByRole('button', { name: 'Copier vers des départements' }).click();
    const dialog = page.getByRole('dialog', { name: 'Copier des catégories vers des départements' });
    await dialog.getByText('Choisir des départements').click();
    await page.getByRole('option', { name: 'Human Resources' }).click();
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Créer 1 catégorie' }).click();
    await expect(page.getByRole('region', { name: 'Human Resources' }).getByText('Hardware')).toBeVisible();
    const copies = await prisma.category.findMany({ where: { name: 'Hardware' } });
    expect(new Set(copies.map((category) => category.queueId))).toEqual(new Set([queues.it, queues.hr]));
});

test('ticket filters and role options read in French', async ({ browser }) => {
    await fileTicket(browser, 'Imprimante en panne', 'Hardware', 'HIGH', 'superAdmin');
    const page = await openAs(browser, 'superAdmin', 'fr');
    await page.goto('/tickets?view=all');
    await page.getByRole('button', { name: 'Filtrer par Priorité' }).click();
    const menu = page.getByRole('dialog', { name: 'Filtrer par Priorité' });
    await expect(menu.locator('label')).toHaveText(['Urgente', 'Haute', 'Normale', 'Faible']);
    await menu.getByRole('checkbox', { name: 'Haute' }).check();
    await expect(page).toHaveURL(/priority=HIGH/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Filtrer par Priorité (filtre appliqué)' })).toBeVisible();
    await expect(page.locator('main')).toContainText('Imprimante en panne');
    await expect(page.locator('main')).not.toContainText(/\b(HIGH|NORMAL|URGENT|S[1-4]|PENDING_USER|SUPER_ADMIN)\b/);
    await page.goto('/admin/users');
    await expect(page.locator('main')).toContainText('Super administrateur');
    await expectAccessible(page);
});

test('settings keep deep links and unsaved edits, and fit a phone', async ({ browser }) => {
    const page = await openAs(browser, 'superAdmin', 'fr');
    await page.goto('/admin/settings?tab=levels');
    const sections = page.getByRole('navigation', { name: 'Sections des paramètres' });
    await expect(sections.getByRole('link', { name: 'Priorité et gravité' })).toHaveAttribute('aria-current', 'page');

    await page.getByRole('button', { name: /Modifier la couleur de Urgente/ }).click();
    await page.getByRole('group', { name: 'Urgente' }).getByText('Violet').click();
    await page.keyboard.press('Escape');
    await sections.getByRole('link', { name: 'Envoi des e-mails' }).click();
    await expect(page).toHaveURL(/tab=smtp/);
    await page.goBack();
    await expect(page.getByRole('button', { name: /Modifier la couleur de Urgente. Couleur actuelle : Violet/ })).toBeVisible();
    await page.getByRole('button', { name: 'Enregistrer les couleurs' }).click();
    await expect.poll(async () => (await prisma.appSetting.findUnique({ where: { key: 'ticket_level_colors' } }))?.value ?? '').toContain('violet');
    await expectAccessible(page);

    const phone = await openAs(browser, 'superAdmin', 'fr', { width: 390, height: 800 });
    for (const tab of ['branding', 'smtp', 'sso']) {
        await phone.goto(`/admin/settings?tab=${tab}`);
        await expect(phone.getByRole('combobox', { name: 'Section des paramètres' })).toHaveValue(tab);
        expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
    await phone.getByRole('combobox', { name: 'Section des paramètres' }).selectOption('updates');
    await expect(phone).toHaveURL(/tab=updates/);
});

test('a ticket form can still claim its temporary attachment', async ({ browser }) => {
    const requester = await openAs(browser, 'requester');
    const category = await prisma.category.findFirstOrThrow({ where: { name: 'Hardware', queueId: queues.it } });
    const headers = { Origin: origin };
    const file = { name: 'printer.txt', mimeType: 'text/plain', buffer: Buffer.from('Printer details') };
    const upload = await requester.request.post('/api/upload', { headers, multipart: { file } });
    expect(upload.ok()).toBe(true);
    const temporary = await upload.json();
    const ticket = await requester.request.post('/api/tickets', {
        headers,
        data: { queueId: queues.it, categoryId: category.id, title: 'Printer attachment', description: 'Details attached', priority: 'NORMAL', attachments: [temporary] },
    });
    expect(ticket.status(), await ticket.text()).toBe(201);
    const { id } = await ticket.json();
    const saved = await prisma.attachment.findFirstOrThrow({ where: { ticketId: id } });
    expect(saved.isInternal).toBe(false);
    expect(await (await requester.request.get(`/api/upload/${saved.id}`)).text()).toBe('Printer details');
});

test('a rejected reply leaves no public file and the owner can retry as an internal note', async ({ browser }) => {
    const id = await fileTicket(browser, `Retry note ${Date.now()}`, 'Hardware');
    const staff = await openAs(browser, 'superAdmin');
    const requester = await openAs(browser, 'requester');
    const headers = { Origin: origin };
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#456789' } }).png().toBuffer();
    const upload = await staff.request.post('/api/upload', { headers, multipart: { file: { name: 'retry.png', mimeType: 'image/png', buffer: png } } });
    expect(upload.ok()).toBe(true);
    const { temporaryId } = await upload.json();
    expect(temporaryId).toBeTruthy();
    const url = `/api/tickets/${id}/comments`;
    const draft = { content: 'Retry', isInternal: false, temporaryAttachmentIds: [temporaryId] };
    expect((await requester.request.post(url, { headers, data: draft })).status()).toBe(400);
    const rich = { type: 'doc', content: [{ type: 'image', attrs: { attachmentId: '00000000-0000-4000-8000-000000000001', alt: 'Unavailable' } }] };
    expect((await staff.request.post(url, { headers, data: { ...draft, rich } })).status()).toBe(400);
    expect(await prisma.attachment.count({ where: { ticketId: id } })).toBe(0);
    expect((await requester.request.get(`/api/upload/${temporaryId}`)).status()).toBe(404);
    expect((await staff.request.post(url, { headers, data: { ...draft, isInternal: true } })).status()).toBe(201);
    expect((await staff.request.post(url, { headers, data: draft })).status()).toBe(400);
    expect(await prisma.attachment.findMany({ where: { ticketId: id }, select: { isInternal: true } })).toEqual([{ isInternal: true }]);
    expect(await prisma.timelineEvent.count({ where: { ticketId: id, type: 'COMMENT' } })).toBe(0);
});

test('opening a notification clears only its dot and persists after navigation and reload', async ({ browser }) => {
    const ticketId = await fileTicket(browser, 'Unread notifications', 'Hardware');
    const { requesterId } = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    const author = await prisma.user.findUniqueOrThrow({ where: { email: people.superAdmin.email } });
    const page = await openAs(browser, 'requester');
    expect((await page.request.post('/api/notifications', { headers: { Origin: origin } })).ok()).toBe(true);
    await prisma.timelineEvent.createMany({
        data: ['First response', 'Second response'].map(content => ({ ticketId, userId: author.id, type: 'COMMENT' as const, content })),
    });
    await prisma.ticketReminder.create({ data: {
        ticketId, userId: requesterId, note: 'Follow up tomorrow', status: 'DELIVERED', scheduledAt: new Date(), deliveredAt: new Date(),
    } });
    await page.goto('/dashboard');
    const bell = page.getByRole('button', { name: 'Notifications', exact: true });
    const unread = page.getByRole('img', { name: 'Unread' });
    const header = page.getByRole('heading', { name: 'Notifications', exact: true }).locator('..');
    const link = (text: string) => page.getByRole('link').filter({ hasText: text });
    await bell.click();
    await expect(unread).toHaveCount(3);
    await expect(header.getByText('3', { exact: true })).toBeVisible();
    await link('First response').click();
    await expect(page).toHaveURL(new RegExp(`/tickets/${ticketId}$`));
    await bell.click();
    await expect(unread).toHaveCount(2);
    await expect(header.getByText('2', { exact: true })).toBeVisible();
    await expect(link('First response')).toBeVisible();
    await expect(link('First response').getByRole('img', { name: 'Unread' })).toHaveCount(0);
    const saved = page.waitForResponse(r => r.url().endsWith('/api/notifications') && r.request().method() === 'PATCH' && r.request().postDataJSON().kind === 'reminder');
    await link('Follow up tomorrow').press('Enter');
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await bell.click();
    await expect(unread).toHaveCount(1);
    await expect(header.getByText('1', { exact: true })).toBeVisible();
    await expect(link('Second response').getByRole('img', { name: 'Unread' })).toBeVisible();
    const markedAll = page.waitForResponse(r => r.url().endsWith('/api/notifications') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Mark all as read' }).click();
    expect((await markedAll).ok()).toBe(true);
    await expect(unread).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);
});

test('conversation separates incoming replies, quoted answers and private notes in both themes', async ({ browser }) => {
    const id = await fileTicket(browser, 'Conversation', 'Hardware');
    const { requesterId } = await prisma.ticket.findUniqueOrThrow({ where: { id } });
    await prisma.timelineEvent.create({ data: { ticketId: id, userId: requesterId, type: 'COMMENT', content: 'Can I retry now?' } });
    const staff = await openAs(browser, 'superAdmin');
    await staff.goto(`/tickets/${id}`);
    const reply = staff.getByRole('textbox', { name: 'Reply', exact: true });
    const publicMode = staff.getByRole('button', { name: 'Public Reply', exact: true });
    const privateMode = staff.getByRole('button', { name: 'Internal Note', exact: true });
    await expect(publicMode).toHaveAttribute('aria-pressed', 'true');
    await reply.click();
    await reply.evaluate((editor) => {
        const data = new DataTransfer();
        data.setData('text/plain', Array.from({ length: 8 }, (_, i) => `Diagnostic line ${i + 1}`).join('\n'));
        editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await expect(reply.locator('blockquote')).toBeVisible();
    await staff.keyboard.type('Please retry.');
    await staff.getByRole('button', { name: 'Send Reply' }).click();
    const own = staff.locator('[data-conversation-author="self"]').filter({ hasText: 'Please retry.' });
    await expect(own.locator('blockquote')).toContainText('Diagnostic line 8');
    await expect(own.locator('blockquote')).not.toContainText('Please retry.');
    await privateMode.click();
    await expect(publicMode).toHaveAttribute('aria-pressed', 'false');
    await expect(privateMode).toHaveAttribute('aria-pressed', 'true');
    await staff.getByRole('textbox', { name: 'Internal note' }).fill('For support only.');
    await staff.getByRole('button', { name: 'Add Note' }).click();
    const note = staff.locator('[data-conversation-author="self"]').filter({ hasText: 'For support only.' });
    await expect(note).toContainText('Internal Note');
    await publicMode.click();
    await expect(reply).toBeVisible();
    const incoming = staff.locator('[data-conversation-author="other"]');
    await expect(incoming).toContainText('Requester');
    for (const dark of [false, true]) {
        await staff.evaluate((enabled) => document.documentElement.classList.toggle('dark', enabled), dark);
        const colors = await Promise.all([incoming, own, note].map((row) =>
            row.evaluate((element) => getComputedStyle(element.lastElementChild!).backgroundColor)));
        expect(new Set(colors).size).toBe(3);
        expect(colors).not.toContain('rgba(0, 0, 0, 0)');
        await expectAccessible(staff);
    }
    const customer = await openAs(browser, 'requester', 'fr', { width: 360, height: 800 });
    await customer.goto(`/tickets/${id}`);
    await expect(customer.locator('[data-conversation-author="other"] blockquote')).toContainText('Diagnostic line 8');
    await expect(customer.locator('[data-conversation-author="self"]')).toContainText('Can I retry now?');
    await expect(customer.getByText('For support only.')).toHaveCount(0);
    await expect(customer.getByRole('button', { name: 'Note interne' })).toHaveCount(0);
    const expand = customer.getByRole('button', { name: 'Afficher tout le contenu cité' });
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(await stickingOut(customer)).toEqual([]);
    await expand.click();
    await expect(customer.getByRole('button', { name: 'Masquer le contenu cité' })).toBeVisible();
    expect(await stickingOut(customer)).toEqual([]);
});

test('a file-only draft survives a failed send and can be retried privately', async ({ browser }) => {
    const id = await fileTicket(browser, `Draft retry ${Date.now()}`, 'Hardware');
    const staff = await openAs(browser, 'superAdmin');
    await staff.goto(`/tickets/${id}`);
    const uploads: string[] = [];
    staff.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/api/upload')) uploads.push(request.url());
    });
    await staff.route(`**/api/tickets/${id}/comments`, (route) => route.fulfill({ status: 503, json: { error: 'Offline' } }), { times: 1 });
    await staff.locator('input[type="file"]').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Private details') });
    await staff.getByRole('button', { name: 'Send Reply' }).click();
    await expect(staff.getByText('Offline', { exact: true }).first()).toBeVisible();
    expect(uploads).toHaveLength(1);
    expect(await prisma.attachment.count({ where: { ticketId: id } })).toBe(0);
    await staff.getByRole('button', { name: 'Internal Note' }).click();
    await staff.getByRole('button', { name: 'Add Note' }).click();
    await expect.poll(() => prisma.attachment.count({ where: { ticketId: id, isInternal: true } })).toBe(1);
    expect(uploads).toHaveLength(1);
});

test('removing draft files keeps them out of a public reply', async ({ browser }) => {
    const id = await fileTicket(browser, `Remove screenshot ${Date.now()}`, 'Hardware');
    const staff = await openAs(browser, 'superAdmin');
    await staff.goto(`/tickets/${id}`);
    const reply = staff.getByRole('textbox', { name: 'Reply' });
    await reply.click();
    const uploads: string[] = [];
    staff.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/api/upload')) uploads.push(request.url());
    });
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#654321' } }).png().toBuffer();
    await reply.evaluate((node, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'removed.png', { type: 'image/png' }));
        const { left, top } = node.getBoundingClientRect();
        node.dispatchEvent(new DragEvent('drop', { clientX: left + 16, clientY: top + 16, bubbles: true, cancelable: true, dataTransfer: data }));
    }, Array.from(png));
    await expect(reply.locator('img')).toBeVisible();
    await staff.keyboard.press('Control+a');
    await staff.keyboard.type('Text only');
    await expect(reply.locator('img')).toHaveCount(0);
    await staff.locator('input[type="file"]').setInputFiles({ name: 'removed.png', mimeType: 'image/png', buffer: png });
    await staff.getByRole('button', { name: 'Remove removed.png' }).click();
    await staff.getByRole('button', { name: 'Send Reply' }).click();
    await expect.poll(() => prisma.timelineEvent.count({ where: { ticketId: id, type: 'COMMENT', content: 'Text only' } })).toBe(1);
    expect(uploads).toHaveLength(0);
    expect(await prisma.attachment.count({ where: { ticketId: id } })).toBe(0);
});

test('a screenshot drafted publicly stays private when the agent sends an internal note', async ({ browser }) => {
    const id = await fileTicket(browser, `Private screenshot ${Date.now()}`, 'Hardware');
    const staff = await openAs(browser, 'superAdmin');
    const requester = await openAs(browser, 'requester');
    const uploads: string[] = [];
    staff.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/api/upload')) uploads.push(request.url());
    });
    const requesterView = async () => {
        const response = await requester.request.get(`/api/tickets/${id}`);
        expect(response.status()).toBe(200);
        const ticket = await response.json();
        expect(ticket.attachments).toEqual([]);
        expect(JSON.stringify(ticket)).not.toContain('confidential');
    };
    await staff.goto(`/tickets/${id}`);
    const reply = staff.getByRole('textbox', { name: 'Reply' });
    await reply.fill('confidential draft');
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 80, height: 40, channels: 3, background: '#123456' } }).png().toBuffer();
    await staff.locator('input[type="file"]').setInputFiles({ name: 'confidential.png', mimeType: 'image/png', buffer: png });
    await reply.evaluate((node, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'confidential-paste.png', { type: 'image/png' }));
        node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    }, Array.from(png));
    await expect(reply.locator('img')).toBeVisible();
    expect(uploads).toHaveLength(0);
    await requesterView();
    await staff.getByRole('button', { name: 'Internal Note' }).click();
    await expect(staff.getByRole('textbox', { name: 'Internal note' }).locator('img')).toHaveAttribute('src', /^blob:/);
    await requesterView();
    expect(uploads).toHaveLength(0);
    await staff.getByRole('button', { name: 'Add Note' }).click();
    await expect.poll(() => prisma.timelineEvent.count({ where: { ticketId: id, type: 'INTERNAL_NOTE' } })).toBe(1);
    await expect(staff.getByRole('textbox', { name: 'Internal note' }).locator('img')).toHaveCount(0);
    const files = await prisma.attachment.findMany({ where: { ticketId: id } });
    expect(files).toHaveLength(2);
    const note = await prisma.timelineEvent.findFirstOrThrow({ where: { ticketId: id, type: 'INTERNAL_NOTE' } });
    expect(note.content).toContain('confidential draft');
    const pasted = files.find((file) => file.filename === 'confidential-paste.png')!;
    expect(JSON.stringify(note.metadata)).toContain(pasted.id);
    expect(JSON.stringify(note.metadata)).not.toContain('blob:');
    await requesterView();
    for (const file of files) {
        expect(file.isInternal).toBe(true);
        for (const suffix of ['', '/preview?size=large']) {
            const url = `/api/upload/${file.id}${suffix}`;
            expect((await staff.request.get(url)).status()).toBe(200);
            expect([403, 404]).toContain((await requester.request.get(url)).status());
        }
    }
});

test('a formatted reply with a screenshot reaches the requester, with thumbnails and a full-screen viewer', async ({ browser }) => {
    const id = await fileTicket(browser, `Printer ${Date.now()}`, 'Hardware');
    const staff = await openAs(browser, 'superAdmin');
    await staff.goto(`/tickets/${id}`);

    // An ordinary upload gets a thumbnail made by the server, and opens in the viewer.
    const { default: sharp } = await import('sharp');
    const screenshot = await sharp({ create: { width: 1200, height: 700, channels: 3, background: '#1d4ed8' } }).png().toBuffer();
    await staff.locator('input[type="file"]').setInputFiles({ name: 'spooler-error.png', mimeType: 'image/png', buffer: screenshot });
    await expect(staff.getByRole('button', { name: 'Remove spooler-error.png' })).toBeVisible();
    expect(await prisma.attachment.count({ where: { ticketId: id } })).toBe(0);

    // Formatting with the keyboard, sent with Ctrl+Enter.
    const reply = staff.getByRole('textbox', { name: 'Reply' });
    await reply.click();
    await staff.keyboard.press('Control+B');
    await staff.keyboard.type('Restart the spooler');
    await staff.keyboard.press('Control+B');
    await staff.keyboard.type(' then print again.');
    await staff.getByRole('button', { name: 'Format' }).click();
    await expect(staff.getByRole('toolbar', { name: 'Formatting' })).toBeVisible();
    await expectAccessible(staff);
    await reply.click();
    await staff.keyboard.press('Control+Enter');
    // Sent and cleared: the editor is empty and the message is saved with its formatting.
    await expect(reply).toHaveText('');
    await expect.poll(async () => (await prisma.timelineEvent.findFirst({ where: { ticketId: id, type: 'COMMENT' } }))?.content).toBe('Restart the spooler then print again.');
    const stored = await prisma.timelineEvent.findFirstOrThrow({ where: { ticketId: id, type: 'COMMENT' } });
    expect(stored.metadata).toMatchObject({ format: 'rich-v1' });
    await expect(staff.getByText('then print again.')).toBeVisible();


    const thumbnail = staff.getByRole('button', { name: 'Open spooler-error.png' });
    await expect(thumbnail.locator('img')).toHaveJSProperty('complete', true);
    expect(await thumbnail.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320);
    await thumbnail.click();
    const viewer = staff.getByRole('dialog', { name: 'spooler-error.png' });
    await expect(viewer.locator('img')).toHaveJSProperty('complete', true);
    expect(await viewer.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
    await staff.keyboard.press('Escape');

    const requester = await openAs(browser, 'requester');
    await requester.goto(`/tickets/${id}`);
    await expect(requester.locator('strong', { hasText: 'Restart the spooler' })).toBeVisible();
    await expect(requester.getByRole('button', { name: 'Open spooler-error.png' })).toBeVisible();
});

test('a pasted e-mail reads as a quote that folds, and one action makes it normal text', async ({ browser }) => {
    const lines = Array.from({ length: 40 }, (_, index) => index === 12 ? 'Press Enter to continue' : `Line ${index + 1} of the forwarded e-mail`);
    const page = await openAs(browser, 'requester', 'fr');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const copy = (text: string) => page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await page.goto('/tickets/new');
    await page.getByRole('combobox', { name: 'Catégorie' }).click();
    await page.getByRole('option', { name: 'Software' }).click();
    const subject = `Forwarded ${Date.now()}`;
    await page.getByRole('textbox', { name: /^Titre/ }).fill(subject);
    const editor = page.getByRole('textbox', { name: /^Description/ });
    const notice = page.getByText('Contenu collé affiché comme citation');
    const quote = editor.locator('blockquote');
    await editor.click();
    await page.keyboard.type('Bonjour, voici le message reçu.');
    await page.keyboard.press('Enter');

    // A sentence stays a sentence.
    await copy('Une seule phrase.');
    await page.keyboard.press('Control+v');
    await expect(editor).toContainText('Une seule phrase.');
    await expect(quote).toHaveCount(0);
    await page.keyboard.press('Enter');

    await copy(lines.join('\n'));
    await page.keyboard.press('Control+v');
    await expect(quote).toHaveCount(1);
    await expect(quote.locator('p')).toHaveCount(40);
    await expect(notice).toBeVisible();
    await expectAccessible(page);
    const whole = await editor.locator('p').allInnerTexts();

    // One click, or one undo, gives the same text without the quote.
    await page.getByRole('button', { name: 'Texte normal' }).click();
    await expect(quote).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    expect((await editor.locator('p').allInnerTexts()).filter((text) => text.trim())).toEqual(whole.filter((text) => text.trim()));
    await page.keyboard.press('Control+z');
    await expect(quote).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await expect(quote).toHaveCount(0);
    await expect(editor).toContainText('Line 40 of the forwarded e-mail');
    await page.keyboard.press('Control+z');
    await expect(editor).not.toContainText('Line 40');
    await expect(editor).toContainText('Une seule phrase.');

    // Pasting as plain text is the way to say "these are my own words".
    await editor.evaluate((element, text) => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true }));
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', text);
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, lines.join('\n'));
    await expect(editor).toContainText('Line 40 of the forwarded e-mail');
    await expect(quote).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+v');
    await expect(quote).toHaveCount(1);
    await page.keyboard.type('Merci !');
    await expect(quote).not.toContainText('Merci');

    // The Quote button takes the whole quote apart, and puts it back.
    await page.getByRole('button', { name: 'Afficher les options de mise en forme' }).click();
    await quote.locator('p').nth(20).click();
    await page.getByRole('button', { name: 'Citation', exact: true }).click();
    await expect(quote).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(quote).toHaveCount(1);

    const priority = page.getByRole('combobox', { name: /^Priorité/ });
    await priority.click();
    await page.getByRole('option', { name: 'Normale' }).click();
    await page.getByRole('button', { name: 'Envoyer le ticket' }).click();
    await page.waitForURL(/\/tickets\/(?!new)/);
    const ticket = await prisma.ticket.findFirstOrThrow({ where: { title: subject } });
    // What e-mails, search and the API use keeps every line.
    for (const line of lines) expect(ticket.description).toContain(`> ${line}`);
    expect(ticket.description).toContain('Merci !');

    for (const width of [360, 1280]) {
        const reader = await openAs(browser, 'superAdmin', 'fr', { width, height: 800 });
        await reader.goto(`/tickets/${ticket.id}`);
        const shown = reader.locator('main blockquote');
        const more = reader.getByRole('button', { name: 'Afficher tout le contenu cité' });
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        await expect(reader.getByRole('button', { name: 'Afficher la suite' })).toHaveCount(0);
        const height = async () => (await shown.boundingBox())!.height;
        expect(await height()).toBeLessThan(180);
        // The words of the requester stand outside, before and after.
        await expect(reader.getByText('Bonjour, voici le message reçu.')).toBeVisible();
        await expect(shown).not.toContainText(/Bonjour|Merci/);
        await expectAccessible(reader);
        await more.focus();
        await reader.keyboard.press('Enter');
        await expect(reader.getByRole('button', { name: 'Masquer le contenu cité' })).toBeFocused();
        expect(await height()).toBeGreaterThan(700);
        expect(await reader.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(0);
        await reader.context().close();
    }
});

test('an old plain-text ticket of 50 lines is folded, narrow enough to read and without double gaps', async ({ browser }) => {
    const id = await fileTicket(browser, 'Imported thread', 'Software', 'NORMAL', 'superAdmin');
    const long = 'This sentence is long enough to reach the right edge of the card on a wide screen, so that its length can be measured without guessing at all. ';
    const description = ['My two lines of request.', '', '', '', long + long, ...Array.from({ length: 50 }, (_, index) => `Old line ${index + 1}`)].join('\n');
    await prisma.ticket.update({ where: { id }, data: { description, descriptionRich: Prisma.DbNull } });
    for (const colorScheme of ['light', 'dark'] as const) {
        const page = await openAs(browser, 'superAdmin', 'en', { width: 1600, height: 900 });
        await page.goto(`/tickets/${id}`);
        if (colorScheme === 'dark') await page.evaluate(() => document.documentElement.classList.add('dark'));
        const text = page.locator('main p', { hasText: 'My two lines of request.' });
        const more = page.getByRole('button', { name: 'Show more' });
        await expect(more).toBeVisible();
        expect(await text.evaluate((element) => element.textContent)).not.toMatch(/\n\n\n/);
        const perLine = await text.evaluate((element) => {
            // How many characters of ordinary prose fit in the width of the text.
            const sample = element.ownerDocument.createElement('span');
            sample.style.whiteSpace = 'nowrap';
            sample.textContent = 'The quick brown fox jumps over the lazy dog and then it goes home again for tea.';
            element.append(sample);
            const characters = element.clientWidth / (sample.getBoundingClientRect().width / sample.textContent.length);
            sample.remove();
            return characters;
        });
        expect(perLine).toBeGreaterThan(70);
        expect(perLine).toBeLessThan(82);
        // The default purple of the dark theme is a known exception.
        if (colorScheme === 'light') await expectAccessible(page);
        await more.click();
        await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible();
        await page.getByText('Old line 50').scrollIntoViewIfNeeded();
        await page.getByRole('button', { name: 'Show less' }).click();
        await expect(text).toBeInViewport();
        await page.context().close();
    }
    // Reading never writes.
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id } })).description).toBe(description);
});

for (const count of [1, 2, 4]) {
    test(`Help Center fits ${count} collection(s), preserves order and wraps article titles`, async ({ browser }) => {
        const page = await openAs(browser, 'superAdmin', 'fr', { width: 1536, height: 900 });
        if (count === 2) await page.addInitScript(() => localStorage.setItem('compdesk-theme', 'dark'));
        const collections = ['Support', 'Accès', 'Comptes', 'Bureautique'].slice(0, count)
            .map((title, index) => ({ id: String(index), title, icon: 'book', articleCount: index ? 0 : 3 }));
        const articles = [
            { title: 'Rétablir la connexion à distance avec le certificat ' + 'VPN'.repeat(30), summary: 'Vérifier la validité du certificat.' },
            { title: 'Accès à la messagerie', summary: null },
            { title: 'Comptes partagés', summary: '   ' },
        ].map((article, index) => ({ ...article, id: String(index), slug: 'article-' + index, collectionId: '0' }));
        await page.route('**/api/help/collections', (route) => route.fulfill({ json: collections }));
        await page.route('**/api/help/articles*', (route) => route.fulfill({ json: route.request().url().includes('?q=') ? articles.slice(0, 1) : articles }));
        await page.goto('/help');

        const main = page.getByRole('main');
        const headings = main.getByRole('heading', { level: 3 });
        const links = main.locator('a[href^="/help/"]');
        await expect(headings).toHaveText(collections.map(({ title }) => title));
        await expect(links).toHaveCount(3);
        await expect(links).toContainText(articles.map(({ title }) => title));
        await expect(links.first()).toContainText(articles[0].summary!);
        await expect(links.nth(1).locator('p')).toHaveCount(0);
        await expect(links.nth(2).locator('p')).toHaveCount(0);
        await expect(main.getByText('Aucun article pour le moment.')).toHaveCount(count - 1);
        const columns = (items: typeof links) => items.evaluateAll((elements) => new Set(elements.map((el) => Math.round(el.getBoundingClientRect().left))).size);
        const checkLayout = async (mobile: boolean) => {
            await expect.poll(() => columns(headings)).toBe(mobile ? 1 : Math.min(count, 3));
            await expect.poll(() => columns(links)).toBe(!mobile && count === 1 ? 2 : 1);
            const title = links.first().getByRole('heading');
            await expect(title).toHaveText(articles[0].title);
            expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
            expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        };
        await checkLayout(false);
        if (count <= 2) await expectAccessible(page);
        await page.setViewportSize({ width: 360, height: 780 });
        await checkLayout(true);
        await main.getByRole('searchbox').fill('certificat');
        await expect(links).toHaveCount(1);
        await expect(links.first()).toContainText(articles[0].summary!);
        await expect(links.first()).toHaveAttribute('href', '/help/article-0');
    });
}

test('Help Center keeps the loaded collection layout while articles load and handles an empty library', async ({ browser }) => {
    const page = await openAs(browser, 'requester');
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/help/collections', (route) => route.fulfill({ json: [{ id: 'help', title: 'Help articles', articleCount: 2 }] }));
    await page.route('**/api/help/articles', async (route) => { await pending; await route.fulfill({ json: [] }); });
    await page.goto('/help');
    const main = page.getByRole('main');
    const loading = main.locator('section[aria-busy=true]');
    await expect(loading.getByRole('heading', { name: 'Help articles' })).toBeVisible();
    await expect(loading.locator('.animate-pulse')).toHaveCount(2);
    release();
    await expect(loading).toHaveCount(0);
    await expect(main.getByText('No articles yet.')).toBeVisible();
    await page.route('**/api/help/collections', (route) => route.fulfill({ json: [] }));
    await page.reload();
    await expect(main.getByText('No articles yet.')).toBeVisible();
    await expect(main.getByRole('heading', { level: 3 })).toHaveCount(0);
});

test('filtered ticket ranges follow page size on dashboard, tickets and inbox', async ({ browser }) => {
    const id = await fileTicket(browser, 'Range sample', 'Hardware', 'NORMAL', 'superAdmin');
    const page = await openAs(browser, 'superAdmin', 'fr');
    const { queueId, categoryId, requesterId, resolvedTemplateId, resolvedTemplateVersion, formSchemaSnapshot } = await prisma.ticket.findUniqueOrThrow({ where: { id } });
    await prisma.ticket.createMany({ data: Array.from({ length: 11 }, (_, i) => ({
        key: `RANGE-${i}`, title: `Range sample ${i}`, queueId, categoryId, requesterId, resolvedTemplateId, resolvedTemplateVersion,
        formSchemaSnapshot: formSchemaSnapshot as Prisma.InputJsonValue,
    })) });
    for (const path of ['/dashboard', '/tickets', '/queue']) {
        await page.goto(`${path}?search=Range+sample&limit=10`);
        if (path === '/dashboard') await expect(page.getByRole('button', { name: /Résolus \/ Clos/ })).toBeVisible();
        await expect(page.getByText('1–10 sur 12 tickets')).toBeVisible();
        await page.getByRole('button', { name: 'Suivant', exact: true }).click();
        await expect(page.getByText('11–12 sur 12 tickets')).toBeVisible();
    }
    await page.goto('/dashboard?search=Range+sample&limit=20');
    await expect(page.getByText('1–12 sur 12 tickets')).toBeVisible();
    await prisma.ticket.deleteMany({ where: { OR: [{ id }, { key: { startsWith: 'RANGE-' } }] } });
});

test('inactivity rules can be added, paused and removed on a phone', async ({ browser }) => {
    const page = await openAs(browser, 'superAdmin', 'fr', { width: 360, height: 780 });
    await page.goto('/admin/settings?tab=statuses');
    const add = page.getByRole('button', { name: 'Ajouter une règle' });
    await add.click();
    await page.getByRole('switch', { name: 'Activer la règle 1' }).click();
    await add.click();
    const save = page.getByRole('button', { name: 'Enregistrer les règles' });
    await save.click();
    await expect(page.getByText('Règles d’inactivité enregistrées').first()).toBeVisible();
    await page.reload();
    await expect(page.getByRole('switch', { name: 'Activer la règle 1' })).toBeChecked();
    await expect(page.getByRole('switch', { name: 'Activer la règle 2' })).not.toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.getByRole('button', { name: 'Supprimer la règle 2' }).click();
    await page.getByRole('button', { name: 'Supprimer la règle 1' }).click();
    await save.click();
    await expect.poll(() => prisma.appSetting.count({ where: { key: 'ticket_inactivity_rules' } })).toBe(0);
});

test('ticket previews show only the latest public reply in every list and open on touch', async ({ browser }) => {
    const title = 'Connexion au VPN impossible';
    const id = await fileTicket(browser, title, 'Hardware', 'HIGH', 'superAdmin');
    const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email: people.superAdmin.email } });
    const date = (seconds: number) => new Date(Date.now() - seconds * 1000);
    await prisma.timelineEvent.createMany({ data: [
        { ticketId: id, userId, type: 'COMMENT', content: 'Old reply', createdAt: date(5) },
        { ticketId: id, userId, type: 'COMMENT', content: 'Please retry the VPN.', createdAt: date(4) },
        { ticketId: id, userId, type: 'COMMENT', content: 'Deleted reply', createdAt: date(3), deletedAt: date(1) },
        { ticketId: id, userId, type: 'INTERNAL_NOTE', content: 'Internal details', createdAt: date(2) },
    ] });
    const page = await openAs(browser, 'superAdmin');
    const link = page.getByRole('link', { name: title, exact: true });
    const preview = page.getByRole('dialog', { name: 'Ticket preview' });
    for (const path of ['/dashboard', '/tickets', '/queue']) {
        await page.goto(path);
        await link.hover();
        await expect(preview).toContainText('Please help.');
        await expect(preview).toContainText('Please retry the VPN.');
        await expect(preview).not.toContainText(/Internal details|Old reply|Deleted reply/);
        await preview.hover();
        await page.keyboard.press('Escape');
        await expect(preview).toBeHidden();
    }
    await link.focus();
    await expect(preview).toBeVisible();
    await link.press('ArrowDown');
    await expect(preview).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(link).toBeFocused();
    await expect(preview).toBeHidden();
    await page.route(`**/api/tickets/${id}`, (route) => route.fulfill({ status: 403, json: { error: 'Forbidden' } }), { times: 1 });
    await link.hover();
    await expect(preview).toContainText('Ticket preview unavailable.');
    await expect(preview).not.toContainText('Please retry the VPN.');
    await preview.getByRole('button', { name: 'Close' }).click();
    await expect(preview).toBeHidden();
    await link.press('Enter');
    await expect(page).toHaveURL(`${origin}/tickets/${id}`);

    await prisma.user.update({ where: { id: userId }, data: { preferredLanguage: 'fr' } });
    const phone = await browser.newPage({ baseURL: origin, storageState: sessions.get('superAdmin'), hasTouch: true, viewport: { width: 320, height: 660 } });
    await phone.addInitScript(() => localStorage.setItem('compdesk-theme', 'dark'));
    await phone.goto('/tickets');
    await phone.getByRole('link', { name: title }).tap();
    const card = phone.getByRole('dialog', { name: 'Aperçu du ticket' });
    await expect(card).toContainText('Please retry the VPN.');
    await expect(card).toBeInViewport({ ratio: 1 });
    const open = card.getByRole('link', { name: 'Ouvrir le ticket' });
    await expect(open).toBeInViewport({ ratio: 1 });
    await expectAccessible(phone);
    await open.tap();
    await expect(phone).toHaveURL(`${origin}/tickets/${id}`);
});
