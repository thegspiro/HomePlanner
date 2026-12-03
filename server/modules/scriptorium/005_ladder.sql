-- The ladder's bar is a per-person preference, separate from FSRS mastery.
-- Existing rows inherit Alex's five-day default without a rewrite.
ALTER TABLE scheduler_prefs
  ADD COLUMN gate_days INTEGER NOT NULL DEFAULT 5;
