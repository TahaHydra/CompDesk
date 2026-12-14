-- Apply the installation choice only to new accounts without a preference.
-- Local, SSO, API and imported users all go through this column default.
CREATE FUNCTION compdesk_default_language() RETURNS text
LANGUAGE sql STABLE
RETURN CASE WHEN EXISTS (
    SELECT 1 FROM "app_settings" WHERE "key" = 'default_language' AND "value" = 'fr'
) THEN 'fr'::text ELSE 'en'::text END;

ALTER TABLE "users" ALTER COLUMN "preferred_language" SET DEFAULT compdesk_default_language();
