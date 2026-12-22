-- A house's own floor plan, uploaded in the Keeper's Desk. Additive: with both
-- tables empty the Map draws the house pack exactly as before.
CREATE TABLE IF NOT EXISTS map_plans (
  floor            INTEGER PRIMARY KEY CHECK (floor IN (1, 2)),
  picture_media_id TEXT NOT NULL REFERENCES media(id),
  ink_media_id     TEXT NOT NULL REFERENCES media(id),
  added_by         TEXT,
  updated_at       TEXT NOT NULL
);

-- Room boxes, in pixels of the Map's own canvas (MAP_PLAN.canvas).
CREATE TABLE IF NOT EXISTS map_rooms (
  id         TEXT PRIMARY KEY,
  floor      INTEGER NOT NULL CHECK (floor IN (1, 2)),
  label      TEXT NOT NULL,
  x          REAL NOT NULL,
  y          REAL NOT NULL,
  w          REAL NOT NULL,
  h          REAL NOT NULL,
  ha_area    TEXT UNIQUE,
  updated_at TEXT NOT NULL
);
