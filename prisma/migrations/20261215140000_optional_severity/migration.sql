-- Severity becomes optional: the built-in default form keeps the field but switches it off.
-- Only a default form that was never edited (version 1, built-in severity field still active)
-- changes; a form an administrator edited keeps exactly its fields. Existing tickets keep their
-- severity and their form snapshot. The form's version goes up, as for any edit.
WITH switched_off AS (
    UPDATE "ticket_form_template_fields" AS field
    SET "is_active" = false, "updated_at" = CURRENT_TIMESTAMP
    FROM "ticket_form_templates" AS template
    WHERE field."template_id" = template."id"
      AND template."is_system_default" = true
      AND template."version" = 1
      AND field."id" = '00000000-0000-0000-0001-000000000004'
      AND field."built_in" = 'SEVERITY'
      AND field."is_active" = true
    RETURNING field."template_id"
)
UPDATE "ticket_form_templates"
SET "version" = "version" + 1, "updated_at" = CURRENT_TIMESTAMP
WHERE "id" IN (SELECT "template_id" FROM switched_off);
