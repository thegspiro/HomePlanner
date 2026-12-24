-- The AI helper chosen on the Connections page (HomePlanner, 2026-12-24): one row for the
-- house, or none until a parent sets it up. `url` and `model` belong to an AI on the house's
-- own network and are null for Claude, whose key is sealed in `connection_secrets` under
-- `ai:claude`. `questions` is whether it writes study questions; off until turned on.
--
-- Durable: exported as ai-helper.json and restored, without the key.
-- Additive and idempotent. Rollback, with the server stopped:
--   DROP TABLE IF EXISTS ai_helper;
--   DELETE FROM connection_secrets WHERE kind = 'ai';
--   DELETE FROM _migrations WHERE name = 'core/019_ai_helper.sql';
CREATE TABLE IF NOT EXISTS ai_helper (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  provider TEXT NOT NULL CHECK (provider IN ('ollama', 'lm-studio', 'claude')),
  url TEXT,
  model TEXT,
  questions INTEGER NOT NULL DEFAULT 0 CHECK (questions IN (0, 1)),
  set_at TEXT NOT NULL,
  CHECK ((provider = 'claude') = (url IS NULL) AND (provider = 'claude') = (model IS NULL))
);
