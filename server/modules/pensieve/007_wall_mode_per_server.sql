-- THE WALL'S PHOTO MODE, ONE PER IMMICH SERVER.
--
-- Rebuilds `pensieve_wall_mode` (005 keyed it by a single `id = 1`) so each
-- server has its own mode row, keyed by `server`. The old row, if the house
-- ever saved one, becomes server `primary`'s, with its setter and time kept.
-- SQLite cannot add a primary key in place, so: create, copy, drop, rename.
-- `wall-sources.ts` runs this file only while the table still has the `id`
-- column, so it is safe to run again. Nothing references this table.
CREATE TABLE pensieve_wall_mode_new (
  server TEXT PRIMARY KEY,
  mode   TEXT NOT NULL CHECK (mode IN ('all', 'matching')),
  set_by TEXT NOT NULL REFERENCES users(id),
  set_at TEXT NOT NULL
);
INSERT INTO pensieve_wall_mode_new (server, mode, set_by, set_at)
  SELECT 'primary', mode, set_by, set_at FROM pensieve_wall_mode WHERE id = 1;
DROP TABLE pensieve_wall_mode;
ALTER TABLE pensieve_wall_mode_new RENAME TO pensieve_wall_mode;
