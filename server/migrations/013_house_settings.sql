-- House-wide settings (HomePlanner, 2026-12-03): one row per setting a
-- household has changed from its default. No row means the default:
--   theme  'wizarding' (default) | 'middle-earth'   the site-wide look and words
--   kids   'on' (default)        | 'off'            the children's features
--
-- Changed at the Keeper's Desk (/admin, House) through PATCH /api/admin/house,
-- which writes an audit row. Exported as house.md only when a row exists, and
-- restored from it (server/house-settings.ts).
--
-- Additive and idempotent. Rollback, with the server stopped:
--   DROP TABLE IF EXISTS house_settings;
--   DELETE FROM _migrations WHERE name = 'core/013_house_settings.sql';
CREATE TABLE IF NOT EXISTS house_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  CHECK (
    (key = 'theme' AND value IN ('wizarding', 'middle-earth'))
    OR (key = 'kids' AND value IN ('on', 'off'))
  )
);
