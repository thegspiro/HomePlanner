-- The daily printout (HomePlanner, 2026-12-04): a 58mm receipt printer on the
-- wall's Raspberry Pi prints each person's day (weather, calendar, tasks).
--
-- print_people: one row per person who gets a printout. Their time comes from
-- their Home Assistant input_datetime helper (ha_entity) when Home Assistant
-- answers, else fallback_time. `sections` is what their sheet prints, in order
-- (comma-separated: weather, calendar, tasks; validated in server/printer/store.ts).
-- Durable: exported as printer.md and restored.
--
-- print_jobs: the queue the Pi's print agent claims from. Transient: never
-- exported (server/restore-drill.ts NOT_IN_THE_EXPORT). A daily job is made at
-- most once per person per house day (the UNIQUE index); wall-button and test
-- jobs any number of times. The sheet is built when the job is claimed.
--
-- Additive and idempotent. Rollback, with the server stopped:
--   DROP TABLE IF EXISTS print_jobs;
--   DROP TABLE IF EXISTS print_people;
--   DELETE FROM _migrations WHERE name = 'core/014_printer.sql';
CREATE TABLE IF NOT EXISTS print_people (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  fallback_time TEXT NOT NULL DEFAULT '06:30'
    CHECK (length(fallback_time) = 5 AND fallback_time GLOB '[0-2][0-9]:[0-5][0-9]' AND fallback_time < '24:00'),
  ha_entity TEXT
    CHECK (ha_entity IS NULL OR (ha_entity GLOB 'input_datetime.[a-z0-9_]*'
      AND ha_entity NOT GLOB 'input_datetime.*[^a-z0-9_]*' AND length(ha_entity) BETWEEN 16 AND 255)),
  sections TEXT NOT NULL DEFAULT 'weather,calendar,tasks'
    CHECK (length(sections) BETWEEN 1 AND 64 AND sections NOT GLOB '*[^a-z,]*')
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('daily', 'button', 'test')),
  day TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  claimed_at TEXT,
  printed_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS print_jobs_one_daily
  ON print_jobs (user_id, day) WHERE reason = 'daily';
