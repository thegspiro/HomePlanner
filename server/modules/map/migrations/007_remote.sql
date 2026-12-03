ALTER TABLE map_entities ADD COLUMN drive_by TEXT NOT NULL DEFAULT 'adults' CHECK (drive_by IN ('adults','all'));
