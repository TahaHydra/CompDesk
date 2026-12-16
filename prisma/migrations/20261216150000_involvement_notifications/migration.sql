-- Ticket notifications follow involvement, not access.
-- Internal notes now notify the assigned staff and the staff who follow the ticket.
ALTER TYPE "EmailNotificationEvent" ADD VALUE IF NOT EXISTS 'INTERNAL_NOTE';

-- CompDesk subscribed the department's agents when it created a ticket. The GLPI importer
-- wrote only explicit observers and additional requesters, so preserve those subscriptions.
DELETE FROM "ticket_watchers" AS watcher
USING "users" AS person
WHERE watcher."user_id" = person."id" AND person."role" <> 'USER'
  AND NOT EXISTS (
    SELECT 1 FROM "glpi_import_records" AS imported
    WHERE imported."kind" = 'ticket' AND imported."target_id" = watcher."ticket_id"
  );
