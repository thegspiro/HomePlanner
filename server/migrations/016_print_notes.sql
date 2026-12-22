-- Notes sent to a person's daily slip (HomePlanner, 2026-12-22): a copy of the wall's
-- note, printed once at the top of their next daily slip, or on a slip of its own.
--
-- print_jobs is rebuilt, every row kept, because SQLite changes a CHECK no other way:
-- the reason `note` is a slip that holds only notes. Nothing referred to the table.
--
-- print_notes: one row per person per send. `send_id` is the wall's own, so a send
-- repeated is one send. `ink` is the note's lines as the wall drew them. `job_id` is
-- the slip that carries it; a job swept unprinted gives the note back (SET NULL).
-- Durable: exported as printer-notes.json and restored.
--
-- Rollback, with the server stopped:
--   DROP TABLE IF EXISTS print_notes;
--   DELETE FROM print_jobs WHERE reason = 'note';
--   DELETE FROM _migrations WHERE name = 'core/016_print_notes.sql';
-- (An older server reads the rebuilt print_jobs as it is.)
DROP TABLE IF EXISTS print_jobs_next;
CREATE TABLE print_jobs_next (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('daily', 'button', 'test', 'note')),
  day TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  claimed_at TEXT,
  printed_at TEXT
);
INSERT INTO print_jobs_next (id, user_id, reason, day, requested_at, claimed_at, printed_at)
  SELECT id, user_id, reason, day, requested_at, claimed_at, printed_at FROM print_jobs;
DROP TABLE print_jobs;
ALTER TABLE print_jobs_next RENAME TO print_jobs;
CREATE UNIQUE INDEX IF NOT EXISTS print_jobs_one_daily
  ON print_jobs (user_id, day) WHERE reason = 'daily';

CREATE TABLE IF NOT EXISTS print_notes (
  id TEXT PRIMARY KEY,
  send_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ink TEXT NOT NULL CHECK (json_valid(ink)),
  sent_at TEXT NOT NULL,
  job_id TEXT REFERENCES print_jobs(id) ON DELETE SET NULL,
  printed_at TEXT,
  UNIQUE (send_id, user_id)
);
CREATE INDEX IF NOT EXISTS print_notes_waiting ON print_notes (user_id) WHERE printed_at IS NULL;
CREATE INDEX IF NOT EXISTS print_notes_job ON print_notes (job_id);
