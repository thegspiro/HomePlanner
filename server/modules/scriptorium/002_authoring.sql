-- @no-transaction
--
-- Turn the Scriptorium from a scripture-review appliance into something the
-- family authors in.
--
-- `notes.kind` was CHECK (kind IN ('verse','basic')), and SQLite cannot alter a
-- CHECK constraint — the table has to be rebuilt. The new column carries NO
-- check at all: note types will keep being added, and a constraint that needs a
-- table rebuild every time is a constraint in the wrong place. Validation lives
-- in TypeScript, next to the code that knows what a note type means.

PRAGMA foreign_keys = OFF;

BEGIN;

CREATE TABLE notes_new (
  id         TEXT PRIMARY KEY,
  deck_id    TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,                   -- verse | basic | basic_reversed | cloze
  reference  TEXT,                            -- verse reference, or a title
  text       TEXT NOT NULL,                   -- the back / the cloze source / the verse
  prompt     TEXT,                            -- the front, for basic and basic_reversed
  masks      TEXT,                            -- JSON: derived cloze ordinals
  tags       TEXT,                            -- space separated, Anki style
  media      TEXT,                            -- JSON {front:{image,audio}, back:{image,audio}}
  source     TEXT,
  visibility TEXT NOT NULL DEFAULT 'family',
  sort       INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO notes_new
  (id, deck_id, kind, reference, text, prompt, masks, tags, media, source, visibility, sort, created_by, created_at, updated_at)
SELECT
  id, deck_id, kind, reference, text, prompt, masks, NULL, NULL, source, visibility, sort, NULL, created_at, updated_at
FROM notes;

DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;

CREATE INDEX IF NOT EXISTS notes_deck ON notes(deck_id, sort);
CREATE INDEX IF NOT EXISTS notes_kind ON notes(kind);

-- Who made the deck. Recorded for display and to auto-enrol the creator —
-- never consulted to decide whether a write is allowed. A shared pool has no
-- owner. (ISC-79)
ALTER TABLE decks ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;

-- Parking a card without deleting it, the way Anki suspends.
ALTER TABLE review_state ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0;

COMMIT;

PRAGMA foreign_keys = ON;
