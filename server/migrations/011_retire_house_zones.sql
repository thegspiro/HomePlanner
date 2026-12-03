-- Retire the former house chore-zone module. Child tables go first so this
-- stays safe with foreign key enforcement enabled on an existing family DB.
-- IF EXISTS also covers fresh installs where the module was never registered.
DROP TABLE IF EXISTS zones_cover;
DROP TABLE IF EXISTS zones_today;
DROP TABLE IF EXISTS zones_lines;
DROP TABLE IF EXISTS zones_keepers;
DROP TABLE IF EXISTS zones_rooms;
DROP TABLE IF EXISTS zones_away;
DROP TABLE IF EXISTS zones_settings;
DROP TABLE IF EXISTS zones_zones;
