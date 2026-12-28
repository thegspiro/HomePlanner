-- Locks, garage doors, fans and thermostats join the Map. SQLite cannot change a CHECK in place,
-- so the table is rebuilt with the wider list; every row and column is carried over as it is.
CREATE TABLE map_entities_014 (
  entity_id    TEXT PRIMARY KEY,
  room         TEXT,
  floor        INTEGER,
  x            REAL,
  y            REAL,
  kind         TEXT NOT NULL
               CHECK (kind IN ('light', 'switch', 'media', 'camera', 'door', 'motion', 'temp',
                               'lock', 'garage', 'fan', 'climate')),
  display_name TEXT NOT NULL,
  hidden       INTEGER NOT NULL DEFAULT 0,
  placed_by    TEXT,
  updated_at   TEXT NOT NULL,
  hero         INTEGER NOT NULL DEFAULT 0,
  room_x       REAL,
  room_y       REAL,
  named_by     TEXT,
  drive_by     TEXT NOT NULL DEFAULT 'adults' CHECK (drive_by IN ('adults', 'all'))
);
INSERT INTO map_entities_014
  (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, hero, room_x, room_y, named_by, drive_by)
SELECT entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, hero, room_x, room_y, named_by, drive_by
  FROM map_entities;
DROP TABLE map_entities;
ALTER TABLE map_entities_014 RENAME TO map_entities;
