-- The family's note board on the kitchen wall (run ISA wall-kit F6,
-- ISC-52 to ISC-58, ISC-115, ISC-116). One shared note, written with a finger at the
-- wall, in the Owlery's ink (D7). It belongs to the house: no row names who wrote it.
--
-- A sheet is the note itself. At most one sheet is 'current' (what the wall shows) and
-- at most one is 'cleared' (the last note cleared, which the wall's Undo or a parent's
-- phone can bring back); note.ts keeps that inside one transaction per write. `rev`
-- grows on every change to the note, so the wall can tell an older answer from a newer.
CREATE TABLE IF NOT EXISTS owlery_note_sheets (
  id         TEXT PRIMARY KEY,
  state      TEXT NOT NULL CHECK (state IN ('current', 'cleared')),
  rev        INTEGER NOT NULL CHECK (rev >= 1),
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cleared_at TEXT,
  clear_op   TEXT,
  CHECK ((state = 'current') = (cleared_at IS NULL)),
  CHECK ((cleared_at IS NULL) = (clear_op IS NULL))
);

-- One line of the note, saved when the finger lifts. `id` is the wall's own, so a save
-- sent twice is one line. `stroke` is Owlery ink with its pen: {"p":[[x,y],...],"c":ink,"w":width}.
CREATE TABLE IF NOT EXISTS owlery_note_strokes (
  id       TEXT PRIMARY KEY,
  sheet    TEXT NOT NULL REFERENCES owlery_note_sheets(id) ON DELETE CASCADE,
  seq      INTEGER NOT NULL CHECK (seq >= 1),
  stroke   TEXT NOT NULL,
  drawn_at TEXT NOT NULL,
  UNIQUE (sheet, seq)
);
