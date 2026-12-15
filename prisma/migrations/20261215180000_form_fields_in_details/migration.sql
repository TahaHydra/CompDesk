-- A custom form field can also be shown in the Details panel of a ticket. Off for every existing field.
ALTER TABLE "ticket_form_template_fields" ADD COLUMN "show_in_details" BOOLEAN NOT NULL DEFAULT false;
