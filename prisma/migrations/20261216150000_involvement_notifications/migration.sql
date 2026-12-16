-- Ticket notifications follow involvement, not access.
-- Internal notes now notify the assigned staff and the staff who follow the ticket.
ALTER TYPE "EmailNotificationEvent" ADD VALUE IF NOT EXISTS 'INTERNAL_NOTE';

-- Until now every agent of a department was made a follower of each new ticket there, and staff
-- could not follow a ticket themselves, so every staff follower row was created automatically.
-- They are removed so that staff are told about tickets they handle or choose to follow. Requesters
-- and team members keep the tickets they follow.
DELETE FROM "ticket_watchers" AS watcher
USING "users" AS person
WHERE watcher."user_id" = person."id" AND person."role" <> 'USER';
