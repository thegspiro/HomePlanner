-- WHICH IMMICH PHOTOS MAY REACH THE KITCHEN WALL.
--
-- `pensieve_wall_mode` is one row at most: whether the wall draws on the whole
-- library ('all', less any excludes) or only on what matches the includes
-- ('matching'), and which parent saved it. With no row the wall reads the whole
-- library. `pensieve_wall_sources` is the parent's picks: an Immich album, tag
-- or person, by its Immich id (the name is kept only so a page can show it).
-- A person can only be included, never excluded. Durable: exported as
-- `pensieve/wall.json` and restored by Pensieve's own restore.
CREATE TABLE IF NOT EXISTS pensieve_wall_mode (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  mode   TEXT NOT NULL CHECK (mode IN ('all', 'matching')),
  set_by TEXT NOT NULL REFERENCES users(id),
  set_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pensieve_wall_sources (
  server      TEXT NOT NULL DEFAULT 'primary',
  kind        TEXT NOT NULL CHECK (kind IN ('album', 'tag', 'person')),
  role        TEXT NOT NULL CHECK (role IN ('include', 'exclude')),
  immich_id   TEXT NOT NULL,
  immich_name TEXT NOT NULL,
  CHECK (kind <> 'person' OR role = 'include'),
  PRIMARY KEY (server, kind, role, immich_id)
);
