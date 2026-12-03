-- The wall's own events (run ISA wall-kit F7, ISC-118, ISC-143).
--
-- Ids only: no title, place, account, day or time is ever stored here. The id
-- check reads the byte length because length() stops at the first NUL, and the
-- GLOB spells out all 32 characters after the 'b0'.

CREATE TABLE calendar_wall_events (
  google_id TEXT NOT NULL PRIMARY KEY CHECK (typeof(google_id) = 'text'
    AND length(CAST(google_id AS BLOB)) = 34
    AND google_id GLOB 'b0[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  added_by TEXT NOT NULL REFERENCES users(id),
  via TEXT NOT NULL CHECK (via IN ('wall', 'voice')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'saved', 'removed', 'abandoned'))
);

CREATE TABLE calendar_wall_setting (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  allow_adds INTEGER NOT NULL DEFAULT 0 CHECK (allow_adds IN (0, 1))
);
INSERT INTO calendar_wall_setting (id, allow_adds) VALUES (1, 0);

-- Transient: the last two hours of wall writes (the hourly cap and the sync's
-- reconcile rule), plus every add still not sure. Named in NOT_IN_THE_EXPORT.
CREATE TABLE calendar_wall_writes (
  seq INTEGER PRIMARY KEY,
  google_id TEXT NOT NULL CHECK (typeof(google_id) = 'text'
    AND length(CAST(google_id AS BLOB)) = 34
    AND google_id GLOB 'b0[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  op TEXT NOT NULL CHECK (op IN ('add', 'change', 'remove')),
  via TEXT NOT NULL CHECK (via IN ('wall', 'voice', 'undo')),
  fingerprint TEXT,
  started_at INTEGER NOT NULL,
  answered_at INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN ('in_flight', 'done', 'refused', 'not_sure')),
  shown_at INTEGER
);
CREATE INDEX calendar_wall_writes_id ON calendar_wall_writes (google_id, seq);
