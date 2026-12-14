# Organizations and category-scoped agents

Status on 14 December 2026: **built and committed locally on `release/v0.9.0-beta.8`, paused before release verification.** Nothing is pushed, merged or published. The package version is still beta.7 and there are no beta.8 release notes.

| Commit | Content |
| --- | --- |
| `17df602` | Last commit before this work. Compare against it to review only these changes. |
| `039bccc` | Database changes, the shared access rules, every API and background job moved to them, tests |
| `fdfa4c1` | Access editor, Organizations page, grouped department choices, browser tests |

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

## Checked so far

- 23 tests on a real PostgreSQL database, through the real API routes, with two organizations, direct and group grants, a disabled account, leftover assignments and forced timing conflicts. The main rules were broken on purpose to confirm that these tests fail.
- The full unit suite: 978 passed. The 27 skipped ones need a PostgreSQL address and were run separately, all passing.
- A production build, a fresh installation in the browser, and browser tests in French and English for the access editor, category agents and organizations, with automated accessibility checks. A small helper file was moved after that build, so build once more before release.

## Left before release

1. Upgrade rehearsals from beta.7 and from the beta.8 database before this change. `scripts/validate-migration-upgrade.mjs` still needs checks for the new tables.
2. Docker build and startup, backup and restore, security scans, the GLPI and demo-data integration tests.
3. Query plans and timings with a realistic number of tickets and categories. Nothing has been measured yet.
4. A final review of the complete diff against `v0.9.0-beta.7` and `17df602`.
5. The screenshot of setup step 7.

Known limits that this work does not change: certificate sign-in and Microsoft 365 mail were tested only with simulated Microsoft responses, the first-run wizard is in English only, and the default purple is slightly below the recommended contrast in dark mode.

## To decide

- **Requester memberships.** Existing ones did nothing in beta.7 and become active in beta.8. An administrator can list the people linked to a department with the filter in **Admin → Users**; there is no dedicated report.
- **Staff who request a ticket** outside their departments cannot follow it. This is the existing rule, kept on purpose.
