# Migrate from GLPI 11 to CompDesk

The migration command walks you through the GLPI connection, shows a preview, and asks you to type `IMPORT` before it writes to CompDesk. It reads a MySQL or MariaDB copy of your GLPI 11 database. You can also supply the matching GLPI `files` directory to copy ticket attachments.

## Before you start

1. Finish CompDesk setup and upgrade it to a build that includes the importer.
2. Back up CompDesk’s PostgreSQL database and private attachment storage together. Restore the backup to a staging installation if you want to rehearse the cutover. [CompDesk backup and restore](BACKUP_AND_RESTORE.md)
3. Restore a GLPI 11 database backup to a MySQL or MariaDB instance reachable by the importer. Use the GLPI `files` directory from the same backup. For installations that customize `GLPI_DOC_DIR`, use that directory.
4. Have your database administrator make a login with `SELECT` access to the restored GLPI database. Keep TLS enabled for remote connections and use `GLPI_DB_CA_FILE` for a privately issued server certificate. For a test copy accessed over localhost or an SSH tunnel, select `disabled` if your database lacks TLS.

Use the final, frozen GLPI backup for cutover. Choose a distinct source label per GLPI installation, such as `head-office`. Keep that label for every retry. A source label becomes part of the CompDesk ticket key, for example `GLPI-HEAD-OFFICE-123`. If GLPI has no installation identifier, the label is tied to the exact database snapshot.

## Run from the CompDesk checkout

Run this in the CompDesk directory after installing dependencies and applying its database migrations. The importer uses the usual CompDesk `DATABASE_URL` and `ATTACHMENT_STORAGE_DIR`. It can read them from the process environment or the application's runtime configuration. Run the first command and review its report before starting the second. Keep both reports private.

```sh
npm run migrate:glpi -- --source head-office --dry-run --report glpi-preview.json
npm run migrate:glpi -- --source head-office --report glpi-import.json
```

Enter the database details and the source files path when asked. Leave the path blank to preview a database-only import. The preview identifies the destination, the GLPI version, new and previously imported records, fallbacks, and attachment problems. Use `--dry-run` to skip the confirmation prompt. The command displays `--help` without connecting to either database.

## Run with Docker Compose

Use the same Compose files, project name, and configuration as your running CompDesk installation. The one-off container inherits the app’s database configuration and private attachment volume. Replace the Linux paths below with your own paths. Create the private reports directory first. Give UID 1001 read access to the GLPI files and write access to the reports directory.

**Preview first.** Enter the credentials for the restored MySQL or MariaDB copy when prompted. Verify the destination shown on screen, then compare ticket totals, identity warnings, membership counts and attachment issues with GLPI.

```sh
docker compose run --rm --no-deps \
  -v /srv/glpi-backup/files:/glpi-files:ro \
  -v /srv/compdesk-migration-reports:/reports \
  compdesk node scripts/glpi-migration.mjs \
  --source head-office --files /glpi-files --dry-run --report /reports/glpi-preview.json
```

**Import after review.** Keep the same source label, snapshot and mounts. Check the preview again and type `IMPORT` only when the destination and backup are correct. To cancel, press Enter.

```sh
docker compose run --rm --no-deps \
  -v /srv/glpi-backup/files:/glpi-files:ro \
  -v /srv/compdesk-migration-reports:/reports \
  compdesk node scripts/glpi-migration.mjs \
  --source head-office --files /glpi-files --report /reports/glpi-import.json
```

Use the GLPI database hostname as seen from the one-off container. Its `localhost` refers to the container itself. The optional report path must be new each time.

For unattended use, export the following values in the import process or pass a private dotenv file using `--env-file`. With Docker, mount the dotenv file read-only and use its container path. Run with `--dry-run` first and review the report. Use `--apply --yes` for the confirmed run.

| Setting | Meaning |
| --- | --- |
| `GLPI_DB_HOST` | Host reachable from the importer, default `127.0.0.1` |
| `GLPI_DB_PORT` | MySQL or MariaDB port, default `3306` |
| `GLPI_DB_NAME` | Restored database name, default `glpi` |
| `GLPI_DB_USER` | Read-only database login, default `glpi_migration` |
| `GLPI_DB_PASSWORD` | Database password in the environment or private dotenv file |
| `GLPI_DB_TLS` | `required` (default) or `disabled` |
| `GLPI_DB_CA_FILE` | Optional path to the CA PEM used for TLS validation |
| `GLPI_FILES_DIR` | Optional alternative to `--files` |
| `GLPI_SOURCE` | Optional alternative to `--source`, default `glpi` |

## What comes across

| GLPI records | How they appear in CompDesk |
| --- | --- |
| Users | Display name, a unique valid email when available, job title, and historical timestamps. English and French preferences carry over. Other or missing languages inherit the CompDesk installation default. Imported users are disabled and have the regular User role. A missing, invalid, or conflicting email gets a unique address ending in `.invalid`. Existing CompDesk accounts keep their email, role, and credentials. |
| Entities | Each entity becomes a private department with automatic assignment off. A missing entity gets a placeholder. |
| ITIL categories | Each category becomes a department category. Shared categories appear in each department that uses them. Missing categories get placeholders. |
| Groups and members | Groups remain groups. CompDesk copies memberships once during the first successful reference import. It preserves local membership changes and revocations during retries. Review groups before granting any department access. |
| Tickets | Original GLPI ticket number in the key, title, description, status, priority, impact as severity, due dates, and creation, update, resolution, and closure dates when available. GLPI’s trash maps to Withdrawn. |
| Ticket participants | The first requester linked to a GLPI user becomes the CompDesk requester, with an email-only requester as fallback. Further requesters and observers become watchers, and assigned users become assignees. A valid email-only address has one disabled account across tickets. Tickets without any requester use a separate disabled account named **GLPI history**. |
| Conversations and history | Follow-ups and tasks retain public or private visibility. Solutions, approvals, change logs, group participants, ticket links, linked assets, problems, changes, projects, suppliers, costs, and surveys are recorded as internal notes. Supported source timestamps and actor references are retained. The importer emits no emails or webhooks. |
| Ticket attachments | Files are copied into CompDesk’s authenticated storage, using the existing file type, size, storage quota, and configured malware scanning rules. Private parent records keep their attachments private. If several source links disagree on visibility, the file is private. |
| Knowledge base | Articles and English/French translations are imported as unpublished drafts. Review content and audience before publishing them. |

CompDesk fills required values with a snapshot of its system form, a generated title such as **GLPI ticket #123**, or a source-specific placeholder. Creation dates with no surviving source value display as **1970-01-01 UTC**. The report lists fallback counts, the GLPI-to-CompDesk user ID mapping for identity review, and every attachment that needs attention.

CompDesk gives regular users access to tickets where they are the primary requester. Watcher entries preserve the additional relationships for staff but confer no requester access.

Ticket text is converted to plain text. Review rich text, inline images, external document links, and historical labels in the original GLPI backup. Assets and inventory, plugin data, passwords and login tokens, GLPI permissions, forms and automation, working calendars and SLA rules, and the original workflow state of things such as approvals and linked problems stay in GLPI. Ticket references and recorded due dates are carried over where CompDesk supports them.

## Historical statistics

The first known public follow-up by an assigned GLPI technician counts as a response when the user exists, is not a requester, and the message has a valid date at or after opening. Tasks, private notes and unknown authors receive no reply credit. An ambiguous public response alone cannot establish a missed first-response deadline.

A resolved or closed ticket can contribute to department totals even when there is no verified resolver. CompDesk credits an assigned technician only for a single matching solution at the resolution timestamp, with a [waiting or accepted GLPI status](https://github.com/glpi-project/glpi/blob/11.0.0/src/ITILSolution.php). A rejected solution, a reopened ticket and a direct closure without a matched solution receive no imported resolver credit. The solution remains private. The preview lists unattributed records. Agent reports still require the appropriate CompDesk role and department scope.

The importer reads ticket history in pages of 100 tickets from a single read-only snapshot. Keep the restored database available through confirmation and import. Reference data, attachment checksums and report details still use memory. Rehearse a full backup on staging to measure runtime and storage requirements.

## Verify and finish

1. Search for a ticket by its imported key in CompDesk. Compare requester, assignees, dates, attachments, and public and private history with GLPI. Check an older or withdrawn ticket as well.
2. Open **Admin → Users** and review identities, especially `.invalid` addresses. Update verified emails, set staff roles and department access, and enable the accounts that should sign in. Set CompDesk credentials or configure SSO for those accounts.
3. Review the report. Missing, rejected, and inaccessible files are listed by ticket key and GLPI document number. Fix what you can in the source snapshot and rerun with the same label and a new report filename. Exit code `2` means the run finished with unresolved attachments. Exit code `1` means the run stopped on an error.

Rerunning an import with the same label creates missing tickets and can recover missing attachments while leaving existing tickets, history and access decisions untouched. The preview checks the size and SHA-256 of stored files. A missing file is restored only if the source matches the recorded checksum. A damaged file is reported and left in place for manual review against your backup. A retry will not recalculate statistics for tickets imported with an earlier development build.

Edits and deletions in GLPI after a successful import do not sync to CompDesk. Keep the GLPI backup for reference. To undo an import, restore the coordinated pre-import CompDesk backup.
