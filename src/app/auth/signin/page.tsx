'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { signIn, signOut } from 'next-auth/react';
import { useSearchParams } from 'next/navigation';
import Image from 'next/image';
import { ArrowRight, Lock, Mail } from 'lucide-react';
import { BrandLogo, CompDeskLink } from '@/components/branding/brand-logo';
import { useBranding } from '@/components/providers/branding-provider';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { submitCredentialsOnce } from '@/lib/signin-submission';
import { getSignInErrorMessage, startSsoSignIn } from '@/lib/sso-signin';
import { isDefaultSsoButtonText, SSO_PRESETS } from '@/lib/sso-presets';
import { localizedBrandingText } from '@/lib/branding-schema';
import { SsoProviderLogo } from '@/components/sso-provider-logo';
import { useLanguage } from '@/components/providers/language-provider';

function SsoMark({ provider }: { provider: Parameters<typeof SsoProviderLogo>[0]['provider'] }) {
    return <span className="inline-flex rounded bg-white p-0.5"><SsoProviderLogo provider={provider} className="h-4 w-4" /></span>;
}

function SignInForm() {
    const branding = useBranding();
    const { t } = useLanguage();
    const searchParams = useSearchParams();
    const authError = searchParams.get('error');
    const [loading, setLoading] = useState(false);
    const submissionLock = useRef(false);
    const [localError, setLocalError] = useState('');
    // Until the page is interactive, a native submit would put the password in the address bar.
    const [interactive, setInteractive] = useState(false);
    useEffect(() => setInteractive(true), []);
    const ssoVisible = branding.showMicrosoftLogin && branding.ssoLoginConfigured;
    const ssoLabel = SSO_PRESETS[branding.ssoProvider].label;
    // The default button text names the provider in English; custom text is shown as written.
    const ssoButtonText = isDefaultSsoButtonText(branding.microsoftButtonText) ? t('Sign in with {provider}', { provider: ssoLabel }) : branding.microsoftButtonText;
    const showDivider = ssoVisible && branding.showLocalLogin;

    const handleSso = async (providerId: string = branding.ssoProviderId) => {
        if (submissionLock.current) return;
        submissionLock.current = true;
        setLoading(true);
        setLocalError('');
        try {
            await startSsoSignIn({
                endSession: () => signOut({ redirect: false }),
                authenticate: () => signIn(providerId, { callbackUrl: '/dashboard' }),
            });
        } catch {
            setLocalError(t('{provider} sign-in unavailable. Try again.', { provider: ssoLabel }));
        } finally {
            submissionLock.current = false;
            setLoading(false);
        }
    };

    const handleCredentials = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submissionLock.current) return;

        setLocalError('');
        const outcome = await submitCredentialsOnce({
            formData: new FormData(event.currentTarget),
            lock: submissionLock,
            setPending: setLoading,
            authenticate: ({ email, password }) => signIn('credentials', {
                email,
                password,
                redirect: false,
            }),
        });

        if (outcome === 'failure') {
            setLocalError(t('Invalid email or password'));
            return;
        }
        if (outcome === 'success') window.location.assign('/dashboard');
    };

    return (
        <Card className="relative z-10 mx-4 w-full max-w-md border-0 bg-card/90 shadow-2xl backdrop-blur-sm">
            <CardHeader className="pb-2 text-center">
                <div className="mb-4 flex justify-center">
                    <BrandLogo className="h-16 w-16 rounded-2xl shadow-lg shadow-primary/30" />
                </div>
                <CardTitle as="h1" className="text-3xl font-bold gradient-text">{localizedBrandingText('loginHeading', branding.loginHeading, t)}</CardTitle>
                <CardDescription className="mt-2 whitespace-pre-line text-base">{localizedBrandingText('loginDescription', branding.loginDescription, t)}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5 pt-4">
                {(authError || localError) ? (
                    <div role="alert" className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-center text-sm text-destructive">
                        {localError || getSignInErrorMessage(authError ?? '', branding.showLocalLogin, ssoLabel, t)}
                    </div>
                ) : null}
                {ssoVisible ? (
                    <Button
                        onClick={() => handleSso()}
                        disabled={loading}
                        className="h-10 w-full gap-3"
                    >
                        <SsoMark provider={branding.ssoProvider} />
                        {ssoButtonText}
                        <ArrowRight className="ml-auto h-4 w-4" />
                    </Button>
                ) : null}

                {ssoVisible && branding.ssoFallback ? (
                    <div className="space-y-1 text-center">
                        <Button type="button" variant="outline" disabled={loading} className="w-full gap-2" onClick={() => handleSso(branding.ssoFallback!.providerId)}>
                            <SsoMark provider={branding.ssoFallback.provider} />
                            {t('Sign in with {provider}', { provider: SSO_PRESETS[branding.ssoFallback.provider].label })}
                        </Button>
                        <p className="text-xs text-muted-foreground">
                            {t('{provider} replaced {previous}. If your {provider} account is not linked yet, sign in with {previous} once and link it from your profile.', { provider: ssoLabel, previous: SSO_PRESETS[branding.ssoFallback.provider].label })}
                        </p>
                    </div>
                ) : null}

                {branding.showMicrosoftLogin && !branding.ssoLoginConfigured ? (
                    <div className="space-y-2">
                        <Button type="button" disabled className="h-10 w-full gap-3">
                            <SsoMark provider={branding.ssoProvider} />
                            {ssoButtonText}
                        </Button>
                        <p className="text-center text-xs text-muted-foreground">
                            {t('{provider} sign-in is enabled but unavailable until the administrator completes the single sign-on configuration and restarts the application.', { provider: ssoLabel })}
                        </p>
                    </div>
                ) : null}

                {showDivider ? (
                    <div className="relative">
                        <div className="absolute inset-0 flex items-center"><Separator className="w-full" /></div>
                        <div className="relative flex justify-center text-xs uppercase">
                            <span className="bg-card px-3 text-muted-foreground">{t('or sign in with email')}</span>
                        </div>
                    </div>
                ) : null}

                {branding.showLocalLogin ? (
                    <form method="post" onSubmit={handleCredentials} className="space-y-4">
                        <div className="space-y-2">
                            <Label htmlFor="email">{t('Email')}</Label>
                            <div className="relative">
                                <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                                <Input id="email" name="email" type="email" autoComplete="email" placeholder="you@example.com" className="h-10 pl-9" required />
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="password">{t('Password')}</Label>
                            <div className="relative">
                                <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                                <Input id="password" name="password" type="password" autoComplete="current-password" placeholder="••••••••" className="h-10 pl-9" required />
                            </div>
                        </div>
                        <Button type="submit" variant={ssoVisible ? 'outline' : 'default'} className="h-10 w-full" disabled={loading || !interactive}>
                            {loading ? <span className="h-4 w-4 animate-spin rounded-full border-b-2 border-current" aria-label={t('Signing in')} /> : t('Sign In')}
                        </Button>
                    </form>
                ) : null}

                {!branding.showLocalLogin && !ssoVisible ? (
                    <div role="alert" className="rounded-lg border p-4 text-center text-sm text-muted-foreground">
                        {t('No sign-in method is currently available.')} {branding.supportEmail ? <a className="text-primary underline" href={`mailto:${branding.supportEmail}`}>{t('Contact support')}</a> : t('Contact an administrator.')}
                    </div>
                ) : null}

                {branding.showDemoAccounts ? (
                    <div className="rounded-lg bg-muted/50 p-3">
                        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t('Demo accounts')}</p>
                        <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                            {branding.demoAccountInfo || t('Demo account information has not been configured.')}
                        </p>
                    </div>
                ) : null}

                {(branding.footerText || branding.supportEmail) ? (
                    <p className="text-center text-xs text-muted-foreground">
                        {branding.footerText}
                        {branding.footerText && branding.supportEmail ? ' · ' : ''}
                        {branding.supportEmail ? <>{t('{label}:', { label: t('Support contact') })} <a className="hover:text-primary" href={`mailto:${branding.supportEmail}`}>{branding.supportEmail}</a></> : null}
                    </p>
                ) : null}

                {branding.projectLinks === 'everyone' ? <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground/80">
                    {t('An open-source project by')}
                    <a
                        href="https://xhydra.fr"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-primary"
                    >
                        <Image src="/brand/xhydra-mark-black.png" alt="" aria-hidden="true" width={12} height={12} className="dark:hidden" />
                        <Image src="/brand/xhydra-mark-white.png" alt="" aria-hidden="true" width={12} height={12} className="hidden dark:block" />
                        xHydra
                    </a>
                </p> : <p className="text-center"><CompDeskLink /></p>}
            </CardContent>
        </Card>
    );
}

export default function SignInPage() {
    return (
        <div className="relative flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 via-primary/5 to-accent dark:from-slate-950 dark:via-primary/10 dark:to-slate-950 bg-[image:var(--brand-login-background-image)] bg-cover bg-center">
            <div className="absolute inset-0 bg-background/35 backdrop-blur-[1px]" />
            <div className="absolute right-5 top-5 z-20"><ThemeToggle /></div>
            <Suspense fallback={<div className="z-10 flex h-32 w-32 items-center justify-center rounded-2xl bg-card shadow-xl"><div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" /></div>}>
                <SignInForm />
            </Suspense>
        </div>
    );
}
