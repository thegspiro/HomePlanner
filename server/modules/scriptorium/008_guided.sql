-- Additive only. Activation is remembered once, independently of mode toggles.
ALTER TABLE scheduler_prefs ADD COLUMN guided_learning INTEGER NOT NULL DEFAULT 0 CHECK (guided_learning IN (0,1));
ALTER TABLE scheduler_prefs ADD COLUMN guided_minutes INTEGER NOT NULL DEFAULT 10 CHECK (guided_minutes BETWEEN 1 AND 60);
ALTER TABLE scheduler_prefs ADD COLUMN guided_activated_at TEXT;
ALTER TABLE reviews ADD COLUMN guided_recall INTEGER CHECK (guided_recall IS NULL OR guided_recall = 1);

CREATE TABLE guided_sessions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  last_answer_revision INTEGER,
  attempt_ordinal INTEGER NOT NULL DEFAULT 0,
  last_attempt_json TEXT,
  current_json TEXT,
  finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0,1))
);
CREATE TABLE guided_passages (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  word_sequence TEXT NOT NULL,
  -- Phase 1 passage fields and its SPARSE target map; no token/chunk layout is stored.
  progress_json TEXT NOT NULL,
  PRIMARY KEY (user_id,note_id)
);
CREATE TABLE guided_days (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  spent_ms INTEGER NOT NULL DEFAULT 0 CHECK (spent_ms >= 0),
  recall_ms INTEGER NOT NULL DEFAULT 0 CHECK (recall_ms >= 0),
  new_passages_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (user_id,day)
);
CREATE TABLE guided_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Deliberately logical references, like orphaned reviews: deleting a note
  -- or person must never erase or rewrite the permanent evidence. Phase 2b
  -- appends an undo event, with undo_of pointing at its original answer.
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'answer' CHECK (kind IN ('answer','undo')),
  undo_of INTEGER REFERENCES guided_events(id),
  answered_at TEXT NOT NULL,
  spent_ms INTEGER NOT NULL CHECK (spent_ms >= 0 AND spent_ms <= 90000),
  review_id INTEGER,
  delta_json TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  UNIQUE (user_id,idempotency_key)
);
CREATE TRIGGER guided_events_no_update BEFORE UPDATE ON guided_events
BEGIN SELECT RAISE(ABORT,'guided events are append-only'); END;
CREATE TRIGGER guided_events_no_delete BEFORE DELETE ON guided_events
BEGIN SELECT RAISE(ABORT,'guided events are append-only'); END;
