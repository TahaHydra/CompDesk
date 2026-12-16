import type { BrandingConfig } from '@/lib/branding-schema';
import { translate, type AppLanguage } from '@/lib/i18n';

/**
 * Every ticket email shares one layout: a compact header with the logo and the application name, the
 * event, a ticket card, an "Open ticket" button and a footer. The HTML uses tables and inline styles so
 * that Outlook (Word rendering), Gmail and Apple Mail show it the same way; a plain-text part goes with it.
 * Every dynamic value is escaped here; callers pass plain text.
 */

export type TicketEmailKind = 'created' | 'assigned' | 'updated' | 'escalated' | 'comment' | 'internal_note' | 'reminder';
/** Why this person receives the email; shown in the footer. */
export type TicketEmailReason = 'requester' | 'assignee' | 'follower' | 'reminder';

export interface EmailLogo {
    /** Absolute URL. */
    url: string;
    width: number;
    height: number;
}

export interface TicketEmailInput {
    kind: TicketEmailKind;
    branding: Pick<BrandingConfig, 'applicationName' | 'primaryColor' | 'supportEmail' | 'footerText'>;
    logo?: EmailLogo | null;
    language?: AppLanguage;
    ticket: { key: string; title: string; department?: string | null };
    /** Absolute link to the ticket page, or null when no public address is configured. */
    ticketUrl: string | null;
    /** Plain text: the reply, internal note, changes, escalation reason or reminder note. */
    detail?: string | null;
    /** Escalation level, when known. */
    level?: number | null;
    reason?: TicketEmailReason;
}

export interface RenderedEmail {
    subject: string;
    html: string;
    text: string;
}

const FONT = `'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif`;
const INK = '#111827';
const BODY = '#374151';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';
const PANEL = '#f9fafb';
const PAGE = '#f3f4f6';
const NOTE = '#b45309';
const EXCERPT_LIMIT = 600;

export function escapeHtml(value: string): string {
    return value.replace(/[&<>'"]/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
    })[character] ?? character);
}

/** Text that stays on one line in a subject or a table cell. */
function singleLine(value: string): string {
    return value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** A shortened excerpt that keeps paragraphs. */
export function emailExcerpt(value: string, limit = EXCERPT_LIMIT): string {
    const text = value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length <= limit) return text;
    const cut = text.slice(0, limit);
    const space = cut.lastIndexOf(' ');
    return `${(space > limit * 0.7 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const multiline = (value: string) => escapeHtml(value).replace(/\n/g, '<br>');

/**
 * The application's public address, from AUTH_URL (the canonical origin the deployment is configured
 * with), never from an incoming request. Null when it is missing or not a plain http(s) origin.
 */
export function publicOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
    const value = (env.AUTH_URL || env.NEXTAUTH_URL || '').trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        if (url.username || url.password) return null;
        return url.origin;
    } catch {
        return null;
    }
}

/** Absolute link to a ticket's page. */
export function ticketPageUrl(ticketId: string, env: NodeJS.ProcessEnv = process.env): string | null {
    const origin = publicOrigin(env);
    return origin ? `${origin}/tickets/${encodeURIComponent(ticketId)}` : null;
}

/** Absolute address of an uploaded asset such as the logo. */
export function publicAssetUrl(pathname: string, env: NodeJS.ProcessEnv = process.env): string | null {
    const origin = publicOrigin(env);
    if (!origin || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
    return `${origin}${pathname}`;
}

function channel(hex: string, offset: number) {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string) {
    return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

/** The brand color for the button, and a text color that stays readable on it. */
export function buttonColors(primary: string): { background: string; text: string } {
    const background = /^#[0-9a-fA-F]{6}$/.test(primary) ? primary.toLowerCase() : '#4f46e5';
    const light = luminance(background);
    const whiteContrast = 1.05 / (light + 0.05);
    return { background, text: whiteContrast >= 4.5 ? '#ffffff' : INK };
}

interface Copy {
    subject: string;
    heading: string;
    intro: string;
    detailLabel?: string;
    button: string;
}

function copy(input: TicketEmailInput, t: (key: string, values?: Record<string, string | number>) => string): Copy {
    const key = input.ticket.key;
    const button = t('Open ticket');
    switch (input.kind) {
        case 'created':
            return { subject: t('Ticket Created'), heading: t('We have received your request'), intro: t('Your ticket {key} has been created successfully.', { key }), button };
        case 'assigned':
            return { subject: t('Ticket Assigned to You'), heading: t('Ticket assigned to you'), intro: t('Ticket {key} has been assigned to you.', { key }), button };
        case 'updated':
            return { subject: t('Ticket Updated'), heading: t('Ticket Updated'), intro: t('Ticket {key} has been updated.', { key }), detailLabel: t('What changed'), button };
        case 'escalated':
            return {
                subject: t('Ticket Escalated'),
                heading: t('Ticket Escalated'),
                intro: input.level ? t('Ticket {key} has been escalated to you (Level {level}).', { key, level: input.level }) : t('Ticket {key} has been escalated to you.', { key }),
                detailLabel: t('Reason'),
                button,
            };
        case 'comment':
            return { subject: t('New reply'), heading: t('New reply'), intro: t('A new reply was added to ticket {key}.', { key }), detailLabel: t('Reply'), button };
        case 'internal_note':
            return { subject: t('New internal note'), heading: t('New internal note'), intro: t('An internal note was added to ticket {key}.', { key }), detailLabel: t('Internal note'), button };
        case 'reminder':
            return { subject: t('Ticket reminder'), heading: t('Ticket reminder'), intro: t('You asked to be reminded about ticket {key}.', { key }), detailLabel: t('Note'), button };
    }
}

function reasonText(reason: TicketEmailReason | undefined, t: (key: string) => string): string {
    if (reason === 'requester') return t('You are receiving this email because you requested this ticket.');
    if (reason === 'assignee') return t('You are receiving this email because you are assigned to this ticket.');
    if (reason === 'follower') return t('You are receiving this email because you follow this ticket.');
    if (reason === 'reminder') return t('You are receiving this email because you set a reminder on this ticket.');
    return t('You are receiving this email because you are involved in this ticket.');
}

function header(input: TicketEmailInput, name: string): string {
    const logo = input.logo
        ? `<td valign="middle" style="padding:0 12px 0 0;width:${input.logo.width}px;"><img src="${escapeHtml(input.logo.url)}" width="${input.logo.width}" height="${input.logo.height}" alt="" style="display:block;width:${input.logo.width}px;height:${input.logo.height}px;max-width:${input.logo.width}px;border:0;outline:none;text-decoration:none;"></td>`
        : '';
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo}<td valign="middle" style="font-family:${FONT};font-size:17px;line-height:24px;font-weight:600;color:${INK};">${escapeHtml(name)}</td></tr></table>`;
}

function infoRow(label: string, value: string, last = false): string {
    const border = last ? '' : `border-bottom:1px solid ${LINE};`;
    return `<tr>
<td valign="top" width="120" style="width:120px;padding:10px 16px;${border}font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED};">${escapeHtml(label)}</td>
<td valign="top" style="padding:10px 16px 10px 0;${border}font-family:${FONT};font-size:14px;line-height:20px;color:${INK};word-break:break-word;">${value}</td>
</tr>`;
}

function button(url: string, label: string, colors: { background: string; text: string }): string {
    const width = Math.max(180, Math.round(label.length * 9 + 56));
    const href = escapeHtml(url);
    const text = escapeHtml(label);
    return `<!--[if mso]>
<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:44px;v-text-anchor:middle;width:${width}px;" arcsize="14%" stroke="f" fillcolor="${colors.background}">
<w:anchorlock/>
<center style="color:${colors.text};font-family:Segoe UI,Arial,sans-serif;font-size:15px;font-weight:600;">${text}</center>
</v:roundrect>
<![endif]--><!--[if !mso]><!-- --><a href="${href}" target="_blank" style="display:inline-block;min-width:${width}px;background-color:${colors.background};border-radius:6px;color:${colors.text};font-family:${FONT};font-size:15px;font-weight:600;line-height:44px;text-align:center;text-decoration:none;-webkit-text-size-adjust:none;mso-hide:all;">${text}</a><!--<![endif]-->`;
}

export function renderTicketEmail(input: TicketEmailInput): RenderedEmail {
    const language = input.language ?? 'en';
    const t = (key: string, values?: Record<string, string | number>) => translate(language, key, values);
    const name = singleLine(input.branding.applicationName) || 'CompDesk';
    const title = singleLine(input.ticket.title);
    const department = input.ticket.department ? singleLine(input.ticket.department) : '';
    const text = copy(input, t);
    const colors = buttonColors(input.branding.primaryColor);
    const detail = input.detail ? emailExcerpt(input.detail) : '';
    const internal = input.kind === 'internal_note';
    const accent = internal ? NOTE : colors.background;
    const support = input.branding.supportEmail?.trim() ?? '';
    const footerText = input.branding.footerText?.trim() ?? '';
    const reason = reasonText(input.reason, t);
    const subject = `[${singleLine(input.ticket.key)}] ${text.subject}: ${title}`;

    const rows = [
        infoRow(t('Reference'), `<strong style="font-weight:600;">${escapeHtml(input.ticket.key)}</strong>`),
        infoRow(t('Title'), escapeHtml(title), !department),
        ...(department ? [infoRow(t('Department'), escapeHtml(department), true)] : []),
    ].join('');

    const detailBlock = detail ? `<tr><td style="padding:0 32px 24px;" class="cd-px">
<p style="margin:0 0 8px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${internal ? NOTE : MUTED};">${escapeHtml(text.detailLabel ?? '')}${internal ? ` · ${escapeHtml(t('Staff only'))}` : ''}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="3" style="width:3px;background-color:${accent};font-size:0;line-height:0;">&nbsp;</td>
<td style="padding:12px 16px;background-color:${internal ? '#fffbeb' : PANEL};font-family:${FONT};font-size:14px;line-height:22px;color:${BODY};word-break:break-word;">${multiline(detail)}</td>
</tr></table>
</td></tr>` : '';

    const action = input.ticketUrl ? `<tr><td style="padding:4px 32px 8px;" class="cd-px">${button(input.ticketUrl, text.button, colors)}</td></tr>
<tr><td style="padding:12px 32px 28px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};" class="cd-px">${escapeHtml(t('If the button does not work, copy this link into your browser:'))}<br><a href="${escapeHtml(input.ticketUrl)}" target="_blank" style="color:${MUTED};text-decoration:underline;word-break:break-all;">${escapeHtml(input.ticketUrl)}</a></td></tr>`
        : `<tr><td style="padding:4px 32px 28px;font-family:${FONT};font-size:14px;line-height:22px;color:${BODY};" class="cd-px">${escapeHtml(t('Sign in to {application} to open this ticket.', { application: name }))}</td></tr>`;

    const footerLines = [
        reason,
        internal ? t('Internal notes are visible to staff only. Do not forward this email to the requester.') : '',
    ].filter(Boolean).map((line) => `<p style="margin:0 0 8px;">${escapeHtml(line)}</p>`).join('');
    const identity = [
        `<strong style="font-weight:600;color:${BODY};">${escapeHtml(name)}</strong>`,
        support ? `<a href="mailto:${escapeHtml(support)}" style="color:${MUTED};text-decoration:underline;">${escapeHtml(support)}</a>` : '',
    ].filter(Boolean).join(' &nbsp;·&nbsp; ');

    const html = `<!DOCTYPE html>
<html lang="${language}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
@media only screen and (max-width:620px){.cd-container{width:100% !important;}.cd-px{padding-left:20px !important;padding-right:20px !important;}}
</style>
</head>
<body style="margin:0;padding:0;background-color:${PAGE};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${PAGE};">${escapeHtml(`${text.intro} ${title}`)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${PAGE};">
<tr><td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="cd-container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background-color:#ffffff;border:1px solid ${LINE};border-radius:8px;border-collapse:separate;">
<tr><td height="4" style="height:4px;background-color:${colors.background};border-radius:8px 8px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:18px 32px;border-bottom:1px solid ${LINE};" class="cd-px">${header(input, name)}</td></tr>
<tr><td style="padding:28px 32px 8px;" class="cd-px">
<h1 style="margin:0 0 8px;font-family:${FONT};font-size:21px;line-height:28px;font-weight:600;color:${INK};">${escapeHtml(text.heading)}</h1>
<p style="margin:0;font-family:${FONT};font-size:15px;line-height:23px;color:${BODY};">${escapeHtml(text.intro)}</p>
</td></tr>
<tr><td style="padding:16px 32px 24px;" class="cd-px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${PANEL};border:1px solid ${LINE};border-radius:6px;border-collapse:separate;">${rows}</table>
</td></tr>
${detailBlock}
${action}
<tr><td style="padding:20px 32px;background-color:${PANEL};border-top:1px solid ${LINE};border-radius:0 0 8px 8px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};" class="cd-px">
${footerLines}<p style="margin:0;">${identity}</p>${footerText ? `
<p style="margin:8px 0 0;">${multiline(footerText)}</p>` : ''}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;

    const plain = [
        name,
        '',
        text.heading,
        '',
        text.intro,
        '',
        `${t('Reference')}: ${input.ticket.key}`,
        `${t('Title')}: ${title}`,
        ...(department ? [`${t('Department')}: ${department}`] : []),
        ...(detail ? ['', `${text.detailLabel}${internal ? ` (${t('Staff only')})` : ''}:`, detail] : []),
        '',
        input.ticketUrl ? `${text.button}: ${input.ticketUrl}` : t('Sign in to {application} to open this ticket.', { application: name }),
        '',
        '--',
        reason,
        ...(internal ? [t('Internal notes are visible to staff only. Do not forward this email to the requester.')] : []),
        [name, support].filter(Boolean).join(' · '),
        ...(footerText ? [footerText] : []),
    ].join('\n');

    return { subject, html, text: plain };
}
