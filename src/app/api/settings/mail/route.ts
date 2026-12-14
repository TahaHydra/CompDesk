import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { auditLog } from '@/lib/audit';
import { encryptSettingSecret } from '@/lib/settings-secret';
import { consumeDatabaseRateLimit } from '@/lib/database-rate-limit';
import { getMailSettings, graphAuthMethod, graphCertificatePair, graphMailConfig, GraphMailError, mailProvider, sendGraphMail } from '@/lib/graph-mail';
import { describeCertificate, normalizePem, parseCertificates } from '@/lib/tls-material';
import { loadMicrosoftCertificate, MicrosoftCredentialError } from '../../../../../scripts/microsoft-credential.mjs';

const pem = z.string().max(64 * 1024).transform(normalizePem);
const input = z.object({
    provider: z.enum(['smtp', 'graph']),
    tenantId: z.guid().or(z.literal('')),
    clientId: z.guid().or(z.literal('')),
    sender: z.string().email().or(z.literal('')),
    secret: z.string().max(4096).optional(),
    authMethod: z.enum(['client_secret', 'certificate']).optional(),
    // Blank keeps the saved value. null removes the certificate together with its private key.
    certificate: pem.nullable().optional(),
    privateKey: pem.optional(),
}).strict();

const CERTIFICATE_KEYS = ['mail_graph_certificate', 'mail_graph_private_key'];

/** Public details of the certificate in use. The private key is only ever reported as present or missing. */
function certificateStatus(values: Record<string, string>) {
    try {
        const { certificate, privateKey } = graphCertificatePair(values);
        return {
            certificate: certificate ? describeCertificate(parseCertificates(certificate)[0]) : null,
            privateKeyConfigured: Boolean(privateKey),
        };
    } catch {
        return { certificate: null, privateKeyConfigured: Boolean(values.mail_graph_private_key) };
    }
}

export async function GET() {
    const session = await auth();
    if (session?.user?.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Super Admin privileges required' }, { status: 403 });
    const values = await getMailSettings();
    return NextResponse.json({
        provider: mailProvider(values),
        tenantId: process.env.COMPDESK_GRAPH_TENANT_ID || values.mail_graph_tenant_id || '',
        clientId: process.env.COMPDESK_GRAPH_CLIENT_ID || values.mail_graph_client_id || '',
        sender: process.env.COMPDESK_GRAPH_SENDER || values.mail_graph_sender || '',
        secretConfigured: Boolean(process.env.COMPDESK_GRAPH_CLIENT_SECRET || values.mail_graph_secret),
        authMethod: graphAuthMethod(values),
        ...certificateStatus(values),
        environmentProvider: Boolean(process.env.COMPDESK_MAIL_PROVIDER),
        environmentAuthMethod: Boolean(process.env.COMPDESK_GRAPH_AUTH_METHOD),
    }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(req: NextRequest) {
    const session = await auth();
    if (session?.user?.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Super Admin privileges required' }, { status: 403 });
    try {
        const body = input.parse(await req.json());
        const values = await getMailSettings();
        // A key alone would be checked against a certificate from the environment and then never used.
        if (body.privateKey && (body.certificate === null || (!body.certificate && !values.mail_graph_certificate))) {
            throw new MicrosoftCredentialError('Upload the application certificate together with its private key.');
        }
        const entries: Record<string, string> = { mail_provider: body.provider, mail_graph_tenant_id: body.tenantId, mail_graph_client_id: body.clientId, mail_graph_sender: body.sender };
        if (body.authMethod) entries.mail_graph_auth_method = body.authMethod;
        if (body.secret) entries.mail_graph_secret = encryptSettingSecret(body.secret);
        if (body.certificate) entries.mail_graph_certificate = body.certificate;
        if (body.privateKey) entries.mail_graph_private_key = encryptSettingSecret(body.privateKey);
        const removesCertificate = body.certificate === null;
        const next = { ...values, ...(removesCertificate ? { mail_graph_certificate: '', mail_graph_private_key: '' } : {}), ...entries };
        // A new certificate or key must work with its counterpart before either replaces the saved pair.
        if (body.certificate || body.privateKey) loadMicrosoftCertificate(graphCertificatePair(next));
        if (body.provider === 'graph') graphMailConfig(next);
        await prisma.$transaction([
            ...Object.entries(entries).map(([key, value]) => prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })),
            ...(removesCertificate ? [prisma.appSetting.deleteMany({ where: { key: { in: CERTIFICATE_KEYS } } })] : []),
        ]);
        await auditLog({
            userId: session.user.id, action: 'mail.configuration_updated', entity: 'settings',
            metadata: { provider: body.provider, ...(body.authMethod ? { authMethod: body.authMethod } : {}), certificateChanged: Boolean(body.certificate || body.privateKey || removesCertificate) },
        });
        return NextResponse.json({ success: true });
    } catch (error) {
        if (error instanceof MicrosoftCredentialError) return NextResponse.json({ error: error.message }, { status: 400 });
        return NextResponse.json({ error: 'Invalid mail configuration or unavailable encryption key' }, { status: 400 });
    }
}

export async function POST(req: NextRequest) {
    const session = await auth();
    if (session?.user?.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Super Admin privileges required' }, { status: 403 });
    try {
        const { recipient } = z.object({ recipient: z.string().email() }).strict().parse(await req.json());
        const limit = await consumeDatabaseRateLimit('graph-mail-test', session.user.id, 5, 60000);
        if (!limit.allowed) return NextResponse.json({ error: 'Too many mail tests' }, { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } });
        const values = await getMailSettings();
        if (mailProvider(values) !== 'graph') return NextResponse.json({ error: 'Save Microsoft 365 mail settings first' }, { status: 400 });
        await sendGraphMail({ to: recipient, subject: 'CompDesk mail test', html: '<p>CompDesk Microsoft 365 mail configuration test.</p>' }, graphMailConfig(values));
        await auditLog({ userId: session.user.id, action: 'mail.test_accepted', entity: 'email', metadata: { provider: 'graph' } });
        return NextResponse.json({ accepted: true });
    } catch (error) {
        // These messages are written by CompDesk and never include Microsoft's response or any credential.
        const known = error instanceof GraphMailError || error instanceof MicrosoftCredentialError;
        return NextResponse.json({ error: known ? error.message : 'Microsoft 365 test was not accepted. Check app credentials, mailbox scope and outbound HTTPS access.' }, { status: 502 });
    }
}
