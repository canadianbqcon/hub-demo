-- +migrate up
-- Character cap a form field enforces (HTML maxlength), NULL when the form states none.
-- Shopify app 939: essays drafted at 2,152 and 1,066 chars hit a 1,000 cap and were cut mid-sentence on paste.
ALTER TABLE form_fields ADD COLUMN max_length INTEGER;

-- +migrate down
ALTER TABLE form_fields DROP COLUMN max_length;
