-- Optional formatted version of a ticket's description. Existing tickets keep a plain-text
-- description and NULL here; nothing is rewritten.
ALTER TABLE "tickets" ADD COLUMN "description_rich" JSONB;
