# Authentication and account security

CompDesk supports local credentials and Microsoft Entra ID. At least one method must remain enabled. Login-method database read failures use the documented recovery policy in `docs/PRODUCTION_HARDENING.md`.

## Canonical email identities

Every email is trimmed and lowercased. PostgreSQL stores `normalized_email`, enforces a unique index, and uses a trigger so Auth.js adapter writes, setup SQL, seed data, APIs, and future integrations cannot bypass normalization. The upgrade migration aborts before changing data if two existing accounts normalize to the same value. Operators must choose the correct surviving identity and reconcile its related records before retrying; the migration never guesses.

## Microsoft account ownership

Microsoft sign-in uses the stored provider account identity. An email claim alone never links a Microsoft identity to an existing local account or changes that account's email/name. Existing Microsoft account bindings continue to work.

To link an existing local account, sign in to that account first and use **Link my Microsoft account** in **Profile**. Auth.js requires that authenticated session before creating the binding. A new Microsoft identity whose email does not match an existing account follows the normal new-user flow. If local login is disabled and an account has neither a Microsoft binding nor a stored Entra object ID, an administrator must arrange account recovery; matching an email address does not bypass ownership verification.

### First sign-in by Entra object ID

An account can store the person's Entra object ID before it has any Microsoft binding, for example after a GLPI import. On the first Microsoft sign-in of such an account, CompDesk creates the binding itself when the `oid` claim of the verified ID token equals the stored object ID (compared as GUIDs, ignoring case). The object ID is issued by Microsoft Entra ID and immutable; no CompDesk page or API lets a user or administrator edit it. Email, name, and UPN are never compared, and a different email claim does not change the stored address.

This applies only to Microsoft Entra ID as the active provider, never to generic OpenID Connect or to a migration target, and only after the usual sign-in checks (SSO enabled, provider active, email claim present). The sign-in is refused, without creating a binding, and audited as `auth.login_failed` with the reason shown when:

- the account is deactivated (`account_deactivated`);
- the token's `tid` claim is missing or is not the configured tenant, or the configured tenant is not a tenant ID such as `common` (`entra_tenant_unverified`);
- the account already has a Microsoft binding for another subject, which happens after a change of tenant or application ID (`entra_identity_already_linked`): the user relinks from **Profile**, as before;
- another account is signed in (`entra_object_id_owned_by_another_user`): a Microsoft identity whose object ID belongs to one account cannot be linked to a different one;
- several accounts store the same object ID in different letter case (`entra_object_id_ambiguous`).

This also covers any existing account that once signed in with Microsoft and lost its binding, for example after an SSO migration pruned old bindings: its stored object ID links it again on the next Microsoft sign-in from the configured tenant.

The binding is written just before Auth.js completes the sign-in. If the sign-in then fails, for example because the account was disabled at that moment, the binding stays; it always belongs to the account that holds the object ID, and a disabled account still cannot sign in.

A binding created this way is audited as `auth.account_linked` with `method: entra_object_id`. Two simultaneous first sign-ins create one binding: the database's unique index on the provider identity decides, and both complete as the same account.

## Single sign-on providers

Configuration, migration mode, and certificate options are described in [Single sign-on](SINGLE_SIGN_ON.md).

One SSO provider is active at a time: Microsoft Entra ID (default) or a standards-based OpenID Connect provider selected in **Settings → Single sign-on**. The same ownership rules apply to both. A configured but deselected provider is refused at sign-in, and local login can be disabled only while the selected provider is enabled and configured in the running process.

- **Identity binding.** OpenID Connect accounts are bound to `issuer + subject`, never to `subject` alone. Pointing CompDesk at a different IdP (for example Keycloak → authentik) therefore cannot resolve to an account linked through the previous IdP. Users relink from **Profile** while signed in.
- **Email claims.** Email claims are never ownership proof. Identities whose `email_verified` claim is `false` are refused, and identities without an email claim are refused.
- **Request checks.** Authorization requests use PKCE, `state` and `nonce`.
- **Client authentication.** The default is a client secret. `private_key_jwt` is an advanced option: CompDesk signs its own client assertion with the issuer as the **sole** audience, a 60-second lifetime and a random `jti`, following draft-ietf-oauth-rfc7523bis (the 2025 audience-injection fix). Auth.js's built-in assertion uses `[issuer, token_endpoint]`, which updated servers reject. When a certificate is configured, the assertion header carries its `x5t#S256` thumbprint.

## Local-login throttling

Credential failures are stored in PostgreSQL as HMAC-SHA-256 key hashes. Raw passwords are never stored or logged. Records cover the normalized account, trusted source address, and account/source pair:

- account/source pair: temporary lockout on the fifth failure;
- account: temporary lockout on the eighth failure;
- source: temporary lockout on the twentieth failure;
- failed responses receive a progressive delay, capped at two seconds;
- the initial lockout is 15 minutes and repeated threshold crossings increase it, capped at 24 hours;
- records expire after their enforcement window and successful authentication clears account and pair failures while retaining source-abuse evidence.

Source-IP enforcement uses forwarded headers only when `TRUST_PROXY=true`. Enable it only behind a controlled reverse proxy that overwrites client-supplied forwarding headers. Without that setting, account throttling remains active and the source is treated as unknown.

Credential errors remain generic to the browser. Audit records contain method, normalized account, source (when trusted), safe failure stage, and rate-limit state; they never contain passwords.

## Session revocation

JWTs contain the user session version. Password resets/changes, email changes, role changes, account activation-state changes, and deactivation increment that version and set `credentials_changed_at`. Tokens with a stale version or an issue time before the security change are rejected. Deactivated users are also rejected on every session refresh.

## User administration

User administration accepts strict Zod payloads. Account and department-membership updates share one database transaction. A PostgreSQL transaction advisory lock serializes operations that could remove the last active Super Admin. Routine removal always deactivates the user and retains their tickets, assignments, timeline entries, audit records, watchers, group memberships, queue memberships, accounts, and session evidence. Permanent retention/GDPR erasure requires separate purpose-built tooling and is not exposed as a routine UI action.
