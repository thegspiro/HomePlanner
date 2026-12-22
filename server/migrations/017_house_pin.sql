-- @no-transaction
-- The kitchen wall's PIN switch (HomePlanner, 2026-12-22): house_settings takes one
-- more key. No row means the default, as before:
--   pin   'on' (default) | 'off'   whether ticking a task on the wall asks for a PIN
-- It counts only while the kids switch is off (server/lib/kids.ts, wallPinOff).
--
-- SQLite cannot widen a CHECK in place, so the table is rebuilt with every row kept.
-- Rollback, with the server stopped: the same rebuild with the CHECK of
-- 013_house_settings.sql, copying rows WHERE key <> 'pin', then
--   DELETE FROM _migrations WHERE name = 'core/017_house_pin.sql';
BEGIN IMMEDIATE;
DROP TABLE IF EXISTS house_settings_new;
CREATE TABLE house_settings_new (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  CHECK (
    (key = 'theme' AND value IN ('wizarding', 'middle-earth'))
    OR (key = 'kids' AND value IN ('on', 'off'))
    OR (key = 'pin' AND value IN ('on', 'off'))
  )
);
INSERT INTO house_settings_new (key, value) SELECT key, value FROM house_settings;
DROP TABLE house_settings;
ALTER TABLE house_settings_new RENAME TO house_settings;
COMMIT;
