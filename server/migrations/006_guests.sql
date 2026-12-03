-- @no-transaction
-- SQLite cannot widen a CHECK constraint in place. Keep foreign-key enforcement
-- paused while the users table is replaced; the manual transaction makes the
-- rebuild, index recreation, and grants table one atomic change.

PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

CREATE TABLE users_new (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('admin', 'member', 'guest')),
  auth_kind   TEXT NOT NULL CHECK (auth_kind IN ('password', 'pin')),
  secret_hash TEXT,
  glyph       TEXT NOT NULL,
  birthday    TEXT,
  blurb       TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  username    TEXT,
  disabled_at TEXT
);

INSERT INTO users_new (
  id,
  slug,
  name,
  role,
  auth_kind,
  secret_hash,
  glyph,
  birthday,
  blurb,
  sort,
  created_at,
  username,
  disabled_at
)
SELECT
  id,
  slug,
  name,
  role,
  auth_kind,
  secret_hash,
  glyph,
  birthday,
  blurb,
  sort,
  created_at,
  username,
  NULL
FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

CREATE UNIQUE INDEX idx_users_username ON users(username);

-- IF NOT EXISTS keeps a re-run safe: a crash between this script's COMMIT and
-- the runner's _migrations insert replays the whole file on next boot.
CREATE TABLE IF NOT EXISTS module_grants (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, module_id)
);

COMMIT;

PRAGMA foreign_keys = ON;
