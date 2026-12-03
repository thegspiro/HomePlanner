CREATE TABLE IF NOT EXISTS map_entities (
  entity_id    TEXT PRIMARY KEY,
  room         TEXT,
  floor        INTEGER,
  x            REAL,
  y            REAL,
  kind         TEXT NOT NULL
               CHECK (kind IN ('light', 'switch', 'media', 'camera', 'door', 'motion', 'temp')),
  display_name TEXT NOT NULL,
  hidden       INTEGER NOT NULL DEFAULT 0,
  placed_by    TEXT,
  updated_at   TEXT NOT NULL
);
