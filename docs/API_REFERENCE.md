# CompDesk API reference

CompDesk exposes authenticated internal routes and an API-key-protected `/api/v1` integration surface. JSON request bodies are validated with Zod. Write routes enforce authorization on the server; hiding a control in the browser is never the security boundary.

## Conventions

- Internal authentication: Auth.js session cookie.
- External authentication: `X-API-Key` with the required client scope.
- IDs: UUID strings.
- Validation errors: HTTP `400` with `{ "error": "...", "details": { ... } }`. Messages are in English; ticket form errors also return `issues`, described under `POST /api/tickets`.
- Authorization failures: `401` when unauthenticated, `403` when authenticated but forbidden.
- Conflicts that would damage history: `409`.
- Archived departments, categories, and templates are not offered for new tickets.

## Branding

### `GET /api/branding`

Public and read-only. Returns only the typed values needed by the login page, metadata, favicon, and application theme. It never returns SMTP credentials, Entra secrets, API keys, or the general settings map.

### `GET /api/branding/admin`

Super Admin only. Returns the complete typed branding configuration.

### `PATCH /api/branding/admin`

Super Admin only. Replaces the complete branding configuration. Supported values include application names, subtitle, description, asset URLs, primary/accent colors, login copy, support email, footer, demo visibility, local/Microsoft login visibility, and Microsoft button text.

Asset URLs cannot be supplied arbitrarily; they must be URLs returned by the branding asset endpoint.

### `DELETE /api/branding/admin`

Super Admin only. Restores all branding defaults and safely removes branding assets that are no longer referenced.

### `POST /api/branding/assets`

Super Admin only. Multipart body:

- `field`: one of `mainLogoUrl`, `compactLogoUrl`, `lightLogoUrl`, `darkLogoUrl`, `faviconUrl`, `loginBackgroundImageUrl`.
- `file`: PNG, JPEG, WebP, GIF, or ICO; maximum 5 MB. SVG is rejected.

The server validates the file signature, generates a random UUID filename, updates branding, and removes a replaced unreferenced asset.

### `DELETE /api/branding/assets?field=mainLogoUrl`

Resets one branding asset.

## Profile preferences

### `GET /api/profile/preferences`

Authenticated. Returns the current user's saved interface language.

### `PATCH /api/profile/preferences`

Authenticated. Updates only the current user's preferences. The strict request body contains `preferredLanguage` (`"en"` or `"fr"`), `jobTitle` (up to 80 characters; an empty string clears it), or both. Changes are audited; a language change takes effect across the application shell, dashboard, profile, ticket creation, and Help Center.

## People and privacy

Contact details of other people (`email`, `preferredLanguage`, `jobTitle`) follow the policy in Admin → Settings → Privacy; see [People details and privacy](PERMISSIONS.md#people-details-and-privacy). When a field is hidden from the caller it is **omitted** from the response rather than returned empty. This applies to `GET /api/tickets`, `GET /api/tickets/[id]` and the ticket objects returned by create, update and escalate, `GET /api/users`, `GET /api/users/search` and department-admin views of `GET /api/queues`. Super Admin responses are unchanged.

### `GET /api/users/[id]/card?ticketId=uuid`

Authenticated. The person card. With `ticketId`, the caller must be able to open the ticket and the person must be on it; without it, staff can open cards of staff in a department they can reach. Anything else returns 404. Returns `id`, `name`, `image`, `role`, `isSelf`, `departments` (the department the person is reached through and, for staff, departments the caller also works in; all of them for Super Admins and for oneself), plus, when allowed, `email`, `preferredLanguage`, `jobTitle`; for staff `isActive`, `openRequests` and `requestsHref`; for Super Admins `manageHref`.

### `GET` / `PUT /api/settings/language`

Super Admin only. `GET` returns `{ language, following, chosen }`: the workspace language and how many accounts follow it or picked their own. `PUT { "language": "en" | "fr" }` saves it and updates every account without a personal choice. The response adds `updated` and `yourLanguage`. Changes are audited.

### `POST /api/users/bulk-activation`

Super Admin only. Send `{ "isActive": true, "ids": [uuid, …] }` (up to 1,000) or `{ "isActive": true, "filter": { "q": "", "status": "inactive" } }` to use the Admin → Users search. A filter may match at most 10,000 accounts. Enabling skips addresses ending in `.invalid`; disabling skips your own account, refuses to remove the last active Super Admin and revokes sessions. Returns `{ updated, skippedPlaceholderEmail, skippedSelf }`. `GET /api/users` accepts `status=all|active|inactive` and `department=all|none|uuid` (`none` finds accounts without any department) with the paging parameters, and the bulk filter accepts the same `department`.

### `PATCH /api/users`

Super Admin only. `queueIds` replaces a staff member's whole-department agent assignments; it is kept for older clients, and `PUT /api/users/[id]/access` is the preferred way to change them. A department where the person already has selected categories is refused with 400. `requestQueueIds` replaces the private departments where a requester can open tickets; it is refused with 400 for any other role. New assignments must target active departments. Each change is audited.

### `GET` / `PUT /api/users/[id]/access`

Super Admin only. `GET` returns the direct agent `grants` (`departmentIds`, `categoryIds`), what comes from groups and administrator roles, and the `effective` access they add up to (`null` for a Super Admin).

`PUT { "grants": { "departmentIds": [], "categoryIds": [] }, "expected": { … } }` replaces the direct agent grants in one transaction; administrator, requester and group grants are not touched. `expected` is the `grants` value you read: if it no longer matches, the answer is 409. Optionally, `categoryDepartments` maps each chosen category id to the department it had when you read it; if one has moved since, the answer is 409 and nothing is saved. When sent, it must name every chosen category (400 otherwise). A category of a department that is also listed is refused with 400, as are new grants on inactive departments or archived categories. Returns `{ unreachableAssignments }`, the number of open tickets still assigned to the person that they can no longer open.

### `GET /api/users/search`

Finds people for pickers: `kind=requester|assignee`, `q`, `limit`, and optionally `queueId`. With `kind=assignee`, `queueId` and `categoryId` (empty for a ticket without a category), it returns only people who can take such a ticket.

### `GET` / `PUT /api/settings/people-privacy`

The policy also has `requesterVisibleToHandlers` (boolean, default `true`): staff who can open a ticket always see its requester's details. It may be omitted from `PUT`, in which case it is set to `true`.

Super Admin only. `GET` returns `{ policy, defaults }`. `PUT` replaces the policy with `{ "email": level, "language": level, "jobTitle": level }`, where `level` is `higher`, `same_or_higher`, `staff` or `everyone`. Changes are audited with the previous and new policy.

`GET /api/tickets/[id]` also returns `peopleHints`: for people in the ticket who share a name with someone else in it, a short disambiguation hint keyed by user id. Timeline entries include the author's `role`.

## Saved replies

Personal reply snippets for staff (Agent, Department Admin, Super Admin). Requesters receive 403. Every query is scoped to the signed-in user, so another user's reply returns 404. Titles are unique per user (1–80 characters), content is 1–10,000 characters (the same limit as a reply), and each user can keep up to 200. Writes are rate-limited and audited without their content.

### `GET /api/saved-replies`

The caller's replies, most used first: `id`, `title`, `content`, `useCount`, `lastUsedAt`, `updatedAt`.

### `POST /api/saved-replies`

Body `{ "title": "...", "content": "..." }` (no other fields). Returns 201 with the reply, or 409 for a duplicate title or when the 200-reply limit is reached.

### `PATCH /api/saved-replies/[id]`

Body with `title` and/or `content`.

### `DELETE /api/saved-replies/[id]`

### `POST /api/saved-replies/[id]/use`

Counts one insertion so the list stays ordered by use. Not audited.

The shared `/api/canned-responses` endpoint is unchanged: its entries appear read-only under **Shared responses** in the reply box.

## Help Center

Help Center reads require an authenticated session. Normal users receive only published content localized to their saved profile language. Admin and Super Admin write access is always enforced server-side.

### `GET /api/help/collections`

Returns localized published collections with article counts. Administrators may use `includeDrafts=true&raw=true` to retrieve complete bilingual editor fields.

### `POST` / `PATCH /api/help/collections`

Admin only. Creates or replaces a collection definition containing `slug`, English/French titles and descriptions, an allowed icon key, sort order, and publication state. Slugs contain lowercase letters, numbers, and hyphens. PATCH requires the collection UUID in `id`.

### `DELETE /api/help/collections?id=uuid`

Admin only. Deletion is rejected with `409` while the collection still has articles.

### `GET /api/help/suggestions?categoryId=uuid`

Authenticated. The help articles linked to a category, for the ticket creation page: `id`, `slug`, localized `title` and `summary`, in the chosen order. Only published articles in published collections are returned, and only for an active category. The caller must be allowed to create a ticket in the category's department (the same rule as `/api/ticket-form/resolve`); otherwise 403.

### `GET /api/help/articles`

Returns localized published articles. Optional `collectionId` filters one collection and `q` searches the selected language's title, summary, and content. Administrators may use `includeDrafts=true&raw=true` for editing.

### `POST` / `PATCH /api/help/articles`

Admin only. Creates or replaces a bilingual Markdown-style article. Required fields include collection ID, slug, English/French titles, English/French content, sort order, and publication state. PATCH requires `id`.

### `DELETE /api/help/articles?id=uuid`

Admin only. Permanently removes the selected article after authorization.

## Dashboard quick links

Dashboard links are stored through `PATCH /api/settings` in the `dashboard_links` key. The value is an array of at most 16 strict objects: `{ "title": "Payroll", "url": "https://…", "iconUrl": "/uploads/quick-links/random.ext" }`. URLs must use HTTP or HTTPS. Unknown fields and arbitrary icon paths are rejected.

### `POST /api/settings/quick-link-icons`

Super Admin only. Multipart `file` upload, maximum 5 MB. PNG, JPEG, WebP, GIF, and ICO signatures are accepted; SVG is rejected. The server enforces a 20-megapixel decode limit and an aspect ratio between 1:2 and 2:1, strips metadata, preserves proportions, resizes inside 128×128 without enlargement, and stores a randomized WebP. The response contains the local `url`, optimized width/height, and byte size.

### `DELETE /api/settings/quick-link-icons?url=...`

Super Admin only. Removes an unreferenced uploaded icon. Deletion returns `409` while a saved dashboard link still uses the file; remove or replace the icon in Settings first.

## Ticket status colors and inactivity rules

Super Admins can submit either key to `PATCH /api/settings`. Omit a key to keep its value. This example saves a color and a disabled rule.

```json
{
  "ticket_status_colors": { "OPEN": "blue" },
  "ticket_inactivity_rules": [
    { "from": "RESOLVED", "to": "CLOSED", "delay": 7, "unit": "days", "enabled": false }
  ]
}
```

- Colors replace the override map. Use stored ticket statuses as keys and choose `slate`, `blue`, `cyan`, `green`, `amber`, `orange`, `red`, `pink` or `violet`. Use `{}` to restore defaults.
- Rules replace the entire list. Use `[]` to remove all rules. Each starting status or `ALL` may appear once. Choose a valid destination for the selected mode. A delay is an integer from 1 to 3650 in `hours` or `days`. Withdrawn tickets are excluded. See [Inactivity rules](USER_GUIDE.md#inactivity-rules) for scope and precedence.
- `GET /api/settings` returns the stored values as JSON strings when present. The rules value contains `actorId`, `mode` and `rules`. Only send the `rules` array back when updating it. The server records the authenticated Super Admin and effective status mode.

## Ticket numbering

Ticket numbering is saved through `PATCH /api/settings`, Super Admin only. Each key is optional, and one that is not sent keeps its value.

| Key | Value |
|---|---|
| `ticket_key_style` | `yearly` (default, `TCK-2026-000123`) or `sequential` (`TCK-123`). |
| `ticket_key_prefix` | 2 to 16 letters and digits starting with a letter, with single hyphens between groups. Saved in capitals. Default `TCK`. |
| `ticket_key_next_number` | `sequential` only, 1 to 2147483647. Moves the counter and is not stored. A number at or below the highest existing key of the prefix returns `400` with the lowest number allowed. |

Saving any of them sets the ticket counter above the highest existing key of the resulting numbering. `GET /api/settings` returns the saved style and prefix.

### `GET /api/settings/ticket-numbering`

Super Admin only. Returns `{ "nextKey": "TCK-2026-000124", "minimumNextNumber": 124 }` for the saved numbering. The three keys above may be sent as query parameters to preview values before saving them. They are validated as on save and return `400` with the reason. Nothing is saved.
## Departments and categories

### `GET /api/queues`

Returns departments scoped to the requester: for users, public departments and the private ones they were given [request access](PERMISSIONS.md#where-requesters-can-open-tickets) to; for agents, assigned departments and those containing an assigned category; explicitly administered departments for department admins, and all departments for Super Admins. Department admins and Super Admins can add `includeInactive=true` within their scope.

Each department includes `organization`: `{ id, name }` or `null`. For requesters and agents, and for department admins with `accessible=true`, it also has `wholeDepartment`. `false` means that only some categories are open to the caller, so a ticket needs one of them.

### `POST /api/queues`

Super Admin only. Creates a department.

### `PATCH /api/queues`

A Super Admin can edit the complete department configuration and its direct department-admin assignments. Important fields:

```json
{
  "id": "department-uuid",
  "name": "IT Support",
  "description": "Technical support",
  "isPublic": true,
  "isActive": true,
  "autoAssign": false,
  "defaultTemplateId": "uuid-or-null",
  "administratorIds": ["admin-user-uuid"]
}
```

A department admin can patch only `id` and `defaultTemplateId`, and only for a department assigned to that admin either directly or through a group. The selected template may be any active template in the shared library; `null` means inherit the protected system default. The server rejects attempts to change another department or any other department setting.

### `DELETE /api/queues?id=uuid`

Super Admin only. Permanent deletion is allowed only when no categories or tickets reference the department.

### `GET /api/categories?queueId=uuid`

Returns active categories belonging to exactly that department. `queueId` is mandatory for users and agents. An agent of selected categories receives only those. A department admin may list only categories in departments they can access, and may add `includeInactive=true` for administered ones; a Super Admin may list all departments.

### `POST /api/categories`

Super Admin only.

```json
{
  "queueId": "department-uuid",
  "name": "New Account",
  "description": "Optional",
  "templateId": null,
  "isActive": true
}
```

Names are unique within one department, so different departments may both use `New Account`.

### `PATCH /api/categories`

A Super Admin can rename, activate/archive, move an unused category, and set its template override. Moving is rejected with 409 when tickets already reference the category or when agents are assigned to it.

Both roles can also send `suggestedArticleIds`: up to three distinct published Help Center article ids, in display order (an empty array removes the suggestions). Unpublished articles, or articles in an unpublished collection, are rejected with 400. A department admin can patch only `id`, `templateId` and `suggestedArticleIds`, and only for a category in an administered department. The override may use any active template in the shared library; `null` inherits the department default. The server rejects category edits and assignments outside that scope.

### `POST /api/categories/bulk`

`{ "action": "archive" | "restore", "ids": [uuid, …] }` is for Super Admins. `{ "action": "assign_template", "ids": [uuid, …], "templateId": "uuid-or-null" }` is also open to department admins; the whole request is refused with 403 if one category is outside the departments they administer. Up to 500 categories per request. Returns `{ updated, unchanged, missing }`.

### `POST /api/categories/copy`

Super Admin only. `{ "categoryIds": [uuid, …], "queueIds": [uuid, …], "preview": false }` creates an independent copy of each category in each department. A department that already has a category with the same name is reported and left unchanged. `preview: true` returns the same report without creating anything.

### `DELETE /api/categories?id=uuid`

Super Admin only. Archives by default. Add `mode=hard` only for an unreferenced category. Referenced categories are never detached from historical tickets.

## Organizations

Super Admin only. Creating one requires `feature_organizations_enabled`.

- `GET /api/organizations` lists organizations with their departments, administrators and groups.
- `POST /api/organizations` takes `{ "name": "North branch", "description": "Optional" }`.
- `PATCH /api/organizations` takes `id` and any of `name`, `description`, `administratorIds` and `departmentIds`. The two lists replace the current ones. Administrators must be active users with the `ADMIN` role. While Organizations is turned off, only requests that empty `administratorIds` or `departmentIds` are accepted; anything else answers 409.
- `DELETE /api/organizations?id=uuid` answers 409 while the organization has departments, administrators or groups.

If `departmentIds` moves departments, the first answer is 409 with `code: "REVIEW_REQUIRED"` and a `review`: for each department its ticket count, its old and new organization, and the administrators who gain or lose its administration, including those who could already open its tickets as agents. Nothing is saved. Repeat the request with `reviewToken` set to `review.token` to confirm it. If the outcome changed in between, a new review is returned.

Turning `feature_organizations_enabled` off through `PATCH /api/settings` answers 409 while an organization is in use.

## Teams

`feature_teams_enabled` must be on. While it is off, teams are kept, nothing is shared, and creating or changing one answers 409.

Super Admin only:

- `GET /api/teams` lists teams with their members and departments.
- `POST /api/teams` takes `name`, `sharing` (`ALWAYS`, `DEFAULT_ON` or `DEFAULT_OFF`), `members` as `[{ "userId": "uuid", "access": "OWN" | "READ" | "REPLY" }]`, `sharedDepartmentIds`, `openDepartmentIds` and optionally `shareExisting`. New members must be active requesters.
- `PATCH /api/teams` takes the same fields with `id` and the `version` that was read, and replaces the whole team. It answers 409 when someone else changed the team.
- `DELETE /api/teams?id=uuid` ends the sharing. Tickets and accounts stay.
- `GET /api/teams/people?q=` finds active requesters.

Requesters:

- `GET /api/teams/mine?queueId=uuid` returns `seesTickets` and the teams a new ticket in that department can be shared with, with the names of those who would see it.
- `GET /api/tickets?view=team` lists the tickets colleagues share. Every other `view` keeps returning the caller's own tickets.
- `POST /api/tickets` accepts `sharedTeamIds`. Without it, each team's `sharing` decides. Teams the requester is not in are ignored.
- `PUT /api/tickets/[id]/teams` takes `{ "teamId": "uuid", "shared": true }`, from the ticket's requester only.

`PUT /api/tickets/[id]/follow` takes `{ "following": true }` to follow or `{ "following": false }` to unfollow. Staff and team members can follow tickets they can open unless they are the requester.

`GET /api/tickets/[id]` adds `teams`, `following` (null when the caller cannot follow) and `conversationPermissions.canReply`.

In `GET /api/tickets`, requester and assignee email fields match searches only when the caller can see the address. Team searches exclude both email fields. Requester and team lists exclude internal notes from `_count.timeline`. These rules also apply when filtering and paging through results.

## Ticket Templates

Ticket Templates are not canned responses. Canned responses remain reply macros under `/api/canned-responses`.

### `GET /api/ticket-form-templates?includeArchived=true`

Admin only. Lists the protected system default first, all fields, version/status, department assignments, category overrides, historical ticket count, and update time.

### `POST /api/ticket-form-templates`

Admin only. Creates a form by cloning the current system default, or duplicates another template when `sourceTemplateId` is supplied.

```json
{
  "name": "Employee onboarding",
  "description": "Requests for new starters",
  "sourceTemplateId": "optional-template-uuid"
}
```

### `GET /api/ticket-form-templates/[id]`

Admin only. Returns a template and usage. `previewRole=USER|AGENT|ADMIN|SUPER_ADMIN` filters its preview fields.

### `PATCH /api/ticket-form-templates/[id]`

Admin only. Replaces the editable definition and increments `version`. Each field contains a stable key, label, type, built-in identifier when applicable, placeholder/help text, required/default/options/validation/condition rules, role visibility/editability, order, width, active state, and the optional `showInDetails`.

Supported types: `TEXT`, `TEXTAREA`, `DROPDOWN`, `MULTISELECT`, `CHECKBOX`, `DATE`, `FILE`.

### `DELETE /api/ticket-form-templates/[id]`

- Default behavior: archive a non-system template.
- `mode=hard`: delete only when there are no historical tickets and no assignments.
- `mode=hard&reassignToId=uuid`: explicitly reassign current department/category usage before deletion; historical usage still prevents deletion.

The system default cannot be archived or deleted. Restore an archived template with `POST /api/ticket-form-templates/[id]?action=restore`.

### `GET /api/ticket-form/resolve?queueId=uuid&categoryId=uuid`

Authenticated. Resolves the effective form using one centralized precedence rule:

1. active category override;
2. active department default;
3. protected system default.

The route verifies that the category belongs to the department and returns only fields visible to the requester role. Admins may add `previewRole`.

## Tickets

### `GET /api/tickets`

Lists tickets with role scoping. Filters: `view`, `search`, `title`, `ticketKey`, `ticketId`, `status` and `priority` (comma-separated values), `queueId`, `categoryId`, `requesterId`, `assigneeId` (or `unassigned`), `tagIds`, and `createdFrom` / `createdBefore` (ISO 8601 in UTC, such as `2026-12-14T00:00:00Z`). Order with `sort` (`key`, `title`, `department`, `requester`, `assignee`, `status`, `priority`, `createdAt`, `updatedAt`) and `direction` (`asc` or `desc`); the default is the newest first. Tickets whose title or priority is hidden from the caller's role come last when ordered by that field. Page with `page` and `limit` (at most 50).

### `POST /api/tickets`

Creates a ticket from the server-resolved effective form.

```json
{
  "idempotencyKey": "uuid",
  "queueId": "department-uuid",
  "categoryId": "category-uuid",
  "values": {
    "title": "VPN fails after sign-in",
    "description": "The connection times out.",
    "priority": "HIGH",
    "device_type": "Laptop"
  }
}
```

Do not send a template ID. The server independently resolves it, rejects cross-department categories, unknown/hidden/inaccessible fields, wrong types, invalid options, failed conditions, and missing required values. Compatibility fields (`title`, `description`, `priority`, `severity`, `tagIds`, `formData`, `attachments`) remain accepted for existing API clients but are mapped into the same resolved validation path.

When values are invalid, the response keeps the English sentences in `details` and adds `issues`: for each field, the message key and its values, so a client can show the error in its own language. Priorities (`LOW`, `NORMAL`, `HIGH`, `URGENT`), severities (`S1`–`S4`), statuses and roles keep the same values in every language.

At creation, CompDesk stores the resolved template ID/version, an immutable schema snapshot, and sanitized values. If a visible Title field is absent, the server generates a deterministic internal title from the category or template name.

### `GET /api/tickets/[id]`

Returns the accessible ticket, conversation, category history, SLA/lock data, attachments, and role-filtered `historicalForm`. Raw schema snapshots and inaccessible stored fields are not exposed.

### `PATCH /api/tickets/[id]`

Staff can change `queueId` or `categoryId` only to a place whose tickets they can open (403 otherwise). The answer is 409 while an assignee cannot open the ticket there.

Updates permitted ticket columns. Routing changes independently verify that the category belongs to the target department. End users cannot change routing, assignment, priority, severity, or tags.

`tagIds` replaces the ticket's tags. Tags the ticket already carries are kept even when they no longer fit its department or category; every newly added tag must be available for the department and category the ticket has after the update, otherwise the request fails with 400. Ticket creation applies the same availability rule to every submitted tag. `GET` returns `tagPermissions.visible` and `tagPermissions.editable` for the caller, and, for staff, each tag's `allDepartments` flag and `scopes`.

### `/api/tags`

- `GET` lists tags. `?queueId=` (and optionally `?categoryId=`, empty for a ticket without a category) returns only the tags that can be added there; without `categoryId`, every tag usable anywhere in the department is returned. Requesters receive `id`, `name` and `color` only. Administrators can add `?manage=true` for `ticketCount` and `canManage`.
- `POST` / `PATCH` take `name`, `color`, `allDepartments` and `scopes: [{ queueId, categoryId | null }]`. Names are unique regardless of case (409). Super Admins manage every tag; Department Admins only tags whose `scopes` are all in departments they administer, and never `allDepartments` tags. Narrowing `scopes` does not remove the tag from tickets.
- `DELETE ?id=` removes the tag from every ticket and returns `removedFromTickets`.

### Comments and escalation

- `POST /api/tickets/[id]/comments` takes `{ "content": "text", "isInternal": false }`. It may also take `rich`, a formatted document (below); the stored `content` is then its plain text and `content` may be left out. `PATCH` takes `eventId` with `content` and/or `rich`; an edit without `rich` removes the earlier formatting.
- For a reply with files, upload each file without `ticketId` when the user sends. Include the returned UUIDs in `temporaryAttachmentIds` on the comment and explicitly set `isInternal` to `true` for a staff note or `false` for a public reply. Use the same UUIDs in `image.attrs.attachmentId` for inline screenshots. The server accepts only the caller's unexpired uploads. It saves the message and files together with the same visibility. A rejected comment leaves the temporary uploads available until expiry.
- `POST /api/tickets/[id]/escalate` (agent/admin)

### Formatted text

`rich` on comments and `descriptionRich` on `POST /api/tickets` are documents shaped like `{ "type": "doc", "content": [ { "type": "paragraph", "content": [ { "type": "text", "text": "Hello", "marks": [ { "type": "bold" } ] } ] } ] }`.

- Blocks: `paragraph`, `heading` (`level` 2 or 3), `bulletList` and `orderedList` of `listItem`, `blockquote`, `codeBlock`, `horizontalRule`, and `image` with `attrs: { attachmentId, alt }`. Inline: `text` and `hardBreak`.
- Marks: `bold`, `italic`, `underline`, `strike`, `code`, `link` (`https:`, `http:` or a single `mailto:` address), `textStyle` with a preset `color` or `fontSize`, and `highlight` with a preset `color` (see `src/lib/rich-text.ts`).
- Unknown blocks are refused with 400. Unknown marks, colors outside the presets and unsafe links are dropped and their text kept. Limits: 5,000 nodes, 12 levels of nesting, 256 KB of JSON and the usual 10,000 characters of text.
- Text is cleaned like a plain message: markup such as `<b>` or `<!--` is removed, so the document says exactly what the plain text says.
- An `image` must be an image attachment of the same ticket, not removed or quarantined, that every reader can open: requesters and staff for a public comment. A new ticket's description cannot contain images.
- Responses keep returning the plain `content` and `description`. The formatted version is in a comment's `metadata.rich` and, only from `GET /api/tickets/[id]` and when the Description field is visible to the caller, in `descriptionRich`. Display it only while its plain text equals the stored text.

## Uploads

### `POST /api/upload`

Authenticated multipart upload. Omit `ticketId` for a temporary upload. The response includes `temporaryId` and `expiresAt` for replies, along with the existing `url` for ticket forms. Passing `ticketId` immediately attaches the file to the ticket, so reserve that option for standalone uploads. Maximum 10 MB. Stored extensions are derived from the accepted MIME type, image/PDF signatures are checked, SVG is rejected, paths are randomized, and access is verified before any ticket-directory write.

### `GET` / `DELETE /api/upload/[id]`

Download or remove an attachment subject to ticket authorization.

### `GET /api/upload/[id]/preview`

The same checks as a download on every request: ticket access, attachment visibility, not removed, not quarantined. PNG, JPEG, WebP and GIF (first frame) return a WebP image re-encoded without metadata, at most 320 pixels (`size=thumb`, the default) or 1,600 pixels (`size=large`) on the longest side. Text returns `{ "kind": "text", "text", "truncated" }` (first 256 KB) and CSV `{ "kind": "table", "rows", "truncated" }` (200 rows, 30 columns). Any other type answers 415. Responses are `private, no-store` and sandboxed. Making a new image preview is limited to 120 per 10 minutes per person (429); previews already made are not counted. A busy server answers 503.

## Other internal routes

- `/api/dashboard/stats`
- `GET /api/notifications` returns the 20 most recent visible alerts and the full unread count. `PATCH /api/notifications` with `{"id":"…","kind":"event"}` or `{"id":"…","kind":"reminder"}` marks a single alert read for the signed-in user. `POST /api/notifications` marks all their alerts read.
- `/api/tags`
- `/api/canned-responses`
- `/api/users`
- `/api/groups`
- `/api/audit-logs`
- `/api/email-activity` (Super Admin only)
- `/api/settings`, `/api/settings/mail`, `/api/settings/test-email`, and `/api/settings/quick-link-icons`
- `/api/api-clients`
- `/api/webhooks` and `/api/webhooks/[id]/deliveries` (Super Admin only)

All write operations use server-side role checks. Global settings, branding, API clients, groups, audit logs, all-department tags, and user management require Super Admin; Department Admins can manage tags limited to departments they administer. Department Admin ticket data is restricted to administered or agent-assigned departments. Branding is intentionally separate from `/api/settings` so the public endpoint can never leak administrative settings.

## External API v1

Enable the external API feature flag and create an API client in Admin → Settings → API Clients.

- `GET /api/v1/tickets` requires `tickets:read`.
- `POST /api/v1/tickets` requires `tickets:write`, accepts `userEmail` plus the same routing/`values` payload, and uses the same template resolver/validator.
- `POST /api/v1/tickets/[id]/notes` appends an integration note.

Department access is default-deny. An empty list grants no access, selected IDs grant only those departments, and global access requires the separate `allowAllQueues` policy. Authentication failures and request limits are PostgreSQL-backed, every request is audited with API-client attribution, and list responses are capped at 50 items per page. See `docs/WEBHOOKS_AND_EXTERNAL_API.md`.
