import { getMailSettings, mailProvider, graphMailConfig, sendGraphMail } from '@/lib/graph-mail';
import nodemailer from 'nodemailer';
import { EMAIL_CONCURRENCY } from '@/lib/email-queue-policy';
import { ZodError } from 'zod';
import { translate, type AppLanguage } from '@/lib/i18n';
import logger from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { getBrandingConfig, type BrandingConfig } from '@/lib/branding';
import { auditLog } from '@/lib/audit';
import { classifyNetworkError } from '@/lib/network-error';
import { decryptSettingSecret, getEnvironmentSmtpPassword } from '@/lib/settings-secret';
import { isValidSmtpFrom, validateSmtpSecurityCombination } from '@/lib/settings-validation';
import { readPemSource } from '@/lib/tls-material';
import { MicrosoftCredentialError } from '../../scripts/microsoft-credential.mjs';

interface EmailOptions {
    to: string | string[];
    subject: string;
    html: string;
    text?: string;
}
type EmailContent = Omit<EmailOptions, 'to'>;
type PreparedEmailSender =
    | { provider: 'smtp' | 'graph'; send: (address: string, content: EmailContent) => Promise<boolean> }
    | { provider: 'smtp' | 'graph'; send: null };

export interface SmtpConfig {
    host: string;
    port: number;
    secure: boolean;
    requireTLS: boolean;
    user?: string;
    pass?: string;
    from: string;
    /** Optional PEM material: a CA bundle that replaces the system roots, and a client certificate pair. */
    tls?: { ca?: string; cert?: string; key?: string };
}

/** A client certificate can stand in for username/password on relays that authenticate by mutual TLS. */
export function hasSmtpAuthentication(smtp: SmtpConfig): boolean {
    return Boolean((smtp.user && smtp.pass) || (smtp.tls?.cert && smtp.tls?.key));
}

function smtpTlsMaterial(config: Record<string, string>, env: NodeJS.ProcessEnv): SmtpConfig['tls'] {
    const ca = config.smtp_ca_certificate || readPemSource(undefined, env.SMTP_CA_FILE);
    // The certificate and key always come from the same source so a pair is never mixed.
    const pair = config.smtp_client_certificate
        ? { cert: config.smtp_client_certificate, key: config.smtp_client_key ? decryptSettingSecret(config.smtp_client_key) : undefined }
        : { cert: readPemSource(undefined, env.SMTP_CLIENT_CERT_FILE), key: readPemSource(undefined, env.SMTP_CLIENT_KEY_FILE) };
    const tls = { ...(ca ? { ca } : {}), ...(pair.cert && pair.key ? pair : {}) };
    return Object.keys(tls).length ? tls : undefined;
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>'"]/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
    })[character] ?? character);
}

function booleanSetting(value: string | undefined, fallback: boolean): boolean {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return fallback;
}

async function loadSmtpSettings(): Promise<Record<string, string>> {
    const settings = await prisma.appSetting.findMany({ where: { key: { startsWith: 'smtp_' } } });
    return Object.fromEntries(settings.map(({ key, value }) => [key, value]));
}

function smtpConfigFromSettings(config: Record<string, string>): SmtpConfig {
    const secure = booleanSetting(config.smtp_secure ?? process.env.SMTP_SECURE, false);
    const requireTLS = booleanSetting(config.smtp_require_tls ?? process.env.SMTP_REQUIRE_TLS, !secure);
    const environmentPassword = getEnvironmentSmtpPassword();
    const storedPassword = !environmentPassword && config.smtp_password ? decryptSettingSecret(config.smtp_password) : undefined;
    return {
        host: config.smtp_host || process.env.SMTP_HOST || 'smtp.office365.com',
        port: Number.parseInt(config.smtp_port || process.env.SMTP_PORT || '587', 10),
        secure,
        requireTLS,
        user: config.smtp_user || process.env.SMTP_USER,
        pass: environmentPassword || storedPassword,
        from: config.smtp_from || process.env.SMTP_FROM || '',
        tls: smtpTlsMaterial(config, process.env),
    };
}

export async function getSmtpConfig(branding: BrandingConfig): Promise<SmtpConfig> {
    void branding;
    return smtpConfigFromSettings(await loadSmtpSettings().catch(() => ({})));
}

function smtpTransportOptions(smtp: SmtpConfig) {
    if (!smtp.host || !hasSmtpAuthentication(smtp)) throw new Error('SMTP is not configured. Fill in the host and either a user and password or a client certificate.');
    if (!Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535) throw new Error('SMTP port must be between 1 and 65535.');
    validateSmtpSecurityCombination(smtp);
    return {
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        requireTLS: smtp.requireTLS,
        auth: smtp.user && smtp.pass ? { user: smtp.user, pass: smtp.pass } : undefined,
        // Verification always stays on; a custom CA narrows trust rather than disabling it.
        tls: { rejectUnauthorized: true, ...smtp.tls },
        // Each phase stays far below EMAIL_SEND_TIMEOUT_MS, which caps a whole queued submission.
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 10000,
    };
}

export function createSmtpTransport(smtp: SmtpConfig) {
    return nodemailer.createTransport(smtpTransportOptions(smtp));
}

type SmtpSender = { sendMail(mail: { from: string; to: string } & EmailContent): Promise<{ accepted?: unknown }>; close(): void };
let queueTransport: { key: string; transport: SmtpSender } | undefined;

/** Pooled transport for the delivery queue, rebuilt whenever the resolved SMTP settings change. */
function queueSmtpTransport(smtp: SmtpConfig): SmtpSender {
    // Compared in memory only; the transport options already hold the same values.
    const key = JSON.stringify(smtp);
    if (queueTransport?.key === key) return queueTransport.transport;
    const transport = nodemailer.createTransport({
        ...smtpTransportOptions(smtp),
        pool: true,
        maxConnections: EMAIL_CONCURRENCY,
        maxMessages: 100,
        idleTimeout: 60_000,
        // The pool would resend a message whose connection closed mid-submission.
        maxRequeues: 0,
    });
    queueTransport?.transport.close();
    queueTransport = { key, transport };
    return transport;
}

export function resetQueueSmtpTransport() {
    queueTransport?.transport.close();
    queueTransport = undefined;
}

export function requireValidSmtpFrom(smtp: SmtpConfig): void {
    if (!isValidSmtpFrom(smtp.from)) throw new Error('A valid SMTP From address is required before sending email.');
}

export interface EmailDeliveryStatus {
    provider: 'smtp' | 'graph';
    ready: boolean;
    /** Why notifications cannot be enabled yet; never contains credentials. */
    issue?: string;
}

/**
 * Whether the active provider has what sendEmail needs. SMTP needs a valid From address and
 * authentication; Microsoft 365 / Graph needs its complete configuration, including the sender mailbox.
 * `smtpFrom` lets a settings request that also submits a From address be checked against it.
 */
export async function getEmailDeliveryStatus(options: { smtpFrom?: string } = {}): Promise<EmailDeliveryStatus> {
    const mailSettings = await getMailSettings();
    const provider = mailProvider(mailSettings);
    if (provider === 'graph') {
        try {
            graphMailConfig(mailSettings);
            return { provider, ready: true };
        } catch (error) {
            if (error instanceof MicrosoftCredentialError) return { provider, ready: false, issue: error.message };
            if (!(error instanceof ZodError)) return { provider, ready: false, issue: 'The saved Microsoft 365 client secret cannot be read. Check APP_SETTINGS_ENCRYPTION_KEY, then save the mail settings again.' };
            const senderInvalid = error.issues.some((issue) => issue.path[0] === 'sender');
            return { provider, ready: false, issue: senderInvalid
                ? 'Configure a valid Microsoft 365 sender mailbox before enabling email notifications.'
                : 'Complete the Microsoft 365 mail settings (tenant ID, application client ID, and client secret or certificate) before enabling email notifications.' };
        }
    }
    let smtp: SmtpConfig;
    try {
        smtp = await getSmtpConfig(await getBrandingConfig());
    } catch {
        return { provider, ready: false, issue: 'The saved SMTP password or client key cannot be read. Check APP_SETTINGS_ENCRYPTION_KEY, then save the SMTP settings again.' };
    }
    if (!isValidSmtpFrom(options.smtpFrom ?? smtp.from)) return { provider, ready: false, issue: 'Configure a valid SMTP From address before enabling email notifications.' };
    if (!hasSmtpAuthentication(smtp)) return { provider, ready: false, issue: 'Configure SMTP authentication (a username and password, or a client certificate) before enabling email notifications.' };
    return { provider, ready: true };
}

export function formatSmtpError(error: unknown, smtp?: { host: string; port: number }): string {
    const target = smtp ? `${smtp.host}:${smtp.port}` : 'the SMTP server';
    const failure = classifyNetworkError(error);
    if (failure.code === 'EACCES') return `Connection to ${target} was blocked by the operating system or container network policy. Allow outbound TCP access for the application process, then retry.`;
    if (failure.category === 'dns') return `DNS resolution failed for ${target}. Check the SMTP host name.`;
    if (failure.category === 'tcp_connectivity') return `TCP connectivity to ${target} failed. Check the port, outbound network policy, and service availability.`;
    if (failure.category === 'timeout') return `Connection to ${target} timed out. Check outbound network access and firewall rules.`;
    if (failure.category === 'tls_certificate') return `TLS or certificate validation failed for ${target}. Certificate verification remains enabled.`;
    if (failure.category === 'authentication') return 'The SMTP server rejected authentication. Check the account and whether SMTP authentication is enabled.';
    if (failure.category === 'proxy_connect') return `A proxy or CONNECT tunnel failed while reaching ${target}.`;
    return error instanceof Error && !/pass(word)?|secret|token/i.test(error.message) ? error.message : 'Unknown mail transport error';
}

export function smtpFailureCategory(error: unknown) {
    return classifyNetworkError(error).category;
}
async function submitSmtpMail(transport: Pick<SmtpSender, 'sendMail'>, from: string, to: string, content: EmailContent) {
    const info = await transport.sendMail({ from, to, ...content });
    return Array.isArray(info.accepted) && info.accepted.length > 0;
}

/** Reuse the selected provider configuration and transport for a batch. */
export async function prepareEmailSender(): Promise<PreparedEmailSender> {
    const settings = await getMailSettings();
    const provider = mailProvider(settings);
    // Let the worker retry a failed settings read before resolving any environment fallback.
    const smtpSettings = provider === 'smtp' ? await loadSmtpSettings() : {};
    try {
        if (provider === 'graph') {
            const config = graphMailConfig(settings);
            return { provider, send: async (to, content) => {
                await sendGraphMail({ ...content, to }, config);
                return true;
            } };
        }
        const smtp = smtpConfigFromSettings(smtpSettings);
        requireValidSmtpFrom(smtp);
        const transport = queueSmtpTransport(smtp);
        return { provider, send: (to, content) => submitSmtpMail(transport, smtp.from, to, content) };
    } catch {
        return { provider, send: null };
    }
}

function absoluteAssetUrl(pathname: string): string {
    if (!pathname) return '';
    const baseUrl = (process.env.AUTH_URL || process.env.NEXTAUTH_URL || '').replace(/\/$/, '');
    return baseUrl ? `${baseUrl}${pathname}` : '';
}

function brandedEmail(branding: BrandingConfig, heading: string, content: string): string {
    const logoUrl = absoluteAssetUrl(branding.mainLogoUrl || branding.lightLogoUrl);
    const identity = logoUrl
        ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(branding.applicationName)}" style="display:block;max-height:48px;max-width:220px;object-fit:contain;" />`
        : `<h1 style="color:white;margin:0;font-size:20px;">${escapeHtml(branding.applicationName)}</h1>`;
    const footer = branding.footerText || (branding.supportEmail ? `Support: ${branding.supportEmail}` : '');
    return `
      <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;">
        <div style="background:linear-gradient(135deg,${branding.primaryColor},${branding.accentColor});padding:24px;border-radius:12px 12px 0 0;">${identity}</div>
        <div style="padding:24px;background:#f8fafc;border-radius:0 0 12px 12px;">
          <h2 style="color:#1e293b;margin-top:0;">${escapeHtml(heading)}</h2>
          ${content}
          ${footer ? `<p style="color:#64748b;font-size:12px;margin-top:20px;">${escapeHtml(footer)}</p>` : ''}
        </div>
      </div>`;
}

export async function sendEmail(options: EmailOptions): Promise<boolean> {
    let smtp: Awaited<ReturnType<typeof getSmtpConfig>> | undefined;
    let provider: 'smtp' | 'graph' = 'smtp';
    const recipients = [...new Set((Array.isArray(options.to) ? options.to : [options.to]).map((email) => email.trim()).filter(Boolean))];
    try {
        const mailSettings = await getMailSettings();
        provider = mailProvider(mailSettings);
        if (provider === 'graph') {
            if (!recipients.length) return false;
            const graph = graphMailConfig(mailSettings);
            let accepted = 0;
            for (const to of recipients) {
                try { await sendGraphMail({ ...options, to }, graph); accepted++; }
                catch { logger.error('Microsoft 365 did not accept a mail request'); }
            }
            await auditLog({ action: accepted === recipients.length ? 'email.provider_accepted' : 'email.delivery_failed', entity: 'email', metadata: { provider: 'graph', acceptedCount: accepted, recipientCount: recipients.length } });
            return accepted === recipients.length;
        }
        const branding = await getBrandingConfig();
        smtp = await getSmtpConfig(branding);
        requireValidSmtpFrom(smtp);
        if (!hasSmtpAuthentication(smtp)) {
            const message = 'SMTP credentials not configured, skipping email send';
            logger.warn(message, { subject: options.subject, recipientCount: recipients.length });
            await auditLog({ action: 'email.delivery_skipped', entity: 'email', metadata: { reason: message, subject: options.subject, recipientCount: recipients.length } });
            return false;
        }
        if (recipients.length === 0) {
            logger.warn('Email has no recipients, skipping send', { subject: options.subject });
            return false;
        }

        const transporter = createSmtpTransport(smtp);
        const failures: Array<{ recipient: string; message: string }> = [];
        let sentCount = 0;
        for (const recipient of recipients) {
            try {
                const { subject, html, text } = options;
                if (await submitSmtpMail(transporter, smtp.from, recipient, { subject, html, text })) sentCount += 1;
                else failures.push({ recipient, message: 'The SMTP server accepted no recipients.' });
            } catch (error) {
                failures.push({ recipient, message: formatSmtpError(error, smtp) });
            }
        }

        if (failures.length > 0) {
            const message = failures[0].message;
            logger.error('Failed to send email', { error: message, subject: options.subject, sentCount, failedCount: failures.length });
            await auditLog({
                action: 'email.delivery_failed',
                entity: 'email',
                metadata: { subject: options.subject, host: smtp.host, port: smtp.port, sentCount, failedCount: failures.length, error: message },
            });
            return false;
        }

        logger.info('Email sent successfully', { subject: options.subject, recipientCount: sentCount });
        await auditLog({ action: 'email.delivery_succeeded', entity: 'email', metadata: { subject: options.subject, recipientCount: sentCount } });
        return true;
    } catch (error) {
        const message = provider === 'graph' ? 'Microsoft 365 mail configuration or delivery failed' : formatSmtpError(error, smtp);
        logger.error('Failed to send email', { error: message, ...(provider === 'smtp' ? { subject: options.subject } : {}), recipientCount: recipients.length });
        await auditLog({
            action: 'email.delivery_failed',
            entity: 'email',
            metadata: { ...(provider === 'smtp' ? { subject: options.subject } : {}), provider, host: smtp?.host, port: smtp?.port, failedCount: recipients.length, error: message },
        });
        return false;
    }
}

// Notification templates use the recipient's language. Values are escaped before they are placed in the HTML.
const strong = (value: string) => `<strong>${escapeHtml(value)}</strong>`;

function ticketPanel(language: AppLanguage, ticketTitle: string, details = ''): string {
    return `<div style="background:white;padding:16px;border-radius:8px;border:1px solid #e2e8f0;">
            <p style="margin:0;color:#1e293b;"><strong>${translate(language, 'Title')}:</strong> ${escapeHtml(ticketTitle)}</p>${details ? `
            <p style="margin:8px 0 0;color:#475569;">${details}</p>` : ''}
          </div>`;
}

export function ticketCreatedEmail(branding: BrandingConfig, ticketKey: string, ticketTitle: string, language: AppLanguage = 'en'): EmailContent {
    return {
        subject: `[${ticketKey}] ${translate(language, 'Ticket Created')}: ${ticketTitle}`,
        html: brandedEmail(branding, translate(language, 'Ticket Created'), `
          <p style="color:#475569;">${translate(language, 'Your ticket {key} has been created successfully.', { key: strong(ticketKey) })}</p>
          ${ticketPanel(language, ticketTitle)}
          <p style="color:#64748b;font-size:12px;margin-top:16px;">${translate(language, 'You will be notified of updates to this ticket.')}</p>`),
    };
}

export function ticketAssignedEmail(branding: BrandingConfig, ticketKey: string, ticketTitle: string, language: AppLanguage = 'en'): EmailContent {
    return {
        subject: `[${ticketKey}] ${translate(language, 'Ticket Assigned to You')}: ${ticketTitle}`,
        html: brandedEmail(branding, translate(language, 'Ticket Assigned'), `
          <p style="color:#475569;">${translate(language, 'Ticket {key} has been assigned to you.', { key: strong(ticketKey) })}</p>
          ${ticketPanel(language, ticketTitle)}`),
    };
}

export function ticketUpdatedEmail(
    branding: BrandingConfig, ticketKey: string, ticketTitle: string, updateType: string, details: string, language: AppLanguage = 'en'
): EmailContent {
    const heading = translate(language, updateType);
    return {
        subject: `[${ticketKey}] ${heading}: ${ticketTitle}`,
        html: brandedEmail(branding, heading, `
          <p style="color:#475569;">${translate(language, 'Ticket {key} has been updated.', { key: strong(ticketKey) })}</p>
          ${ticketPanel(language, ticketTitle, escapeHtml(details))}`),
    };
}

export function newCommentEmail(
    branding: BrandingConfig, ticketKey: string, ticketTitle: string, excerpt: string, language: AppLanguage = 'en'
): EmailContent {
    return {
        subject: `[${ticketKey}] ${translate(language, 'New Comment')}: ${ticketTitle}`,
        html: brandedEmail(branding, translate(language, 'New Comment'), `
          <p style="color:#475569;">${translate(language, 'A new public comment was added to ticket {key}.', { key: strong(ticketKey) })}</p>
          ${ticketPanel(language, ticketTitle, escapeHtml(excerpt))}`),
    };
}

export function newTicketForDepartmentEmail(
    branding: BrandingConfig, ticketKey: string, ticketTitle: string, departmentName: string, language: AppLanguage = 'en'
): EmailContent {
    const heading = translate(language, 'New Ticket in {department}', { department: departmentName });
    return {
        subject: `[${ticketKey}] ${heading}: ${ticketTitle}`,
        html: brandedEmail(branding, heading, `
          <p style="color:#475569;">${translate(language, 'A new ticket {key} needs attention.', { key: strong(ticketKey) })}</p>
          ${ticketPanel(language, ticketTitle, `<strong>${translate(language, 'Department')}:</strong> ${escapeHtml(departmentName)}`)}
          <p style="color:#64748b;font-size:12px;margin-top:16px;">${translate(language, 'Sign in to {application} to claim this ticket.', { application: escapeHtml(branding.applicationName) })}</p>`),
    };
}
