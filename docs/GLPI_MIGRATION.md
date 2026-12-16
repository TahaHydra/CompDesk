# Migrate from GLPI 11 to CompDesk

The migration command walks you through the GLPI connection, shows a preview, and asks you to type `IMPORT` before it writes to CompDesk. It reads a MySQL or MariaDB copy of your GLPI 11 database. You can also supply the matching GLPI `files` directory to copy ticket attachments.

## Before you start

1. Finish CompDesk setup and upgrade it to a build that includes the importer.
2. Back up CompDesk’s PostgreSQL database and private attachment storage together. Restore the backup to a staging installation if you want to rehearse the cutover. [CompDesk backup and restore](BACKUP_AND_RESTORE.md)
3. Restore a GLPI 11 database backup to a MySQL or MariaDB instance reachable by the importer. Use the GLPI `files` directory from the same backup. For installations that customize `GLPI_DOC_DIR`, use that directory.
4. Have your database administrator make a login with `SELECT` access to the restored GLPI database. Keep TLS enabled for remote connections and use `GLPI_DB_CA_FILE` for a privately issued server certificate. For a test copy accessed over localhost or an SSH tunnel, select `disabled` if your database lacks TLS.

Use the final, frozen GLPI backup for cutover. Choose a distinct source label per GLPI installation, such as `head-office`. Keep that label for every retry. A source label becomes part of the CompDesk ticket key, for example `GLPI-HEAD-OFFICE-123`, or `HEAD-OFFICE-123` with [`--plain-ticket-keys`](#plain-ticket-keys). If GLPI has no installation identifier, the label is tied to the exact database snapshot.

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
| `--entra-object-ids` | Give new users the Microsoft Entra object ID stored by the GLPI singlesignon plugin |
| `--ticket-fields` | Import custom ticket fields and their values from the GLPI Fields plugin |
| `--plain-ticket-keys` | Use ticket keys such as `HEAD-OFFICE-123`, without `GLPI-` in front |
| `--technical-history` | Add one internal note per ticket with its GLPI change log and related records |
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
| Root → North → Sales | North | Sales |
| Root → North → IT | North | Root > North > IT |
| Root → South → IT | South | Root > South > IT |

Organizations and departments keep the entity's own GLPI name. The two entities called IT take their full GLPI path because a department name must be unique. [Names](#names) describes every case. **An organization administrator can see ticket history in every department of that organization.** GLPI permissions and recursive profiles stay in GLPI. Groups and memberships carry over without automatic grants. Review the map before assigning administrators.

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

### Carry over Microsoft Entra object IDs

Use this option on the **first import** when people signed in to GLPI with Microsoft through the [singlesignon plugin](https://github.com/edgardmessias/glpi-singlesignon) and will sign in to CompDesk with Microsoft Entra ID. Each new CompDesk user receives the Entra object ID that the plugin stored for the matching GLPI user. The object ID identifies the Microsoft account whatever its email address is. See [Single sign-on](SINGLE_SIGN_ON.md) for Microsoft sign-in in CompDesk. Without the option, no object ID is imported.

An object ID decides who can sign in to an account, so the importer only takes one it can trust.

| GLPI sign-in link | What happens |
| --- | --- |
| A GUID from a provider that is not deleted and reads `https://graph.microsoft.com`, or has the plugin's `azure` type without another user details URL | The new user gets it, in lowercase. |
| A link of any other provider, or of a deleted one | Ignored and counted. |
| A value that is not a GUID | Skipped and counted. |
| Several object IDs for one GLPI user, or one object ID for several GLPI users | Nobody gets it. The users are listed with `several-object-ids` or `shared-object-id`. |
| An object ID that a CompDesk account already holds | That account keeps it. The new user gets none and is listed with `used-in-compdesk`. |
| A GLPI user whose email already belongs to a CompDesk account | The new record is a disabled duplicate, so it gets no object ID and is listed with `email-in-compdesk`. Link the existing account from its **Profile** instead. |

The importer reads each provider's type, user details URL and deletion flag. It never reads the client secret. The option stops the preview when the plugin's tables are missing.

**CompDesk trusts the links GLPI made.** The singlesignon plugin links a Microsoft account to a GLPI user on that person's first GLPI sign-in, and may do so by matching the GLPI login name (only the part before the @ when its `split_domain` setting is on) or an email address of the GLPI user. A wrong link in GLPI therefore becomes a wrong link in CompDesk: whoever signs in with that Microsoft account opens the imported CompDesk account once it is enabled. Before enabling imported accounts, compare each object ID in `identityReview` with the person in Microsoft Entra ID, at least for people who will get staff or administrator rights.

Existing CompDesk accounts never change. Users imported by an earlier run are not updated either, so this option cannot add object IDs later. The preview counts those users in `entraObjectIdsNotUpdated`. Imported accounts stay disabled until you enable them.

```sh
npm run migrate:glpi -- --source head-office --entra-object-ids --dry-run --report glpi-preview.json
```

The screen shows counts only. In the private report, `entraObjectIdsToSet` is the number of new users that receive an object ID and `identityReview` shows it next to each of them. Check every entry of `entraObjectIdReview`. The ignored and skipped links are counted in `warnings`. Repeat the command without `--dry-run` when the mapping is right. With Docker, add `--entra-object-ids` to both commands below.

### Import custom ticket fields

Use this option on the **first import** when GLPI tickets have fields from the [Fields plugin](https://github.com/pluginsGLPI/fields). The importer takes the active fields of active containers that apply to tickets. Without the option, these values stay in GLPI.

| GLPI field type | CompDesk field |
| --- | --- |
| `text`, `number`, `url` | Text |
| `textarea` | Long text |
| `yesno` | Checkbox. It is never required, because a required CompDesk checkbox must be ticked. |
| `date` | Date |
| Dropdowns, GLPI items, date and time, headers, rich text and any other type | Not imported. The field is listed with its type. |

The importer creates one ticket form named **Imported ticket form**. It is a copy of the system form followed by the GLPI fields, with their GLPI labels. A field that is mandatory in GLPI is required.

- **Imported tickets** record this form and show their values under **Submitted answers**, exactly as typed. Only surrounding spaces are removed, as for other imported text. Different spellings stay different. A ticket without a value is imported as it is, even when the field is required.
- **New tickets** in the departments created by this import use the form, so people are asked for the same fields. Change the form in **Admin → Ticket Templates**, or choose another form for a department.
- Requesters see these fields on their own tickets and fill them in on new ones. Field rights by GLPI profile and the entities of a container are not carried over. Review the form before enabling accounts.

The preview lists each field, the number of tickets with a value, every field that is not imported and why, and the stored values whose ticket no longer exists in GLPI.

```sh
npm run migrate:glpi -- --source head-office --ticket-fields --dry-run --report glpi-preview.json
```

| Report entry | Meaning |
| --- | --- |
| `ticketForm` | The form and its status: `create`, `existing`, `deleted`, `restore`, or `none` when no field can be imported. |
| `ticketFields` | Imported fields with their type, `required`, `ticketsWithValue` and `onForm`. |
| `ticketFieldsNotImported` | Fields left in GLPI. The reason is `unsupported-type`, `inactive`, `invalid-name` or `missing-column`. |
| `ticketFieldRowsWithoutTicket` | Stored rows per GLPI table that point to a ticket missing from GLPI. |

GLPI names each value table and column after the container and the field. The importer expects the plugin's usual table name, `glpi_plugin_fields_ticket<container>s`. It reads a field only when both names contain nothing but lowercase letters, digits and underscores and exist in the database. Otherwise the field is listed with `invalid-name` or `missing-column`.

Departments and tickets that already exist never change, so a later run cannot add values to imported tickets. The form is created once. A retry uses the form as it is in CompDesk, including your changes. Tickets imported by that retry do not show a field you removed or deactivated, and the preview marks it with `onForm: false`. If you deleted the form, tickets imported later use the system form, unless you add `--restore-deleted`. In both cases the values are stored with the ticket but not shown. The option stops the preview when the plugin's tables are missing. With Docker, add `--ticket-fields` to both commands below.

### Plain ticket keys

Imported tickets normally have keys such as `GLPI-HEAD-OFFICE-123`. With `--plain-ticket-keys` the key is the label followed by the GLPI ticket number, `HEAD-OFFICE-123`. Notes about linked tickets use the same form. Nothing else changes.

Choose the option on the **first import** and keep it on every retry of that label. Tickets keep the key they were imported with. If tickets of the label already exist in the other form, the preview stops before anything is written and says whether to add or remove the option.

CompDesk numbers its own tickets `TCK-<year>-<number>`. With this option the importer refuses the label `tck` and labels such as `tck-2026`. As without the option, the preview stops when a key already belongs to another CompDesk ticket.

```sh
npm run migrate:glpi -- --source head-office --plain-ticket-keys --dry-run --report glpi-preview.json
```

The preview shows one example key. The report has `plainTicketKeys` and `ticketKeyExample`. With Docker, add `--plain-ticket-keys` to both commands below.

### Technical history

GLPI shows a ticket's change log in a separate history tab and its related records in side panels. The importer keeps them out of the CompDesk timeline, so an imported ticket shows its description and its conversation. These GLPI records are counted in the preview and not written:

| GLPI record | Count in the preview and in `technicalHistory.sourceRecords` |
| --- | --- |
| Change log (`glpi_logs`) | `Changes` |
| The ticket's GLPI codes for status, priority, urgency, impact, entity, category and request type, and its participant IDs | `Ticket details`, one per ticket |
| The list of a ticket's GLPI document numbers. The files themselves are still imported as attachments. | `Document lists`, one per ticket with documents |
| Group participants, costs, satisfaction surveys, linked items, linked problems, linked changes, supplier participants, linked projects, pending reasons and linked knowledge articles | One count per kind |

CompDesk keeps what these codes mean for it: status, priority, severity, department, category, requester, watchers and assignees. The creation entry of each ticket keeps the GLPI ticket number, so any ticket can be traced back to the GLPI backup.

Add `--technical-history` to keep these records in CompDesk as well. Each ticket the run creates then gets **one** internal note, written by the **Imported history** account and visible to staff only. It starts with the GLPI codes and participants, lists the changes one per line with their date, author, field number and old and new value, and ends with short sections for the related records and the documents. The note is at most 10,000 characters, the longest note CompDesk accepts. A longer one ends with a line that says how many lines were left out, and `technicalHistory.truncatedNotes` counts those notes. `technicalHistory.written` records whether the run used the option.

```sh
npm run migrate:glpi -- --source head-office --technical-history --dry-run --report glpi-preview.json
```

The option applies to tickets created by the run. Tickets that already exist are not changed. With Docker, add `--technical-history` to both commands below.

### Formatting of earlier imports

Earlier versions imported plain text only. `--backfill-formatting` reads the original texts from the same GLPI snapshot and gives descriptions and follow-ups their formatting back. It imports nothing else. Use the source label of the import, and look at one ticket first:

```powershell
npm run migrate:glpi -- --backfill-formatting --source head-office --dry-run --ticket GLPI-HEAD-OFFICE-123
npm run migrate:glpi -- --backfill-formatting --source head-office --ticket GLPI-HEAD-OFFICE-123
npm run migrate:glpi -- --backfill-formatting --source head-office --dry-run
```

The first command shows that ticket before and after and writes nothing. The second changes only that ticket, and the third counts what is left. Run it again without `--dry-run` for the rest, after a database backup, and type `FORMAT` to confirm. Running it twice is safe.

A text is changed only if it is still exactly what was imported and has no formatted version. Texts that someone edited or removed in CompDesk stay as they are, and so does a text whose wording would not be kept completely. Dates of last change stay the same and nobody is notified. The plain text used by e-mails, search and the API changes with it, for example `•` in front of list items. With Docker, use the same options with `node scripts/glpi-migration.mjs` as shown below.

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
| Users | Display name, a unique valid email when available, job title, and historical timestamps. English and French preferences carry over and count as the person's own choice, so a later change to the workspace language leaves them alone. Other or missing languages follow the CompDesk installation default. Imported users are disabled and have the regular User role. A missing, invalid, or conflicting email gets a unique address ending in `.invalid`. When several GLPI users share an email, it goes to an active account first, then to the most recently used one, then to the oldest. Existing CompDesk accounts keep their email, role, and credentials. Use [`--entra-object-ids`](#carry-over-microsoft-entra-object-ids) to give new users their Microsoft Entra object ID. |
| Entities | Each entity becomes a private department with automatic assignment off, under the entity's [GLPI name](#names). Nobody can open a ticket in it until you make it public in **Departments** or give people access in **Users**. A missing entity gets a placeholder. Use [`--entity-organizations`](#group-departments-by-glpi-entity) to group departments by top-level entity. |
| ITIL categories | Each category becomes a department category. Shared categories appear in each department that uses them. Missing categories get placeholders. |
| Groups and members | Groups remain groups. CompDesk copies memberships once during the first successful reference import. It preserves local membership changes and revocations during retries. Review groups before granting any department access. |
| Tickets | Original GLPI ticket number in the key, title, description, status, priority, due dates, and creation, update, resolution, and closure dates when available. GLPI’s trash maps to Withdrawn. GLPI's impact becomes the severity only if the Severity field is turned on in the default ticket form before the import; it is off by default. Use [`--ticket-fields`](#import-custom-ticket-fields) to keep custom fields of the Fields plugin. |
| Ticket participants | The first requester linked to a GLPI user becomes the CompDesk requester, with an email-only requester as fallback. Further requesters and observers become watchers, and assigned users become assignees. A valid email-only address has one disabled account across tickets. Tickets without any requester use a separate disabled account named **Imported history**. |
| Conversations and history | The ticket reads like the GLPI ticket page. Its timeline has the creation, the follow-ups and tasks with their public or private visibility, and solutions, approvals and links to other tickets as internal notes, each by its author and at its GLPI date. Bold, italic, underline, strikethrough, links, lists, headings, quotes and tinted boxes of ticket descriptions and follow-ups are kept; a tinted box becomes a quote and a table becomes one line per row. Everything else is imported as plain text. Public entries keep only the GLPI table and record number, so requesters do not see GLPI's internal fields. GLPI's change log and related records stay out of the timeline. See [Technical history](#technical-history). The importer emits no emails or webhooks. |
| Ticket attachments | Files are copied into CompDesk’s authenticated storage, using the existing file type, size, storage quota, and configured malware scanning rules. Private parent records keep their attachments private. If several source links disagree on visibility, the file is private. |
| Knowledge base | Articles and English/French translations are imported as unpublished drafts in plain text. CompDesk articles are Markdown, so lists survive and other formatting needs a review. Review content and audience before publishing them. |

CompDesk fills required values with a snapshot of its system form, or of the imported form with `--ticket-fields`, a generated title such as **GLPI ticket #123**, or a source-specific placeholder. Creation dates with no surviving source value display as **1970-01-01 UTC**. The report lists fallback counts, the GLPI-to-CompDesk user ID mapping for identity review, and every attachment that needs attention.

CompDesk gives regular users access to tickets where they are the primary requester. Watcher entries preserve the additional relationships for staff but confer no requester access.

### Names

Imported records keep their GLPI names. The importer adds no source label and no GLPI ID to them.

| Record | Name in CompDesk |
| --- | --- |
| Department and organization | The entity's own name. The root entity `Entité racine` and its child `Head office` arrive as `Entité racine` and `Head office`. A nested entity `Entité racine > Head office > North` arrives as `North`. |
| Category | The category as GLPI shows it, with its path, such as `Logiciel > Outlook`. |
| Group | The group as GLPI shows it, with its path. |
| Knowledge base collection | The knowledge base category's own name. Two collections may have the same title. |
| Ticket form created by `--ticket-fields` | `Imported ticket form` |

CompDesk needs a unique name for each department and each organization, and for each category within its department. Names that differ only by upper and lower case count as the same. When the GLPI name is not free, the importer picks the first free name of this list:

1. **The full GLPI path**, such as `Root > North > IT`. Entities that share a name all take their path, so none of them is left with the bare name. An entity whose name CompDesk already uses takes its path too.
2. **The name with the GLPI ID**, such as `IT (#12)`, when the path is missing, the same or taken. A category goes straight to this form.
3. The same with a counter, such as `IT (#12-2)`, in the rare case where that is taken as well.

A name longer than 100 characters is shortened with `…`. The names are the same each time for a given GLPI snapshot and CompDesk installation. Records imported by an earlier run keep the name they have in CompDesk, including a name you changed.

The preview counts the names that changed and shows the first ten. In the report, `renamedRecords` lists each one with its GLPI name, its CompDesk name and the reason: `repeated-in-glpi`, `used-in-compdesk` or `too-long`. If another department or category takes one of the planned names between the preview and the import, the import stops before it writes any ticket and asks for a new preview.

A record without a name in GLPI gets a placeholder that says what it is, such as `Entity #12`, `Imported category (#9)`, `GLPI group #4` or **GLPI ticket #123**.

Ticket text is converted to plain text. Paragraphs and line breaks are kept, lists become lines that start with `*` or a number, and tables become aligned columns. GLPI stored rich text in different ways over time: GLPI 11 stores the markup, and rows written by earlier versions hold it with `<`, `>` and `&` as entities. The importer undoes that one layer, so the text arrives without tags or leftover entities, and a tag someone typed as visible text, such as `<br>`, stays visible. Titles and names are plain text: their entities are decoded and their angle brackets are kept. Inline images and link targets are left out. A link keeps its text, and an image that is a GLPI document arrives as an attachment. Review rich text, inline images, external document links, and historical labels in the original GLPI backup. Assets and inventory, plugin data other than the two options above, passwords and login tokens, GLPI permissions, forms and automation, working calendars and SLA rules, and the original workflow state of things such as approvals and linked problems stay in GLPI. Ticket references and recorded due dates are carried over where CompDesk supports them.

## Historical statistics

The first known public follow-up by an assigned GLPI technician counts as a response when the user exists, is not a requester, and the message has a valid date at or after opening. Tasks, private notes and unknown authors receive no reply credit. An ambiguous public response alone cannot establish a missed first-response deadline.

A resolved or closed ticket can contribute to department totals even when there is no verified resolver. CompDesk credits an assigned technician only for a single matching solution at the resolution timestamp, with a [waiting or accepted GLPI status](https://github.com/glpi-project/glpi/blob/11.0.0/src/ITILSolution.php). A rejected solution, a reopened ticket and a direct closure without a matched solution receive no imported resolver credit. The solution remains private. The preview lists unattributed records. Agent reports still require the appropriate CompDesk role and department scope.

The importer reads ticket history in pages of 100 tickets from a single read-only snapshot. Keep the restored database available through confirmation and import. Reference data, attachment checksums and report details still use memory. Rehearse a full backup on staging to measure runtime and storage requirements.

## Verify and finish

For an organization import, first compare **Admin → Organizations** with the private report. In staging, grant one test administrator access to a single branch. Verify that they can open a ticket in a child department and cannot open a ticket in another branch or in root. Test both direct ticket links and statistics. Remove the test grant before enabling accounts.

1. Search for a ticket by its imported key in CompDesk. Compare requester, assignees, dates, attachments, and public and private history with GLPI. Check an older or withdrawn ticket as well. With `--ticket-fields`, compare **Submitted answers** with the GLPI fields and start a new ticket in an imported department.
2. Open **Admin → Users** and review identities, especially `.invalid` addresses. Update verified emails, set staff roles and department access, and enable the accounts that should sign in. To enable many imported accounts at once, choose **Disabled accounts** in the status filter and select **Enable all**, or tick individual users and choose **Enable**. Accounts with an `.invalid` address are skipped until you correct them. Set CompDesk credentials or configure SSO for those accounts.
3. Review the report. Missing, rejected, and inaccessible files are listed by ticket key and GLPI document number. Fix what you can in the source snapshot and rerun with the same label and a new report filename. Exit code `2` means the run finished with unresolved attachments. Exit code `1` means the run stopped on an error.

Rerunning an import with the same label adds tickets and records that are new in GLPI and can recover missing attachments. It does not change records that already exist in CompDesk, including their history, edits and access decisions. Archived or disabled records still exist and stay as they are. Tickets imported by an earlier build therefore keep the notes that build wrote, one per GLPI change, with their unconverted text, and an account it created keeps the name **GLPI history** until you rename it. To get the current form, restore the pre-import backup and import again, or delete those tickets and rerun with `--restore-deleted`.

CompDesk records what each label imported. If an admin deleted an imported ticket, user, group, department, category, ticket form, knowledge base collection or article, the next run skips it by default. The preview and report count these records by type. Add `--restore-deleted` to bring them back with their history and attachments. Without that option, the guided command asks before the `IMPORT` confirmation, and the default answer keeps them deleted. Tickets that were never imported still come across when a user they mention was deleted. That user's entries are attributed to the **Imported history** account, which is recreated if needed. New tickets and categories in a deleted department, and articles in a deleted collection, are skipped too. Records imported by builds before this ledger existed are recorded on the first rerun. Deletions made before that rerun cannot be detected, so those records are imported again.

If an import stops partway, the report still lists what was written, the attachments that need attention, and the error. The preview checks the size and SHA-256 of stored files. A missing file is restored only if the source matches the recorded checksum. A damaged file is reported and left in place for manual review against your backup. A retry will not recalculate statistics for tickets imported with an earlier development build.

Edits and deletions in GLPI after a successful import do not sync to CompDesk. Keep the GLPI backup for reference. To undo an import, restore the coordinated pre-import CompDesk backup.
