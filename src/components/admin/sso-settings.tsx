'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRightLeft, CheckCircle2, Copy, FlaskConical, Save, Shield, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import { SsoProviderLogo } from '@/components/sso-provider-logo';
import { PemField } from '@/components/admin/pem-field';
import { useSettingsDraft } from '@/components/admin/use-settings-draft';
import { copyText } from '@/lib/browser-clipboard';
import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { OIDC_AUTH_METHODS, parseSsoProvider, SSO_PRESETS, SSO_PROVIDER_OPTIONS, ssoAuthProviderId, type RuntimeSsoProviderId, type SsoProviderOption } from '@/lib/sso-presets';

type Slot = 'entra' | 'oidc' | 'oidc_next';
const ENTRA_FIELDS = ['azure_ad_client_id', 'azure_ad_client_secret', 'azure_ad_tenant_id', 'azure_ad_client_auth_method', 'azure_ad_client_certificate', 'azure_ad_client_private_key'];
const OIDC_FIELDS = ['issuer', 'client_id', 'client_secret', 'client_auth_method', 'client_private_key', 'client_certificate', 'client_key_id', 'ca_certificate'];
const slotKeys = (slot: Slot) => slot === 'entra' ? ENTRA_FIELDS : OIDC_FIELDS.map((field) => `${slot}_${field}`);
const slotProviderId = (slot: Slot): RuntimeSsoProviderId => slot === 'entra' ? 'microsoft-entra-id' : slot === 'oidc' ? 'oidc' : 'oidc-next';
const providerSlot = (id: RuntimeSsoProviderId | null): Slot | null => id === 'microsoft-entra-id' ? 'entra' : id === 'oidc' ? 'oidc' : id === 'oidc-next' ? 'oidc_next' : null;
const providerLabel = (option: SsoProviderOption) => option === 'microsoft-entra-id' ? 'Microsoft Entra ID' : option === 'oidc' ? 'Generic OpenID Connect' : SSO_PRESETS[option].label;
const AUTH_METHOD_LABELS: Record<(typeof OIDC_AUTH_METHODS)[number], string> = {
    client_secret_basic: 'Client secret (HTTP Basic, recommended)',
    client_secret_post: 'Client secret (form post)',
    private_key_jwt: 'Private key JWT (certificate)',
};

const MIGRATION_DONE: Record<string, string> = {
    start: 'SSO migration started', cancel: 'SSO migration cancelled', cutover: 'Sign-in moved to the new provider',
    rollback: 'Sign-in moved back to the previous provider', finish: 'SSO migration finished',
};

interface MigrationProgress {
    provider: SsoProviderOption; migrationTarget: SsoProviderOption | null; migrationPhase: 'staging' | 'rollback' | null;
    activeProviderId: RuntimeSsoProviderId; targetProviderId: RuntimeSsoProviderId | null; targetConfigured: boolean;
    users: { active: number; linkedToActive: number; linkedToTarget: number };
    superAdmins: Array<{ id: string; name: string; email: string; hasPassword: boolean; linkedActive: boolean; linkedTarget: boolean }>;
    blockers: string[]; warnings: string[];
}

function StatusLine({ ok, children }: { ok: boolean; children: React.ReactNode }) {
    return <div className="flex items-center gap-2 text-sm">{ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" /> : <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />}<span>{children}</span></div>;
}

function ProviderSelect({ id, value, onChange, disabled, exclude }: { id: string; value: SsoProviderOption; onChange: (value: SsoProviderOption) => void; disabled?: boolean; exclude?: SsoProviderOption }) {
    return <Select value={value} disabled={disabled} onValueChange={(next) => onChange(parseSsoProvider(next))}>
        <SelectTrigger id={id} className="sm:max-w-sm"><SelectValue /></SelectTrigger>
        <SelectContent>
            {SSO_PROVIDER_OPTIONS.filter((option) => option !== exclude).map((option) => (
                <SelectItem key={option} value={option}><span className="flex items-center gap-2"><SsoProviderLogo provider={option} className="h-4 w-4" />{providerLabel(option)}</span></SelectItem>
            ))}
        </SelectContent>
    </Select>;
}

async function postJson(url: string, body: unknown) {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({ error: 'The server returned an invalid response' }));
    return { ok: response.ok, payload };
}

/**
 * Credentials for one configuration slot. Saving sends only this card's changed fields; optional
 * material is removed with an explicit Remove action (sent as `null`).
 */
function ProviderCredentials({ slot, provider, settings, extraPayload, saveLabel, onSaved }: {
    slot: Slot; provider: SsoProviderOption; settings: SettingsMap | undefined; extraPayload?: Record<string, string>; saveLabel: string; onSaved: () => Promise<void>;
}) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const keys = slotKeys(slot);
    const { draft, set, markSaved, changes } = useSettingsDraft(settings, keys);
    const [test, setTest] = useState<{ success: boolean; message: string; stage?: string } | null>(null);
    const editable = settings?.sso_settings_editable !== 'false';
    const key = (field: string) => slot === 'entra' ? field : `${slot}_${field}`;
    const value = (field: string) => draft[key(field)] ?? '';
    const configured = (field: string) => settings?.[`${key(field)}_configured`] === 'true' || Boolean(settings?.[key(field)]);
    const entraCertificate = value('azure_ad_client_auth_method') === 'certificate';
    const privateKeyJwt = slot !== 'entra' && value('client_auth_method') === 'private_key_jwt';

    const save = useMutation({
        mutationFn: async () => {
            const payload = { ...extraPayload, ...changes() };
            const result = await updateSettings(payload);
            markSaved(Object.keys(payload));
            return result;
        },
        onSuccess: async (result) => { await onSaved(); toast({ title: t('{provider} settings saved', { provider: SSO_PRESETS[provider].label }), description: [result.warning ? t(result.warning) : null, t(result.restartRequired ? 'Restart CompDesk to load the new provider configuration.' : 'No runtime restart is required.')].filter(Boolean).join(' '), variant: result.warning ? 'destructive' : undefined }); },
        onError: (error: Error) => toast({ title: t('Single sign-on settings could not be saved'), description: t(error.message), variant: 'destructive' }),
    });
    const remove = useMutation({
        mutationFn: async (field: string) => updateSettings({ [key(field)]: null }),
        onSuccess: async () => { await onSaved(); toast({ title: t('Removed'), description: t('Restart CompDesk for the change to take effect.') }); },
        onError: (error: Error) => toast({ title: t('Could not remove the value'), description: t(error.message), variant: 'destructive' }),
    });
    const runTest = useMutation({
        mutationFn: async () => {
            const { payload } = await postJson('/api/settings/sso-test', { slot, values: changes() });
            setTest(payload);
            return payload;
        },
    });

    const input = (field: string, label: string, options: { secret?: boolean; placeholder?: string } = {}) => (
        <div className="space-y-2">
            <Label htmlFor={`${slot}-${field}`}>{label}</Label>
            <Input id={`${slot}-${field}`} disabled={!editable} autoComplete={options.secret ? 'new-password' : 'off'} type={options.secret ? 'password' : 'text'}
                placeholder={options.secret && configured(field) ? t('Saved secret configured. Enter a new one to replace it.') : options.placeholder}
                value={value(field)} onChange={(event) => set(key(field), event.target.value)} />
        </div>
    );
    const removeButton = (field: string, label: string) => configured(field)
        ? <Button type="button" variant="ghost" size="sm" disabled={!editable || remove.isPending} onClick={() => remove.mutate(field)}><Trash2 className="mr-1 h-3.5 w-3.5" />{t('Remove: {name}', { name: label })}</Button>
        : null;
    const pem = (field: string, label: string, help: string) => (
        <PemField id={`${slot}-${field}`} label={label} help={help} disabled={!editable} value={value(field)} onChange={(next) => set(key(field), next)}
            privateKey={field.endsWith('private_key')} configured={configured(field)} action={removeButton(field, label)} />
    );

    if (slot === 'entra') {
        return <div className="space-y-4">
            {input('azure_ad_client_id', t('Client ID'), { placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' })}
            {input('azure_ad_tenant_id', t('Tenant ID'), { placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' })}
            {!entraCertificate ? input('azure_ad_client_secret', t('Client Secret'), { secret: true, placeholder: '••••••••' }) : null}
            <details className="rounded-lg border p-3" open={entraCertificate}>
                <summary className="cursor-pointer text-sm font-medium">{t('Advanced: certificate instead of a client secret')}</summary>
                <div className="mt-3 space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="entra-auth-method">{t('Application authentication')}</Label>
                        <Select value={entraCertificate ? 'certificate' : 'client_secret'} disabled={!editable} onValueChange={(next) => set('azure_ad_client_auth_method', next)}>
                            <SelectTrigger id="entra-auth-method"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="client_secret">{t('Client Secret')}</SelectItem><SelectItem value="certificate">{t('Certificate')}</SelectItem></SelectContent>
                        </Select>
                    </div>
                    {entraCertificate ? <>
                        <p className="text-xs text-muted-foreground">{t('Upload the public certificate to the app registration under Certificates & secrets. To renew it, upload the new one there first, then replace both fields here together.')} {t('A saved client secret is kept, so you can switch back.')}</p>
                        {pem('azure_ad_client_certificate', t('Application certificate (PEM)'), settings?.azure_ad_client_certificate_summary ? t('Current: {summary}.', { summary: settings.azure_ad_client_certificate_summary }) : '')}
                        {pem('azure_ad_client_private_key', t('Application private key (PEM)'), t('RSA key of 2048 bits or more, without a passphrase. It is encrypted before it is stored and is never shown again.'))}
                    </> : null}
                </div>
            </details>
            <div className="flex justify-end border-t pt-4"><Button onClick={() => save.mutate()} disabled={!settings || !editable || save.isPending} className="gap-2"><Save className="h-4 w-4" /> {saveLabel}</Button></div>
        </div>;
    }
    const summary = (field: string) => settings?.[`${slot}_${field}_summary`];
    return <div className="space-y-4">
        {input('issuer', t('Issuer URL'), { placeholder: SSO_PRESETS[provider].issuerHint })}
        <p className="-mt-2 text-xs text-muted-foreground">{t('Enter the issuer exactly as published in {path}, including any trailing slash. HTTPS is required.', { path: '/.well-known/openid-configuration' })}</p>
        {input('client_id', t('Client ID'))}
        {!privateKeyJwt ? <div className="space-y-1">{input('client_secret', t('Client Secret'), { secret: true, placeholder: '••••••••' })}{settings?.[`${slot}_client_secret_configured`] === 'true' && value('client_auth_method') === 'private_key_jwt' ? removeButton('client_secret', t('Client Secret')) : null}</div> : null}
        <details className="rounded-lg border p-3" open={privateKeyJwt || Boolean(settings?.[`${slot}_ca_certificate`])}>
            <summary className="cursor-pointer text-sm font-medium">{t('Advanced: certificates and client authentication')}</summary>
            <div className="mt-3 space-y-4">
                {pem('ca_certificate', t('Identity provider CA certificate (optional)'), summary('ca_certificate')
                    ? `${t('Current: {summary}.', { summary: summary('ca_certificate')! })} ${t('Trusted in addition to the system roots, for this provider only.')}`
                    : `${t('For an identity provider whose TLS certificate is issued by a private CA.')} ${t('Trusted in addition to the system roots, for this provider only.')}`)}
                <div className="space-y-2">
                    <Label htmlFor={`${slot}-auth-method`}>{t('Token endpoint authentication')}</Label>
                    <Select value={value('client_auth_method') || 'client_secret_basic'} disabled={!editable} onValueChange={(next) => set(key('client_auth_method'), next)}>
                        <SelectTrigger id={`${slot}-auth-method`}><SelectValue /></SelectTrigger>
                        <SelectContent>{OIDC_AUTH_METHODS.map((method) => <SelectItem key={method} value={method}>{t(AUTH_METHOD_LABELS[method])}</SelectItem>)}</SelectContent>
                    </Select>
                </div>
                {privateKeyJwt ? <>
                    {pem('client_private_key', t('Client private key (PEM)'), t('RSA (2048+), EC P-256 or EC P-384, unencrypted. Stored in the private configuration file and never returned by the API.'))}
                    {pem('client_certificate', t('Client certificate (optional, PEM)'), summary('client_certificate')
                        ? `${t('Current: {summary}.', { summary: summary('client_certificate')! })} ${t('Adds an x5t#S256 thumbprint for providers that identify keys by certificate.')}`
                        : t('Adds an x5t#S256 thumbprint for providers that identify keys by certificate.'))}
                    <div className="space-y-1">{input('client_key_id', t('Key ID (kid, optional)'))}{removeButton('client_key_id', t('Key ID (kid, optional)'))}</div>
                    <p className="text-xs text-muted-foreground">{t('Assertions use the issuer as their only audience (draft-ietf-oauth-rfc7523bis), expire after 60 seconds, and carry a unique jti.')}</p>
                </> : null}
            </div>
        </details>
        {test ? <div role="status" className={`rounded-lg border p-3 text-sm ${test.success ? 'border-green-300 bg-green-50 text-green-900' : 'border-destructive/30 bg-destructive/5 text-destructive'}`}>{t(test.message)}</div> : null}
        <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <Button type="button" variant="outline" className="gap-2" disabled={!settings || runTest.isPending} onClick={() => runTest.mutate()}><FlaskConical className="h-4 w-4" />{runTest.isPending ? t('Testing…') : t('Test configuration')}</Button>
            <Button className="ml-auto gap-2" onClick={() => save.mutate()} disabled={!settings || !editable || save.isPending}><Save className="h-4 w-4" /> {saveLabel}</Button>
        </div>
    </div>;
}

function CallbackUrl({ base, providerId, label }: { base: string; providerId: RuntimeSsoProviderId; label: string }) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const url = `${base}/api/auth/callback/${providerId}`;
    return <div className="space-y-2">
        <Label htmlFor={`callback-${providerId}`}>{t('Redirect URI to register with {provider}', { provider: label })}</Label>
        <div className="flex gap-2">
            <Input id={`callback-${providerId}`} readOnly value={url} className="font-mono text-xs" />
            <Button type="button" variant="outline" size="icon" aria-label={t('Copy redirect URI')} onClick={async () => toast({ title: (await copyText(url)) ? t('Redirect URI copied') : t('Copy failed') })}><Copy className="h-4 w-4" /></Button>
        </div>
    </div>;
}

function MigrationCard({ settings, base, onChanged }: { settings: SettingsMap | undefined; base: string; onChanged: () => Promise<void> }) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const progressQuery = useQuery<MigrationProgress>({ queryKey: ['sso-migration'], queryFn: async () => { const response = await fetch('/api/settings/sso-migration'); if (!response.ok) throw new Error('Migration status unavailable'); return response.json(); } });
    const progress = progressQuery.data;
    const [target, setTarget] = useState<SsoProviderOption>('oidc');
    const [prune, setPrune] = useState(false);
    const action = useMutation({
        mutationFn: async (body: Record<string, unknown>) => {
            const { ok, payload } = await postJson('/api/settings/sso-migration', body);
            if (!ok) throw new Error(payload.error || 'Migration action failed');
            return payload as MigrationProgress & { restartRequired?: boolean };
        },
        onSuccess: async (result, body) => {
            queryClient.setQueryData(['sso-migration'], result);
            await onChanged();
            toast({ title: t(MIGRATION_DONE[String(body.action)] ?? 'SSO migration updated'), description: result.restartRequired ? t('Restart CompDesk to unload the previous provider.') : undefined });
        },
        onError: (error: Error) => toast({ title: t('Migration action refused'), description: t(error.message), variant: 'destructive' }),
    });
    if (!progress) return null;
    const targetSlot = providerSlot(progress.targetProviderId);
    const targetLabel = progress.migrationTarget ? SSO_PRESETS[progress.migrationTarget].label : '';

    return <Card className="border-0 shadow-sm">
        <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><ArrowRightLeft className="h-4 w-4" /> {t('SSO migration')}</CardTitle>
            <CardDescription>{t('Move to a new identity provider without locking anyone out: users link the new provider while the current one keeps working, then you cut over. Accounts are never matched by email.')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
            {!progress.migrationTarget ? <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-64 space-y-2"><Label htmlFor="migration-target">{t('New provider')}</Label><ProviderSelect id="migration-target" value={target} onChange={setTarget} exclude={progress.provider} /></div>
                <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate({ action: 'start', target })}>{t('Start migration')}</Button>
            </div> : <>
                <div className="flex items-center gap-2 text-sm"><SsoProviderLogo provider={progress.provider} /> {SSO_PRESETS[progress.provider].label} <ArrowRightLeft className="h-4 w-4 text-muted-foreground" /> <SsoProviderLogo provider={progress.migrationTarget} /> {targetLabel} · {progress.migrationPhase === 'staging' ? t('linking in progress') : t('cut over; rollback available')}</div>
                {progress.migrationPhase === 'staging' && targetSlot ? <>
                    <ProviderCredentials slot={targetSlot} provider={progress.migrationTarget} settings={settings} saveLabel={t('Save {provider} settings', { provider: targetLabel })} onSaved={async () => { await onChanged(); await progressQuery.refetch(); }} />
                    <CallbackUrl base={base} providerId={slotProviderId(targetSlot)} label={targetLabel} />
                    <StatusLine ok={progress.targetConfigured}>{t(progress.targetConfigured ? '{provider} is active for linking. Users link it from Profile.' : '{provider} is not loaded yet: save its settings, then restart CompDesk.', { provider: targetLabel })}</StatusLine>
                </> : null}
                <div className="rounded-lg border p-3 text-sm">
                    <p className="font-medium">{t('Progress')}</p>
                    <p className="text-muted-foreground">{t('{linked} of {total} active users have linked {provider}.', { linked: progress.users.linkedToTarget, total: progress.users.active, provider: targetLabel })}</p>
                    <ul className="mt-2 space-y-1">
                        {progress.superAdmins.map((admin) => <li key={admin.id} className="flex items-center gap-2 text-xs">{admin.linkedTarget ? <CheckCircle2 className="h-3.5 w-3.5 text-green-600" /> : <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />}{[`${admin.name} (${admin.email})`, t('Super Admin'), admin.hasPassword ? t('local password') : null].filter(Boolean).join(' · ')}</li>)}
                    </ul>
                </div>
                {progress.blockers.map((blocker) => <StatusLine key={blocker} ok={false}>{t(blocker)}</StatusLine>)}
                {progress.warnings.map((warning) => <p key={warning} className="text-xs text-muted-foreground">{t(warning)}</p>)}
                <div className="flex flex-wrap items-center gap-3 border-t pt-4">
                    {progress.migrationPhase === 'staging' ? <>
                        <Button variant="ghost" disabled={action.isPending} onClick={() => action.mutate({ action: 'cancel' })}>{t('Cancel migration')}</Button>
                        <Button className="ml-auto" disabled={action.isPending || progress.blockers.length > 0} onClick={() => action.mutate({ action: 'cutover' })}>{t('Cut over to {provider}', { provider: targetLabel })}</Button>
                    </> : <>
                        <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate({ action: 'rollback' })}>{t('Roll back to {provider}', { provider: targetLabel })}</Button>
                        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={prune} onChange={(event) => setPrune(event.target.checked)} />{t('Also remove {provider} account links', { provider: targetLabel })}</label>
                        <Button className="ml-auto" disabled={action.isPending} onClick={() => action.mutate({ action: 'finish', pruneOldBindings: prune })}>{t('Finish migration')}</Button>
                    </>}
                </div>
            </>}
        </CardContent>
    </Card>;
}

export function SsoSettings() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const router = useRouter();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const [selected, setSelected] = useState<SsoProviderOption | null>(null);
    const [origin, setOrigin] = useState('');
    const button = useSettingsDraft(settings, ['login_sso_enabled', 'sso_button_text']);
    useEffect(() => { setOrigin(window.location.origin); }, []);

    const activeProvider = parseSsoProvider(settings?.sso_provider);
    const provider = selected ?? activeProvider;
    const activeOidcSlot: Slot = settings?.sso_oidc_slot === 'oidc-next' ? 'oidc_next' : 'oidc';
    const slot: Slot = ssoAuthProviderId(provider) === 'microsoft-entra-id' ? 'entra' : activeOidcSlot;
    const base = settings?.sso_callback_base || origin;
    const migrationInProgress = Boolean(settings?.sso_migration_target);
    const editable = settings?.sso_settings_editable !== 'false';
    const runtimeConfigured = settings?.[slot === 'entra' ? 'azure_ad_runtime_configured' : `${slot}_runtime_configured`] === 'true';
    const restartRequired = settings?.[slot === 'entra' ? 'azure_ad_restart_required' : `${slot}_restart_required`] === 'true';

    const refresh = async () => {
        await Promise.all([queryClient.invalidateQueries({ queryKey: ['settings'] }), queryClient.invalidateQueries({ queryKey: ['branding'] }), queryClient.invalidateQueries({ queryKey: ['sso-migration'] })]);
        router.refresh();
    };
    const buttonMutation = useMutation({
        mutationFn: async () => {
            const payload = button.changes();
            if (Object.keys(payload).length) await updateSettings(payload);
            button.markSaved(Object.keys(payload));
        },
        onSuccess: async () => { await refresh(); toast({ title: t('Login button saved') }); },
        onError: (error: Error) => toast({ title: t('Login button could not be saved'), description: t(error.message), variant: 'destructive' }),
    });
    const [diagnostic, setDiagnostic] = useState<{ success: boolean; correlationId: string; stage: string; message?: string; error?: string } | null>(null);
    const diagnosticMutation = useMutation({
        mutationFn: async () => {
            const { payload } = await postJson('/api/settings/entra-diagnostic', {});
            setDiagnostic(payload);
            return payload;
        },
    });

    return (
        <div className="space-y-4">
            <Card className="border-0 shadow-sm">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base"><Shield className="h-4 w-4" /> {t('Identity provider')}</CardTitle>
                    <CardDescription>{t('One provider is active at a time. Microsoft Entra ID is the default; every other option uses standard OpenID Connect.')}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="sso-provider">{t('Provider')}</Label>
                        <ProviderSelect id="sso-provider" value={provider} onChange={setSelected} disabled={migrationInProgress} />
                        {migrationInProgress ? <p className="text-xs text-muted-foreground">{t('An SSO migration is in progress; the provider changes through the migration below.')}</p> : null}
                        {provider !== activeProvider ? <p className="text-xs text-amber-700 dark:text-amber-300">{t('Currently active: {provider}. A direct switch requires local login and a Super Admin with a password; existing links to {provider} are kept but cannot sign in. Use SSO migration to move users without interruption.', { provider: SSO_PRESETS[activeProvider].label })}</p> : null}
                    </div>
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        <p className="text-xs text-amber-800 dark:text-amber-200">
                            {t('Changes to single sign-on settings require an application restart to take effect.')}
                            {' '}{t(editable ? 'Changes are saved persistently. Managed Docker installations store them in the private configuration volume; restart the CompDesk container after saving.' : 'This deployment manages single sign-on through environment variables. Configure the deployment and restart CompDesk; these fields are read-only.')}
                        </p>
                    </div>
                    <ProviderCredentials key={`${slot}-${provider}`} slot={slot} provider={provider} settings={settings} saveLabel={t(provider === activeProvider ? 'Save {provider} settings' : 'Switch to {provider}', { provider: SSO_PRESETS[provider].label })}
                        extraPayload={provider !== activeProvider ? { sso_provider: provider } : undefined} onSaved={async () => { setSelected(null); await refresh(); }} />
                    <CallbackUrl base={base} providerId={slotProviderId(slot)} label={SSO_PRESETS[provider].label} />
                    <StatusLine ok={runtimeConfigured && !restartRequired}>{restartRequired ? t('Saved; application restart required') : runtimeConfigured ? t('{provider} is loaded in the running application', { provider: SSO_PRESETS[provider].label }) : t('Incomplete configuration')}</StatusLine>
                    {slot === 'entra' ? <div className="space-y-2">
                        <Button variant="outline" onClick={() => diagnosticMutation.mutate()} disabled={diagnosticMutation.isPending} className="gap-2"><Shield className="h-4 w-4" />{diagnosticMutation.isPending ? t('Testing running configuration…') : t('Diagnose Running Entra Configuration')}</Button>
                        {diagnostic ? <div className={`rounded-lg border p-3 text-sm ${diagnostic.success ? 'border-green-300 bg-green-50 text-green-900' : 'border-destructive/30 bg-destructive/5 text-destructive'}`}><p>{t(diagnostic.message ?? diagnostic.error ?? 'Request failed')}</p><p className="mt-1 text-xs">{t('Stage: {stage}', { stage: diagnostic.stage })} · {t('Correlation ID: {id}', { id: diagnostic.correlationId })}</p></div> : null}
                    </div> : null}
                </CardContent>
            </Card>

            <Card className="border-0 shadow-sm">
                <CardHeader>
                    <CardTitle className="text-base">{t('Login button')}</CardTitle>
                    <CardDescription>{t('Controls the single sign-on button on the sign-in page. The server enforces this switch and never allows a configuration that would lock administrators out.')}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="flex items-center justify-between gap-5 rounded-lg border p-4">
                        <div className="flex items-center gap-3"><SsoProviderLogo provider={activeProvider} /><div><p className="font-medium">{t('Show {provider} login', { provider: SSO_PRESETS[activeProvider].label })}</p><p className="text-sm text-muted-foreground">{t('Appears only while the active provider is loaded in the running application.')}</p></div></div>
                        <Switch checked={button.draft.login_sso_enabled === 'true'} onCheckedChange={(enabled) => button.set('login_sso_enabled', String(enabled))} aria-label={t('Show single sign-on login')} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="sso-button-text">{t('Button text')}</Label>
                        <Input id="sso-button-text" maxLength={80} value={button.draft.sso_button_text ?? ''} onChange={(event) => button.set('sso_button_text', event.target.value)} />
                    </div>
                    <div className="flex justify-end border-t pt-4">
                        <Button className="gap-2" onClick={() => buttonMutation.mutate()} disabled={!settings || buttonMutation.isPending || !(button.draft.sso_button_text ?? '').trim()}><Save className="h-4 w-4" /> {t('Save login button')}</Button>
                    </div>
                </CardContent>
            </Card>

            <MigrationCard settings={settings} base={base} onChanged={refresh} />
        </div>
    );
}
