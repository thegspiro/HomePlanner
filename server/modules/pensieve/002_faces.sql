-- FACES (run ISA wall-kit F1, ISC-10 to ISC-19, ISC-103).
--
-- One row per family member a parent has set something for: the face the
-- photo library knows them by, and the names an event's title may call them.
-- Ids and the listed names only. The face itself stays in the house Immich and
-- is never stored, exported or committed. Exported as `pensieve/faces.json`.
--
-- A person with no row wears their letter and goes by their first name. A row
-- always says something: a face, or at least one name.
CREATE TABLE pensieve_faces (
  user_id   TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  person_id TEXT CHECK (person_id IS NULL OR (
    length(person_id) = 36
    AND person_id NOT GLOB '*[^0-9a-f-]*'
    AND substr(person_id, 9, 1) = '-' AND substr(person_id, 14, 1) = '-'
    AND substr(person_id, 19, 1) = '-' AND substr(person_id, 24, 1) = '-'
    AND length(replace(person_id, '-', '')) = 32
  )),
  names     TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(names) AND json_type(names) = 'array' AND json_array_length(names) <= 8
  ),
  CHECK (person_id IS NOT NULL OR json_array_length(names) > 0)
);
