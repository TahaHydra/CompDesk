CREATE TYPE "EmailNotificationEvent" AS ENUM ('TICKET_CREATED', 'DEPARTMENT_TICKET_CREATED', 'TICKET_ASSIGNED', 'TICKET_UPDATED', 'TICKET_ESCALATED', 'PUBLIC_COMMENT');
CREATE TYPE "EmailDeliveryState" AS ENUM ('QUEUED', 'SENDING', 'RETRYING', 'ACCEPTED', 'FAILED', 'SKIPPED', 'UNCERTAIN');

CREATE TABLE "email_deliveries" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT,
    "recipient_id" TEXT,
    "event" "EmailNotificationEvent" NOT NULL,
    "timeline_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "state" "EmailDeliveryState" NOT NULL DEFAULT 'QUEUED',
    "provider" TEXT,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_until" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_deliveries_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "email_deliveries_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "email_deliveries_state_next_attempt_at_created_at_id_idx" ON "email_deliveries"("state", "next_attempt_at", "created_at", "id");
CREATE INDEX "email_deliveries_finished_at_id_idx" ON "email_deliveries"("finished_at", "id");
CREATE INDEX "email_deliveries_ticket_id_idx" ON "email_deliveries"("ticket_id");
CREATE INDEX "email_deliveries_recipient_id_idx" ON "email_deliveries"("recipient_id");
