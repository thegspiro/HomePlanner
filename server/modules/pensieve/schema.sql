-- PENSIEVE: the family's Immich library, read-only, inside the Burrow.
--
-- Immich is the record. Every photo and video stays there; the Burrow holds
-- exactly ONE durable thing of its own, the people mapping below, and every
-- other table here is transient and named in `NOT_IN_THE_EXPORT`.

-- The one durable table: which person Immich recognises is which person in
-- the family. Exported as `pensieve/people.md`. `immich_name` is the Immich
-- name when the mapping was set, kept so a human reading the export in 2036
-- can tell who a UUID was.
CREATE TABLE pensieve_people (
  person_id   TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  immich_name TEXT NOT NULL
);

-- Transient: the last good "on this day" set and the last good people list,
-- with when they were fetched. Rebuilt by the next poll after a restart.
CREATE TABLE pensieve_sync (
  kind         TEXT PRIMARY KEY CHECK (kind IN ('today', 'people')),
  day          TEXT,
  as_of        TEXT,
  attempted_at TEXT,
  error        TEXT,
  payload      TEXT
);

-- Transient: the index of the bounded disk cache of thumbnails, previews and
-- faces under BURROW_PENSIEVE_CACHE. Least recently used goes first.
CREATE TABLE pensieve_cache (
  key     TEXT PRIMARY KEY,
  bytes   INTEGER NOT NULL,
  type    TEXT NOT NULL,
  used_at INTEGER NOT NULL
);
