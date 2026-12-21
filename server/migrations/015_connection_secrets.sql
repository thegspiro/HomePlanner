-- Sealed connection keys (HomePlanner, 2026-12-20): API keys a parent enters on
-- the Keeper's Desk (first: the keys of extra Immich servers) instead of .env.
--
-- connection_secrets: one row per stored key, id chosen by the caller (e.g.
-- 'immich:s2'). The key is sealed with AES-256-GCM under a key derived from
-- BURROW_SECRET_KEY (server/secrets.ts): a fresh 96-bit iv per row and the row
-- id as additional data, so a ciphertext moved to another row will not open.
-- key_check fingerprints the master key the row was sealed under, so a changed
-- BURROW_SECRET_KEY reads as 'unreadable' rather than failing a decrypt. The
-- plain key is never stored. Never exported (server/restore-drill.ts
-- NOT_IN_THE_EXPORT): a restore asks a parent to enter the keys again.
--
-- Additive and idempotent. Rollback, with the server stopped:
--   DROP TABLE IF EXISTS connection_secrets;
--   DELETE FROM _migrations WHERE name = 'core/015_connection_secrets.sql';
CREATE TABLE IF NOT EXISTS connection_secrets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  iv BLOB NOT NULL,
  key_check TEXT NOT NULL,
  set_by TEXT NOT NULL REFERENCES users(id),
  set_at TEXT NOT NULL
);
