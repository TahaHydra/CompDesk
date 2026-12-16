# Organizations and category-scoped agents

Status on 14 December 2026: **built, reviewed, verified and pushed on `release/v0.9.0-beta.8`, prepared as version 0.9.0-beta.8.** The [release note](../releases/v0.9.0-beta.8.md) is written. Nothing is merged, tagged, published or announced.

| Commit | Content |
| --- | --- |
| `17df602` | Last commit before this work. Compare against it to review only these changes. |
| `039bccc` | Database changes, the shared access rules, every API and background job moved to them, tests |
| `fdfa4c1` | Access editor, Organizations page, grouped department choices, browser tests |
| `5ef2ee7` | Documentation of the above. Pre-review HEAD. |
| following commits | Review fixes and release checks, described below |

How it works for users and administrators is in [PERMISSIONS.md](../PERMISSIONS.md), [USER_GUIDE.md](../USER_GUIDE.md) and [API_REFERENCE.md](../API_REFERENCE.md). This page covers the design, what was checked and what is left.

## Who can open which tickets

| Grant | Before | Now |
| --- | --- | --- |
| Super Admin | Everything | Unchanged |
| Department administrator | Administered departments | Unchanged |
| Department agent | The whole department | Unchanged, including future categories and uncategorized tickets |
| Category agent | Did not exist | Only tickets filed in the granted categories |
| Organization administrator | Did not exist | Every department of the organization, with the rights of a department administrator |
| Requester | Own tickets | Unchanged |

Grants add up, whether given directly or through a group. Being assigned to a ticket, watching it or having requested it never gives staff access.

## Design

- **One rule.** `src/lib/permissions.ts` loads a person's `StaffScope`. `scopeCovers` (one ticket), `ticketScopeWhere` (Prisma) and `ticketScopeSql` (PostgreSQL) read it, and `staffAtWhere` answers the reverse question: who may take this ticket. The older helpers that returned department IDs were removed, so a caller that forgets the category does not compile.
- **Navigation is separate.** A category agent sees the parent department in filters and on New Ticket. `navigableQueueWhere` provides that list and never authorizes a ticket.
- **Nothing is cached.** A removed grant stops working at the next request, email or reminder.
- **Moving a ticket** to another category is checked like a department move, for the person moving it and for its assignees.
- **A category cannot leave with its tickets or agents.** It can change department only without tickets and without agents. A row lock prevents a ticket from being filed in it during the move.
- **Moving a department between organizations** first returns a review of who gains and loses access. The change is saved only with the token of that exact review.
- **Changing a role** deletes the direct grants the new role cannot use.

### Database

Migration `20261215100000_organizations_and_category_access` only adds: `organizations`, `organization_members`, `organization_groups`, `category_members`, `category_groups`, and the nullable `queues.organization_id`. Existing departments stay without an organization and no existing row is changed.

## Differences from the original request

- **No "inactive" organization.** An organization can be deleted once it has no departments, administrators or groups.
- **No database constraint tying a ticket's category to its department.** An installation with one old inconsistent row would have failed to upgrade. The application checks and locks instead.
- **Department names stay unique** across organizations.
- **Group grants have no screen.** CompDesk had none for groups before either. Category and organization grants of a group work and are shown as inherited in the access editor, but have to be added in the database.
- **Automatic assignment is not covered.** The department setting exists, but nothing in the application uses it. This was already the case.

## Review fixes

An independent review of the server code (every ticket read, count, raw query, email and background job) found no way to open a ticket outside the scope. It found these smaller problems, now fixed and covered by tests:

- **Moving a department between organizations under-reported administrators.** The review listed who could open the tickets, so an administrator who was already an agent of the department did not appear, although they gained or lost its administration. The review now lists administrators, and the dialog says **Becomes administrator** / **Stops being administrator**.
- **Organizations could be filled while the feature was off**, through the API, with no page to see or undo it. While Organizations is off, an organization can now only be emptied.
- **A category grant could race a category move**, and land on a category that had just changed department. Saving access now locks the chosen categories, so one waits for the other.
- **The older `queueIds` field of `PATCH /api/users`** could create a whole-department grant beside selected categories of that department. It is now refused, and the field is audited. The access editor remains the main path.
- **The staff directory showed colleagues' memberships in every department**, including those the viewer cannot reach. Staff now see only memberships in their own departments.
- **Ticket lists matched category grants loosely.** A ticket whose category belonged to another department could appear in lists and counts while being refused when opened. Lists, counts and raw SQL now match each category only in its own department, like the single-ticket check.
- **The access editor sent back only the departments it showed.** If the department list failed to load, saving would have removed every grant. Grants outside the list are now sent back unchanged.
- Two lint warnings.

A second review covered the beta.8 certificate and requester work and found:

- **A private key pasted into a certificate field was stored unencrypted**, and for Microsoft sign-in shown again in Settings. This can happen with a combined certificate-and-key file loaded into both fields. Every certificate field (Microsoft sign-in, Microsoft 365 mail, SMTP, generic OIDC, first-run setup) now refuses text that contains a private key.
- **Microsoft 365 mail accepted a key without its certificate.** It was checked against a certificate from the environment and then never used. This is now refused.

### Second review

A second outside review of the pushed branch found no ticket access bypass and raised three points, all confirmed and fixed:

- **A category could move while the access editor was open.** Saving then granted it in its new department. The editor now sends the department of each chosen category, and a move in between answers 409.
- **Turning Organizations off could race an organization change.** Both now take the same lock and check under it.
- **A Super Admin's chosen departments** become real access if the role is lowered. This was already the case in beta.7 and is kept; the access editor and the permissions guide now say so.

Checking compatibility for the release also found that the private-key check of the first review ran when an existing SMTP or OIDC certificate was read, not only when one was saved. An installation upgraded from beta.7 with a combined certificate and key in one of those fields would have stopped sending mail or signing in. The check now runs only when saving.

## Checked

| Check | Result |
| --- | --- |
| Typecheck, lint, localization check (2,152 French entries) | Pass |
| Unit suite with the real-database suites | 1,007 tests pass, including the 23 access tests through the real API routes |
| Upgrade rehearsals (`npm run test:migration:upgrade`) from the historical release and from beta.7 | Pass. The script now also checks that organizations and category grants start empty and that tickets keep their department and category. |
| Upgrade of a copy of the beta.8 database from before this change | Pass. Ticket, department, category, membership, user, attachment, timeline and setting counts are identical, and a checksum of every ticket's department, category and form snapshot is unchanged. |
| GLPI import with MariaDB and PostgreSQL, demo data lifecycle | Pass (16 and 8 tests) |
| Backup, backup check and isolated restore (`backup.mjs`, `verify-backup.mjs`, `restore-rehearsal.mjs`) | Pass. A second restore compared row counts, the ticket checksum and attachments with the source: identical. |
| Production build, then 10 browser tests in French and English, fresh installation included | Pass |
| Known vulnerabilities in dependencies (`npm audit`) | None |
| Secret scan (gitleaks) of the beta.8 commits | No leaks |
| GitHub CI and Security workflows (CodeQL, gitleaks, Trivy) on the pushed branch | Pass |
| Docker image build and lifecycle (`scripts/docker-lifecycle.test.mjs`): install over HTTP, restart, persistence, recovery checks | Pass (5 tests) |
| Image scan (Trivy, high and critical with a fix available, as in CI) | None |

### Speed

A throwaway database with 300,000 tickets, 40 departments and 1,000 categories, using the queries the application generates:

| Query | Time |
| --- | --- |
| Category agent (5 categories in 2 departments): first page of open tickets | 3.9 ms |
| Category agent: total of open tickets | 2.0 ms |
| Department agent (3 departments): first page | 0.1 ms |
| Mixed scope (2 departments and 10 categories in 5 others): total | 18.6 ms |
| Mixed scope: statistics by status over 90 days | 16.7 ms |

PostgreSQL uses the existing department and category indexes. No new index is needed.

## Formatted messages and attachment previews (added 15 December)

Added to beta.8 at the owner's request. A formatted message is a structured document checked by the server (`src/lib/rich-text.ts`), stored beside its plain text and rendered with React elements only; previews go through the same access check as downloads (`src/lib/attachment-access.ts`) and are re-encoded by sharp within limits (`src/lib/attachment-preview.ts`). PDF and Office previews were left out on purpose: they would need a document converter or a PDF renderer, with a much larger attack surface.

An independent security review found no script injection and no cross-ticket access, and five issues that were fixed before pushing:

- **The formatted description ignored the Description field's visibility** in lists and API responses. It now follows that visibility and is returned only by the ticket page's request.
- **Markup such as `<!--` could make the formatted message show text the stored plain text dropped**, and so exceed the length limit. Text is now cleaned piece by piece like a plain message, and formatting is shown only when it matches the stored text exactly.
- **Preview requests could pile up memory.** A slot is taken before a file is read, the queue is capped (503), failures are remembered and new renders are limited per person (429).
- **Cached previews could outlive their file** after a race with a removal or a demo-data cleanup. Both cases now remove them.
- **Inline images were checked less strictly than downloads.** They now need to be readable by everyone who can read the message, and every refusal gives the same answer.

## Left before release

1. Real Microsoft certificate sign-in and Microsoft 365 mail in a test tenant. Only simulated Microsoft responses were used.
2. Publication, following [the release checklist](../PUBLIC_RELEASE_CHECKLIST.md): merge, tag `v0.9.0-beta.8`, let the image workflow publish and scan the image, check anonymous access, then `npm run release:announce -- 0.9.0-beta.8`.

New migrations must be named after `20261215100000_organizations_and_category_access` so that they keep running in order.

Known limits that this work does not change: certificate sign-in and Microsoft 365 mail were tested only with simulated Microsoft responses, and the default purple is slightly below the recommended contrast in dark mode.

## To decide

- **Requester memberships.** Existing ones did nothing in beta.7 and become active in beta.8. An administrator can list the people linked to a department with the filter in **Admin → Users**; there is no dedicated report.
- **Staff who request a ticket** outside their departments cannot follow it. This is the existing rule, kept on purpose.
- **An expired Microsoft sign-in certificate turns password login back on.** When the configured certificate expires or its key can no longer be decrypted, Microsoft sign-in counts as unavailable, and the existing lockout protection opens local login (logged as `auth.lockout_prevented`). On an installation that relies on Microsoft sign-in only, this happens without anyone acting. Keep it, or require an explicit setting, and consider a warning before the certificate expires.
- **Microsoft sign-in values set only in the container environment** (`AZURE_AD_CLIENT_AUTH_METHOD=certificate` with `*_FILE` paths) show as "Client secret" in Settings, and saving any Microsoft field there is then refused. It fails safely but is confusing.
- **Tenant-wide Mail.Send is not detected.** The guidance is correct, but CompDesk could also read the token's roles and warn when the application can send as any mailbox.
- **The "No department" filter in Admin → Users** leaves out requesters who have request access to a private department.
