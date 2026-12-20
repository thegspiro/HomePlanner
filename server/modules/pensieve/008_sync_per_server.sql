-- THE STORED SETS, ONE PER IMMICH SERVER.
--
-- Rebuilds `pensieve_sync` (001 keyed it by `kind` alone) so each server keeps
-- its own on-this-day set and people list, keyed by `(server, kind)`. The rows
-- a house already has become server `primary`'s, every column kept. SQLite
-- cannot change a primary key in place, so: create, copy, drop, rename.
-- `sync.ts` runs this file only while the table has no `server` column, so it
-- is safe to run again. Nothing references this table.
CREATE TABLE pensieve_sync_new (
  server       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('today', 'people')),
  day          TEXT,
  as_of        TEXT,
  attempted_at TEXT,
  error        TEXT,
  payload      TEXT,
  PRIMARY KEY (server, kind)
);
INSERT INTO pensieve_sync_new (server, kind, day, as_of, attempted_at, error, payload)
  SELECT 'primary', kind, day, as_of, attempted_at, error, payload FROM pensieve_sync;
DROP TABLE pensieve_sync;
ALTER TABLE pensieve_sync_new RENAME TO pensieve_sync;
