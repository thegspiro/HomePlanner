ALTER TABLE notes ADD COLUMN extras TEXT;

CREATE TABLE draft_sets (
  id         TEXT PRIMARY KEY,
  reference  TEXT NOT NULL,
  payload    TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO ai_settings (key, value) VALUES ('image_daily_cap', '20');
