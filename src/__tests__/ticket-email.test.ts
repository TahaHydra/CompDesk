import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const uploads = mkdtempSync(path.join(os.tmpdir(), 'compdesk-email-logo-'));
jest.mock('@/lib/uploaded-image', () => ({ resolveUploadRoots: () => [uploads] }));

import { emailLogoSize, loadEmailLogo } from '@/lib/email-logo';
import { buttonColors, publicOrigin, renderTicketEmail, ticketPageUrl, type TicketEmailInput, type TicketEmailKind } from '@/lib/ticket-email';

const ORIGIN = 'https://support.example.com';
const env = { AUTH_URL: ORIGIN } as unknown as NodeJS.ProcessEnv;
const KINDS: TicketEmailKind[] = ['created', 'assigned', 'updated', 'escalated', 'comment', 'internal_note', 'reminder'];
const branding = { applicationName: 'Northwind Support', primaryColor: '#1e3a8a', supportEmail: 'help@northwind.example', footerText: 'Northwind IT, Building 4' };
const logo = { url: `${ORIGIN}/uploads/branding/76954be9-e7ff-4cf0-9e0c-314e4736ab00.png`, width: 32, height: 32 };
const ticketId = '8f0c7c1e-1b2a-4c3d-9e8f-0a1b2c3d4e5f';

const render = (kind: TicketEmailKind, extra: Partial<TicketEmailInput> = {}) => renderTicketEmail({
    kind, branding, logo, language: 'en', reason: 'assignee',
    ticket: { key: 'TCK-2026-0042', title: 'Printer offline on floor 2', department: 'IT' },
    ticketUrl: ticketPageUrl(ticketId, env),
    detail: kind === 'created' || kind === 'assigned' ? null : 'Toner is on order.\nExpected tomorrow.',
    level: kind === 'escalated' ? 2 : null,
    ...extra,
});

afterAll(() => rmSync(uploads, { recursive: true, force: true }));

describe('ticket email links', () => {
    it.each(KINDS)('%s: links straight to the ticket with a button and a readable fallback', (kind) => {
        const { html, text, subject } = render(kind);
        const url = `${ORIGIN}/tickets/${ticketId}`;
        // Button (both the Outlook VML version and the regular link) and the fallback link.
        expect(html.split(`href="${url}"`).length - 1).toBe(3);
        expect(html).toContain('Open ticket');
        expect(html).toContain(`>${url}</a>`);
        expect(text).toContain(`Open ticket: ${url}`);
        expect(subject).toMatch(/^\[TCK-2026-0042\] .+: Printer offline on floor 2$/);
        expect(html).toContain('TCK-2026-0042');
        expect(html).toContain('Printer offline on floor 2');
        expect(html).not.toMatch(/localhost|127\.0\.0\.1/);
    });

    it('takes the address from the configured public origin only', () => {
        expect(publicOrigin({ AUTH_URL: 'https://desk.example.com/' } as unknown as NodeJS.ProcessEnv)).toBe('https://desk.example.com');
        expect(publicOrigin({ NEXTAUTH_URL: 'https://desk.example.com' } as unknown as NodeJS.ProcessEnv)).toBe('https://desk.example.com');
        for (const value of ['', 'javascript:alert(1)', 'ftp://desk.example.com', 'https://user:secret@desk.example.com', 'not a url']) {
            expect(publicOrigin({ AUTH_URL: value } as unknown as NodeJS.ProcessEnv)).toBeNull();
        }
        expect(ticketPageUrl('a/b?c', env)).toBe(`${ORIGIN}/tickets/a%2Fb%3Fc`);
    });

    it('asks to sign in instead of guessing an address when none is configured', () => {
        const { html, text } = render('assigned', { ticketUrl: ticketPageUrl(ticketId, {} as NodeJS.ProcessEnv) });
        expect(html).not.toContain('href="http');
        expect(html).toContain('Sign in to Northwind Support to open this ticket.');
        expect(text).toContain('Sign in to Northwind Support to open this ticket.');
    });
});

describe('ticket email layout', () => {
    it('shows a small logo beside the application name, with the footer identity', () => {
        const { html } = render('assigned');
        expect(html).toMatch(/<img src="https:\/\/support\.example\.com\/uploads\/branding\/[^"]+\.png" width="32" height="32" alt=""/);
        expect(html).toContain('>Northwind Support</td>');
        expect(html).toContain('href="mailto:help@northwind.example"');
        expect(html).toContain('Northwind IT, Building 4');
        expect(html).toContain('You are receiving this email because you are assigned to this ticket.');
    });

    it('shows the name alone when there is no logo', () => {
        const { html } = render('created', { logo: null, reason: 'requester' });
        expect(html).not.toContain('<img');
        expect(html).toContain('>Northwind Support</td>');
    });

    it('uses markup Outlook and other clients render: tables, inline styles, VML button, no modern CSS', () => {
        const { html } = render('comment');
        expect(html).toContain('<!--[if mso]>');
        expect(html).toMatch(/<v:roundrect [^>]*href="https:\/\/support\.example\.com\/tickets\//);
        expect(html).toContain('role="presentation"');
        expect(html).not.toMatch(/linear-gradient|display:\s*(flex|grid)|object-fit|<script|position:\s*(absolute|fixed)/i);
        // Only the responsive rule lives in <style>; everything else is inline.
        expect(html.match(/<style>([\s\S]*?)<\/style>/)![1].trim()).toMatch(/^@media only screen/);
    });

    it.each(['script', 'SCRIPT', 'ScRiPt'])('escapes %s tags in titles, replies and branding and keeps the subject on one line', (tag) => {
        const hostile = '"><img src=x onerror=alert(1)><' + tag + '>alert(1)</' + tag + '>';
        const { html, subject, text } = render('comment', {
            ticket: { key: 'TCK-1', title: `Title ${hostile}\r\nBcc: victim@example.com`, department: hostile },
            detail: `Reply ${hostile}`,
            branding: { ...branding, applicationName: `Desk ${hostile}`, footerText: hostile, supportEmail: 'a"b@example.com' },
        });
        expect(html).not.toMatch(/<script|<img src=x|onerror=alert\(1\)>/i);
        expect(html).toContain('&lt;' + tag + '&gt;');
        expect(subject).not.toMatch(/[\r\n]/);
        expect(text).toContain('<' + tag + '>');
    });

    it('keeps the paragraphs of a reply and shortens a long one', () => {
        const { html } = render('comment', { detail: `First line\nSecond line ${'word '.repeat(300)}` });
        expect(html).toContain('First line<br>Second line');
        expect(html).toContain('…');
    });

    it('marks internal notes as staff only', () => {
        const { html, text } = render('internal_note');
        expect(html).toContain('Internal note · Staff only');
        expect(html).toContain('Internal notes are visible to staff only. Do not forward this email to the requester.');
        expect(text).toContain('Internal note (Staff only):');
    });

    it('keeps the button readable whatever the brand color', () => {
        expect(buttonColors('#1e3a8a')).toEqual({ background: '#1e3a8a', text: '#ffffff' });
        expect(buttonColors('#fde047')).toEqual({ background: '#fde047', text: '#111827' });
        expect(buttonColors('not a color').background).toBe('#4f46e5');
    });

    it('is written in French for French recipients', () => {
        const { html, text, subject } = render('internal_note', { language: 'fr' });
        expect(html).toContain('<html lang="fr"');
        expect(subject).toBe('[TCK-2026-0042] Nouvelle note interne: Printer offline on floor 2');
        expect(html).toContain('Ouvrir le ticket');
        expect(html).toContain('Une note interne a été ajoutée au ticket TCK-2026-0042.');
        expect(html).toContain('Référence');
        expect(html).toContain('Réservé au support');
        expect(text).toContain('Ouvrir le ticket: https://support.example.com/tickets/');
        expect(render('created', { language: 'fr', reason: 'requester' }).html).toContain('Vous recevez cet e-mail car vous êtes le demandeur de ce ticket.');
    });
});

describe('email logo', () => {
    it('keeps the proportions of the logo at a compact height', () => {
        expect(emailLogoSize(256, 256)).toEqual({ width: 32, height: 32 });
        expect(emailLogoSize(400, 100)).toEqual({ width: 128, height: 32 });
        expect(emailLogoSize(1000, 200)).toEqual({ width: 140, height: 28 });
        expect(emailLogoSize(100, 400)).toEqual({ width: 8, height: 32 });
    });

    it('reads the real size of the uploaded logo and prefers the compact one', async () => {
        const previous = process.env.AUTH_URL;
        process.env.AUTH_URL = ORIGIN;
        try {
            mkdirSync(path.join(uploads, 'branding'), { recursive: true });
            const square = '11111111-1111-1111-1111-111111111111.png';
            const wide = '22222222-2222-2222-2222-222222222222.png';
            copyFileSync(path.join(process.cwd(), 'public', 'brand', 'xhydra-mark-black.png'), path.join(uploads, 'branding', square));
            copyFileSync(path.join(process.cwd(), 'public', 'og-image.png'), path.join(uploads, 'branding', wide));
            const logos = { compactLogoUrl: `/uploads/branding/${square}`, lightLogoUrl: '', mainLogoUrl: `/uploads/branding/${wide}` };
            expect(await loadEmailLogo(logos)).toEqual({ url: `${ORIGIN}/uploads/branding/${square}`, width: 32, height: 32 });
            const main = await loadEmailLogo({ ...logos, compactLogoUrl: '' });
            expect(main?.height).toBeLessThanOrEqual(32);
            expect(main?.width).toBeLessThanOrEqual(140);
            // Missing files and icons are left out rather than shown stretched or broken.
            expect(await loadEmailLogo({ compactLogoUrl: '/uploads/branding/33333333-3333-3333-3333-333333333333.ico', lightLogoUrl: '', mainLogoUrl: '/uploads/branding/44444444-4444-4444-4444-444444444444.png' })).toBeNull();
        } finally {
            process.env.AUTH_URL = previous;
        }
    });
});
