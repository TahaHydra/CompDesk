-- People who picked a language themself keep it when the workspace default changes.
ALTER TABLE "users" ADD COLUMN "language_chosen_at" TIMESTAMP(3);

-- Earlier profile changes are recorded in the audit log.
UPDATE "users" AS u
SET "language_chosen_at" = chosen.at
FROM (
    SELECT "entity_id" AS user_id, MAX("created_at") AS at
    FROM "audit_logs"
    WHERE "action" = 'profile.language_updated' AND "entity_id" IS NOT NULL
    GROUP BY "entity_id"
) AS chosen
WHERE u."id" = chosen.user_id;
