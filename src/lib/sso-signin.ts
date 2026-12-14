// A login-page sign-in switches accounts. Profile linking deliberately keeps
// the authenticated session and uses Auth.js's ownership checks instead.
export async function startSsoSignIn({ endSession, authenticate }: {
    endSession: () => Promise<unknown>;
    authenticate: () => Promise<unknown>;
}): Promise<void> {
    await endSession();
    await authenticate();
}

type Translate = (key: string, values?: Record<string, string | number>) => string;
const fillTemplate: Translate = (key, values = {}) =>
    Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), key);

export function getSignInErrorMessage(error: string, localLoginEnabled: boolean, providerLabel = 'Microsoft', translate: Translate = fillTemplate): string {
    if (error === 'OAuthAccountNotLinked') {
        return translate(localLoginEnabled
            ? '{provider} sign-in could not use the current CompDesk account. Try {provider} sign-in again to start a fresh session. To link an existing local account, sign in with its password, then use My Profile → Link my {provider} account.'
            : '{provider} sign-in could not use the current CompDesk account. Try {provider} sign-in again to start a fresh session. If the problem continues, contact an administrator.', { provider: providerLabel });
    }
    return translate('Authentication failed. Please try again or contact an administrator.');
}
