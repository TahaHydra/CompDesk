# First-run setup

CompDesk uses an isolated Node.js bootstrap server before the normal Next.js/Prisma runtime can start. PostgreSQL is the only supported production database.

The wizard is available in English and French. It opens in French for a French browser; switch at any time with **English** / **Français** at the top, including before entering the token. Commands and server logs stay in English.

The language you use is also proposed in step 4, **Identity and network**, under **Default language**, where you can pick another one. The default applies to sign-in, the first Super Admin and new accounts, including SSO and demo accounts. Each person can change their own language in **My Profile**. A Super Admin can change the default later in **Admin → Settings → Language**; people who picked their own language keep it. Upgrading preserves existing preferences and keeps English as the default on installations without a language setting.

Certificates are always optional and sit in **Advanced** sections that stay closed:

| Step | Certificate options |
| --- | --- |
| 3. PostgreSQL | CA certificate for a server with a private certificate authority |
| 5. First Super Admin and authentication | Entra application certificate; OpenID Connect CA certificate and client key |
| 7. Email delivery | SMTP CA and client certificate (mutual TLS); Microsoft 365 application certificate |

Setup checks each certificate before installing: it must be readable, match its private key and be within its dates. It never asks for the HTTPS certificate of your public address; install that one in your [reverse proxy](DEPLOYMENT.md).

Step 7 is optional too. Choose **SMTP server** or **Microsoft 365 / Graph**, or **Set up later in Settings**. For Microsoft 365, **Check application sign-in** confirms that Microsoft accepts the application. Access to the mailbox is confirmed by the first test message, sent from **Settings → Email Delivery** after installation; see [Microsoft 365 mail](MICROSOFT_365_MAIL.md).

## Standalone Node.js with existing PostgreSQL

1. Install Node.js 22.12 or later and run `npm ci` and `npm run build`.
2. Start `npm start`. When required runtime configuration or an installation record is absent, only the setup server and minimal health endpoints start.
3. On the same machine, open the localhost URL printed in the compact console box and enter the separately printed one-time token. The token expires after 30 minutes.
4. Complete all ten steps. Normal application routes remain blocked until migrations, the first Super Admin, settings, and the installation record are committed.
5. Stop and restart `npm start`, then open the displayed sign-in URL.

Remote setup is disabled by default. Prefer an SSH tunnel to the loopback listener. If setup must run behind a trusted reverse proxy, expose it only through that protected path, set `SETUP_ALLOW_REMOTE=true`, set `SETUP_PUBLIC_ORIGIN` to the exact browser-visible HTTP(S) origin, and enable `SETUP_TRUST_PROXY=true` only when that proxy overwrites the forwarded host and protocol. Never publish the setup listener directly to the Internet.

## Docker Compose first run

```bash
docker compose up -d
```

Read the boxed token and open the wizard:

```bash
docker compose logs --tail=50 compdesk
```

Then open `http://localhost:3000/setup`. On a remote server, keep the default loopback binding and use `ssh -L 3000:127.0.0.1:3000 user@server`, then open the same localhost URL on your computer. The detailed release, source-build, custom-port, LAN, and reverse-proxy instructions are canonical in [DEPLOY_DOCKER.md](DEPLOY_DOCKER.md).

No `npm ci`, no host-side preparation step, and no second Compose command. A `config-init` service fixes volume ownership and generates a random database password into the `compdesk_config` volume without printing it, then the same `compdesk` container serves the wizard on `http://localhost:3000/setup` and automatically transitions itself to production once you finish — no `down`/`up` sequence, no rebuilt image, no manual restart. See [DEPLOY_DOCKER.md](DEPLOY_DOCKER.md) for the full walkthrough, upgrade, backup, and troubleshooting guidance.

Everything that used to live in `.compdesk/compdesk.env` (database URL, `AUTH_SECRET`, `APP_SETTINGS_ENCRYPTION_KEY`, and the rest) is written into the `compdesk_config` Docker volume instead of a host-mounted file; back it up the same way as the database (see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)).

If the `compdesk_pgdata` volume already holds an initialized database but `compdesk_config` has no matching secrets (for example, `compdesk_config` was deleted independently), `config-init` refuses to mint a new random database password and exits with a recovery message instead of silently generating credentials PostgreSQL will not recognize. Restore `compdesk_config` from backup, import an existing installation with `node scripts/import-legacy-deployment.mjs`, or discard the existing database on purpose with `node scripts/docker-reset.mjs` before re-running `docker compose up -d`.

### After setup

The wizard only covers what CompDesk needs to start. Review these in the application afterwards; each has a safe default:

- **Admin → Settings → Privacy:** who sees email addresses, preferred language and job titles. The default shows them only to higher roles, plus the requester's details to staff handling their ticket. A small internal team may prefer **Everyone**.
- **Admin → Categories:** suggested Help Center articles shown while people create tickets.
- **My Profile:** each person's job title and, for staff, their saved replies.

The previous two-stack flow (`docker-compose.setup.yml` + a separate production `docker-compose.yml`) is deprecated but still present for migration/rollback — see the "Migration from the two-stack deployment" section of [DEPLOY_DOCKER.md](DEPLOY_DOCKER.md).

## Wizard screenshots

A few non-secret wizard steps are shown below. The authorization screen itself explains how to retrieve the token from trusted logs without embedding any real token in these public examples.

| Step 3 — PostgreSQL | Step 5 — Administrator account |
| --- | --- |
| ![Setup step 3: PostgreSQL connection](screenshots/setup-step-3-postgresql.jpg) | ![Setup step 5: first Super Admin account](screenshots/setup-step-5-admin-account.jpg) |

| Step 7 — Email delivery (optional) | Step 10 — Review and install |
| --- | --- |
| ![Setup step 7: optional email delivery](screenshots/setup-step-7-smtp.jpg) | ![Setup step 10: review and install, no secrets shown](screenshots/setup-step-10-review.jpg) |

## Security behavior

- Setup listens on loopback unless remote mode is explicitly enabled.
- A random bootstrap token is held only in setup-process memory, printed once to trusted process/container output, expires after 30 minutes, is rate-limited, and authorizes only one active session.
- Mutations require an HttpOnly SameSite setup session, exact same origin, and a separate CSRF token.
- Resumable server state contains no password, client secret, certificate or private key. Private keys entered in the wizard are encrypted before they are written, and are never logged.
- Secrets use atomic file replacement, restrictive permissions, and a backup of any existing configuration.
- Database checks distinguish DNS, TCP, TLS, authentication, missing database, and permission failures without returning a password or connection string.
- At least one login method is mandatory. Local passwords require 14 characters with upper/lowercase, number, and symbol.
- SMTP is optional. Verification and real-send are separate; relay acceptance is not proof of mailbox delivery.
- Storage setup records per-file, per-ticket, per-user temporary, expiry, and global quotas. ClamAV is optional; enabling it requires a reachable `clamd` host/port and scan errors then fail closed.
- Demo data is disabled by default. The checkbox installs the complete shared example dataset (3 departments, 18 categories, 5 tickets, 6 accounts, templates and bilingual help content). Random account credentials are shown once and can be copied/downloaded; local sign-in must be enabled to use them. Super Admin can also install or delete the dataset in **Settings → Demo data**. See [Demo data](DEMO_DATA.md) for cleanup and preservation rules. The CLI uses the same cleanup: `npm run demo:remove -- --confirm=REMOVE-DEMO-DATA`.
- Successful installation creates an immutable database installation record. Revisiting setup returns 410 and deleting a browser cookie cannot recreate the Super Admin.

## Interrupted setup and local recovery

Non-secret choices are saved in `.compdesk/setup-state.json`. Restarting the setup server issues a new one-time token and resumes those choices. Passwords, secrets, certificates and keys must be re-entered.

For Docker, restart only the uninstalled application container and read its logs:

```bash
docker compose restart compdesk
docker compose logs --tail=50 compdesk
```

For a local standalone process, stop it with Ctrl+C and start `npm start` again. A restart destroys the old in-memory token before generating one replacement; no token is persisted or exposed to the browser.

To archive an incomplete state and restart locally:

```bash
npm run setup:recover -- --confirm=RESET-INCOMPLETE-SETUP
```

This command refuses to reopen a completed installation and never deletes the database. Deleting the installation record is not a supported recovery procedure.

## Generated configuration

Standalone setup writes one ignored `.env`. Managed Docker Compose setup writes runtime configuration to `/config/secrets/runtime.env` inside the persistent `compdesk_config` volume. Legacy two-stack Docker deployments used `.compdesk/compdesk.env`. Generated values include independent `AUTH_SECRET` and `APP_SETTINGS_ENCRYPTION_KEY` values of at least 32 random bytes. Keep the current and previous settings keys during documented rotation and back up them with the database.
