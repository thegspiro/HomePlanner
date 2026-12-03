-- The Burrow — core platform tables.
-- Modules bring their own migrations; nothing module-specific belongs in here.

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  auth_kind   TEXT NOT NULL CHECK (auth_kind IN ('password', 'pin')),
  secret_hash TEXT,                      -- argon2id; NULL until a secret is set
  glyph       TEXT NOT NULL,             -- the avatar on the picker
  birthday    TEXT,                      -- YYYY-MM-DD, NULL when genuinely unknown
  blurb       TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,           -- sha256 of the cookie value, never the value itself
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- Rate limiting for the PIN path. Four digits is 10,000 guesses; without this
-- table that space is walkable in under a minute.
CREATE TABLE IF NOT EXISTS login_attempts (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  ip      TEXT,
  ok      INTEGER NOT NULL,
  at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS login_attempts_user_at ON login_attempts(user_id, at);
CREATE INDEX IF NOT EXISTS login_attempts_ip_at ON login_attempts(ip, at);

-- Agents reach the same API the UI does. A token carries scopes and nothing else.
CREATE TABLE IF NOT EXISTS agent_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scopes       TEXT NOT NULL,            -- space-separated
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  actor  TEXT NOT NULL,                  -- user:<id> | agent:<id> | system
  action TEXT NOT NULL,
  target TEXT,
  meta   TEXT                            -- JSON
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
