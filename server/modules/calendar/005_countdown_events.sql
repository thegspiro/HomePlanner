-- @no-transaction
-- A countdown may count to an event on a calendar chosen on the Connections
-- page ('c' and eight hex digits; design 2026-12-21, section 4).
--
-- Rebuilt because SQLite cannot change a CHECK in place. Every row is copied.
--
-- Rollback, with the server stopped: delete the rows older code cannot read,
-- then forget the migration. The wider CHECK is harmless to the older code.
--   DELETE FROM calendar_countdowns WHERE event_id GLOB 'c*';
--   DELETE FROM _migrations WHERE name = 'calendar/005_countdown_events.sql';
BEGIN IMMEDIATE;

CREATE TABLE calendar_countdowns_next (
  id       TEXT PRIMARY KEY CHECK (length(id) = 23 AND id GLOB 'cd_*' AND substr(id, 4) NOT GLOB '*[^0-9a-f]*'),
  kind     TEXT NOT NULL CHECK (kind IN ('event', 'date')),
  event_id TEXT CHECK (event_id IS NULL OR event_id GLOB 'family:?*' OR event_id GLOB 'work:?*'
    OR event_id GLOB 'c[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]:?*'),
  name     TEXT CHECK (name IS NULL OR (length(trim(name)) BETWEEN 1 AND 40 AND name = trim(name))),
  day      TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  via      TEXT NOT NULL CHECK (via IN ('phone', 'voice')),
  CHECK (
    (kind = 'event' AND event_id IS NOT NULL AND name IS NULL)
    OR (kind = 'date' AND name IS NOT NULL AND event_id IS NULL)
  )
);
INSERT INTO calendar_countdowns_next (id, kind, event_id, name, day, added_by, via)
  SELECT id, kind, event_id, name, day, added_by, via FROM calendar_countdowns;
DROP TABLE calendar_countdowns;
ALTER TABLE calendar_countdowns_next RENAME TO calendar_countdowns;
CREATE UNIQUE INDEX calendar_countdowns_event ON calendar_countdowns (event_id) WHERE event_id IS NOT NULL;

COMMIT;
