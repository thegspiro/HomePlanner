CREATE TABLE IF NOT EXISTS owlery_owls (
  user_id    TEXT PRIMARY KEY REFERENCES users(id),
  portrait   INTEGER NOT NULL CHECK (portrait BETWEEN 1 AND 4),
  name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  claimed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owlery_letters (
  id             TEXT PRIMARY KEY,
  sender         TEXT NOT NULL REFERENCES users(id),
  audience       TEXT NOT NULL,             -- a users.id, or the literal 'everyone'
  body_text      TEXT,
  ink_json       TEXT,                      -- stroke data, see D7
  stamps_json    TEXT,                      -- placed stamps, see D7
  voice_media_id TEXT REFERENCES media(id),
  voice_seconds  REAL CHECK (voice_seconds IS NULL OR voice_seconds <= 60),
  sent_at        TEXT NOT NULL,
  deliver_at     TEXT NOT NULL,
  opened_at      TEXT,                      -- recipient partition ONLY; never serialized
  CHECK (body_text IS NOT NULL OR ink_json IS NOT NULL OR voice_media_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_owlery_letters_audience ON owlery_letters(audience, deliver_at);
CREATE INDEX IF NOT EXISTS idx_owlery_letters_sender   ON owlery_letters(sender, deliver_at);

-- Migration 002_objects.sql adds nullable objects_json for positioned stamps
-- and text boxes. It stays out of this initial schema so existing databases and
-- fresh databases travel through the same additive migration path.
