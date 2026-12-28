-- @no-transaction
--
-- The grocery list on the receipt printer (HomePlanner, 2026-12-28): a print job that
-- belongs to the house, not to a person. Its reason is `grocery` and its `user_id` is
-- null; every other job still names its person.
--
-- print_jobs is rebuilt, every row kept, because SQLite changes a CHECK or a NOT NULL no
-- other way. Foreign keys are paused for it (the marker above): print_notes points at
-- this table, and dropping it with them on would take waiting notes off their slips.
--
-- Rollback, with the server stopped:
--   DELETE FROM print_jobs WHERE reason = 'grocery';
--   DELETE FROM _migrations WHERE name = 'core/021_print_groceries.sql';
-- (An older server reads the rebuilt print_jobs as it is.)

PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

DROP TABLE IF EXISTS print_jobs_next;
CREATE TABLE print_jobs_next (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('daily', 'button', 'test', 'note', 'grocery')),
  day TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  claimed_at TEXT,
  printed_at TEXT,
  CHECK ((reason = 'grocery') = (user_id IS NULL))
);
INSERT INTO print_jobs_next (id, user_id, reason, day, requested_at, claimed_at, printed_at)
  SELECT id, user_id, reason, day, requested_at, claimed_at, printed_at FROM print_jobs;
DROP TABLE print_jobs;
ALTER TABLE print_jobs_next RENAME TO print_jobs;
CREATE UNIQUE INDEX print_jobs_one_daily
  ON print_jobs (user_id, day) WHERE reason = 'daily';

COMMIT;

PRAGMA foreign_keys = ON;
