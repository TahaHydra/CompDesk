# Ticket lifecycle and concurrency

This document is the runtime contract for ticket status, SLA timestamps, assignment, and routine deletion behavior.

## Status transitions and timestamps

The `ticket_statuses` setting selects the names and rules (**Admin → Settings → Ticket statuses**). First-run setup stores `standard`. An installation without the setting, which includes every upgrade from an earlier version, uses `classic`.

| Stored value | `standard` | `classic` |
|---|---|---|
| `NEW` | New / Nouveau | New / Nouveau |
| `OPEN` | In progress (assigned) / En cours (Attribué) | Open / Ouvert |
| `PENDING_USER` | Pending / En attente | Pending User / En attente de l’utilisateur |
| `PENDING_AGENT` | Pending / En attente | Pending Agent / En attente de l’agent |
| `RESOLVED` | Resolved / Résolu | Resolved / Résolu |
| `CLOSED` | Closed / Clos | Closed / Fermé |

Stored values, API responses and webhooks are the same in both. Switching never modifies a ticket. `WITHDRAWN` is available only through the explicit withdrawal action.

**Standard rules**

- Agents, administrators and Super Admins may choose any of the five statuses, so they can also reopen a closed ticket.
- The requester may reopen a `RESOLVED` ticket, but not a `CLOSED` one.
- Claiming or assigning a `NEW` ticket moves it to `OPEN` in the same transaction, with a status history entry and the usual status email. Other statuses are kept, and removing the last assignee does not change the status.

**Classic rules**

- Agents and administrators have the transitions defined in `src/lib/utils.ts`. Only administrators may reopen a `CLOSED` ticket.
- Assignment never changes the status.

In both, requesters may move `OPEN` or `PENDING_USER` tickets to `PENDING_AGENT` through the API.

A committed transition applies these rules:

- entering `RESOLVED` sets `resolvedAt` to the transition time and clears `closedAt`;
- entering `CLOSED` sets `closedAt` to the transition time;
- reopening into `NEW`, `OPEN`, `PENDING_USER`, or `PENDING_AGENT` clears both `resolvedAt` and `closedAt`;
- resolving again after reopening records a new `resolvedAt`;
- withdrawal clears `resolvedAt`, sets `closedAt`, and retains ticket history;
- every status change writes a timeline event in the same transaction.

## SLA policy changes

CompDesk uses a **restart-on-policy-change** rule for the resolution deadline. When the department or priority changes, the server resolves the destination department/priority SLA policy and calculates:

`dueAt = committed policy-change time + resolutionMinutes`

If no destination policy exists, `dueAt` becomes null. The audit record identifies the rule, change time, selected duration, and resulting deadline. Assignment alone does not restart the SLA and does not count as a requester-facing response.

`firstAssignedAt` records the first successful assignment. `firstPublicResponseAt` records the first public comment by an agent or administrator. Internal notes and assignment changes never set `firstPublicResponseAt`.

## Optimistic concurrency

Ticket business mutations require the version shown to the client when the ticket was loaded. The mutation increments the version in the same transaction as the change and its timeline records. A stale version returns HTTP 409 and requires the operator to refresh before retrying. This applies to ticket field/status/tag updates, assignment changes, escalation, and withdrawal.

## Presence and retained history

Viewing a ticket is read-only. Staff viewer heartbeats are stored separately in `ticket_presence`, expire from the active display after 90 seconds, and are non-exclusive. Presence never authorizes a mutation.

Routine ticket deletion is a history-preserving withdrawal. Routine comment deletion creates a tombstone; retained content is visible only to authorized Super Administrators. Permanent retention/GDPR erasure requires separate tooling and is not part of routine ticket actions.