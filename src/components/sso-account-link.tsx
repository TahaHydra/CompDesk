'use client';

import { useState } from 'react';
import { signIn } from 'next-auth/react';
import { CheckCircle2 } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { SsoProviderLogo } from '@/components/sso-provider-logo';
import { SSO_PRESETS, type RuntimeSsoProviderId, type SsoProviderOption } from '@/lib/sso-presets';

export function SsoAccountLink({ provider, providerId, linked, migration }: { provider: SsoProviderOption; providerId: RuntimeSsoProviderId; linked: boolean; migration: boolean }) {
    const { t } = useLanguage();
    const [pending, setPending] = useState(false);
    const [failed, setFailed] = useState(false);
    const label = SSO_PRESETS[provider].label;
    const description = t(migration
        ? 'Your organization is moving sign-in to {provider}. Link your {provider} account now so you can keep signing in after the switch.'
        : 'Link your {provider} account from this authenticated session to sign in to the same CompDesk account with {provider}.', { provider: label });
    return <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{description}</p>
        {linked ? <p className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400"><CheckCircle2 className="h-4 w-4" />{t('{provider} account linked.', { provider: label })}</p> : null}
        <Button variant="outline" className="gap-2" disabled={pending} onClick={async () => {
            setPending(true); setFailed(false);
            try { await signIn(providerId, { redirectTo: '/profile' }); }
            catch { setFailed(true); setPending(false); }
        }}><SsoProviderLogo provider={provider} className="h-4 w-4" />{t(linked ? 'Test {provider} sign-in' : 'Link my {provider} account', { provider: label })}</Button>
        {failed && <p role="alert" className="text-sm text-destructive">{t('{provider} sign-in unavailable. Try again.', { provider: label })}</p>}
    </div>;
}
