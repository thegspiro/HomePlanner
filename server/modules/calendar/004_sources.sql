-- @no-transaction
-- Calendars chosen on the Connections page (HomePlanner, design 2026-12-21).
--
-- calendar_sources: one row per calendar the house's Google account shows here.
-- 'family' is the house calendar, so its events keep the `family:` ids the
-- wall's own events and the countdowns already use; any other is 'c' and eight
-- hex digits made from its Google id, so choosing it again gives the same id.
-- calendar_source_people: whose a calendar is; no rows is the whole house.
-- Neither is exported (server/restore-drill.ts NOT_IN_THE_EXPORT).
--
-- calendar_feeds is rebuilt because SQLite cannot change a CHECK in place: it
-- allowed 'family' and 'work' only. Every row is copied, and calendar_events is
-- not touched, so the events the wall keeps in The Burrow itself stay.
--
-- Rollback, with the server stopped and only when no 'c…' feed exists:
--   DROP TABLE calendar_source_people; DROP TABLE calendar_sources;
--   DELETE FROM _migrations WHERE name = 'calendar/004_sources.sql';
-- The wider CHECK on calendar_feeds is harmless to the older code.
BEGIN IMMEDIATE;

CREATE TABLE calendar_sources (
  id TEXT PRIMARY KEY CHECK (id = 'family'
    OR id GLOB 'c[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  google_id TEXT NOT NULL UNIQUE CHECK (length(google_id) BETWEEN 1 AND 1024),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  color TEXT NOT NULL CHECK (color IN ('green', 'plum', 'blue', 'ochre')),
  position INTEGER NOT NULL,
  set_by TEXT NOT NULL REFERENCES users(id),
  set_at TEXT NOT NULL
);

CREATE TABLE calendar_source_people (
  source_id TEXT NOT NULL REFERENCES calendar_sources(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (source_id, user_id)
);

CREATE TABLE calendar_feeds_next (
  id TEXT PRIMARY KEY CHECK (id IN ('family', 'work')
    OR id GLOB 'c[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  person_id TEXT REFERENCES users(id),
  label TEXT NOT NULL,
  account_email TEXT,
  state TEXT NOT NULL
    CHECK (state IN ('not_connected', 'connected', 'disconnected', 'paused')),
  last_synced_at TEXT,
  last_error TEXT,
  paused_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  updated_at TEXT NOT NULL
);
INSERT INTO calendar_feeds_next
  (id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at)
  SELECT id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at
    FROM calendar_feeds;
DROP TABLE calendar_feeds;
ALTER TABLE calendar_feeds_next RENAME TO calendar_feeds;

COMMIT;
