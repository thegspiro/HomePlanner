-- Where the house's weather is read for when Home Assistant gives none (HomePlanner,
-- 2026-12-31): one row for the house, or none until a parent sets it on the Connections
-- page. `name` is the town as the page shows it; the position is kept to two decimals
-- (about a kilometre), which is all that is ever sent to the weather service.
--
-- Durable: exported as weather-place.json and restored.
-- Additive and idempotent. Rollback, with the server stopped:
--   DROP TABLE IF EXISTS weather_place;
--   DELETE FROM _migrations WHERE name = 'core/022_weather_place.sql';
CREATE TABLE IF NOT EXISTS weather_place (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  unit TEXT NOT NULL CHECK (unit IN ('F', 'C')),
  set_at TEXT NOT NULL
);
