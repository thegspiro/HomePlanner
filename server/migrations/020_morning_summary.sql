-- The morning summary (HomePlanner, 2026-12-24): a few sentences the AI helper writes for the
-- top of a person's daily slip.
--
-- ai_helper.summary is whether the helper may write it; off until turned on.
--
-- print_summaries: the newest one per person. `basis` fingerprints the calendar, tasks and
-- forecast it was written from, so one that no longer fits the day is not printed. `words` is
-- null when the helper was asked and could not. Transient: never exported
-- (server/restore-drill.ts NOT_IN_THE_EXPORT).
--
-- Additive. Rollback, with the server stopped:
--   DROP TABLE IF EXISTS print_summaries;
--   ALTER TABLE ai_helper DROP COLUMN summary;
--   DELETE FROM _migrations WHERE name = 'core/020_morning_summary.sql';
-- (An older server prints its default sections for a person whose slip has Summary on.)
ALTER TABLE ai_helper ADD COLUMN summary INTEGER NOT NULL DEFAULT 0 CHECK (summary IN (0, 1));

CREATE TABLE IF NOT EXISTS print_summaries (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  basis TEXT NOT NULL,
  words TEXT CHECK (words IS NULL OR length(trim(words)) > 0),
  made_at TEXT NOT NULL
);
