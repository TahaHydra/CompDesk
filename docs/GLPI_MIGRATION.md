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

Enter the database details and the source files path when asked. Leave the path blank to preview a database-only import. The preview identifies the destination, the GLPI version, new and previously imported records, records deleted in CompDesk since an earlier import, fallbacks, and attachment problems. Use `--dry-run` to skip the confirmation prompt. The command displays `--help` without connecting to either database.

| Option | Meaning |
| --- | --- |
| `--dry-run` | Preview only. Nothing is written. |
| `--apply --yes` | Import without prompts after printing the preview. |
| `--source NAME` | Stable source label |
| `--files PATH` | Read-only copy of the GLPI `files` directory |
| `--report PATH` | Save a JSON report to a new file |
| `--env-file PATH` | Read the GLPI connection settings from a private dotenv file |
| `--entity-organizations` | Group new private departments under their top-level GLPI entity. Enable Organizations in CompDesk first. |
| `--restore-deleted` | Recreate records deleted in CompDesk after an earlier import |
| `--source-timezone ZONE` | Time zone of the GLPI server, such as `Europe/Paris`, for dates stored without one |
| `--assume-utc` | Read GLPI dates stored without a time zone as UTC |

### Group departments by GLPI entity

Use this option on the **first import** when each branch of the [GLPI entity tree](https://help.glpi-project.org/documentation/modules/administration/entities) should have its own administrators. A Super Admin must turn on **Settings → Features → Organizations** first. The importer never changes that setting. Without the option, each entity still becomes an independent private department.

The importer follows parent IDs in `glpi_entities.entities_id`, including nested entities with identical names. Each immediate child of root (ID 0) starts an organization. All its descendants become separate private departments in that organization. The root has its own organization for tickets filed there. CompDesk organizations are flat. The full GLPI paths remain in the report.

| GLPI entity path | CompDesk organization | Private department for its tickets |
| --- | --- | --- |
| Root | Root | Root |
| Root → North | North | North |
| Root → North → IT | North | North → IT |
| Root → North → IT → Paris | North | North → IT → Paris |
| Root → South → IT | South | South → IT |

Names in CompDesk also include the source label and GLPI ID. **An organization administrator can see ticket history in every department of that organization.** GLPI permissions and recursive profiles stay in GLPI. Groups and memberships carry over without automatic grants. Review the map before assigning administrators.

From the checkout, preview against a staging destination using a restored GLPI database and matching files. The example assumes the GLPI server used Paris time for local dates. Replace that zone if needed.

```sh
npm run migrate:glpi -- --source head-office --entity-organizations --source-timezone Europe/Paris --dry-run --report glpi-preview.json
```

In the private report, compare `newOrganizations`, `newLinks`, `existingLinks`, `linksNeedingReview` and every entry of `organizationReview` with the GLPI tree. Check ticket totals, identities and attachments too. When ready, repeat the same command without `--dry-run` and use a new filename such as `glpi-import.json`. Check the destination and type `IMPORT` only after taking a backup. With Docker, add `--entity-organizations` to **both** commands below. Check that the image's `--help` includes the option.

| Report status | What happens |
| --- | --- |
| `create` | The new department will join a new organization for its branch. |
| `linked` | The department already belongs to that organization. Local names are kept. |
| `missing-entity` or `invalid-hierarchy` | A missing entity, broken parent chain or loop gets no automatic link. New departments remain private. A ticket without a valid numeric entity ID stops this preview to avoid assigning it to root. |
| `existing-department` or `deleted-department` | Existing links, moves and removals are respected. Even with `--restore-deleted`, restored departments have no automatic organization grant. |
| `review-branch` | An organization, name or top-level department already exists or was previously imported. New departments stay unlinked to prevent silently expanding an administrator's access. |

For a previous import or a link needing review, use **Admin → Organizations** as a Super Admin. Choose the department and review who gains or loses access before saving. Keep the same source label on retries. Changing it can duplicate users and tickets. Never use an extra label just to regroup departments.

### Time zones

GLPI 11 normally stores dates as `TIMESTAMP` columns, which the importer reads in UTC. Databases upgraded from older GLPI versions may still have `DATETIME` columns. These hold the GLPI server's local time without a time zone. The preview lists them in a warning, and the import will not start until you choose how to read them. Pass `--source-timezone` with the time zone the GLPI server used, for example `Europe/Paris`. Pass `--assume-utc` only if that server ran in UTC.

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

For unattended use, export the following values in the import process or pass a private dotenv file using `--env-file`. With Docker, mount the dotenv file read-only and use its container path. Run with `--dry-run` first and review the report. Use `--apply --yes` for the confirmed run. An unattended run never restores deleted records unless you add `--restore-deleted`.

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

The options in the table above work the same way with Docker. Add them after the `node scripts/glpi-migration.mjs` command.

## What comes across

| GLPI records | How they appear in CompDesk |
| --- | --- |
| Users | Display name, a unique valid email when available, job title, and historical timestamps. English and French preferences carry over and count as the person's own choice, so a later change to the workspace language leaves them alone. Other or missing languages follow the CompDesk installation default. Imported users are disabled and have the regular User role. A missing, invalid, or conflicting email gets a unique address ending in `.invalid`. When several GLPI users share an email, it goes to an active account first, then to the most recently used one, then to the oldest. Existing CompDesk accounts keep their email, role, and credentials. |
| Entities | Each entity becomes a private department with automatic assignment off. A missing entity gets a placeholder. Use [`--entity-organizations`](#group-departments-by-glpi-entity) to group departments by top-level entity. |
| ITIL categories | Each category becomes a department category. Shared categories appear in each department that uses them. Missing categories get placeholders. |
| Groups and members | Groups remain groups. CompDesk copies memberships once during the first successful reference import. It preserves local membership changes and revocations during retries. Review groups before granting any department access. |
| Tickets | Original GLPI ticket number in the key, title, description, status, priority, impact as severity, due dates, and creation, update, resolution, and closure dates when available. GLPI’s trash maps to Withdrawn. |
| Ticket participants | The first requester linked to a GLPI user becomes the CompDesk requester, with an email-only requester as fallback. Further requesters and observers become watchers, and assigned users become assignees. A valid email-only address has one disabled account across tickets. Tickets without any requester use a separate disabled account named **GLPI history**. |
| Conversations and history | Follow-ups and tasks retain public or private visibility. Public entries keep only the GLPI table and record number, so requesters do not see GLPI's internal fields. Solutions, approvals, change logs, group participants, ticket links, linked assets, problems, changes, projects, suppliers, costs, and surveys are recorded as internal notes. Supported source timestamps and actor references are retained. The importer emits no emails or webhooks. |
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

For an organization import, first compare **Admin → Organizations** with the private report. In staging, grant one test administrator access to a single branch. Verify that they can open a ticket in a child department and cannot open a ticket in another branch or in root. Test both direct ticket links and statistics. Remove the test grant before enabling accounts.

1. Search for a ticket by its imported key in CompDesk. Compare requester, assignees, dates, attachments, and public and private history with GLPI. Check an older or withdrawn ticket as well.
2. Open **Admin → Users** and review identities, especially `.invalid` addresses. Update verified emails, set staff roles and department access, and enable the accounts that should sign in. To enable many imported accounts at once, choose **Disabled accounts** in the status filter and select **Enable all**, or tick individual users and choose **Enable**. Accounts with an `.invalid` address are skipped until you correct them. Set CompDesk credentials or configure SSO for those accounts.
3. Review the report. Missing, rejected, and inaccessible files are listed by ticket key and GLPI document number. Fix what you can in the source snapshot and rerun with the same label and a new report filename. Exit code `2` means the run finished with unresolved attachments. Exit code `1` means the run stopped on an error.

Rerunning an import with the same label adds tickets and records that are new in GLPI and can recover missing attachments. It does not change records that already exist in CompDesk, including their history, edits and access decisions. Archived or disabled records still exist and stay as they are.

CompDesk records what each label imported. If an admin deleted an imported ticket, user, group, department, category, knowledge base collection or article, the next run skips it by default. The preview and report count these records by type. Add `--restore-deleted` to bring them back with their history and attachments. Without that option, the guided command asks before the `IMPORT` confirmation, and the default answer keeps them deleted. Tickets that were never imported still come across when a user they mention was deleted. That user's entries are attributed to the **GLPI history** account, which is recreated if needed. New tickets and categories in a deleted department, and articles in a deleted collection, are skipped too. Records imported by builds before this ledger existed are recorded on the first rerun. Deletions made before that rerun cannot be detected, so those records are imported again.

If an import stops partway, the report still lists what was written, the attachments that need attention, and the error. The preview checks the size and SHA-256 of stored files. A missing file is restored only if the source matches the recorded checksum. A damaged file is reported and left in place for manual review against your backup. A retry will not recalculate statistics for tickets imported with an earlier development build.

Edits and deletions in GLPI after a successful import do not sync to CompDesk. Keep the GLPI backup for reference. To undo an import, restore the coordinated pre-import CompDesk backup.
