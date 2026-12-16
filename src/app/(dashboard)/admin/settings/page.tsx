'use client';
import { GraphMailSettings } from '@/components/admin/graph-mail-settings';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { PageHeader } from '@/components/layout/page-header';
import { Settings, Mail, Shield, Send, Save, AlertTriangle, CheckCircle2, Link as LinkIcon, Plus, X, Lock, Upload, Loader2, Webhook, History } from 'lucide-react';
import { BrandingSettings } from '@/components/admin/branding-settings';
import { UpdateSettings } from '@/components/admin/update-settings';
import { DemoSettings } from '@/components/admin/demo-settings';
import { PeoplePrivacySettings } from '@/components/admin/people-privacy-settings';
import { WorkspaceLanguageSettings } from '@/components/admin/workspace-language-settings';
import { parseSettingsSection, SettingsNavigation, type SettingsSectionId } from '@/components/admin/settings-navigation';
import { TicketLevelSettings } from '@/components/admin/ticket-level-settings';
import { TicketStatusSettings } from '@/components/admin/ticket-status-settings';
import { useLanguage } from '@/components/providers/language-provider';
import { FEATURE_FLAGS } from '@/lib/feature-flag-defaults';
import { Switch } from '@/components/ui/switch';
import { useState, useEffect } from 'react';
import { copyText } from '@/lib/browser-clipboard';
import { formatDateTime } from '@/lib/dates';
import { parseDashboardLinks, type DashboardLink } from '@/lib/dashboard-links';

import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { SsoSettings } from '@/components/admin/sso-settings';
import { SmtpCertificates } from '@/components/admin/smtp-certificates';
import { useSettingsDraft } from '@/components/admin/use-settings-draft';

const SMTP_KEYS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_password', 'smtp_from', 'smtp_secure', 'smtp_require_tls'] as const;
const SMTP_ALLOW_EMPTY = new Set(['smtp_user', 'smtp_from']);

function SmtpSettingsTab() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const { draft, set, markSaved, changes } = useSettingsDraft(settings, SMTP_KEYS, SMTP_ALLOW_EMPTY);
    const smtp = Object.fromEntries(SMTP_KEYS.map((key) => [key, draft[key] ?? ''])) as Record<(typeof SMTP_KEYS)[number], string>;
    const setSmtp = (next: typeof smtp) => { for (const key of SMTP_KEYS) if (next[key] !== smtp[key]) set(key, next[key]); };
    const [diagnostic, setDiagnostic] = useState<{ success: boolean; correlationId: string; message?: string; error?: string; category?: string; fromAccepted?: boolean | null; relayAccepted?: boolean; acceptedRecipients?: string[]; rejectedRecipients?: string[]; response?: string | null; responseStatus?: string | null; messageId?: string | null } | null>(null);
    const smtpPasswordConfigured = settings?.smtp_password_configured === 'true';
    const migrationRequired = settings?.smtp_password_migration_required === 'true';
    const encryptionReady = settings?.smtp_encryption_key_configured === 'true';
    const passwordSource = settings?.smtp_password_source ?? 'missing';
    const ignoredEnvironmentPlaceholder = settings?.smtp_environment_placeholder_ignored === 'true';

    // Sends only this card's changed fields, so unsaved edits in other cards are never overwritten.
    const save = async () => {
        const payload = changes();
        if (Object.keys(payload).length) await updateSettings(payload);
        markSaved(Object.keys(payload));
        await queryClient.invalidateQueries({ queryKey: ['settings'] });
    };
    const saveMutation = useMutation({ mutationFn: save, onSuccess: () => toast({ title: t('SMTP settings saved') }), onError: (error: Error) => toast({ title: t('Failed to save SMTP settings'), description: t(error.message), variant: 'destructive' }) });
    const runDiagnostic = async (path: string) => {
        await save();
        const response = await fetch(path, { method: 'POST' });
        const payload = await response.json().catch(() => ({ error: 'The server returned an invalid response' }));
        setDiagnostic(payload);
        if (!response.ok) throw new Error(payload.error || 'SMTP diagnostic failed');
        return payload;
    };
    const verifyMutation = useMutation({ mutationFn: () => runDiagnostic('/api/settings/verify-smtp'), onSuccess: (data) => toast({ title: t('SMTP verification succeeded'), description: t(data.message) }), onError: (error: Error) => toast({ title: t('SMTP verification failed'), description: t(error.message), variant: 'destructive' }) });
    const sendMutation = useMutation({ mutationFn: () => runDiagnostic('/api/settings/test-email'), onSuccess: (data) => toast({ title: t('Real test message submitted'), description: t(data.message) }), onError: (error: Error) => toast({ title: t('SMTP delivery test failed'), description: t(error.message), variant: 'destructive' }) });
    const migrateMutation = useMutation({ mutationFn: async () => { const response = await fetch('/api/settings/migrate-smtp-secret', { method: 'POST' }); const payload = await response.json(); if (!response.ok) throw new Error(payload.error || 'Migration failed'); return payload; }, onSuccess: async (data) => { await queryClient.invalidateQueries({ queryKey: ['settings'] }); toast({ title: t('SMTP secret migration'), description: t(data.message) }); }, onError: (error: Error) => toast({ title: t('Migration failed'), description: t(error.message), variant: 'destructive' }) });
    const pending = saveMutation.isPending || verifyMutation.isPending || sendMutation.isPending || migrateMutation.isPending;
    const validFrom = /^(?:.*<)?[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/.test(smtp.smtp_from.trim());

    return <div className="space-y-6"><Card className="border-0 shadow-sm"><CardHeader><CardTitle className="flex items-center gap-2 text-base"><Mail className="h-4 w-4" /> {t('SMTP Configuration')}</CardTitle></CardHeader><CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="smtp-host">{t('SMTP Host')}</Label><Input id="smtp-host" value={smtp.smtp_host} onChange={(event) => setSmtp({ ...smtp, smtp_host: event.target.value })} /></div><div className="space-y-2"><Label htmlFor="smtp-port">{t('Port')}</Label><Input id="smtp-port" inputMode="numeric" value={smtp.smtp_port} onChange={(event) => setSmtp({ ...smtp, smtp_port: event.target.value })} /></div></div>
        <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="smtp-user">{t('Username / Email')}</Label><Input id="smtp-user" autoComplete="username" value={smtp.smtp_user} onChange={(event) => setSmtp({ ...smtp, smtp_user: event.target.value })} /></div><div className="space-y-2"><Label htmlFor="smtp-password">{t('Password')}</Label><Input id="smtp-password" type="password" autoComplete="new-password" placeholder={smtpPasswordConfigured ? t('Configured; enter a replacement only') : t('Required unless a client certificate is used')} value={smtp.smtp_password} onChange={(event) => setSmtp({ ...smtp, smtp_password: event.target.value })} /><p className="text-xs text-muted-foreground">{t('Saved passwords are encrypted with AES-256-GCM.')} {t(passwordSource === 'environment' ? 'In use: the environment, which overrides the saved password.' : passwordSource === 'database' ? 'In use: the saved password.' : 'No password is configured.')}</p></div></div>
        <div className="grid gap-4 sm:grid-cols-3"><div className="space-y-2"><Label htmlFor="smtp-from">{t('From Address')}</Label><Input id="smtp-from" value={smtp.smtp_from} onChange={(event) => setSmtp({ ...smtp, smtp_from: event.target.value })} aria-invalid={Boolean(smtp.smtp_from && !validFrom)} /><p className="text-xs text-muted-foreground">{t('Required before notifications or a real-send test.')}</p></div><div className="space-y-2"><Label htmlFor="smtp-secure">{t('Transport security')}</Label><Select value={smtp.smtp_secure} onValueChange={(value) => setSmtp({ ...smtp, smtp_secure: value, smtp_require_tls: value === 'true' ? 'false' : 'true' })}><SelectTrigger id="smtp-secure"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="false">STARTTLS</SelectItem><SelectItem value="true">{t('Implicit TLS')}</SelectItem></SelectContent></Select></div><div className="space-y-2"><Label htmlFor="smtp-require-tls">{t('Require STARTTLS')}</Label><Select value={smtp.smtp_require_tls} disabled={smtp.smtp_secure === 'true'} onValueChange={(value) => setSmtp({ ...smtp, smtp_require_tls: value })}><SelectTrigger id="smtp-require-tls"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="true">{t('Required')}</SelectItem><SelectItem value="false">{t('Not required')}</SelectItem></SelectContent></Select></div></div>
        <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">{t('Port 587 requires STARTTLS and keeps certificate verification enabled. Port 465 requires implicit TLS. Verification checks connectivity and authentication only. A real-send test can show that the SMTP server accepted a message for relay using the configured From address; it cannot prove final mailbox delivery.')}</div>
        {ignoredEnvironmentPlaceholder ? <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{t('A documented placeholder in SMTP_PASS/SMTP_PASSWORD was ignored. The encrypted database password is being used when available.')}</div> : null}
        {!encryptionReady ? <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{t('APP_SETTINGS_ENCRYPTION_KEY is not available to this running server. Configure a 32-byte key and restart the standalone server or app container before saving a database SMTP password.')}</div> : null}
        {migrationRequired ? <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"><span>{t('An existing plaintext SMTP password requires one-time encryption.')}</span><Button variant="outline" size="sm" onClick={() => migrateMutation.mutate()} disabled={pending || !encryptionReady}>{t('Encrypt existing password')}</Button></div> : null}
        {diagnostic ? <div role="status" className={`rounded-lg border p-3 text-sm ${diagnostic.success ? 'border-green-300 bg-green-50 text-green-900' : 'border-destructive/30 bg-destructive/5 text-destructive'}`}><p>{t(diagnostic.message ?? diagnostic.error ?? 'Request failed')}</p><p className="mt-1 text-xs">{t('Correlation ID: {id}', { id: diagnostic.correlationId })}{diagnostic.category ? ` · ${diagnostic.category}` : ''}</p>{diagnostic.fromAccepted === null ? <p className="mt-1 text-xs">{t('From address was not tested.')}</p> : null}{diagnostic.acceptedRecipients ? <p className="mt-1 text-xs">{t('Accepted recipients: {list}', { list: diagnostic.acceptedRecipients.length ? diagnostic.acceptedRecipients.join(', ') : t('none') })}</p> : null}{diagnostic.rejectedRecipients?.length ? <p className="mt-1 text-xs">{t('Rejected recipients: {list}', { list: diagnostic.rejectedRecipients.join(', ') })}</p> : null}{diagnostic.responseStatus || diagnostic.response ? <p className="mt-1 break-words text-xs">{t('SMTP response: {response}', { response: [diagnostic.responseStatus, diagnostic.response ?? t('not provided')].filter(Boolean).join(' · ') })}</p> : null}{diagnostic.messageId ? <p className="mt-1 break-all text-xs">{t('Message ID: {id}', { id: diagnostic.messageId })}</p> : null}</div> : null}
        <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <div className="flex flex-wrap gap-3"><Button variant="outline" onClick={() => verifyMutation.mutate()} disabled={!settings || pending || Boolean(smtp.smtp_password && !encryptionReady)}><Shield className="mr-2 h-4 w-4" />{t('Verify Connection & Authentication')}</Button><Button variant="outline" onClick={() => sendMutation.mutate()} disabled={!settings || pending || !validFrom || Boolean(smtp.smtp_password && !encryptionReady)}><Send className="mr-2 h-4 w-4" />{t('Send Real Test Message')}</Button></div>
            <Button className="ml-auto" onClick={() => saveMutation.mutate()} disabled={!settings || pending || Boolean(smtp.smtp_password && !encryptionReady)}><Save className="mr-2 h-4 w-4" />{t('Save Settings')}</Button>
        </div>
    </CardContent></Card></div>;
}
function MailSettingsTab() {
    const [provider, setProvider] = useState<'smtp' | 'graph' | null>(null);

    return <div className="space-y-6">
        <GraphMailSettings onProviderChange={setProvider} />
        {provider === 'smtp' ? <><SmtpSettingsTab /><SmtpCertificates /></> : null}
    </div>;
}

function EmailTogglesTab() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();

    const { data: settings } = useQuery<SettingsMap>({
        queryKey: ['settings'],
        queryFn: loadSettings,
        throwOnError: true,
    });

    const toggles = [
        { key: 'email_on_ticket_created', label: t('Ticket Created'), desc: t('Notify the requester and department agents when a ticket is created') },
        { key: 'email_on_ticket_assigned', label: t('Ticket Assigned'), desc: t('Notify the agent when a ticket is assigned to them') },
        { key: 'email_on_ticket_updated', label: t('Ticket Updated'), desc: t('Notify watchers when tracked ticket fields change; this also controls escalation emails') },
        { key: 'email_on_new_comment', label: t('New Comment'), desc: t('Notify watchers when a new comment is added') },
    ];

    const saveMutation = useMutation({
        mutationFn: async (data: Record<string, string>) => updateSettings(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['settings'] });
            toast({ title: t('Email preferences saved') });
        },
        onError: (error: Error) => toast({ title: t('Email preference could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    const handleToggle = (key: string) => {
        const current = settings?.[key] === 'true';
        saveMutation.mutate({ [key]: String(!current) });
    };
    // Same readiness the server enforces for the active provider; turning a notification off is always allowed.
    const deliveryReady = settings?.email_delivery_ready === 'true';

    return (
        <Card className="border-0 shadow-sm">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                <CardTitle className="flex items-center gap-2 text-base">
                    <Mail className="h-4 w-4" aria-hidden="true" />{t('Email Notifications')}
                </CardTitle>
                <Button asChild size="sm" variant="outline">
                    <Link href="/admin/logs?view=email">
                        <History className="mr-2 h-4 w-4" aria-hidden="true" />{t('View delivery logs')}
                    </Link>
                </Button>
            </CardHeader>
            <CardContent className="space-y-4">
                {settings && !deliveryReady && settings.email_delivery_issue ? (
                    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{t(settings.email_delivery_issue)}</span>
                    </div>
                ) : null}
                {toggles.map((toggle) => {
                    const enabled = settings?.[toggle.key] === 'true';
                    return (
                        <div key={toggle.key} className="flex items-center justify-between p-3 rounded-lg border">
                            <div>
                                <p className="text-sm font-medium">{t(toggle.label)}</p>
                                <p className="text-xs text-muted-foreground">{t(toggle.desc)}</p>
                            </div>
                            <Button
                                variant={enabled ? 'default' : 'outline'}
                                size="sm"
                                onClick={() => handleToggle(toggle.key)}
                                aria-label={t(toggle.label)}
                                aria-pressed={enabled}
                                disabled={saveMutation.isPending || (!enabled && !deliveryReady)}
                                className="gap-1.5 min-w-[80px]"
                            >
                                {enabled ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
                                {enabled ? t('On') : t('Off')}
                            </Button>
                        </div>
                    );
                })}
            </CardContent>
        </Card>
    );
}

function DashboardLinksTab() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const { data: queues = [] } = useQuery<Array<{ id: string; name: string }>>({
        queryKey: ['queues', 'quick-links'],
        queryFn: async () => { const response = await fetch('/api/queues?accessible=true'); if (!response.ok) throw new Error('Failed to load departments'); return response.json(); },
    });
    const { data: categories = [] } = useQuery<Array<{ id: string; name: string; queueId: string }>>({
        queryKey: ['categories', 'quick-links'],
        queryFn: async () => { const response = await fetch('/api/categories'); if (!response.ok) throw new Error('Failed to load categories'); return response.json(); },
    });
    const [links, setStoredLinks] = useState<DashboardLink[]>([]);
    // Saving another settings section reloads every setting; keep links that are being edited.
    const [edited, setEdited] = useState(false);
    const setLinks: typeof setStoredLinks = (next) => { setEdited(true); setStoredLinks(next); };
    const [uploadingIndex, setUploadingIndex] = useState<number | null>(null);

    useEffect(() => { if (settings?.dashboard_links && !edited) setStoredLinks(parseDashboardLinks(settings.dashboard_links)); }, [settings, edited]);

    const saveMutation = useMutation({
        mutationFn: async () => {
            const response = await fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dashboard_links: links }) });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to save dashboard links');
        },
        onSuccess: async () => {
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['settings'] }), queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] })]);
            setEdited(false);
            toast({ title: t('Dashboard links saved') });
        },
        onError: (error: Error) => toast({ title: t('Links could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    const addLink = () => setLinks((current) => [...current, { type: 'external', title: '', url: '', iconUrl: '' }]);
    const removeLink = (index: number) => setLinks((current) => current.filter((_, itemIndex) => itemIndex !== index));
    const updateCommon = (index: number, values: Partial<Pick<DashboardLink, 'title' | 'iconUrl'>>) => setLinks((current) => current.map((link, itemIndex) => itemIndex === index ? { ...link, ...values } : link));
    const changeType = (index: number, type: DashboardLink['type']) => setLinks((current) => current.map((link, itemIndex) => {
        if (itemIndex !== index || link.type === type) return link;
        return type === 'external'
            ? { type: 'external', title: link.title, url: '', iconUrl: link.iconUrl }
            : { type: 'ticket_form', title: link.title, queueId: '', iconUrl: link.iconUrl };
    }));
    const uploadIcon = async (index: number, file?: File) => {
        if (!file) return;
        const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/x-icon', 'image/vnd.microsoft.icon']);
        if (!allowedTypes.has(file.type) || file.size > 5 * 1024 * 1024) { toast({ title: t('Icon could not be uploaded'), description: t('Choose a supported image no larger than 5 MB.'), variant: 'destructive' }); return; }
        setUploadingIndex(index);
        try {
            const form = new FormData(); form.set('file', file);
            const response = await fetch('/api/settings/quick-link-icons', { method: 'POST', body: form });
            const payload = await response.json() as { url?: string; error?: string };
            if (!response.ok || !payload.url) throw new Error(payload.error || 'Icon upload failed');
            updateCommon(index, { iconUrl: payload.url });
            toast({ title: t('Icon ready'), description: t('Save links to publish it.') });
        } catch (error) { toast({ title: t('Icon could not be uploaded'), description: error instanceof Error ? t(error.message) : undefined, variant: 'destructive' }); }
        finally { setUploadingIndex(null); }
    };
    const invalid = links.some((link) => !link.title.trim() || (link.type === 'external' ? !link.url.trim() : !link.queueId || Boolean(link.categoryId && !categories.some((category) => category.id === link.categoryId && category.queueId === link.queueId))));

    return (
        <Card className="border-0 shadow-sm"><CardHeader className="flex flex-row items-center justify-between"><CardTitle className="flex items-center gap-2 text-base"><LinkIcon className="h-4 w-4" /> {t('Custom Dashboard Links')}</CardTitle><Button variant="outline" size="sm" onClick={addLink} disabled={links.length >= 16} className="h-8 gap-1"><Plus className="h-3.5 w-3.5" /> {t('Add Link')}</Button></CardHeader>
            <CardContent className="space-y-4"><p className="rounded-lg border bg-muted/35 p-3 text-sm text-muted-foreground">{t('External resources open in a new tab. Ticket-form links preselect routing and always use the current server-resolved form template.')}</p>
                {!links.length ? <div className="rounded-lg border border-dashed py-8 text-center text-muted-foreground">{t('No custom links added yet.')}</div> : <div className="space-y-3">{links.map((link, index) => {
                    const departmentCategories = categories.filter((category) => link.type === 'ticket_form' && category.queueId === link.queueId);
                    return <div key={index} className="grid gap-3 rounded-lg border bg-muted/25 p-3 lg:grid-cols-[160px_minmax(0,1fr)_minmax(0,2fr)_220px_auto] lg:items-end">
                        <div className="space-y-1"><Label className="text-xs text-muted-foreground">{t('Type')}</Label><Select value={link.type} onValueChange={(value) => changeType(index, value as DashboardLink['type'])}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="external">{t('External resource')}</SelectItem><SelectItem value="ticket_form">{t('Ticket form')}</SelectItem></SelectContent></Select></div>
                        <div className="space-y-1"><Label className="text-xs text-muted-foreground">{t('Title')}</Label><Input value={link.title} onChange={(event) => updateCommon(index, { title: event.target.value })} /></div>
                        {link.type === 'external' ? <div className="space-y-1"><Label className="text-xs text-muted-foreground">URL</Label><Input placeholder="https://intranet.example.com" value={link.url} onChange={(event) => setLinks((current) => current.map((item, itemIndex) => itemIndex === index && item.type === 'external' ? { ...item, url: event.target.value } : item))} /></div> : <div className="grid gap-2 sm:grid-cols-2"><div className="space-y-1"><Label className="text-xs text-muted-foreground">{t('Department')}</Label><Select value={link.queueId || undefined} onValueChange={(queueId) => setLinks((current) => current.map((item, itemIndex) => itemIndex === index && item.type === 'ticket_form' ? { ...item, queueId, categoryId: undefined } : item))}><SelectTrigger><SelectValue placeholder={t('Select department')} /></SelectTrigger><SelectContent>{queues.map((queue) => <SelectItem key={queue.id} value={queue.id}>{queue.name}</SelectItem>)}</SelectContent></Select></div><div className="space-y-1"><Label className="text-xs text-muted-foreground">{t('Category (optional)')}</Label><Select value={link.categoryId ?? 'none'} disabled={!link.queueId} onValueChange={(categoryId) => setLinks((current) => current.map((item, itemIndex) => itemIndex === index && item.type === 'ticket_form' ? { ...item, categoryId: categoryId === 'none' ? undefined : categoryId } : item))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">{t('Department default')}</SelectItem>{departmentCategories.map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}</SelectContent></Select></div></div>}
                        <div className="space-y-1"><Label className="text-xs text-muted-foreground">{t('Icon (optional)')}</Label><div className="flex items-center gap-2"><div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-md border bg-card">{link.iconUrl ? <Image src={link.iconUrl} alt="" width={32} height={32} className="h-8 w-8 object-contain" unoptimized /> : <LinkIcon className="h-4 w-4 text-muted-foreground" />}</div><label className="inline-flex h-9 cursor-pointer items-center rounded-md border bg-background px-3 text-xs font-medium">{uploadingIndex === index ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1.5 h-3.5 w-3.5" />}{t('Upload')}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/x-icon,image/vnd.microsoft.icon,.ico" className="sr-only" disabled={uploadingIndex !== null} onChange={(event) => uploadIcon(index, event.target.files?.[0])} /></label>{link.iconUrl ? <Button type="button" variant="ghost" size="icon" aria-label={t('Remove icon: {name}', { name: link.title || t('Quick link') })} onClick={() => updateCommon(index, { iconUrl: '' })}><X className="h-4 w-4" /></Button> : null}</div></div>
                        <Button variant="ghost" size="icon" className="text-destructive" onClick={() => removeLink(index)} aria-label={t('Remove link')}><X className="h-4 w-4" /></Button>
                    </div>;
                })}</div>}
                <div className="flex justify-end border-t pt-4"><Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || uploadingIndex !== null || invalid} className="gap-2"><Save className="h-4 w-4" /> {t('Save Links')}</Button></div>
            </CardContent></Card>
    );
}
function SecuritySettingsTab() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({
        queryKey: ['settings'],
        queryFn: loadSettings,
        throwOnError: true,
    });

    const localEnabled = settings?.login_local_enabled !== 'false';

    const toggleMutation = useMutation({
        mutationFn: async (enabled: boolean) => updateSettings({ login_local_enabled: String(enabled) }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['settings'] });
            toast({ title: t('Security setting updated') });
        },
        onError: (error: Error) => toast({ title: t('Security setting could not be updated'), description: t(error.message), variant: 'destructive' }),
    });

    return (
        <Card className="mt-4 border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><Lock className="h-5 w-5" /> {t('Login Security')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
                <div className="flex items-center justify-between p-4 rounded-lg border">
                    <div className="space-y-1">
                        <p className="font-medium">{t('Allow local password login')}</p>
                        <p className="text-sm text-muted-foreground">
                            {t('When disabled, users can only sign in through the configured single sign-on provider. Local accounts created in the admin panel will not be able to log in with their password.')}
                        </p>
                    </div>
                    <Switch
                        aria-label={t('Allow local password login')}
                        checked={localEnabled}
                        onCheckedChange={(checked) => toggleMutation.mutate(checked)}
                        disabled={toggleMutation.isPending}
                    />
                </div>
                {!localEnabled && (
                    <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                        <p className="text-sm text-amber-800 dark:text-amber-200">
                            {t('Local login is currently disabled. Only single sign-on is allowed. Make sure single sign-on works before relying on it alone.')}
                        </p>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

function FeatureFlagsTab() {
    const router = useRouter();
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({
        queryKey: ['settings'],
        queryFn: loadSettings,
        throwOnError: true,
    });

    const flags = [
        {
            key: 'feature_attachments_enabled',
            label: t('Attachments'),
            desc: t('Allow users and agents to upload ticket attachments.'),
        },
        {
            key: 'feature_dashboard_links_enabled',
            label: t('Dashboard Quick Links'),
            desc: t('Show custom quick-link cards on the dashboard.'),
        },
        {
            key: 'feature_external_api_enabled',
            label: t('External API'),
            desc: t('Allow API-key clients to read and create tickets.'),
        },
        {
            key: 'feature_webhooks_enabled',
            label: t('Webhooks'),
            desc: t('Send outbound event webhooks to configured endpoints.'),
        },
        {
            key: 'feature_organizations_enabled',
            label: t('Organizations'),
            desc: t('Group departments under organizations with their own administrators. Leave it off if departments are enough.'),
        },
        {
            key: 'feature_requester_statistics_enabled',
            label: t('Statistics for requesters'),
            desc: t('Show requesters a Statistics page about their own tickets. Their profile always shows how many they filed.'),
        },
        {
            key: 'feature_teams_enabled',
            label: t('Teams'),
            desc: t('Let requesters see and answer tickets shared by their colleagues. Create teams in Users. Turning it off hides shared tickets at once and keeps the teams.'),
        },
    ] as const;

    const toggleMutation = useMutation({
        mutationFn: async (payload: Record<string, string>) => updateSettings(payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['settings'] });
            toast({ title: t('Feature flag updated') });
            // The navigation is rendered by the server.
            router.refresh();
        },
        onError: (error: Error) => toast({ title: t('Failed to update feature flag'), description: t(error.message), variant: 'destructive' }),
    });

    return (
        <Card className="mt-4 border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><Settings className="h-5 w-5" /> {t('Feature Flags')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
                {flags.map((flag) => {
                    const enabled = (settings?.[flag.key] ?? String(FEATURE_FLAGS[flag.key])) !== 'false';
                    return (
                        <div key={flag.key} className="flex items-center justify-between p-4 rounded-lg border">
                            <div className="space-y-1 pr-4">
                                <p className="font-medium">{flag.label}</p>
                                <p className="text-sm text-muted-foreground">{flag.desc}</p>
                            </div>
                            <Switch
                                aria-label={flag.label}
                                checked={enabled}
                                onCheckedChange={(checked) => toggleMutation.mutate({ [flag.key]: String(checked) })}
                                // Until the saved values arrive the switch shows a default, and a click could do the opposite.
                                disabled={!settings || toggleMutation.isPending}
                            />
                        </div>
                    );
                })}
            </CardContent>
        </Card>
    );
}

function ApiClientsTab() {
    const { t, language } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [name, setName] = useState('');
    const [selectedScopes, setSelectedScopes] = useState<string[]>(['tickets:read']);
    const [selectedQueueIds, setSelectedQueueIds] = useState<string[]>([]);
    const [allowAllQueues, setAllowAllQueues] = useState(false);
    const [latestApiKey, setLatestApiKey] = useState('');

    const { data: clients } = useQuery({
        queryKey: ['api-clients'],
        queryFn: async () => {
            const res = await fetch('/api/api-clients');
            if (!res.ok) throw new Error('Failed to load API clients');
            return res.json();
        },
    });

    const { data: queues } = useQuery({
        queryKey: ['queues'],
        queryFn: async () => {
            const res = await fetch('/api/queues');
            if (!res.ok) throw new Error('Failed to load departments');
            return res.json();
        },
    });

    const createClient = useMutation({
        mutationFn: async () => {
            const res = await fetch('/api/api-clients', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name,
                    scopes: selectedScopes,
                    allowedQueueIds: allowAllQueues ? [] : selectedQueueIds,
                    allowAllQueues,
                    isActive: true,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed');
            return data;
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['api-clients'] });
            setLatestApiKey(data.apiKey);
            setName('');
            setSelectedScopes(['tickets:read']);
            setSelectedQueueIds([]);
            setAllowAllQueues(false);
            toast({ title: t('API client created') });
        },
        onError: (err: Error) => toast({ title: t('Failed to create API client'), description: t(err.message), variant: 'destructive' }),
    });

    const updateClient = useMutation({
        mutationFn: async (payload: Record<string, unknown>) => {
            const res = await fetch('/api/api-clients', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed');
            return data;
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['api-clients'] });
            if (data.apiKey) {
                setLatestApiKey(data.apiKey);
                toast({ title: t('API key rotated') });
            } else {
                toast({ title: t('API client updated') });
            }
        },
        onError: (err: Error) => toast({ title: t('Failed to update API client'), description: t(err.message), variant: 'destructive' }),
    });

    const deleteClient = useMutation({
        mutationFn: async (id: string) => {
            const res = await fetch(`/api/api-clients?id=${id}`, { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed');
            return data;
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['api-clients'] });
            toast({ title: t('API client deleted') });
        },
        onError: (err: Error) => toast({ title: t('Failed to delete API client'), description: t(err.message), variant: 'destructive' }),
    });

    const toggleScope = (scope: string) => {
        setSelectedScopes((current) =>
            current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]
        );
    };

    const toggleQueue = (queueId: string) => {
        setSelectedQueueIds((current) =>
            current.includes(queueId) ? current.filter((item) => item !== queueId) : [...current, queueId]
        );
    };

    return (
        <div className="space-y-6">
            <Card className="border-0 shadow-sm">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                        <Shield className="h-4 w-4" /> {t('API Clients')}
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="space-y-2">
                        <Label>{t('Client Name')}</Label>
                        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('ERP bridge')} />
                    </div>
                    <div className="space-y-2">
                        <Label>{t('Scopes')}</Label>
                        <div className="flex gap-2 flex-wrap">
                            {['tickets:read', 'tickets:write'].map((scope) => {
                                const selected = selectedScopes.includes(scope);
                                return (
                                    <Button key={scope} type="button" variant={selected ? 'default' : 'outline'} size="sm" onClick={() => toggleScope(scope)}>
                                        {scope}
                                    </Button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label>{t('Department Access')}</Label>
                        <p className="text-xs text-muted-foreground">{t('Default deny: an empty selection grants access to no departments.')}</p>
                        <label className="flex items-center gap-2 rounded-md border p-3 text-sm">
                            <Switch checked={allowAllQueues} onCheckedChange={(checked) => { setAllowAllQueues(checked); if (checked) setSelectedQueueIds([]); }} />
                            {t('Explicitly allow all departments')}
                        </label>
                        <div className="flex gap-2 flex-wrap">
                            {(queues ?? []).map((queue: any) => {
                                const selected = selectedQueueIds.includes(queue.id);
                                return (
                                    <Button key={queue.id} type="button" variant={selected ? 'default' : 'outline'} size="sm" disabled={allowAllQueues} onClick={() => toggleQueue(queue.id)}>
                                        {queue.name}
                                    </Button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="flex justify-end border-t pt-4">
                        <Button onClick={() => createClient.mutate()} disabled={!name.trim() || selectedScopes.length === 0}>
                            {t('Create API Client')}
                        </Button>
                    </div>
                    {latestApiKey ? (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 p-3">
                            <p className="text-sm font-medium">{t('Copy this API key now. It is only shown once.')}</p>
                            <code className="block mt-2 text-xs break-all">{latestApiKey}</code>
                        </div>
                    ) : null}
                </CardContent>
            </Card>

            <Card className="border-0 shadow-sm">
                <CardHeader>
                    <CardTitle className="text-base">{t('Existing Clients')}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                    {(clients ?? []).length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t('No API clients created yet.')}</p>
                    ) : (
                        (clients ?? []).map((client: any) => (
                            <div key={client.id} className="rounded-lg border p-4 space-y-3">
                                <div className="flex items-center justify-between gap-4">
                                    <div>
                                        <p className="font-medium">{client.name}</p>
                                        <p className="text-xs text-muted-foreground">
                                            {t('Created {date}', { date: formatDateTime(client.createdAt, language) })} · {client.lastUsedAt ? t('Last used {date}', { date: formatDateTime(client.lastUsedAt, language) }) : t('Never used')}
                                        </p>
                                    </div>
                                    <Switch
                                        variant="activation" aria-label={t('Active: {name}', { name: client.name })} checked={client.isActive}
                                        onCheckedChange={(checked) => updateClient.mutate({ id: client.id, isActive: checked })}
                                    />
                                </div>
                                <div className="flex gap-2 flex-wrap">
                                    {(client.scopes ?? []).map((scope: string) => (
                                        <Badge key={scope} variant="outline">{scope}</Badge>
                                    ))}
                                    {client.allowAllQueues ? (
                                        <Badge variant="outline">{t('All departments (explicit)')}</Badge>
                                    ) : (client.allowedQueueIds ?? []).length === 0 ? (
                                        <Badge variant="outline">{t('No departments')}</Badge>
                                    ) : (
                                        client.allowedQueueIds.map((queueId: string) => (
                                            <Badge key={queueId} variant="outline">{(queues ?? []).find((queue: any) => queue.id === queueId)?.name ?? queueId}</Badge>
                                        ))
                                    )}
                                </div>
                                <div className="space-y-2 rounded-md border p-3">
                                    <p className="text-xs font-medium">{t('Department policy')}</p>
                                    <div className="flex flex-wrap gap-2">
                                        <Button type="button" size="sm" variant={client.allowAllQueues ? 'default' : 'outline'} onClick={() => updateClient.mutate({ id: client.id, allowAllQueues: !client.allowAllQueues, allowedQueueIds: [] })}>{t('All departments')}</Button>
                                        {(queues ?? []).map((queue: any) => {
                                            const selected = !client.allowAllQueues && (client.allowedQueueIds ?? []).includes(queue.id);
                                            return <Button key={queue.id} type="button" size="sm" variant={selected ? 'default' : 'outline'} onClick={() => {
                                                const current = client.allowAllQueues ? [] : (client.allowedQueueIds ?? []);
                                                const allowedQueueIds = selected ? current.filter((id: string) => id !== queue.id) : [...current, queue.id];
                                                updateClient.mutate({ id: client.id, allowAllQueues: false, allowedQueueIds });
                                            }}>{queue.name}</Button>;
                                        })}
                                    </div>
                                </div>
                                <div className="flex gap-2">
                                    <Button type="button" variant="outline" size="sm" onClick={() => updateClient.mutate({ id: client.id, rotateKey: true })}>
                                        {t('Rotate Key')}
                                    </Button>
                                    <ConfirmDestructiveAction
                                        title={t('Delete API client?')}
                                        description={<>{t('This client will lose API access immediately. This cannot be undone.')} <strong>{client.name}</strong></>}
                                        pending={deleteClient.isPending}
                                        onConfirm={() => deleteClient.mutate(client.id)}
                                        trigger={<Button type="button" variant="destructive" size="sm">{t('Delete')}</Button>}
                                    />
                                </div>
                            </div>
                        ))
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

const WEBHOOK_EVENTS = [
    'ticket.created', 'ticket.resolved', 'ticket.assignment_added',
    'ticket.assignment_removed', 'ticket.assignments_replaced',
];

const WEBHOOK_STATUS_LABELS: Record<string, string> = { PENDING: 'Pending', DELIVERED: 'Delivered', FAILED: 'Failed' };

function WebhooksTab() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [name, setName] = useState('');
    const [url, setUrl] = useState('');
    const [events, setEvents] = useState<string[]>(['ticket.created']);
    const [latestSecret, setLatestSecret] = useState('');
    const [selectedWebhookId, setSelectedWebhookId] = useState<string | null>(null);

    const webhooksQuery = useQuery({
        queryKey: ['webhooks'],
        queryFn: async () => {
            const response = await fetch('/api/webhooks');
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to load webhooks');
            return payload;
        },
    });
    const deliveriesQuery = useQuery({
        queryKey: ['webhook-deliveries', selectedWebhookId],
        enabled: Boolean(selectedWebhookId),
        queryFn: async () => {
            const response = await fetch(`/api/webhooks/${selectedWebhookId}/deliveries`);
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to load delivery history');
            return payload;
        },
    });

    const createWebhook = useMutation({
        mutationFn: async () => {
            const response = await fetch('/api/webhooks', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, url, events, isActive: true }),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to create webhook');
            return payload;
        },
        onSuccess: (payload) => {
            queryClient.invalidateQueries({ queryKey: ['webhooks'] });
            setLatestSecret(payload.signingSecret);
            setName(''); setUrl(''); setEvents(['ticket.created']);
            toast({ title: t('Webhook created') });
        },
        onError: (error: Error) => toast({ title: t('Webhook creation failed'), description: t(error.message), variant: 'destructive' }),
    });

    const updateWebhook = useMutation({
        mutationFn: async (changes: Record<string, unknown>) => {
            const response = await fetch('/api/webhooks', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to update webhook');
            return payload;
        },
        onSuccess: (payload) => {
            queryClient.invalidateQueries({ queryKey: ['webhooks'] });
            if (payload.signingSecret) setLatestSecret(payload.signingSecret);
            toast({ title: payload.signingSecret ? t('Signing secret rotated') : t('Webhook updated') });
        },
        onError: (error: Error) => toast({ title: t('Webhook update failed'), description: t(error.message), variant: 'destructive' }),
    });

    const disableWebhook = useMutation({
        mutationFn: async (id: string) => {
            const response = await fetch(`/api/webhooks?id=${id}`, { method: 'DELETE' });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Failed to disable webhook');
            return payload;
        },
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['webhooks'] }); toast({ title: t('Webhook disabled; history retained') }); },
        onError: (error: Error) => toast({ title: t('Webhook disable failed'), description: t(error.message), variant: 'destructive' }),
    });

    const deliveryAction = useMutation({
        mutationFn: async ({ webhookId, action, deliveryId }: { webhookId: string; action: 'test' | 'retry'; deliveryId?: string }) => {
            const response = await fetch(`/api/webhooks/${webhookId}/deliveries`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...(deliveryId ? { deliveryId } : {}) }),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Delivery action failed');
            return payload;
        },
        onSuccess: () => {
            setTimeout(() => queryClient.invalidateQueries({ queryKey: ['webhook-deliveries', selectedWebhookId] }), 500);
            toast({ title: t('Webhook delivery queued') });
        },
        onError: (error: Error) => toast({ title: t('Delivery action failed'), description: t(error.message), variant: 'destructive' }),
    });

    const toggleEvent = (event: string) => setEvents((current) => current.includes(event)
        ? current.filter((candidate) => candidate !== event)
        : [...current, event]);

    return (
        <div className="space-y-6">
            <Card className="border-0 shadow-sm">
                <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Webhook className="h-4 w-4" /> {t('Add Webhook')}</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                    <div className="space-y-2"><Label htmlFor="webhook-name">{t('Name')}</Label><Input id="webhook-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={t('Incident automation')} /></div>
                    <div className="space-y-2"><Label htmlFor="webhook-url">{t('HTTPS destination')}</Label><Input id="webhook-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://automation.example.com/compdesk" /></div>
                    <div className="space-y-2"><Label>{t('Events')}</Label><div className="flex flex-wrap gap-2">{WEBHOOK_EVENTS.map((event) => <Button key={event} type="button" size="sm" variant={events.includes(event) ? 'default' : 'outline'} aria-pressed={events.includes(event)} onClick={() => toggleEvent(event)}>{event}</Button>)}</div></div>
                    <p className="text-xs text-muted-foreground">{t('Destinations must resolve only to public addresses. Deliveries use a timestamped HMAC signature, reject redirects, and retry with bounded exponential backoff.')}</p>
                    <div className="flex justify-end border-t pt-4"><Button onClick={() => createWebhook.mutate()} disabled={!name.trim() || !url.trim() || events.length === 0 || createWebhook.isPending}>{createWebhook.isPending ? t('Creating…') : t('Create Webhook')}</Button></div>
                    {latestSecret ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:bg-amber-950/30"><p className="text-sm font-medium">{t('Copy this signing secret now. It is shown only once.')}</p><code className="mt-2 block break-all text-xs">{latestSecret}</code><Button type="button" size="sm" variant="outline" className="mt-2" onClick={async () => {
                        const copied = await copyText(latestSecret);
                        toast(copied ? { title: t('Signing secret copied') } : { title: t('Copy unavailable'), description: t('Select the displayed secret and copy it manually.'), variant: 'destructive' });
                    }}>{t('Copy secret')}</Button></div> : null}
                </CardContent>
            </Card>

            {webhooksQuery.isError ? <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-sm text-destructive">{webhooksQuery.error instanceof Error ? t(webhooksQuery.error.message) : t('Failed to load webhooks')} <Button type="button" size="sm" variant="outline" onClick={() => webhooksQuery.refetch()}>{t('Retry')}</Button></div> : null}
            {(webhooksQuery.data ?? []).map((webhook: any) => (
                <Card key={webhook.id} className="border-0 shadow-sm"><CardContent className="space-y-3 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="font-medium">{webhook.name}</p><p className="break-all text-xs text-muted-foreground">{webhook.url}</p></div><Switch variant="activation" aria-label={t('Active: {name}', { name: webhook.name })} checked={webhook.isActive} onCheckedChange={(checked) => updateWebhook.mutate({ id: webhook.id, isActive: checked })} /></div>
                    <div className="flex flex-wrap gap-2">{webhook.events.map((event: string) => <Badge key={event} variant="outline">{event}</Badge>)}{webhook.secretNeedsEncryption ? <Badge variant="destructive">{t('Secret migration required')}</Badge> : null}{webhook.failureCount ? <Badge variant="destructive">{t('Consecutive failures: {count}', { count: webhook.failureCount })}</Badge> : null}</div>
                    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => { setSelectedWebhookId(webhook.id); deliveryAction.mutate({ webhookId: webhook.id, action: 'test' }); }} disabled={!webhook.isActive}>{t('Send Test')}</Button><Button type="button" size="sm" variant="outline" onClick={() => setSelectedWebhookId(selectedWebhookId === webhook.id ? null : webhook.id)}>{t('Delivery History')}</Button><Button type="button" size="sm" variant="outline" onClick={() => updateWebhook.mutate({ id: webhook.id, rotateSecret: true })}>{t('Rotate Secret')}</Button>{webhook.secretNeedsEncryption ? <Button type="button" size="sm" variant="outline" onClick={() => updateWebhook.mutate({ id: webhook.id, encryptExistingSecret: true })}>{t('Encrypt Existing Secret')}</Button> : null}<ConfirmDestructiveAction title={t('Disable webhook?')} description={<>{t('Its delivery history will be kept.')} <strong>{webhook.name}</strong></>} pending={disableWebhook.isPending} onConfirm={() => disableWebhook.mutate(webhook.id)} trigger={<Button type="button" size="sm" variant="destructive">{t('Disable')}</Button>} /></div>
                    {selectedWebhookId === webhook.id ? <div className="space-y-2 border-t pt-3"><p className="text-sm font-medium">{t('Recent deliveries')}</p>{deliveriesQuery.isLoading ? <p className="text-xs text-muted-foreground">{t('Loading delivery history…')}</p> : (deliveriesQuery.data ?? []).length === 0 ? <p className="text-xs text-muted-foreground">{t('No deliveries yet.')}</p> : (deliveriesQuery.data ?? []).map((delivery: any) => <div key={delivery.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs"><Badge variant={delivery.status === 'DELIVERED' ? 'default' : delivery.status === 'FAILED' ? 'destructive' : 'outline'}>{t(WEBHOOK_STATUS_LABELS[delivery.status] ?? delivery.status)}</Badge><span>{delivery.event}</span><span>{t('Attempts: {count}', { count: delivery.attemptCount })}</span>{delivery.responseStatus ? <span>HTTP {delivery.responseStatus}</span> : null}{delivery.errorStage ? <span>{delivery.errorStage}</span> : null}{delivery.status === 'FAILED' ? <Button type="button" size="sm" variant="outline" onClick={() => deliveryAction.mutate({ webhookId: webhook.id, action: 'retry', deliveryId: delivery.id })}>{t('Retry')}</Button> : null}</div>)}</div> : null}
                </CardContent></Card>
            ))}
        </div>
    );
}

const SECTIONS: Record<SettingsSectionId, React.ComponentType> = {
    branding: BrandingSettings,
    language: WorkspaceLanguageSettings,
    statuses: TicketStatusSettings,
    levels: TicketLevelSettings,
    links: DashboardLinksTab,
    features: FeatureFlagsTab,
    security: SecuritySettingsTab,
    sso: SsoSettings,
    privacy: PeoplePrivacySettings,
    smtp: MailSettingsTab,
    emails: EmailTogglesTab,
    api: ApiClientsTab,
    webhooks: WebhooksTab,
    updates: UpdateSettings,
    demo: DemoSettings,
};

export default function AdminSettingsPage() {
    const { t } = useLanguage();
    const current = parseSettingsSection(useSearchParams().get('tab'));
    // A section loads when it is first opened and then stays mounted, so unsaved edits survive a visit to another one.
    const [opened, setOpened] = useState<ReadonlySet<SettingsSectionId>>(() => new Set([current]));
    useEffect(() => setOpened((previous) => previous.has(current) ? previous : new Set(previous).add(current)), [current]);

    return (
        <div className="space-y-6">
            <PageHeader icon={Settings} title={t('Settings')} description={t('Application configuration')} />
            <div className="grid gap-6 lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:gap-8">
                <SettingsNavigation current={current} onSelect={(section) => window.history.pushState(null, '', `?tab=${section}`)} />
                <div className="min-w-0 [&>div>*]:mt-0">
                    {[...opened].map((id) => {
                        const Section = SECTIONS[id];
                        return <div key={id} hidden={id !== current}><Section /></div>;
                    })}
                </div>
            </div>
        </div>
    );
}
