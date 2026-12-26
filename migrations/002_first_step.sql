-- What the AI found in the report, kept only until its answer is matched with prices and past quotes.
ALTER TABLE reports ADD COLUMN first_step jsonb;
