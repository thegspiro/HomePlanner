-- WHO IS WHO, AND EACH FACE, PER IMMICH SERVER.
--
-- Rebuilds `pensieve_people` (001 keyed it by `person_id` alone) so a family
-- member can be linked to a person on each server ("Maya" on both), keyed by
-- `(server, person_id)`. The rows a house already has become server
-- `primary`'s, every column kept. SQLite cannot change a primary key in place,
-- so: create, copy, drop, rename. `mapping.ts` runs this file only while the
-- table has no `server` column, so it is safe to run again. Nothing
-- references this table. `pensieve_faces` gains its column in place there
-- (`ALTER TABLE ... ADD COLUMN`), under the same guard.
CREATE TABLE pensieve_people_new (
  server      TEXT NOT NULL DEFAULT 'primary',
  person_id   TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id),
  immich_name TEXT NOT NULL,
  PRIMARY KEY (server, person_id)
);
INSERT INTO pensieve_people_new (server, person_id, user_id, immich_name)
  SELECT 'primary', person_id, user_id, immich_name FROM pensieve_people;
DROP TABLE pensieve_people;
ALTER TABLE pensieve_people_new RENAME TO pensieve_people;
