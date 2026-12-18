-- Keep the existing per-user mark-all timestamps. Only individually opened events need rows.
CREATE TABLE "notification_reads" (
    "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "event_id" TEXT NOT NULL REFERENCES "timeline_events"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY ("user_id", "event_id")
);

CREATE INDEX "notification_reads_event_id_idx" ON "notification_reads"("event_id");

-- A reminder has just one recipient.
ALTER TABLE "ticket_reminders" ADD COLUMN "read_at" TIMESTAMP(3);
