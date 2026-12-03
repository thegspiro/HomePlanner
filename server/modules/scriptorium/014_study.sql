-- THE REMEMBRALL, REBUILT TO BEHAVE LIKE ANKI (Phase 53)
--
-- A second, self-contained card store beside the old one. Every table here is
-- new and named scriptorium_*; this file alters no existing table and writes
-- no existing row. Nothing reads or writes these tables for the family until
-- the switch marker (scriptorium_switch, one row) exists: `studySwitched(db)`
-- in study/state.ts is the only gate.
--
-- The load-bearing idea is the same as the old store's: content is shared
-- (decks, verses, notes, cards: one row for the whole house) and each person
-- carries an independent schedule over it (scriptorium_card_state, keyed card
-- and person). No card_state row means the card is new for that person.
--
-- Deletes never cascade through shared content. decks -> verses -> notes ->
-- cards reference each other without ON DELETE, so no single DELETE can take
-- a card with it; only rows that belong to one parent row (a deck's options,
-- members and person numbers, a note's media list, a card's schedules) go
-- with it. The answer and action records hold no foreign keys at all, as the
-- old `reviews` does not: they are the permanent record and outlive a card.
--
-- Afterwards a column added to scriptorium_answers must also be added to the
-- scriptorium_answers_no_update guard (test/remembrall-schema.test.ts checks
-- that the guard names every column).

-- The marker. Its presence is the switch.
CREATE TABLE scriptorium_switch (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  switched_at     TEXT NOT NULL,
  switched_by     TEXT NOT NULL,
  code_commit     TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  counts          TEXT NOT NULL CHECK (json_valid(counts))
);

-- SHARED. One row per deck.
CREATE TABLE scriptorium_decks (
  id         TEXT PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('verses', 'plain')),
  sort       INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL
);

-- Options live on the deck (ISC-40). One preset per deck in milestone 1.
-- Steps are JSON arrays of minutes.
CREATE TABLE scriptorium_deck_options (
  deck_id           TEXT PRIMARY KEY REFERENCES scriptorium_decks(id) ON DELETE CASCADE,
  preset_name       TEXT NOT NULL,
  new_per_day       INTEGER NOT NULL CHECK (new_per_day >= 0),
  reviews_per_day   INTEGER NOT NULL CHECK (reviews_per_day >= 0),
  learning_steps    TEXT NOT NULL CHECK (json_valid(learning_steps) AND json_type(learning_steps) = 'array'),
  relearning_steps  TEXT NOT NULL CHECK (json_valid(relearning_steps) AND json_type(relearning_steps) = 'array'),
  leech_threshold   INTEGER NOT NULL CHECK (leech_threshold >= 1),
  leech_action      TEXT NOT NULL CHECK (leech_action IN ('tag', 'suspend')),
  desired_retention REAL NOT NULL CHECK (desired_retention > 0 AND desired_retention < 1),
  bury_new          INTEGER NOT NULL CHECK (bury_new IN (0, 1)),
  bury_reviews      INTEGER NOT NULL CHECK (bury_reviews IN (0, 1)),
  bury_interday     INTEGER NOT NULL CHECK (bury_interday IN (0, 1)),
  max_interval_days INTEGER NOT NULL DEFAULT 36500 CHECK (max_interval_days >= 1),
  weights           TEXT CHECK (weights IS NULL OR (json_valid(weights) AND json_type(weights) = 'array')),
  updated_by        TEXT,
  updated_at        TEXT NOT NULL
);

-- Who studies what (ISC-12, ISC-129).
CREATE TABLE scriptorium_deck_members (
  deck_id  TEXT NOT NULL REFERENCES scriptorium_decks(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by TEXT,
  added_at TEXT NOT NULL,
  PRIMARY KEY (deck_id, user_id)
);
CREATE INDEX scriptorium_deck_members_user ON scriptorium_deck_members(user_id);

-- A parent's per-person new-cards number (ISC-44). Empty at the switch (ISC-103).
CREATE TABLE scriptorium_person_limits (
  deck_id     TEXT NOT NULL REFERENCES scriptorium_decks(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  new_per_day INTEGER NOT NULL CHECK (new_per_day >= 0),
  set_by      TEXT,
  set_at      TEXT NOT NULL,
  PRIMARY KEY (deck_id, user_id)
);

-- SHARED. One row per verse in a verses deck. `position` is the verse order,
-- rewritten only by a parent's move (ISC-69); it is deliberately not UNIQUE,
-- so a reorder can rewrite positions row by row. `reference_key` is the
-- normalised reference (Psalms -> Psalm, dashes), one per deck (ISC-50, 104).
-- `waiting` is a built pile not yet saved (ISC-51).
CREATE TABLE scriptorium_verses (
  id            TEXT PRIMARY KEY,
  deck_id       TEXT NOT NULL REFERENCES scriptorium_decks(id),
  reference     TEXT NOT NULL,
  reference_key TEXT NOT NULL,
  text          TEXT NOT NULL,
  position      INTEGER NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('live', 'waiting')),
  source        TEXT,
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  UNIQUE (deck_id, reference_key)
);
CREATE INDEX scriptorium_verses_order ON scriptorium_verses(deck_id, position);

-- SHARED. One row per note. `fields` is JSON (sanitised node trees). A note
-- in a verses deck belongs to a verse and carries its pile kind; a note in a
-- plain deck has neither. `place` is the pile place inside the verse (words,
-- phrases, whole, reversed, meaning: Alex, 2026-11-14 14:00) or the deck
-- position in a plain deck.
CREATE TABLE scriptorium_notes (
  id         TEXT PRIMARY KEY,
  deck_id    TEXT NOT NULL REFERENCES scriptorium_decks(id),
  verse_id   TEXT REFERENCES scriptorium_verses(id),
  kind       TEXT NOT NULL CHECK (kind IN ('basic', 'basic_reversed', 'cloze')),
  fields     TEXT NOT NULL CHECK (json_valid(fields)),
  pile_kind  TEXT CHECK (pile_kind IS NULL OR pile_kind IN ('words', 'phrases', 'whole', 'reversed', 'meaning')),
  place      INTEGER NOT NULL,
  origin     TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  CHECK ((verse_id IS NULL) = (pile_kind IS NULL))
);
CREATE INDEX scriptorium_notes_deck ON scriptorium_notes(deck_id, place);
CREATE INDEX scriptorium_notes_verse ON scriptorium_notes(verse_id, place);

-- Every picture and recording a note's fields reference (ISC-48).
CREATE TABLE scriptorium_note_media (
  note_id  TEXT NOT NULL REFERENCES scriptorium_notes(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL,
  PRIMARY KEY (note_id, media_id)
);
CREATE INDEX scriptorium_note_media_media ON scriptorium_note_media(media_id);

-- SHARED. One row per (note, ord). `empty = 1` is a cloze number an edit
-- removed: not served, not counted, schedules kept; it comes back if the cloze
-- returns. Only an explicit delete removes a card (ISC-96, ISC-121).
CREATE TABLE scriptorium_cards (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL REFERENCES scriptorium_notes(id),
  ord        INTEGER NOT NULL CHECK (ord >= 0),
  empty      INTEGER NOT NULL DEFAULT 0 CHECK (empty IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (note_id, ord)
);

-- PER PERSON. Anki's card state: type 0 new, 1 learning, 2 review,
-- 3 relearning. Learning types are due at an instant, the review type on a
-- family day. No row = new; the switch writes none (ISC-53).
CREATE TABLE scriptorium_card_state (
  card_id         TEXT NOT NULL REFERENCES scriptorium_cards(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type            INTEGER NOT NULL CHECK (type IN (0, 1, 2, 3)),
  due_at          TEXT,
  due_day         TEXT,
  interval_days   INTEGER NOT NULL DEFAULT 0 CHECK (interval_days >= 0),
  stability       REAL,
  difficulty      REAL,
  step            INTEGER NOT NULL DEFAULT 0 CHECK (step >= 0),
  reps            INTEGER NOT NULL DEFAULT 0 CHECK (reps >= 0),
  lapses          INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  last_review_at  TEXT,
  last_review_day TEXT,
  suspended       INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
  buried_on       TEXT,
  buried_kind     TEXT CHECK (buried_kind IS NULL OR buried_kind IN ('manual', 'sibling')),
  leech           INTEGER NOT NULL DEFAULT 0 CHECK (leech IN (0, 1)),
  PRIMARY KEY (card_id, user_id),
  CHECK ((type IN (1, 3)) = (due_at IS NOT NULL)),
  CHECK ((type = 2) = (due_day IS NOT NULL)),
  CHECK ((buried_on IS NULL) = (buried_kind IS NULL))
);
CREATE INDEX scriptorium_card_state_day ON scriptorium_card_state(user_id, type, due_day);
CREATE INDEX scriptorium_card_state_at ON scriptorium_card_state(user_id, type, due_at);

-- THE PERMANENT RECORD of answers after the switch. Append-only: the guards
-- below refuse DELETE, refuse every UPDATE except undone_at NULL -> value, and
-- refuse an INSERT that would REPLACE an existing row (REPLACE deletes without
-- firing delete triggers). `answer_id` is made by the screen (ISC-125);
-- `user_id` is whose card, `by_user` who pressed, `by_actor` the actorRef of
-- the caller (ISC-110).
CREATE TABLE scriptorium_answers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  answer_id        TEXT NOT NULL UNIQUE,
  card_id          TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  by_user          TEXT NOT NULL,
  by_actor         TEXT NOT NULL,
  rating           INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
  type_before      INTEGER NOT NULL CHECK (type_before IN (0, 1, 2, 3)),
  type_after       INTEGER NOT NULL CHECK (type_after IN (0, 1, 2, 3)),
  interval_before  INTEGER NOT NULL,
  interval_after   INTEGER NOT NULL,
  stability_after  REAL NOT NULL,
  difficulty_after REAL NOT NULL,
  due_after        TEXT NOT NULL,
  answered_at      TEXT NOT NULL,
  day              TEXT NOT NULL,
  duration_ms      INTEGER,
  undone_at        TEXT,
  params_id        TEXT
);
CREATE INDEX scriptorium_answers_user_day ON scriptorium_answers(user_id, day);
CREATE INDEX scriptorium_answers_card ON scriptorium_answers(card_id, user_id);

CREATE TRIGGER scriptorium_answers_no_delete BEFORE DELETE ON scriptorium_answers
BEGIN SELECT RAISE(ABORT, 'scriptorium_answers is append-only: an answer is never deleted'); END;

CREATE TRIGGER scriptorium_answers_no_update BEFORE UPDATE ON scriptorium_answers
WHEN NOT (
  OLD.undone_at IS NULL AND NEW.undone_at IS NOT NULL
  AND NEW.id IS OLD.id
  AND NEW.answer_id IS OLD.answer_id
  AND NEW.card_id IS OLD.card_id
  AND NEW.user_id IS OLD.user_id
  AND NEW.by_user IS OLD.by_user
  AND NEW.by_actor IS OLD.by_actor
  AND NEW.rating IS OLD.rating
  AND NEW.type_before IS OLD.type_before
  AND NEW.type_after IS OLD.type_after
  AND NEW.interval_before IS OLD.interval_before
  AND NEW.interval_after IS OLD.interval_after
  AND NEW.stability_after IS OLD.stability_after
  AND NEW.difficulty_after IS OLD.difficulty_after
  AND NEW.due_after IS OLD.due_after
  AND NEW.answered_at IS OLD.answered_at
  AND NEW.day IS OLD.day
  AND NEW.duration_ms IS OLD.duration_ms
  AND NEW.params_id IS OLD.params_id
)
BEGIN SELECT RAISE(ABORT, 'scriptorium_answers is append-only: only undone_at may be set, once'); END;

CREATE TRIGGER scriptorium_answers_no_replace BEFORE INSERT ON scriptorium_answers
WHEN EXISTS (
  SELECT 1 FROM scriptorium_answers
   WHERE answer_id = NEW.answer_id OR (NEW.id IS NOT NULL AND id = NEW.id)
)
BEGIN SELECT RAISE(ABORT, 'scriptorium_answers is append-only: this answer is already recorded'); END;

-- The record of card and deck actions (ISC-130): bury, suspend, forget, set
-- due date, a deck started or stopped, options, a person's number, the order.
CREATE TABLE scriptorium_actions (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   TEXT NOT NULL,
  card_id   TEXT,
  deck_id   TEXT,
  kind      TEXT NOT NULL,
  by_user   TEXT NOT NULL,
  by_actor  TEXT NOT NULL,
  day       TEXT NOT NULL,
  at        TEXT NOT NULL,
  detail    TEXT CHECK (detail IS NULL OR json_valid(detail)),
  undone_at TEXT
);
CREATE INDEX scriptorium_actions_user_day ON scriptorium_actions(user_id, day);

-- THE UNDO STACK, today only, swept at the family day turn-over. Undo
-- restores a stored before-image column for column, never a replay (ISC-106).
-- The two side tables are typed copies of scriptorium_card_state and
-- scriptorium_deck_options: the same columns with the same declared types,
-- nullable, plus `present` (0 = there was no row yet).
CREATE TABLE scriptorium_undo (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('answer', 'action')),
  answer_row INTEGER,
  action_row INTEGER,
  at         TEXT NOT NULL,
  CHECK ((kind = 'answer') = (answer_row IS NOT NULL)),
  CHECK ((kind = 'action') = (action_row IS NOT NULL))
);
CREATE INDEX scriptorium_undo_user ON scriptorium_undo(user_id, day, seq);

CREATE TABLE scriptorium_undo_state (
  seq             INTEGER NOT NULL REFERENCES scriptorium_undo(seq) ON DELETE CASCADE,
  card_id         TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  present         INTEGER NOT NULL CHECK (present IN (0, 1)),
  type            INTEGER,
  due_at          TEXT,
  due_day         TEXT,
  interval_days   INTEGER,
  stability       REAL,
  difficulty      REAL,
  step            INTEGER,
  reps            INTEGER,
  lapses          INTEGER,
  last_review_at  TEXT,
  last_review_day TEXT,
  suspended       INTEGER,
  buried_on       TEXT,
  buried_kind     TEXT,
  leech           INTEGER,
  PRIMARY KEY (seq, card_id, user_id),
  CHECK (present = 1 OR (type IS NULL AND due_at IS NULL AND due_day IS NULL AND interval_days IS NULL
    AND stability IS NULL AND difficulty IS NULL AND step IS NULL AND reps IS NULL AND lapses IS NULL
    AND last_review_at IS NULL AND last_review_day IS NULL AND suspended IS NULL AND buried_on IS NULL
    AND buried_kind IS NULL AND leech IS NULL)),
  CHECK (present = 0 OR (type IS NOT NULL AND interval_days IS NOT NULL AND step IS NOT NULL
    AND reps IS NOT NULL AND lapses IS NOT NULL AND suspended IS NOT NULL AND leech IS NOT NULL))
);

CREATE TABLE scriptorium_undo_options (
  seq               INTEGER NOT NULL REFERENCES scriptorium_undo(seq) ON DELETE CASCADE,
  deck_id           TEXT NOT NULL,
  present           INTEGER NOT NULL CHECK (present IN (0, 1)),
  preset_name       TEXT,
  new_per_day       INTEGER,
  reviews_per_day   INTEGER,
  learning_steps    TEXT,
  relearning_steps  TEXT,
  leech_threshold   INTEGER,
  leech_action      TEXT,
  desired_retention REAL,
  bury_new          INTEGER,
  bury_reviews      INTEGER,
  bury_interday     INTEGER,
  max_interval_days INTEGER,
  weights           TEXT,
  updated_by        TEXT,
  updated_at        TEXT,
  PRIMARY KEY (seq, deck_id),
  CHECK (present = 1 OR (preset_name IS NULL AND new_per_day IS NULL AND reviews_per_day IS NULL
    AND learning_steps IS NULL AND relearning_steps IS NULL AND leech_threshold IS NULL
    AND leech_action IS NULL AND desired_retention IS NULL AND bury_new IS NULL AND bury_reviews IS NULL
    AND bury_interday IS NULL AND max_interval_days IS NULL AND weights IS NULL AND updated_by IS NULL
    AND updated_at IS NULL)),
  CHECK (present = 0 OR (preset_name IS NOT NULL AND new_per_day IS NOT NULL AND reviews_per_day IS NOT NULL
    AND learning_steps IS NOT NULL AND relearning_steps IS NOT NULL AND leech_threshold IS NOT NULL
    AND leech_action IS NOT NULL AND desired_retention IS NOT NULL AND bury_new IS NOT NULL
    AND bury_reviews IS NOT NULL AND bury_interday IS NOT NULL AND max_interval_days IS NOT NULL
    AND updated_at IS NOT NULL))
);

-- One row per (person, family day) her cards were finished, or there was
-- nothing to study (ISC-112, ISC-113). Written once and never deleted: a
-- ticked day stays ticked (ISC-74), an undo does not untick it.
CREATE TABLE scriptorium_finished_days (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('finished', 'nothing_due')),
  answer_row INTEGER,
  at         TEXT NOT NULL,
  PRIMARY KEY (user_id, day),
  CHECK ((kind = 'finished') = (answer_row IS NOT NULL))
);

-- A meaning draft is never a note: approval by a parent creates the meaning
-- note and records it here (ISC-68, ISC-91).
CREATE TABLE scriptorium_meaning_drafts (
  id          TEXT PRIMARY KEY,
  verse_id    TEXT NOT NULL REFERENCES scriptorium_verses(id),
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('draft', 'approved', 'deleted')),
  origin      TEXT NOT NULL,
  drafted_at  TEXT NOT NULL,
  edited_by   TEXT,
  approved_by TEXT,
  approved_at TEXT,
  note_id     TEXT,
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (note_id IS NULL OR status = 'approved')
);
CREATE INDEX scriptorium_meaning_drafts_verse ON scriptorium_meaning_drafts(verse_id, status);

-- What the pile builder proposed and what the parent saved (ISC-62, ISC-63).
CREATE TABLE scriptorium_pile_saves (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  verse_id TEXT NOT NULL,
  built    TEXT NOT NULL CHECK (json_valid(built)),
  saved    TEXT NOT NULL CHECK (json_valid(saved)),
  by_user  TEXT NOT NULL,
  at       TEXT NOT NULL
);
CREATE INDEX scriptorium_pile_saves_verse ON scriptorium_pile_saves(verse_id, id);

-- Derived: fitted weights per (person, deck) from post-switch answers only
-- (ISC-107). The switch leaves it empty; never exported, refit instead.
CREATE TABLE scriptorium_params (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  deck_id          TEXT NOT NULL,
  weights          TEXT NOT NULL CHECK (json_valid(weights) AND json_type(weights) = 'array'),
  first_answer_row INTEGER NOT NULL,
  fitted_at        TEXT NOT NULL
);
CREATE INDEX scriptorium_params_person ON scriptorium_params(user_id, deck_id, fitted_at);
