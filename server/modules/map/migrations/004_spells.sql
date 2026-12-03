CREATE TABLE map_spells (
  id           INTEGER PRIMARY KEY,
  entity_id    TEXT NOT NULL UNIQUE
               CHECK (
                 entity_id GLOB 'scene.*'
                 OR entity_id GLOB 'script.*'
                 OR entity_id GLOB 'automation.*'
               ),
  display_name TEXT NOT NULL,
  glyph        TEXT NOT NULL,
  sort         INTEGER NOT NULL,
  cast_by      TEXT NOT NULL DEFAULT 'adults'
               CHECK (cast_by IN ('adults', 'all'))
);
