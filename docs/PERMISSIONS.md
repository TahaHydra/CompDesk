# Role and permission matrix

Authorization is enforced server-side by route guards and centralized department helpers. UI visibility is not an authorization boundary.

| Capability | USER | AGENT | department ADMIN | SUPER_ADMIN |
|---|---|---|---|---|
| View tickets | Own requested tickets | Own requests and tickets in assigned departments and categories | Own requests and tickets in administered or assigned departments and assigned categories | All tickets |
| Statistics overview | Own requested tickets | Assigned departments | Administered or agent-assigned departments | All departments |
| Compare department workload | No | Assigned departments | Administered or agent-assigned departments | All departments |
| My performance | No | Own work in assigned departments | Own work in administered or agent-assigned departments | Own work across all departments |
| Compare agents | No | No | Agents in administered departments only | All staff across all departments |
| Create a ticket | Active public departments and granted private departments | Public and granted private departments, plus assigned departments and categories | Same as agents, plus administered departments | Any active department |
| Public comments | Own visible tickets | Own requests and tickets they handle | Own requests and tickets they handle | All tickets |
| Internal notes | No | Only tickets they can handle | Only tickets they can handle | All tickets |
| Edit own reply or note | Own public replies, within 24 hours | Within 24 hours | Within 24 hours; any time in administered departments | Any time |
| Delete own reply or note | Own public replies | Yes | Yes | Yes |
| Edit or delete other people's replies and notes | No | No | Tickets in administered departments, except a Super Admin's entries | All tickets |
| Read a deleted reply's original text | No | No | No | Yes |
| Remove an attachment | Only files they uploaded on their own ticket | Tickets they handle, otherwise requester rules | Tickets they handle, otherwise requester rules | All tickets |
| Assign/claim | No | Eligible tickets in assigned departments | Eligible tickets in visible departments | All eligible tickets |
| Edit department configuration | No | No | Default form for administered departments | All department settings |
| Assign ticket forms to categories, one or several at once | No | No | Categories in administered departments | All categories |
| Create, rename, copy, archive, restore or delete categories | No | No | No | Yes |
| Withdraw own unassigned ticket | Yes | Yes, when requester | Yes, when requester | Yes |
| Permanently remove ticket | No | No | No | Yes, with confirmation and audit |
| Add or remove tags on a ticket | At creation only, if the form shows Tags | Tickets they handle, otherwise requester rules | Tickets they handle, otherwise requester rules | All tickets |
| Manage tags | No | No | Tags limited to administered departments | All tags |
| Manage organizations, users, settings, API clients, webhooks | No | No | No | Yes |
| View audit logs | No | No | No | Yes |

Deleting a reply or note replaces it with a "Deleted" placeholder for everyone; staff also see who deleted it and when. The original text stays in the database for audit and only Super Admins can read it. Removing an attachment deletes the stored file from CompDesk; only its name, size, hash and who removed it are kept. Copies made earlier by your backups are not affected. Attachments recorded without an uploader (older rows) cannot be removed by requesters.

## Departments, categories and organizations

In the table above, "assigned" and "administered" departments come from these grants. They can be given to a person or to a group the person belongs to, and they add up.

| Grant | Opens | Who can use it |
|---|---|---|
| Agent of a department | Every ticket of the department, with its future categories and its tickets without a category | Agents, department admins |
| Agent of a category | Only tickets filed in that category. Not the department's other categories, and not its tickets without a category | Agents, department admins |
| Administrator of a department | Every ticket of the department, plus its administration | Department admins |
| Administrator of an organization | The same as administering each of its departments, including those added later | Department admins |

- **The wider grant wins.** Adding a category to someone who already has the whole department changes nothing.
- **Assignments and subscriptions are not grants.** When the last handling grant is removed, the person loses staff access even if assigned or following. A requester keeps access to their own public conversation.
- **Archived categories** accept no new tickets. Their old tickets stay open to the people who have access to them.
- **Requests made by staff** remain visible to their author after a role change, move or revocation. A current department, category or organization grant allows staff to see internal notes and files, including on their own requests. Outside those grants the requester sees only public content and requester-visible fields. Their replies do not count as staff responses.
- **Moving a ticket** to another department or category requires access to both. Assignees who cannot open it there must be removed first.
- **Agents of different categories** of one department do not appear in each other's staff list or person cards.
- **Changing someone's role** removes the direct grants the new role cannot use. They do not come back if the role changes again. A Super Admin's departments and categories only decide which new tickets they are told about; if the role is lowered to Agent or Admin, they become the tickets the person can open, as in earlier versions.

Organizations are optional and group departments for administration only. They are not separate tenants: accounts, sign-in, branding, email and Super Admins are shared by the whole installation. Administering an organization gives no access to users, settings or the organization itself.

## Where requesters can open tickets

A requester can open tickets in every active **public** department, plus the private departments they were given access to. A Super Admin grants that access in **Admin → Users → Request access**, through a group linked to the department with the requester role, or through a team. The same rule decides which departments, categories, tags, ticket forms and article suggestions the person can read, in the interface and in the API.

Public access and direct or group request grants also apply to agents and administrators. They allow submitting requests without opening other people's tickets or making the person eligible for assignments. The form uses the person's staff role where they can handle tickets and the requester role everywhere else. Direct request grants survive promotion. Team membership ends on promotion, so give someone a direct or group request grant if they still need a private form previously available only through a team.

## Teams

Teams are optional and off by default. They let requesters read, and if allowed answer, tickets their colleagues share. A team is not a grant for staff and never turns a requester into an agent.

| Right in the team | Opens |
|---|---|
| Own tickets only | Nothing more than without a team |
| Sees them | Reading a shared ticket, its public conversation and its public files; following it |
| Sees and replies | The same, plus public replies under the person's own name, files for them, and correcting or deleting one's own reply |

A colleague's ticket is open only while every one of these is true. They are checked on each request, in lists, on the ticket, for files, notifications and emails:

1. Teams are turned on.
2. The viewer is an active requester whose right in the team allows it.
3. The ticket's requester is a member of the same team.
4. The team covers the ticket's department.
5. The ticket is shared with that team.

Nothing else changes: status, priority, department, assignment, escalation, withdrawal, reminders, presence, internal notes and internal files keep the rules above. Only the requester changes the sharing of a ticket; support and Super Admins cannot. Personal statistics count personal tickets only. Contact details of colleagues follow the privacy policy below, and a search in the team list cannot match an email address.

Only Super Admins manage teams. A member who could add people would open those people's tickets to the team.

## People details and privacy

Clicking or hovering any person's name opens their card. **Identity** is always shown to anyone who can see the person: name, photo, role (Requester, Agent, Department admin, Super Admin) and the relevant department. Requesters see only the department of their own ticket, never a staff member's full list. **Contact and profile details** (email address, preferred language, job title) follow the policy a Super Admin sets in **Admin → Settings → Privacy**, one level per field:

| Level | Who sees the field |
|---|---|
| Higher roles only (default) | People with a higher role than the person: Department admin > Agent > Requester |
| Same role and higher | Also colleagues with the same role |
| All staff | Every agent and administrator |
| Everyone | Also requesters, for the staff on their own tickets |

Every level applies on top of a **working relationship**: the person is on a ticket the viewer can open (requester, assignee, author of a message the viewer can see, or watcher for staff), or, for staff only, works in a department the viewer belongs to. A department admin counts as an administrator only toward people in the departments it administers; elsewhere it counts as an agent. Super Admins always see everything, and everyone sees their own details. **Ticket requesters** (on by default): staff who can open a ticket always see its requester's details, even a colleague with the same or a higher role, because handling a request means contacting its author; turning it off applies the levels everywhere. Cards list only the departments relevant to the viewer: the one they reach the person through and, for staff, departments they work in themselves (Super Admins see all). The same rule applies to ticket pages and lists, assignee pickers, user search (a search cannot match on an email the viewer may not see) and the staff directory. The external API (`/api/v1`) deliberately does not apply this policy: its clients are integrations created by a Super Admin with explicit scopes and departments, not people, and silently removing fields would break them. Grant `tickets:read` only to integrations that may receive requester and assignee contact details.

“ADMIN” never means global access. It is a department-scoped administrator. `SUPER_ADMIN` is the only global administrative role. Group membership and direct membership are combined; no accessible department means no department ticket scope.

External API clients are separate principals. Their scopes and departments are explicit and default deny; an empty department list is not global access.
