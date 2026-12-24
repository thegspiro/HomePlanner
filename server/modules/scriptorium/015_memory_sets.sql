-- WHAT WE MEMORIZE (sets.ts). SHARED: one row per set of decks, for the house.
--
-- `active`: its decks reach practice, the wall and the counts. `paused_at`: when
-- it last went out of use, so its due dates can be moved on when it comes back.
-- `stocked`: its starter pieces have been written, so they never are again.
CREATE TABLE memory_sets (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  one        TEXT NOT NULL,                    -- the word for one piece: "verse"
  sort       INTEGER NOT NULL,
  active     INTEGER NOT NULL CHECK (active IN (0, 1)),
  paused_at  TEXT,
  stocked    INTEGER NOT NULL CHECK (stocked IN (0, 1)),
  CHECK (active = 0 OR paused_at IS NULL)
);
INSERT INTO memory_sets (id, name, one, sort, active, stocked) VALUES
  ('verses', 'Bible verses', 'verse', 0, 1, 1),
  ('poems', 'Poems and famous lines', 'line', 1, 0, 0);

-- Every deck so far was made while Bible verses were all there was.
ALTER TABLE decks ADD COLUMN set_id TEXT NOT NULL DEFAULT 'verses';
