# Single sign-on

CompDesk supports one active single sign-on (SSO) provider at a time:

- **Microsoft Entra ID** (the default), or
- any standards-based **OpenID Connect** provider: Google, Okta, Keycloak, Auth0, authentik, or generic OIDC.

Local email and password login can run alongside SSO, or be turned off once SSO is proven to work for an administrator.

![Single sign-on settings](screenshots/sso-settings-entra.jpg)

## Configure a provider

**Super Admin → Settings → Single sign-on → Identity provider**

1. Choose the provider. Presets only supply a label, a logo, and an issuer hint; all OpenID Connect options behave the same way.

   ![Provider dropdown](screenshots/sso-provider-dropdown.jpg)

2. Register CompDesk with the identity provider as a confidential web application.
   - Use the **Redirect URI** shown on the page: `AUTH_URL/api/auth/callback/oidc`, or `.../microsoft-entra-id` for Entra.
   - Request the `openid profile email` scopes.
3. Enter the **Issuer URL** exactly as the provider publishes it in `/.well-known/openid-configuration`, including any trailing slash. Then enter the **Client ID** and **Client Secret**.
4. Click **Test configuration**. It retrieves the discovery document and checks three things:
   - the issuer matches exactly,
   - every endpoint uses HTTPS,
   - the provider supports the selected client authentication method.

   No client secret is sent. If Microsoft Entra ID uses a certificate, CompDesk also asks Microsoft to accept it.
5. Save, then restart CompDesk. SSO credentials configure the authentication layer at process start.
6. Under **Login button**, enable the button and adjust its text if you want.

![OpenID Connect settings with the Advanced section open](screenshots/sso-oidc-advanced.jpg)

### Advanced: certificates and client authentication

**Identity provider CA certificate**

For an identity provider behind a private certificate authority, paste or load the CA certificate (PEM).

- CompDesk trusts it in addition to the system roots, for that provider only.
- No `NODE_EXTRA_CA_CERTS` or container changes are needed.

**`private_key_jwt`** (optional; client secret remains the default)

Instead of a secret, CompDesk signs a short-lived client assertion with a private key.

- **Key:** RSA 2048+, EC P-256 or EC P-384, unencrypted PEM.
- **Audience:** the issuer only (draft-ietf-oauth-rfc7523bis).
- **Lifetime and replay protection:** a 60-second lifetime and a unique `jti`.
- **Optional client certificate:** adds an `x5t#S256` thumbprint.
- **Key ID (`kid`):** leave it empty unless the provider requires one. Keycloak, for example, matches an uploaded certificate without a `kid`; if a `kid` is sent, it must be the provider's own key ID.

**Removing optional material**

Use the **Remove** buttons. An empty field never removes a saved value.

## Microsoft Entra ID with a certificate

A client secret remains the default. A certificate avoids a shared secret that has to be copied and renewed by hand: CompDesk signs a short-lived assertion for each token request, and the private key never leaves the server.

This certificate identifies the CompDesk application to Microsoft. It is not the HTTPS certificate of your CompDesk address, which belongs to your reverse proxy.

1. **Create a certificate** with an RSA key of 2048 bits or more. Your own certificate authority can issue it. For a self-signed one:

   ```bash
   openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj "/CN=CompDesk sign-in" -keyout compdesk-entra.key -out compdesk-entra.crt
   ```

2. **Upload only the public certificate** (`compdesk-entra.crt`) in the Entra admin center: **App registrations → your CompDesk application → Certificates & secrets → Certificates → Upload certificate**. Never upload or email the key.
3. In **Settings → Single sign-on**, open **Advanced: certificate instead of a client secret**, choose **Certificate**, then paste or load the certificate and its private key. During a new installation, the same fields are in step 5 of the [first-run setup](FIRST_RUN_SETUP.md).
4. Save, restart CompDesk, then use **Test configuration**. Microsoft checks the certificate, so a missing upload or a wrong application ID is reported before anyone signs in.

CompDesk refuses a certificate that has expired, is not valid yet or does not match its key, a key with a passphrase, and a certificate field that also contains the private key: put each part in its own field. The private key is encrypted with `APP_SETTINGS_ENCRYPTION_KEY` before it is stored, and no settings page or API returns it.

**Renew before it expires.** The settings page shows the expiry date. Upload the new certificate in Entra first; an application can have several. Replace both fields in CompDesk together, save, restart and test. Remove the old certificate from Entra last.

**Go back to a client secret.** Choose **Client Secret**, enter one, save and restart. If the certificate expires while it is in use, Microsoft sign-in stops and local sign-in stays available for accounts with a password, even if it was turned off.

## Security rules

- **Identities are bound to `issuer + subject`.**
  - An email address never links or migrates an account, even when it matches.
  - Changing the active provider's issuer starts a new identity namespace; the Settings API warns how many links will stop matching.
- **Refused identities:** a provider that states `email_verified=false`, or an identity without an email claim.
- **Linking existing accounts:** a user signs in with their password, then uses **Profile → Link my … account**.
- **First Microsoft sign-in by object ID (Microsoft Entra ID only):** an account that already stores the person's Entra object ID, for example after a [GLPI import](GLPI_MIGRATION.md), is linked on its first Microsoft sign-in without a password.
  - The `oid` claim of the verified ID token must equal the stored object ID, and the token's `tid` must equal the configured tenant, which must be a tenant ID (GUID). Email, name, and UPN are never compared, and a different email claim does not change the stored address.
  - The account must be active. A deactivated account is refused and gets no link.
  - Microsoft Entra ID must be the active provider with SSO enabled. A migration target never links this way.
  - An account that already has a Microsoft link never gets a second one this way. After a change of tenant or application ID, existing users relink from **Profile** as before.
  - The link is audited as `auth.account_linked` with `method: entra_object_id`.
- **Request checks:** sign-in uses PKCE, `state`, and `nonce`.
- **Lockout protection is enforced everywhere:** Settings, branding, first-run setup, and every sign-in.
  - Local login can be disabled only while SSO is enabled, the selected provider is loaded, and at least one active Super Admin has linked it.
  - A configuration that would lock everyone out never takes effect: local login stays available and the event is audited.
- **Direct provider switching:** allowed only while local login is enabled and a Super Admin with a password exists. Existing links are kept. Use migration mode to move users without interruption.

## SSO migration mode

![Login button and SSO migration](screenshots/sso-login-button-and-migration.jpg)

Use **SSO migration** to move from one identity provider to another, for example Keycloak → authentik or Entra → Okta.

1. **Start migration**, choose the new provider, enter its settings, test them, save, and restart CompDesk.
2. **Users link the new provider** from **Profile** while the current provider keeps working. The card shows linking progress and which Super Admins have linked.
3. **Cut over.** This is allowed only after the acting Super Admin has linked, and therefore authenticated with, the new provider. Cut-over only changes settings: no restart is needed and no account binding is rewritten.
4. **Rollback window.** Until you finish, the previous provider stays available on the sign-in page for accounts already linked to it, so late users can still sign in and link the new provider. **Roll back** returns to the previous provider in one step.
5. **Finish migration.** This ends the window and removes the previous provider's credentials (effective after a restart). Optionally, it also removes the old account links.

## First-run setup

![Setup authentication step](screenshots/setup-step-5-authentication.jpg)

The setup wizard offers three choices: local password only, local password and SSO, or SSO only. It includes the provider dropdown, provider fields, certificate options under **Advanced**, the redirect URI, and **Test SSO configuration**.

Setup refuses **SSO only**, because the first Super Admin cannot have a linked SSO identity yet. Instead:

1. Choose **local password and SSO**.
2. After signing in, link your account from Profile.
3. Disable local login in **Settings → Security**.

## SMTP certificates

![SMTP certificates](screenshots/smtp-certificates.jpg)

**Settings → Email Delivery → SMTP certificates** supports relays that use a private CA, or that authenticate clients by certificate (mutual TLS).

- **CA bundle:** replaces the system trust store for SMTP only.
- **Client certificate and key:** make username and password optional. The key is stored encrypted and never returned.
- **Certificate verification** always stays enabled.
- **Removing:** use **Remove**. Removing either half of the client pair removes both.
- **New installations:** the same fields are in step 7 of the [first-run setup](FIRST_RUN_SETUP.md).

See [Configuration](CONFIGURATION.md) for the equivalent environment variables.
