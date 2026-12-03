-- Media is core, not module-specific: any future module (the Owlery, Family
-- Cards) will want a picture attached to a thing.
--
-- Content-addressed. `id` IS the sha256 of the bytes, so uploading the same
-- photo from two iPads stores one file, and the export can carry the bytes
-- under a name that proves what they are.

CREATE TABLE IF NOT EXISTS media (
  id          TEXT PRIMARY KEY,        -- sha256 of the bytes
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'audio')),
  mime        TEXT NOT NULL,
  ext         TEXT NOT NULL,           -- canonical, derived from mime, never from the upload's filename
  bytes       INTEGER NOT NULL,
  original    TEXT,                    -- what the uploader called it; display only, never a path
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS media_created ON media(created_at);
