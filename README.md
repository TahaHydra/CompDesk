<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/xhydra-mark-white.png">
    <img src="public/brand/xhydra-mark-black.png" alt="xHydra logo" width="48">
  </picture>
</p>

# CompDesk

**Lightweight, privacy-first, self-hosted help desk and ticketing.**
Built by [xHydra](https://xhydra.fr).

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/TahaHydra/CompDesk/actions/workflows/ci.yml/badge.svg)](https://github.com/TahaHydra/CompDesk/actions/workflows/ci.yml)
[![Security](https://github.com/TahaHydra/CompDesk/actions/workflows/security.yml/badge.svg)](https://github.com/TahaHydra/CompDesk/actions/workflows/security.yml)
[![Status: Public Beta](https://img.shields.io/badge/status-public%20beta-orange)](docs/PUBLIC_RELEASE_CHECKLIST.md)

[xhydra.fr](https://xhydra.fr) · [github.com/TahaHydra](https://github.com/TahaHydra) · [github.com/TahaHydra/CompDesk](https://github.com/TahaHydra/CompDesk)

> **Public beta.** CompDesk is under active development and is not yet claimed as mature, production-hardened software. See [Known limitations](#known-limitations) and the [public release checklist](docs/PUBLIC_RELEASE_CHECKLIST.md) before deploying it for real users.

## First run

**Quick start with Docker Compose (recommended)**

1. Download the version-pinned `docker-compose.yml` asset from the [latest GitHub release](https://github.com/TahaHydra/CompDesk/releases/latest) into a new, empty directory.
2. From that directory, start CompDesk (no Node.js or npm required):

```bash
docker compose up -d
```

3. Retrieve the one-time setup token:

```bash
docker compose logs --tail=50 compdesk
```

4. Open `http://localhost:3000/setup`, enter the token, and complete the wizard.

The token expires after 30 minutes. A fresh installation binds to localhost by default; for remote installation, SSH tunneling, and HTTPS reverse-proxy guidance, see [First-run setup](docs/FIRST_RUN_SETUP.md) and [Docker deployment](docs/DEPLOY_DOCKER.md). The wizard checks the database, writes secrets, applies migrations, and creates the first Super Admin. When installation finishes, the same container switches to production and setup is permanently disabled.

**Building from source?** The Compose file in a source checkout uses a local-only placeholder image tag. Build it instead with `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

Demo data is optional, disabled by default, and uses generated credentials shown once. For local development, follow [SETUP.md](SETUP.md).

## Current release — v0.8.4

[Release and installation assets](https://github.com/TahaHydra/CompDesk/releases/tag/v0.8.4) · [Changes and upgrade notes](docs/releases/v0.8.4.md)

Ticket conversations now show incoming replies in teal, your replies in your organization's color and internal notes in amber. Opening a notification clears its blue dot and updates your unread count. Other alerts stay unread, even on the same ticket. This update includes a database migration.

<details>
<summary>Previous public betas</summary>

- [v0.8.3](https://github.com/TahaHydra/CompDesk/releases/tag/v0.8.3) — [release notes](docs/releases/v0.8.3.md)
- [v0.8.2](https://github.com/TahaHydra/CompDesk/releases/tag/v0.8.2) — [release notes](docs/releases/v0.8.2.md)
- [v0.8.1](https://github.com/TahaHydra/CompDesk/releases/tag/v0.8.1) — [release notes](docs/releases/v0.8.1.md)
- [v0.9.0-beta.8](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.8) — [release notes](docs/releases/v0.9.0-beta.8.md)
- [v0.9.0-beta.7](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.7) — [release notes](docs/releases/v0.9.0-beta.7.md)
- [v0.9.0-beta.6.1](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.6.1) — [release notes](docs/releases/v0.9.0-beta.6.1.md)
- [v0.9.0-beta.6](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.6) — [release notes](docs/releases/v0.9.0-beta.6.md)
- [v0.9.0-beta.5.1](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.5.1) — [release notes](docs/releases/v0.9.0-beta.5.1.md)
- [v0.9.0-beta.5](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.5) — [release notes](docs/releases/v0.9.0-beta.5.md)
- [v0.9.0-beta.4.2](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.4.2) — [release notes](docs/releases/v0.9.0-beta.4.2.md)
- [v0.9.0-beta.4.1](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.4.1) — [release notes](docs/releases/v0.9.0-beta.4.1.md)
- [v0.9.0-beta.4](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.4) — [release notes](docs/releases/v0.9.0-beta.4.md)
- [v0.9.0-beta.3](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.3) — [historical release notes and rollback guidance](docs/releases/v0.9.0-beta.3.md)
- [v0.9.0-beta.2](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.2) — [historical release notes](docs/releases/v0.9.0-beta.2.md)
- [v0.9.0-beta.1](https://github.com/TahaHydra/CompDesk/releases/tag/v0.9.0-beta.1) — [historical release notes](docs/releases/v0.9.0-beta.1.md)

</details>

CompDesk is a self-hosted helpdesk for small organizations: department-scoped ticket routing, role-based access, attachments, search and filtering, and fully customizable organization branding — deployed with Docker in minutes, with no mandatory cloud account. Review the [production hardening guide](docs/PRODUCTION_HARDENING.md) before deployment.

## What it provides

Follow the [manual upgrade instructions for v0.8.1](docs/releases/v0.8.1.md#upgrade-and-rollback) and review private department access after upgrading. If you are coming from beta.7 or earlier, also read the [beta.8 changes to request access and staff notifications](docs/releases/v0.9.0-beta.8.md#upgrade-and-rollback).

- Department-scoped ticket routing, searchable queues, templates, custom fields, SLA policies, escalation, tags, comments, internal notes, and immutable timeline history.
- Four server-enforced roles: User, Agent, department Admin, and Super Admin. Agents can be limited to selected categories of a department.
- Optional organizations that group departments under their own administrators, off by default.
- Optional teams that let requesters share tickets with colleagues in selected departments. Team access excludes internal notes and files.
- Staff notifications for assigned and followed tickets. New requests appear in the department inbox.
- Local credentials and optional Microsoft Entra ID or OpenID Connect sign-in, with a client secret or a certificate.
- Runtime branding, SMTP or Microsoft 365 notifications, signed webhooks, and department-scoped external API clients.
- Formatted replies and descriptions with inline screenshots, stored as validated structured content rather than HTML.
- Private ticket attachments with signature validation, quarantine state, quotas, audited removal, and optional ClamAV scanning; image thumbnails and text/CSV previews re-checked on every request.
- Optimistic ticket concurrency, PostgreSQL-backed throttling, session revocation after security changes, and normalized email identities.
- English and French interface and Help Center content.

## Supported deployment

- Ubuntu 22.04 or 24.04 and modern Debian-based Linux distributions.
- Windows 10, Windows 11, Windows Server, and macOS for standalone development or deployment.
- Docker Compose (bundled PostgreSQL) or standalone Node.js are the validated deployment paths for this beta.
- PostgreSQL 16.x is the supported and CI-tested production database for this release; other database engines and PostgreSQL major versions are not claimed as tested.
- Node.js 24 LTS is recommended; Node.js 22.12 or newer is supported.

`docker-compose.external-db.yml` (an application container connecting to an external PostgreSQL server) exists in the repository but is **not currently validated** — a live-deployment test found its `app` container never reaches the database because the orchestrator's default database host (`db`) doesn't match an externally hosted PostgreSQL server. Do not use this topology until that is fixed; track it as a known issue rather than a supported beta feature.

CompDesk must be served over HTTPS outside localhost. The production Compose topology keeps PostgreSQL private, runs migrations in the application orchestrator before serving requests, uses persistent volumes, and runs the application as a non-root user.

## Screenshots

### Login

![CompDesk login page](docs/screenshots/login.png)

### Dashboard

![CompDesk dashboard](docs/screenshots/demo-dashboard.png)

### Ticket conversation

![A ticket with a formatted reply, an internal note and the reply editor](docs/screenshots/ticket-conversation.png)

| Follow a ticket | Ticket email |
| --- | --- |
| ![A ticket after choosing Follow: the button reads Unfollow](docs/screenshots/ticket-follow.png) | ![Assignment email with the logo, the ticket card and an Open ticket button](docs/screenshots/email-ticket-assigned.png) |

| Department Inbox | Help Center |
| --- | --- |
| ![CompDesk Department Inbox](docs/screenshots/department-inbox.png) | ![CompDesk Help Center](docs/screenshots/help-center.png) |

More screenshots and setup examples are available in the [documentation](docs/).

## Architecture

```text
Browser
   │ HTTPS
Reverse proxy (Nginx or Caddy)
   │ forwarded origin and client address
Next.js application
   ├── PostgreSQL (tickets, policy, audit, outboxes, presence)
   ├── private attachment storage ── optional ClamAV
   ├── SMTP relay
   ├── Microsoft Entra ID OIDC
   └── signed webhook delivery
```

Normal application startup requires a completed installation and a migrated database. Readiness additionally checks database connectivity, migration state, and writable private storage. Migrations are not run concurrently by application replicas.

## Roles

| Capability | User | Agent | Department Admin | Super Admin |
| --- | --- | --- | --- | --- |
| View tickets | Own requested tickets | Assigned departments or selected categories | Administered or assigned departments, or every department of an administered organization | Global |
| Public comments | Own tickets | Accessible tickets | Accessible tickets | All tickets |
| Internal notes and assignment | No | Accessible departments | Accessible departments | All departments |
| Configure departments | No | No | Administered departments | All departments |
| Global settings, users, API clients, audit logs | No | No | No | Yes |

The server remains the authorization boundary. See the tested [permission matrix](docs/PERMISSIONS.md) for the complete policy.

## Security model

- Secrets are never returned by settings or resource APIs. Database-stored integration secrets use authenticated AES-256-GCM envelopes.
- PostgreSQL-backed limits protect credential login, uploads, and external API access across application processes. Setup authentication uses a separate in-memory limit in its single bootstrap process.
- Ticket mutations require the loaded version and return HTTP 409 for stale writes.
- Ticket reads use separate expiring presence records and do not modify ticket business timestamps.
- Webhooks use HTTPS by default, block private and metadata destinations after DNS resolution, sign timestamped bodies, and retry through an outbox.
- Ticket attachments are private and never served from the public static directory.

Read [SECURITY.md](SECURITY.md), the [threat model](docs/THREAT_MODEL.md), and [production hardening](docs/PRODUCTION_HARDENING.md) before exposing an installation.

## Documentation

| Guide | Purpose |
| --- | --- |
| [First-run setup](docs/FIRST_RUN_SETUP.md) | Bootstrap token, wizard, recovery, and setup modes |
| [Configuration](docs/CONFIGURATION.md) | Runtime variables and their actual behavior |
| [Microsoft 365 mail](docs/MICROSOFT_365_MAIL.md) | Sending ticket email through Microsoft Graph with a secret or a certificate |
| [Single sign-on](docs/SINGLE_SIGN_ON.md) | Microsoft Entra ID and OpenID Connect providers, SSO migration, IdP and SMTP certificates |
| [Migrate from GLPI 11](docs/GLPI_MIGRATION.md) | Guided preview and import of users, tickets, history, attachments, and draft help articles |
| [Docker deployment](docs/DEPLOY_DOCKER.md) | Recommended deployment (bundled PostgreSQL); external-PostgreSQL topology is documented but not yet validated |
| [Ubuntu deployment](docs/DEPLOY_UBUNTU.md) | Docker and standalone Ubuntu paths |
| [Windows deployment](docs/DEPLOY_WINDOWS.md) | Windows and PowerShell instructions |
| [macOS development](docs/DEVELOPMENT_MACOS.md) | Local macOS workflow |
| [Backup and restore](docs/BACKUP_AND_RESTORE.md) | PostgreSQL, files, configuration, and restore verification |
| [Upgrading](docs/UPGRADING.md) | Migration, rehearsal, rollback, and compatibility |
| [API reference](docs/API_REFERENCE.md) | Authenticated and external endpoints |
| [User guide](docs/USER_GUIDE.md) | End-user, agent, and administrator workflows |

## Development and verification

```bash
npm ci
npm run db:generate
npm run db:migrate:prod
npm run verify
npm run test:e2e
npm audit --omit=dev
```

`npm run verify` runs linting, type checking, the Jest suite, and a production build. CI also validates both Compose topologies, runs setup E2E coverage, builds the container, scans dependencies and secrets, performs CodeQL analysis, and scans the built image.

The optional development seed refuses production execution unless explicitly overridden. With no `SEED_DEFAULT_PASSWORD`, it generates a random password and displays it once. Do not seed a production installation.

## Known limitations

- PostgreSQL is the only supported database.
- ClamAV is optional; without a configured scanner, administrators must decide whether their deployment permits clean-status downloads.
- SMTP relay acceptance does not prove final mailbox delivery.
- Webhook delivery and other outbox work require the documented worker schedule.
- Multi-replica deployments require shared durable storage for private attachments and uploaded branding assets.

## Contributing and disclosure

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities privately using [SECURITY.md](SECURITY.md); do not open a public issue containing exploit or secret details.

## License

CompDesk is licensed under the [MIT License](LICENSE). See [NOTICE](NOTICE) for attribution.

---

CompDesk was created by [Taha Laachari](https://github.com/TahaHydra), an [xHydra](https://xhydra.fr) open-source project.
