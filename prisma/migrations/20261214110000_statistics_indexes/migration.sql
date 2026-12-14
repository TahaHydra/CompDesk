-- Let statistics find in-period replies and ticket events without scanning all history.
CREATE INDEX IF NOT EXISTS "tickets_first_response_at_idx" ON "tickets"("first_response_at");
CREATE INDEX IF NOT EXISTS "tickets_resolved_at_idx" ON "tickets"("resolved_at");
CREATE INDEX IF NOT EXISTS "tickets_closed_at_idx" ON "tickets"("closed_at");
CREATE INDEX IF NOT EXISTS "timeline_events_type_created_at_idx" ON "timeline_events"("type", "created_at");
