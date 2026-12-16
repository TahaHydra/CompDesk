'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { PemField } from '@/components/admin/pem-field';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatDate } from '@/lib/dates';

type MailProvider = 'smtp' | 'graph';
type AuthMethod = 'client_secret' | 'certificate';
interface Config {
    provider: MailProvider;
    tenantId: string;
    clientId: string;
    sender: string;
    secretConfigured: boolean;
    authMethod: AuthMethod;
    certificate: { subject: string; validTo: string; expired: boolean } | null;
    privateKeyConfigured: boolean;
    environmentProvider: boolean;
    environmentAuthMethod: boolean;
}
interface Draft { provider: MailProvider; tenantId: string; clientId: string; sender: string; authMethod: AuthMethod; secret: string; certificate: string; privateKey: string }

const EMPTY_DRAFT: Draft = { provider: 'smtp', tenantId: '', clientId: '', sender: '', authMethod: 'client_secret', secret: '', certificate: '', privateKey: '' };
const FIELD_LABELS = { tenantId: 'Tenant ID', clientId: 'Application client ID', sender: 'Sender mailbox' } as const;
const EXPIRY_WARNING_MS = 30 * 24 * 60 * 60 * 1000;

async function request(method: 'PATCH' | 'POST', body: object, failure: string) {
    const response = await fetch('/api/settings/mail', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.ok) return;
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || failure);
}

export function GraphMailSettings({ onProviderChange }: { onProviderChange?: (provider: MailProvider) => void } = {}) {
    const { t, language } = useLanguage();
    const client = useQueryClient();
    const query = useQuery<Config>({ queryKey: ['mail-settings'], refetchOnWindowFocus: false, queryFn: async () => { const res = await fetch('/api/settings/mail'); if (!res.ok) throw new Error('Mail settings unavailable'); return res.json(); } });
    const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
    const [recipient, setRecipient] = useState('');
    const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
    const config = query.data;
    useEffect(() => {
        if (!config) return;
        const { provider, tenantId, clientId, sender, authMethod } = config;
        setDraft({ ...EMPTY_DRAFT, provider, tenantId, clientId, sender, authMethod });
        onProviderChange?.(provider);
    }, [config, onProviderChange]);

    const refresh = () => {
        void client.invalidateQueries({ queryKey: ['mail-settings'] });
        void client.invalidateQueries({ queryKey: ['settings'] });
    };
    const fail = (error: Error) => setMessage({ text: t(error.message), failed: true });
    const save = useMutation({
        mutationFn: () => request('PATCH', draft, 'Could not save mail settings'),
        onSuccess: () => { setDraft((value) => ({ ...value, secret: '', certificate: '', privateKey: '' })); setMessage({ text: t('Mail settings saved'), failed: false }); refresh(); },
        onError: fail,
    });
    const removeCertificate = useMutation({
        mutationFn: () => request('PATCH', { provider: config!.provider, tenantId: config!.tenantId, clientId: config!.clientId, sender: config!.sender, certificate: null }, 'Could not save mail settings'),
        onSuccess: () => { setMessage({ text: t('Certificate and private key removed'), failed: false }); refresh(); },
        onError: fail,
    });
    const test = useMutation({
        mutationFn: () => request('POST', { recipient }, 'Microsoft 365 test failed'),
        onSuccess: () => setMessage({ text: t('Microsoft 365 accepted the test message; delivery is not yet confirmed.'), failed: false }),
        onError: fail,
    });
    const busy = save.isPending || removeCertificate.isPending;
    const certificate = config?.certificate;
    const expiring = certificate && !certificate.expired && Date.parse(certificate.validTo) - Date.now() < EXPIRY_WARNING_MS;

    return <Card><CardHeader><CardTitle>{t('Email delivery provider')}</CardTitle></CardHeader><CardContent className="space-y-4">
        {query.isError ? <p role="alert">{t('Mail settings unavailable')} <Button variant="outline" onClick={() => void query.refetch()}>{t('Retry')}</Button></p> : null}
        <div className="space-y-2"><Label htmlFor="mail-provider">{t('Provider')}</Label><Select value={draft.provider} disabled={!config || busy || config.environmentProvider} onValueChange={(provider: MailProvider) => { setDraft({ ...draft, provider }); onProviderChange?.(provider); }}><SelectTrigger id="mail-provider"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="smtp">SMTP</SelectItem><SelectItem value="graph">{t('Microsoft 365 / Graph')}</SelectItem></SelectContent></Select></div>
        {config?.environmentProvider ? <p className="text-xs text-muted-foreground">{t('The environment controls the selected provider.')}</p> : null}
        {draft.provider === 'graph' ? <>
            <p className="text-sm text-muted-foreground">{t('Use a dedicated Entra mail application scoped to your sender mailbox. Sign-in configuration is separate.')}</p>
            <div className="grid gap-4 sm:grid-cols-2">
                {(['tenantId', 'clientId', 'sender'] as const).map((key) => (
                    <div key={key} className="space-y-2">
                        <Label htmlFor={`graph-${key}`}>{t(FIELD_LABELS[key])}</Label>
                        <Input id={`graph-${key}`} type={key === 'sender' ? 'email' : 'text'} autoComplete="off" value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
                    </div>
                ))}
                <div className="space-y-2">
                    <Label htmlFor="graph-auth-method">{t('Application authentication')}</Label>
                    <Select value={draft.authMethod} disabled={busy || config?.environmentAuthMethod} onValueChange={(authMethod: AuthMethod) => setDraft({ ...draft, authMethod })}>
                        <SelectTrigger id="graph-auth-method"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="client_secret">{t('Client Secret')}</SelectItem><SelectItem value="certificate">{t('Certificate')}</SelectItem></SelectContent>
                    </Select>
                </div>
            </div>
            {draft.authMethod === 'client_secret' ? (
                <div className="space-y-2">
                    <Label htmlFor="graph-secret">{t('Application client secret')}</Label>
                    <Input id="graph-secret" type="password" autoComplete="new-password" value={draft.secret} placeholder={config?.secretConfigured ? t('Configured; enter a replacement only') : undefined} onChange={(event) => setDraft({ ...draft, secret: event.target.value })} />
                </div>
            ) : (
                <div className="space-y-4 rounded-lg border p-4">
                    <p className="text-sm text-muted-foreground">{t('Upload the public certificate to the app registration under Certificates & secrets. To renew it, upload the new one there first, then replace both fields here together.')}</p>
                    {certificate ? (
                        <div className={`flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm ${certificate.expired ? 'border-destructive/40 text-destructive' : expiring ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200' : ''}`}>
                            {certificate.expired || expiring ? <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
                            <span className="min-w-0 flex-1 break-words">{certificate.subject} · {t(certificate.expired ? 'expired on {date}' : 'expires on {date}', { date: formatDate(certificate.validTo, language) })}</span>
                            {draft.authMethod !== config?.authMethod || config?.authMethod !== 'certificate' ? (
                                <ConfirmDestructiveAction title={t('Remove the certificate?')} description={t('The saved certificate and its private key will be deleted from CompDesk.')} confirmLabel={t('Yes, remove')}
                                    pending={busy} onConfirm={() => removeCertificate.mutate()} trigger={<Button type="button" variant="ghost" size="sm"><Trash2 className="mr-1 h-3.5 w-3.5" />{t('Remove certificate')}</Button>} />
                            ) : null}
                        </div>
                    ) : null}
                    <PemField id="graph-certificate" label={t('Application certificate (PEM)')} value={draft.certificate} disabled={busy} onChange={(value) => setDraft({ ...draft, certificate: value })} />
                    <PemField id="graph-private-key" privateKey configured={config?.privateKeyConfigured} label={t('Application private key (PEM)')} value={draft.privateKey} disabled={busy} onChange={(value) => setDraft({ ...draft, privateKey: value })}
                        help={t('RSA key of 2048 bits or more, without a passphrase. It is encrypted before it is stored and is never shown again.')} />
                </div>
            )}
            <div><a className="text-sm underline" href="https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac" target="_blank" rel="noreferrer">{t('Mailbox permission documentation')}</a></div>
        </> : <p className="text-sm text-muted-foreground">{t('SMTP configuration remains available below.')}</p>}
        {config?.provider === 'graph' ? <div className="flex flex-wrap items-end gap-3"><div className="space-y-2"><Label htmlFor="graph-recipient">{t('Test recipient')}</Label><Input id="graph-recipient" type="email" value={recipient} onChange={(event) => setRecipient(event.target.value)} /></div><Button variant="outline" disabled={!recipient || test.isPending || busy} onClick={() => { setMessage(null); test.mutate(); }}>{t('Send test message')}</Button></div> : null}
        <div className="flex justify-end border-t pt-4">
            <Button disabled={!config || busy} onClick={() => { setMessage(null); save.mutate(); }}>{t('Save mail settings')}</Button>
        </div>
        {message ? <p role={message.failed ? 'alert' : 'status'} className={`text-sm ${message.failed ? 'text-destructive' : ''}`}>{message.text}</p> : null}
    </CardContent></Card>;
}
