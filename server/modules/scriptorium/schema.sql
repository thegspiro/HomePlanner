-- THE SCRIPTORIUM
--
-- The load-bearing idea of this whole project lives in these six tables:
-- `notes` and `cards` are SHARED — one row per verse, for the entire family —
-- while `review_state` is keyed (card_id, user_id), so every person carries an
-- independent schedule over the same material.
--
-- That is precisely what six separate Anki installs cannot do, and why Alex
-- hand-syncs six devices today. Update a verse once and every girl has it,
-- without touching anybody's scheduling.

CREATE TABLE IF NOT EXISTS decks (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  visibility  TEXT NOT NULL DEFAULT 'family',  -- hardcoded 'family' in v1 (ISC-29)
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deck_members (
  deck_id  TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (deck_id, user_id)
);

-- SHARED content. One row per verse for the whole house.
CREATE TABLE IF NOT EXISTS notes (
  id         TEXT PRIMARY KEY,
  deck_id    TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('verse', 'basic')),
  reference  TEXT,                            -- "Psalm 46:10"
  text       TEXT NOT NULL,                   -- the verse, or the answer
  prompt     TEXT,                            -- for 'basic': the question
  masks      TEXT,                            -- JSON [[wordIndex], …] for cloze cards
  source     TEXT,                            -- where the text came from
  visibility TEXT NOT NULL DEFAULT 'family',
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_deck ON notes(deck_id, sort);

-- SHARED. One note fans out to several cards: reference→text, text→reference,
-- and one card per cloze mask.
CREATE TABLE IF NOT EXISTS cards (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  template   TEXT NOT NULL,                   -- 'ref2text' | 'text2ref' | 'cloze:N' | 'basic'
  ord        INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (note_id, template)
);
CREATE INDEX IF NOT EXISTS cards_note ON cards(note_id);

-- PER PERSON. The point of the whole build.
CREATE TABLE IF NOT EXISTS review_state (
  card_id        TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  due            TEXT NOT NULL,
  stability      REAL NOT NULL DEFAULT 0,
  difficulty     REAL NOT NULL DEFAULT 0,
  elapsed_days   REAL NOT NULL DEFAULT 0,
  scheduled_days REAL NOT NULL DEFAULT 0,
  learning_steps INTEGER NOT NULL DEFAULT 0,
  reps           INTEGER NOT NULL DEFAULT 0,
  lapses         INTEGER NOT NULL DEFAULT 0,
  state          INTEGER NOT NULL DEFAULT 0,  -- ts-fsrs State: 0 New 1 Learning 2 Review 3 Relearning
  last_review    TEXT,
  PRIMARY KEY (card_id, user_id)
);
CREATE INDEX IF NOT EXISTS review_state_due ON review_state(user_id, due);

-- The permanent record. Never rewritten, so a schedule can always be rebuilt.
CREATE TABLE IF NOT EXISTS reviews (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id      TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  rating       INTEGER NOT NULL,              -- 1 again, 2 hard, 3 good, 4 easy
  state_before INTEGER NOT NULL,
  due_before   TEXT,
  due_after    TEXT NOT NULL,
  reviewed_at  TEXT NOT NULL,
  duration_ms  INTEGER
);
CREATE INDEX IF NOT EXISTS reviews_user_at ON reviews(user_id, reviewed_at);
