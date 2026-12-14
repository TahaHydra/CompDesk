# Microsoft 365 mail delivery

Super Admin → Settings → Email Delivery contains the delivery provider selector. Existing SMTP remains supported. Select **Microsoft 365 / Graph**, enter the directory tenant ID, application client ID, sender mailbox and either an application secret or a [certificate](#certificate-instead-of-a-client-secret), and save. New installations can do this in step 7 of the [first-run setup](FIRST_RUN_SETUP.md). Use a dedicated Entra application for mail, separately from CompDesk sign-in. A blank secret preserves the saved credential; entering a new one rotates it. Database credentials are encrypted with the existing `APP_SETTINGS_ENCRYPTION_KEY` facility and never returned by settings APIs.

## Limit the application to one mailbox

Create a sender mailbox, then give the application **Application Mail.Send** on that mailbox only, through Exchange Online Application RBAC. Copy both IDs from **Entra → Enterprise applications** (the object ID under App registrations is a different one), and run these commands in Exchange Online PowerShell:

```powershell
New-ServicePrincipal -AppId <application-id> -ObjectId <enterprise-application-object-id> -DisplayName "CompDesk mail"
New-ManagementScope -Name "CompDesk sender" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'compdesk@example.com'"
New-ManagementRoleAssignment -App <enterprise-application-object-id> -Role "Application Mail.Send" -CustomResourceScope "CompDesk sender"
```

Check the sender, then a mailbox the application must not use. `InScope` must be `True` for the first and `False` for the second:

```powershell
Test-ServicePrincipalAuthorization -Identity <enterprise-application-object-id> -Resource compdesk@example.com
Test-ServicePrincipalAuthorization -Identity <enterprise-application-object-id> -Resource someone.else@example.com
```

**Do not also grant the `Mail.Send` application permission in Entra.** Permissions add up: that one covers every mailbox in the organization and cancels the restriction above. If it was granted earlier, remove it and its admin consent. Permission changes can take 30 minutes to 2 hours to reach Graph; the test command shows the result at once. Microsoft's [Application RBAC procedure](https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac) has the current details.

## Certificate instead of a client secret

Create a certificate and upload its public part to the mail application, as described for [sign-in](SINGLE_SIGN_ON.md#microsoft-entra-id-with-a-certificate). Use a different certificate from the sign-in application. In **Settings → Email Delivery**, set **Application authentication** to **Certificate**, then paste or load the certificate and its private key.

CompDesk checks that the pair matches, is an RSA key of 2048 bits or more and has not expired. The key is encrypted before it is stored and is never returned. The settings page shows the expiry date. To renew, upload the new certificate in Entra first, replace both fields together, send a test message, then remove the old one from Entra. To go back, choose **Client Secret**; no restart is needed for mail.

## Test and delivery

Once these values are saved (or provided by the environment overrides below), **Email Notifications** can be turned on. They do not need an SMTP From address: messages are sent from the configured sender mailbox.

Click **Send test message** with an explicit recipient after saving. This sends an actual message. Graph HTTP 202 means accepted for processing, not confirmed delivery; inspect Exchange message tracing if it does not arrive. Tests are limited to five per minute per administrator. Only Super Admins may inspect/change this configuration or initiate test sends. No tenant credentials or messages are sent just by opening settings.

The server requests app-only tokens with `client_credentials` and the Graph `.default` scope. Tokens are cached in server memory until shortly before expiry; changing credentials changes the cache key. Sending uses fixed Microsoft HTTPS endpoints and the configured sender, one recipient per request. Each request has a 15-second timeout. Redirects are rejected. Credentials, tokens, message bodies and provider response bodies are excluded from Graph diagnostics. Microsoft receives the application's IDs/credential during authentication and the sender, recipient, subject and message during mail delivery. See [Graph sendMail semantics](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0).

Optional deployment environment overrides:

```dotenv
COMPDESK_MAIL_PROVIDER=graph
COMPDESK_GRAPH_TENANT_ID=<directory-tenant-uuid>
COMPDESK_GRAPH_CLIENT_ID=<application-client-uuid>
COMPDESK_GRAPH_SENDER=compdesk@example.com
COMPDESK_GRAPH_CLIENT_SECRET=<application-secret>
```

With a certificate, replace the last line:

```dotenv
COMPDESK_GRAPH_AUTH_METHOD=certificate
COMPDESK_GRAPH_CLIENT_CERTIFICATE_FILE=/run/secrets/graph-mail.crt
COMPDESK_GRAPH_CLIENT_PRIVATE_KEY_FILE=/run/secrets/graph-mail.key
```

`COMPDESK_GRAPH_CLIENT_CERTIFICATE` and `COMPDESK_GRAPH_CLIENT_PRIVATE_KEY` accept the PEM text itself, with `\n` for line breaks. A certificate saved in Settings is used before these.

Inject these securely into the application container/runtime and recreate it when changing them. Compose does not automatically forward arbitrary shell variables: explicitly add them to its application `environment` or a secured `env_file`. The other environment values take precedence over database settings. Prefer the settings UI for the standard managed deployment. Keep expiry and rotation under your organization's credential policy. Existing SMTP Verify/Test controls test SMTP even when Graph is selected.

Mail sending requires outbound HTTPS to `login.microsoftonline.com` and `graph.microsoft.com`. Switching back to SMTP retains both saved configurations. CompDesk does not change tenant permissions, configure Exchange or request Docker host privileges.
