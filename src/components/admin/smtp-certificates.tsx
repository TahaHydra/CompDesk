'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/use-toast';
import { PemField } from '@/components/admin/pem-field';
import { useSettingsDraft } from '@/components/admin/use-settings-draft';
import { loadSettings, updateSettings, type SettingsMap } from '@/lib/settings-client';
import { useLanguage } from '@/components/providers/language-provider';

const KEYS = ['smtp_ca_certificate', 'smtp_client_certificate', 'smtp_client_key'] as const;
type PemKey = (typeof KEYS)[number];

export function SmtpCertificates() {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { data: settings } = useQuery<SettingsMap>({ queryKey: ['settings'], queryFn: loadSettings, throwOnError: true });
    const { draft, set, markSaved, changes } = useSettingsDraft(settings, KEYS);
    const encryptionReady = settings?.smtp_encryption_key_configured === 'true';
    const keyConfigured = settings?.smtp_client_key_configured === 'true';
    const pending = changes();

    const save = useMutation({
        mutationFn: async (payload: Record<string, string | null>) => {
            await updateSettings(payload);
            markSaved(Object.keys(payload));
        },
        onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['settings'] }); toast({ title: t('SMTP certificates saved') }); },
        onError: (error: Error) => toast({ title: t('SMTP certificates could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    const field = (key: PemKey, label: string, help: string) => (
        <PemField id={key} label={label} help={help} value={draft[key] ?? ''} onChange={(value) => set(key, value)} privateKey={key === 'smtp_client_key'} configured={keyConfigured} />
    );

    return (
        <Card className="border-0 shadow-sm">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><Lock className="h-4 w-4" /> {t('SMTP certificates (optional)')}</CardTitle>
                <CardDescription>{t('For relays that use a private certificate authority or authenticate clients by certificate (mutual TLS). Certificate verification always stays enabled.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {field('smtp_ca_certificate', t('Trusted CA certificates'), settings?.smtp_ca_summary
                    ? `${t('Current: {summary}.', { summary: settings.smtp_ca_summary })} ${t('Replaces the system trust store for SMTP only.')}`
                    : t('One or more PEM certificates. When set, only these authorities are trusted for SMTP.'))}
                {field('smtp_client_certificate', t('Client certificate'), settings?.smtp_client_certificate_summary ? t('Current: {summary}.', { summary: settings.smtp_client_certificate_summary }) : t('Presented to the relay during the TLS handshake. Username and password become optional.'))}
                {field('smtp_client_key', t('Client private key'), t('Unencrypted PEM key matching the client certificate. Stored with the same AES-256-GCM envelope as the SMTP password and never returned.'))}
                {!encryptionReady ? <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{t('APP_SETTINGS_ENCRYPTION_KEY is required before a client private key can be saved.')}</p> : null}
                <div className="flex flex-wrap items-center gap-3 border-t pt-4">
                    {settings?.smtp_ca_certificate ? <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate({ smtp_ca_certificate: null })}><Trash2 className="mr-2 h-4 w-4" />{t('Remove CA')}</Button> : null}
                    {settings?.smtp_client_certificate ? <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate({ smtp_client_certificate: null })}><Trash2 className="mr-2 h-4 w-4" />{t('Remove client certificate and key')}</Button> : null}
                    <Button className="ml-auto" disabled={!settings || save.isPending || Object.keys(pending).length === 0 || Boolean(pending.smtp_client_key && !encryptionReady)}
                        onClick={() => save.mutate(pending)}><Save className="mr-2 h-4 w-4" />{t('Save certificates')}</Button>
                </div>
            </CardContent>
        </Card>
    );
}
