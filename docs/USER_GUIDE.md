# CompDesk user and administrator guide

CompDesk is a reusable helpdesk platform. The name, logos, colors, login copy, support address, and footer you see may be customized by your administrator.

## Signing in

Open your organization’s CompDesk URL (or <http://localhost:3000> in development). Depending on Branding settings, you may see local email/password login, Microsoft Entra ID login, both, or neither. If neither method is available, use the displayed support address.

Demo credentials are hidden by default. For a clean development database, `npm run db:seed` creates accounts under `example.com`; the administrator email and password can be set with `SEED_ADMIN_EMAIL` and `SEED_DEFAULT_PASSWORD`. Never enable demo-account information in production.

## Personal language

New accounts start in the language selected during installation unless they already have a supported preference. Open **My Profile** (**Mon profil**), choose **English** or **Français**, and save. Only your account changes, and it keeps your choice if a Super Admin later changes the workspace language in **Admin → Settings → Language**. Your choice follows you to other devices and applies to the whole interface, including administration, dates, error messages and the emails CompDesk sends you. The built-in ticket form and its fields (Title, Description, Priority, Severity, Attachments and Tags) are translated too. Anything your organization wrote stays as written: department, category and tag names, custom fields, custom forms and messages. If an administrator renames a built-in field, everyone sees that name.

## Ticket lists

The dashboard, **Tickets** and **Department Inbox** share the same table. Select a column name to sort, select it again to reverse the order and a third time to return to the default order. The triangle disappears and your filters stay in place. The dashboard normally shows the most recently updated tickets first. Tickets and Department Inbox normally show the newest requests first.

Use the funnel to the left of a heading to filter that column. A filled funnel marks an active filter. You can combine statuses and priorities, choose a date range in the calendar or pick a period such as **Last 7 days**. **Filters** opens all filters, including tags. On a phone, use **Filters → Order by → Default order** to clear sorting. **Reset filters** clears the filters.

In **Tickets** and **Department Inbox**, the buttons above the table set everyday filters in one press: **Unresolved**, **To assign**, **Pending**, **Urgent or high** and **Last 7 days**. They can be combined.

Filters and order stay while the browser tab is open, also after opening a ticket and coming back. They are part of the address, so a filtered list can be bookmarked or sent to a colleague, who only sees the tickets they may open.

On the dashboard, select a number such as **In progress** to show those tickets in the table below. Select it again to show every ticket.

The footer shows the visible range and the total after filtering. Hover over a ticket title or focus it with the keyboard to preview its description, the answers marked **Show in ticket details** that you can see, and the latest public reply. Use the down arrow to move into the preview and Escape to dismiss it. On a phone, tap the title and then **Open ticket**.

## Statistics

Open **Statistics** in the sidebar. Requesters do not see this page unless a Super Admin turns on **Settings → Features → Statistics for requesters**, and then see only their own requests. Staff see the same departments as in **Department Inbox**, including access through groups. Super Admins see every department.

**Overview** shows the last 7, 30, 90 or 365 days in UTC, including today. Choose **Calendar year** to review a specific year. For example, choose 2024 to see January through December 2024, including leap day. The current year runs through today. Annual charts show monthly totals. Hover, tap or focus a pair of bars for exact dates and counts. Staff can narrow the results to one department.

- **Tickets received** counts creations during the period. **Tickets resolved** uses the latest resolution date, falling back to the closure date. This includes tickets created earlier. Reopening a ticket removes it from this total until it is resolved again.
- **Median first reply** and **Median resolution time** measure elapsed time from creation to each event during the period. The sample size shows how many valid durations contributed. An em dash means there are no measurements.
- **Active tickets** includes open and pending work from every date. Select a status to open its ticket list. Withdrawn tickets are excluded throughout. Tickets are attributed to their current department.

For GLPI imports, the first reply metric uses the first public staff reply recorded by CompDesk. Imported follow-ups remain in the timeline. If GLPI lacks a creation date, the import can use the last edit date. A missing, placeholder or reversed timestamp excludes the duration while a dated resolution still counts.

Staff can select **Departments** to compare current workloads, busiest first. Select a department name to see its trends or an underlined count to open the corresponding tickets. Unassigned and escalated tickets can overlap with each other and with pending work.

### Personal performance and team comparisons

**My performance** shows your public replies, the number of distinct tickets you answered, your resolutions and your current assignments. Select an active status to see the tickets assigned to you. Activity follows the same period and department filters as the overview. Current assignments always show today's workload.

**Compare agents** lets department administrators compare agents in departments they administer, including direct and group membership. If you also work as an agent in a different department, that department stays outside your comparison. Each agent’s figures include only work in the selected departments where they have an agent membership. Super Admins can compare all staff globally or select a department. Search by name and check the agents you want to compare, then choose **Compare selected**. On desktop, select a column heading to sort.

- A public reply counts for its author. Deleted comments, internal notes, GLPI tasks and comments on the author’s own requests are excluded. The median first reply measures elapsed time from ticket creation to that agent’s first public reply on each ticket, even if a colleague replied earlier.
- A resolution counts for the person who made the latest recorded resolution, or a direct closure when there is no resolution date. A later closure does not replace the resolver. Reopened and withdrawn tickets are excluded. A missing actor in imported history leaves the resolution unattributed.
- Current work counts a shared ticket for each assignee. **Profile** lifetime resolution totals follow assignment, so they can differ from the resolutions you personally performed.

Agent comparisons and Users show 25 people per page by default. Choose 10, 25, 50 or 100 per page. Searches and sorting apply across pages. Select up to 50 agents across pages to compare them together. Changing the department, period or authorized roster clears the selection.

Use the **All agents** filter to find people with or without active tickets, with resolutions, or with no public replies or resolutions. Indigo bars show current assignments relative to the highest count across all matching pages. Teal highlights tickets resolved during the chosen period.

Choose **Export** to download all matching agents in the current sort order, or just the people you checked across pages and searches. Both options use the same department permissions as the table. Refine the filters if a report exceeds 10,000 agents.

- **Excel workbook** includes column filters, frozen headings and agent names, and sortable durations in hours, minutes and seconds.
- **CSV file** uses UTF-8 and reports durations in seconds. Both files include sample sizes and leave missing durations blank.

## Help Center

Select **Help Center** in the sidebar. Search looks through the current language's article title, summary, and content. Open a collection to browse related articles, or open an article for a documentation layout with collection navigation and an on-page contents list. Draft collections and articles are hidden from normal users.
## End users

### Create a ticket

1. Select **New Ticket**.
2. Select a **Department** first. If you can only use one, it is already selected.
3. Select one of that department’s active **Categories**, when categories exist.
4. CompDesk resolves the effective **Ticket Template**.
5. If administrators linked Help Center articles to the category, **This might answer your question** appears above the form. Open an article to read it without losing what you've entered. Select **This solved it** to leave without creating a ticket, or **Continue with my request** to hide the suggestions. They never block submitting.
6. Complete the visible fields and submit.

Changing department always clears an incompatible category. If the resulting template changes after you entered data, CompDesk warns you. Values are retained only when the same stable field key and compatible type exist in the new form.

The form may contain:

- single-line or multiline text;
- dropdown and multi-select choices;
- checkboxes;
- dates;
- file attachments;
- built-in Title, Description, Priority, Severity, Attachments, and Tags fields.

Visible required fields and configured rules are shown in the browser, then independently revalidated by the server. If the form intentionally hides Title, CompDesk generates a useful internal title from the category or form name.

### Follow a ticket

**Tickets** lists your requests. Open a ticket to see its current department/category, form version, submitted custom data, conversation, attachments, status, and SLA information. Historical form labels and values remain as submitted even if an administrator later edits or archives the current form or category.

Agents and administrators keep their requests in **My Tickets** alongside their current assignments. **All permitted** and the dashboard include both personal requests and department work. **Departments** and **Department Inbox** show only tickets you can handle. If you request help from a department or category you do not handle, you can still read and answer public replies. You can read internal notes only where you have staff access, including through an organization.

In **Conversation**, your public replies appear on the right with a **You** label and a tint of your organization's primary color. Other people's replies appear on the left in teal. Staff with permission to read internal notes see them in amber with a lock and the **Internal Note** label.

You can add public comments and view notifications. You are told about replies and changes on your own tickets. End users never see or receive internal notes. See [Notifications](#notifications).

**My team.** If your administrator put you in a team, **Who can see this ticket?** in the new ticket form names the colleagues who will be able to read it, and you can change it later in the ticket's details. If you may see your colleagues' tickets, **My team** beside **My Tickets** lists them. You are not told about their updates unless you select **Follow** on a ticket or answer it.

**Writing messages.** The description of a new ticket and every reply use the same editor. Click **Format** to show the formatting bar: text size, bold, italic, underline, strikethrough, a text color and a highlight from a fixed palette, bulleted and numbered lists, quotes, code blocks, dividers and links (web and email addresses only). Keyboard shortcuts work too (Ctrl+B, Ctrl+I, Ctrl+U), and **Ctrl+Enter** sends a reply. In a reply, **Attach file** adds a file below the editor. Paste or drop a screenshot to see it inside the message. Files stay in your browser until you send. To leave a file out, remove it from the list or delete the image in the editor. In a new ticket, pasted screenshots are added to its attachments. Formatting copied from other programs is removed so that every message looks consistent; the text is kept.

**Pasting an e-mail or a page.** A large paste (8 lines or 600 characters) goes into a quote, so that readers see where your own words end. A short notice under the text offers **Plain text**, which turns that paste back into normal text; one **Ctrl+Z** does the same, and a second one removes the paste. Paste with **Ctrl+Shift+V** (Cmd+Shift+V on a Mac) when the text is your own: it is never quoted. Later, put the cursor anywhere in a quote and select the **Quote** button to take the whole quote apart. On the ticket page, quotes of more than 6 lines and messages of more than 16 lines are folded; select **Show all quoted content** or **Show more** to open them.

**Attachments.** Images show as thumbnails; click one to open it full screen and use the arrow keys to move between images. Text and CSV files have a **Preview** button. Every file can still be downloaded. Other types (PDF, Word, Excel, archives…) are download only.

**Who am I talking to?** Hover or click any name (requester, assignee, message author, watcher, or a name in a ticket list) to open the person's card: their name, photo, role and department. Each message also shows the author's role (Requester, Agent, Department admin) and your own messages say **You**. If two people in the same ticket share a name, a short hint (part of their email, or their department) appears next to it. Whether the card also shows an email address, preferred language or job title depends on your organisation's privacy setting. Set your own job title in **My Profile**.

### Ticket statuses

New installations use **New**, **In progress (assigned)**, **Pending**, **Resolved** and **Closed**. A new ticket moves to In progress when someone claims it or is assigned to it. Use **Reopen** on a resolved ticket if the problem comes back; agents and administrators can also reopen a closed ticket.

Installations upgraded from an earlier version keep their previous statuses. A Super Admin can switch, and switch back, in **Admin → Settings → Ticket statuses**. No ticket is modified.

### Priority and severity

**Priority** is how quickly support should act. **Severity** is how serious the impact is. A minor problem can be urgent, and a serious one can have a low priority once a workaround exists.

| Priority | Meaning |
| --- | --- |
| Low | Can wait until other work is done. |
| Normal | Handled in the usual order. |
| High | Handled before normal requests. |
| Urgent | Needs attention right away. |

| Severity | Meaning |
| --- | --- |
| S1 · Critical | A service is down or many people cannot work. |
| S2 · Major | An important function is badly degraded. |
| S3 · Moderate | Some people are affected, or there is a workaround. |
| S4 · Minor | Minor issue with little effect on work. |

Each level always shows its name beside its color, so color is never the only cue.

## Agents

Agents see **Department Inbox** for departments and categories assigned directly or through a group. An agent of selected categories sees only those categories and their tickets, in the inbox, in search and when creating a ticket. They can claim/assign tickets, change permitted status/priority values, add internal notes, use saved replies, and escalate tickets.

**Internal notes** use the same editor with an amber border. Switching from **Public Reply** to **Internal Note** keeps your draft and files together. **Add Note** saves them all as internal. Switching back and pressing **Send Reply** shares them with the requester. Only staff with ticket access can read internal notes and see their attachments. A public reply cannot show an internal attachment. Other staff assigned to the ticket or following it receive a notification.

**Follow** on a ticket tells you about its replies, changes and internal notes without taking it; **Unfollow** stops it. Claiming or being assigned a ticket is enough to be told about it. On a phone, the buttons at the top of a ticket show only their icons.

![A ticket after choosing Follow: the button reads Unfollow](screenshots/ticket-follow-button.jpg)

**Saved replies.** In the reply box, **Saved replies** (next to Public reply / Internal note) lists your own replies, most used first, plus any **Shared responses** your installation already had. Search by title or text, use the arrow keys and Enter, or click an entry: its text is inserted where your cursor is and nothing is sent until you press Send. **Save current reply** stores what you have typed under a title of your choice. Edit, rename or delete your replies in **My Profile → My saved replies**. Saved replies are personal: nobody else, including administrators, can see or use yours. Requesters do not have this feature.

Categories offered during routing always belong to the selected department. Moving a ticket to another department requires a compatible category from that target department.

A five-minute lock warning helps prevent two agents editing the same ticket simultaneously.

### Tags

A category says what kind of request a ticket is; tags record what it turned out to be — a root cause (`vpn`), an affected system, a follow-up — so tickets can be found and reported on across categories. A ticket can carry several tags.

- **Where tags appear.** Tags show under the ticket title in the ticket list and in the ticket's **Details**. Hover a tag (or focus it with the keyboard) to see where it is available.
- **Adding and removing.** Agents and administrators change tags in the ticket's **Actions** panel: **Add tags** opens a searchable list of the tags that fit the ticket's department and category; changes are saved when the list closes. Requesters can pick tags on the new-ticket form when its template shows the Tags field, but cannot change them afterwards.
- **Moving a ticket.** Tags stay when a ticket moves to another department or category. A tag that does not apply there is shown dashed and struck through; it can be removed but not added again in that department. Moving the ticket back makes it apply again.
- **Filtering.** The ticket list's Tags filter is searchable and, like Category, narrows to the tags that fit the selected department and category. It matches tickets with any selected tag.

## Notifications

CompDesk tells the people involved in a ticket, not everyone who may open it. An agent who can see hundreds of tickets in a department is only told about the ones they handle or follow.

| Who | Replies, status and priority changes | Internal notes |
| --- | --- | --- |
| The requester | Yes | Only if also assigned as staff |
| Agents assigned to the ticket | Yes | Yes |
| Staff who follow the ticket | Yes | Yes |
| Team members who follow a shared ticket | Yes | Never |
| Other agents and administrators | No | No |
| The person who made the change | No | No |

- **New tickets.** The requester receives a confirmation. Agents are not emailed or subscribed: they find new tickets in the dashboard and **Department Inbox**, and are told about a ticket once they claim it or are assigned to it. Claiming a new ticket sends the claimer one assignment email; the requester is told the status changed.
- **Following.** Agents and administrators can **Follow** tickets they can open, except their own requests. Opening or answering a ticket never subscribes staff. A requester who answers a colleague's ticket shared through a team follows it. The person who submitted the request has no Follow button. **Unfollow** stops updates from following. Assignment still sends notifications.
- **Assignment.** Being assigned is enough. Someone removed from a ticket stops hearing about it unless they follow it.
- **The bell** in the top bar lists activity on tickets you requested, are assigned to or follow. Following a ticket shows its earlier activity there too. Unfollowing hides it again. Opening a notification or reminder clears its unread dot for you. Other alerts stay unread, even on the same ticket. **Mark all as read** clears all your alerts, including older ones outside the list.
- **Checked before sending.** Just before an email leaves, CompDesk checks that its recipient is still active, still involved in the ticket and can still open it. Emails for someone removed, unsubscribed or disabled in the meantime are skipped and appear as *Ticket or recipient is no longer eligible* in **Logs → Email**.

Access, search, the dashboard and the department inbox are not affected: being told about a ticket and being able to open it are separate.

### Ticket emails

![Assignment email with the logo, the ticket card and an Open ticket button](screenshots/email-ticket-assigned.jpg)

Every ticket email, reminders included, has the same layout: the logo beside the application name, what happened, a card with the ticket reference, title and department, the reply or note when there is one, an **Open ticket** button that opens the ticket, its full address for mail apps that block buttons, and a footer saying why you received it. Internal note emails are marked **Staff only**. A plain-text version is included, and the email follows the recipient's language.

- The links use `AUTH_URL`, the public address of the installation, never the address a request came from. Without it, emails ask the recipient to sign in instead of linking.
- The logo is the **compact logo** from **Settings → Branding**, then the logo for light backgrounds, then the main logo. PNG, JPEG and GIF logos are shown 32 pixels high with their proportions kept; icons (ICO) and WebP files are left out because Outlook cannot show them. The application name is always written beside it.
- The primary brand color is used for the top bar and the button. A light color gets dark button text so it stays readable.
- The layout uses tables and inline styles so that Outlook, Gmail and Apple Mail show it the same way, and narrows on a phone.

The switches in **Settings → Email Notifications** still decide which events are emailed. Internal notes follow **New Comment**.

## Administrators

Department Admins have server-authorized access to their assigned Departments and Categories, the shared Ticket Templates library, Help Content, and tags limited to the departments they administer. Super Admins additionally manage tags for all departments, Users, Logs, Branding, integrations, and Settings.

### Tags: Admin → Tags

Each tag has a name (unique regardless of capitalisation), a color, and where it is available: **All departments**, or **Selected departments**, each covering all of its categories or only chosen ones. One tag can be shared by several departments, so a ticket moving between them keeps the same tag. Narrowing where a tag is available never removes it from tickets that already have it; deleting a tag removes it from every ticket, and the confirmation says how many.

Department Admins can create and change tags whose availability is entirely within departments they administer. Tags for all departments, or tags also used by another department, are read-only for them and managed by a Super Admin. If a department's category is deleted, tags limited to it become available nowhere until their availability is edited; they never become available everywhere. Ticket, inbox, dashboard, and assignee data for a Department Admin is limited to departments they administer or where they are assigned as an agent.

### Branding: Super Admin → Settings → Branding

Configure:

- application and short names;
- subtitle, description, login heading/description, support email, and footer;
- main, compact, light, and dark logos;
- favicon and optional login background;
- primary and accent colors;
- the logo at the top of the navigation, on by default (hiding it keeps the application name);
- local and Microsoft login visibility and Microsoft button text;
- optional demo-account information.

Under **xHydra and GitHub links**, choose who sees the project credits. When hidden, the sidebar footer shows only **CompDesk**, which opens [xhydra.fr](https://xhydra.fr). Both hidden options also use this link on the sign-in page. Administrators can still check for updates from **About**.

Uploaded brand assets accept PNG, JPEG, WebP, GIF, or ICO up to 5 MB. SVG is rejected. Each asset has a preview and individual reset; **Reset all defaults** removes uploaded branding assets that are no longer referenced. Saving reloads the shell so metadata and CSS variables update together.

Disabling a login method is enforced by the authentication server, not only hidden on the login page. Confirm another working admin sign-in method before disabling local login.

### Teams: Admin → Users → Teams

Teams let requesters see tickets of their colleagues, and answer them, without becoming agents. They are off by default. A Super Admin turns them on in **Settings → Features**; a **Teams** tab then appears in **Admin → Users**. Until a team exists, every requester only sees their own tickets.

1. Select **Create team** and name it.
2. Add requesters and choose each person's right. Several people can have the same one.
   - **Own tickets only**: their tickets can be shared, but they do not see the others'. This is what new members get.
   - **Sees them**: reads the tickets shared with the team, with their conversation and files.
   - **Sees and replies**: also answers, under their own name, and attaches files.
3. Choose the **Departments whose tickets are shared**. Leave out departments that receive personal requests, such as human resources: their tickets stay between the requester and support.
4. Choose what happens to new tickets: shared unless the requester unticks the box, always shared, or only when the requester ticks it.

Requesters see who can read a ticket before they send it, and can share it or stop sharing from its **Details** panel, unless the team always shares. Tickets from before someone joined stay private; **Also share the tickets members opened earlier** shares them once, except those their requester kept private.

A team never lets anyone close, edit, assign, escalate or withdraw a colleague's ticket, change its sharing, or read internal notes and internal files. Only Super Admins manage teams, because adding a person opens that person's tickets to the others. Agents and administrators cannot be members; they see tickets through their departments, and a member who becomes staff leaves the team.

Access is checked on every request. It ends at once when the reader or the requester leaves the team, the right is lowered, the department is removed from the team, the ticket moves to a department the team does not cover, or teams are turned off. Turning teams off keeps them for later.

**Private departments where members can open tickets** gives the whole team the form of a private department, like **Request access** does for one person. It does not share its tickets. The department filter in **Admin → Users** includes these people.

### Organizations: Admin → Organizations

Organizations group departments when several branches or companies share one CompDesk. They are off by default. A Super Admin turns them on in **Settings → Features**; without them nothing else changes.

1. Select **Create organization** and give it a name.
2. Choose its **Departments**. A department belongs to one organization at most.
3. Choose its **Administrators** among people with the Department admin role. They administer every department of the organization, including those added later.

When departments change organization, CompDesk first shows which administrators gain or lose the department, with the number of tickets in it. Nothing changes until you confirm. Agents and requesters keep their access.

Once departments belong to organizations, lists and filters group them under the organization's name. An organization can be deleted when it has no departments or administrators left. Organizations can be turned off again once none is in use.

### Departments

Each department has active/public/auto-assignment settings and an optional default Ticket Template. An empty assignment inherits the protected system default. Everyone can request help in active public departments and private departments granted to them. Staff can also file requests wherever they handle tickets.

A super administrator assigns active ADMIN users in the department editor. A department administrator can choose any active shared template as that department's default, but cannot rename, delete, deactivate, or change the membership of the department.

A department with categories or historical tickets cannot be hard-deleted. Deactivate it instead when preserving history.

### Categories

Every category belongs to exactly one department. Different departments may reuse the same name. **Admin → Categories** lists them under their department, with the status, the ticket form in effect and a link to the category's tickets. Search, filter by department or status, and collapse the departments you don't need; the filters stay in the page address.

Tick categories, or a whole department, to assign a ticket form to all of them at once. Super administrators can also archive, restore or copy the selection.

**Copy to departments** creates an independent category in each chosen department, with the same description, ticket form and suggested articles. The preview shows what will be created. A department that already has a category with that name is skipped, and later changes to one copy never affect the others. Tickets are not copied.

Super administrators can rename, move, archive/restore, or delete categories where history permits. Department administrators can choose any active shared template as an override for categories in departments they administer, or restore inheritance from the department default. They cannot modify categories in another department. A category with tickets cannot be moved or hard-deleted; archive it to preserve historical ticket relationships.

**Suggested help articles.** When editing a category, Super Admins and the department's administrators can choose up to three published Help Center articles, in the order they should appear. People who pick that category while creating a ticket see them first, for example a "Give a colleague access to your mailbox" article on **Email & collaboration**. An article (or its collection) that is later unpublished is simply no longer suggested; deleting it removes the link. Nothing is tracked about who read a suggestion.

### Ticket Templates

**Ticket Templates** are ticket-creation forms. They are separate from **Canned Responses**, which are reply macros.

The first list item is the protected system default. It cannot be archived or deleted, and departments without an explicit assignment inherit it.

Administrators can see and work with the shared template library regardless of department assignment. They can:

- create a form by cloning the current system default;
- duplicate another form;
- edit its name, description, and fields;
- add built-in or custom fields;
- configure required/default/options/length/regex/file rules;
- configure conditional visibility and role visibility/editability;
- reorder fields with keyboard-accessible arrow controls;
- choose 1–12 column widths;
- show a short custom field in the **Details** panel of tickets with **Show in ticket details**. It takes two lines at most; a longer answer also stays complete with the other answers. The choice applies to existing tickets too. Multiline text and files always stay with the answers;
- interactively preview as User, Agent, Admin, or Super Admin;
- inspect all department/category assignments and historical usage;
- archive/restore unused or assigned custom templates.

Every edit increments the template version. Archived templates are ignored during new-ticket resolution. A template with historical tickets cannot be hard-deleted; assigned templates require explicit reassignment.

Template precedence is always:

1. category override;
2. department default;
3. system default.

### Help content

**Admin → Help Content** manages the shared bilingual documentation library. Administrators can create, reorder, publish, draft, edit, and delete articles and collections. Each article requires meaningful English and French content so changing a profile language never produces an empty document. Article content supports headings, paragraphs, lists, links, emphasis, inline code, code blocks, and blockquotes. Preview both languages before publishing. A collection must be emptied before it can be deleted.
### Canned responses

Canned responses remain reusable comment text for agents. They do not define ticket fields and are not managed on the Ticket Templates page. They appear read-only under **Shared responses** in each agent's Saved replies menu.

### Privacy: Super Admin → Settings → Privacy

Choose who can see each person's email address, preferred language and job title: **Higher roles only** (default), **Same role and higher**, **All staff**, or **Everyone**. A preview shows what, for example, a requester sees on an agent's card before you save. Name, photo, role and the relevant department are always visible. Details are only ever shown for people someone already works with, a department admin counts as an administrator only in the departments they administer, and Super Admins always see everything. **Ticket requesters** (on by default) lets staff who can open a ticket always see its requester's details, even a colleague with the same role: an agent handling a ticket another agent submitted can still email them. A small internal team can simply set **Email address → Everyone**. Super Admins can also set anyone's job title in **Admin → Users**.

### Status colors

In **Settings → Ticket statuses → Status colors**, a Super Admin can preview a color for each status and save the palette for everyone. **Restore defaults** resets the choices when you save. The standard mode uses one color for both kinds of Pending. The classic mode keeps separate choices for Pending User and Pending Agent. The combined **Resolved / Closed** dashboard card uses the Resolved color.

### Inactivity rules

In **Settings → Ticket statuses → Inactivity rules**, choose **Add rule**, select a starting status, a delay in hours or days and a new status. Enable the rule and choose **Save rules**. New rules start disabled. Only Super Admins can configure them.

- Rules cover all departments, including tickets that were already inactive when the rule was saved. CompDesk checks up to 25 eligible tickets every five minutes. Large backlogs may take several checks.
- Ticket edits, public replies, internal notes, changes to comments and changes to attachments restart the delay. Opening a ticket or following it does not. Each automatic status change starts a fresh delay for the next rule.
- Use each starting status once. An enabled rule for a particular status takes priority over **All statuses**, even if its delay is longer. Only transitions allowed by the current mode can run. Rules cannot form a loop or change withdrawn tickets. Review any rule that can reopen closed tickets.
- Changing status modes pauses rules saved for the other mode. Review and save the rules for the new mode. They also stop running if the Super Admin who saved them is deactivated or loses that role. Another Super Admin can save the rules to take responsibility for them.
- Automatic changes appear in the ticket history and the audit log. Disabling a rule stops future changes. It does not undo earlier ones.

### Priority and severity colors: Super Admin → Settings → Priority and severity

Choose one of nine preset colors for each level. Every preset stays readable in the light and dark themes. **Restore defaults** returns to the original colors. Changing a color does not change any ticket, filter or API value.

### Ticket numbering: Super Admin → Settings → Ticket numbering

Every new ticket gets the next key of one series. Existing tickets keep their key.

| Setting | Choices |
|---|---|
| **Format** | **Prefix, year and number, restarting every year** (default): `TCK-2026-000123`. **Prefix and number, never restarting**: `TCK-123`. |
| **Prefix** | `TCK` by default. 2 to 16 letters and digits, starting with a letter. Single hyphens may separate groups, as in `HEAD-OFFICE`. Lowercase letters are saved as capitals. |
| **Next number (optional)** | Only for the format that never restarts. Leave it empty to continue the numbering. |

**Next ticket** shows the key the next ticket will get, for the values on the page, before you save.

A new ticket never takes a key that already exists. When you save, CompDesk looks for the highest number among the tickets that already have the chosen prefix and continues above it. This is how numbering continues after a [GLPI import](GLPI_MIGRATION.md#continuing-the-glpi-numbering-in-compdesk). A next number at or below that highest number is refused, and the message says the lowest number allowed. Numbers taken afterwards, for example by a later import, are skipped.

Changing the format or the prefix does not renumber anything, and each series resumes where it stopped if you return to it. The change is recorded in the audit log.

### Other settings

Settings are grouped by subject in a side menu, or in one list on a phone. Each section has its own address, and unsaved changes are kept while you look at another section.

- **Language**: the workspace language for the sign-in page, new accounts and everyone who has not picked a language in **My Profile**. Saving updates those accounts at once; personal choices are kept.
- **Email Delivery**: the email delivery provider (SMTP or Microsoft 365 / Graph), its credentials or certificate, and test mail.
- **Email Notifications**: per-event delivery controls. They can be turned on once the selected provider is configured: SMTP needs a valid From address and authentication; Microsoft 365 / Graph needs its tenant ID, application client ID, sender mailbox and a client secret or certificate. If something is missing, the tab says what. Turning a notification off is always possible.
- **Single sign-on**: Microsoft Entra ID (client secret or certificate) or another OpenID Connect provider; restart after saving. See [Single sign-on](SINGLE_SIGN_ON.md).
- **Quick Links**: up to 16 validated HTTP/HTTPS dashboard links with optional PNG, JPEG, WebP, GIF, or ICO images. Source files may be up to 5 MB and must have sensible icon proportions. CompDesk preserves the aspect ratio, resizes inside 128×128 without stretching or enlarging small images, stores a compact WebP, and renders it at 32 px on the dashboard.
- **Security**: local login control (also reflected in Branding).
- **Privacy**: who sees email addresses, preferred language and job titles (see above).
- **Features**: attachments, quick links, external API, and webhooks.
- **API Clients**: scoped API keys and optional department restrictions.

### Choosing what an agent handles

In **Admin → Users**, select the button that shows an agent's departments to open **Ticket access**. For each department, choose:

- **No direct access**;
- **Whole department**, with its future categories and its tickets without a category;
- **Selected categories**, and tick them.

Access that comes from a group or from an administrator role appears under the department and cannot be changed here. **Can open tickets in** sums up the result before you save. If someone else changed the same access in the meantime, nothing is saved and the current access is shown again.

After saving, CompDesk tells you if open tickets are still assigned to the person although they can no longer open them. Reassign those tickets.

### Giving requesters access to private departments

In **Admin → Users**, open **Request access** beside a requester, agent or department administrator and tick the private departments where they can open tickets. Public departments are open to everyone and are shown ticked. These choices survive promotion. To restore a private grant removed by a previous version, select it again here. See [Where requesters can open tickets](PERMISSIONS.md#where-requesters-can-open-tickets).

The department filter lists everyone linked to a department: its agents, its administrators and the requesters given access to it, directly or through a group. **Without a department** finds accounts that have none.

### Enabling many accounts

In **Admin → Users**, choose **Disabled accounts** in the status filter and select **Enable all**, or tick individual rows and select **Enable** or **Disable**. The search box and the department filter narrow the selection first. Enabling skips accounts whose address ends in `.invalid` until you correct it. Disabling signs people out and never disables your own account or the last active Super Admin. Each bulk change is recorded in the audit log.

### Email activity

Super Admins can open **Logs → Email** or use **View delivery logs** in **Settings → Email Notifications**. **Queue** opens in scheduled order and **Delivery history** shows up to 30 days of outcomes. Search by ticket, event, status, provider or reason. Use the icon beside a column name to search its filter options, and the name itself to change the display order. Each row represents one recipient's notification. Provider acceptance confirms submission. Check the relay or Microsoft 365 message trace to confirm mailbox delivery.

CompDesk retries temporary rejections up to five total attempts. If the connection ended after a message might have been accepted, CompDesk flags the outcome for review and avoids an automatic resend. The history shows delivery metadata and a short reason. Test messages report their diagnostics in **Email Delivery**. Personal reminder email status appears on the owner's ticket.

### Audit logs

Super Admins can open **Logs → Activity** to review administrative and ticket events. Search by action, entity, IP address, or the actor’s name or email. The **Action** menu suggests individual actions and groups from recent records. The **Entity** menu suggests recorded entities. You can also enter an exact action or entity to search older records. Use the icons beside the column names to combine filters, or the names to change the sort order, before paging through matching entries.

## Operational notes

- Branding and dashboard quick-link assets are stored under `public/uploads`. Ticket attachments are private and stored under `storage/attachments`; downloads always pass through authenticated ticket authorization. Back up and persist both directories in production.
- The database preserves ticket template ID/version, immutable schema snapshot, sanitized values, and category relationships.
- Do not use destructive database resets for upgrades. Run `npm run db:migrate:prod`.
- Use the [setup guide](../SETUP.md), [deployment guide](DEPLOYMENT.md), and [API reference](API_REFERENCE.md) for operator details.
