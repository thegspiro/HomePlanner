-- THE SCHEDULER, PHASE 2
--
-- Anki keeps one collection per person, so its scheduling options live on a
-- deck preset. We keep six people in one database, so ours live on the PERSON —
-- which is the thing Anki structurally cannot do, and the reason this table
-- exists at all. Maya and Nora study the same verses and are not the same
-- learner.

-- Every parameter fit, kept forever, adopted or not.
--
-- Two reasons this is a table and not a column. First, "is the scheduler
-- actually working" is answerable only against a history of fits and their
-- measured error. Second, a review graded under one set of weights and replayed
-- under another does not reproduce — so a review row names the weights that
-- were in force when it happened, and exact replay (ISC-81) survives
-- optimisation.
CREATE TABLE IF NOT EXISTS scheduler_params (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weights        TEXT NOT NULL,               -- JSON number[21], FSRS-6
  reviews        INTEGER NOT NULL,            -- how much history it was fit on
  log_loss       REAL,                        -- held-out, these weights
  log_loss_stock REAL,                        -- held-out, stock weights, same data
  rmse           REAL,
  rmse_stock     REAL,
  adopted        INTEGER NOT NULL DEFAULT 0,  -- did it beat stock and get used
  note           TEXT,                        -- why not, when it did not
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scheduler_params_user ON scheduler_params(user_id, created_at);

CREATE TABLE IF NOT EXISTS scheduler_prefs (
  user_id             TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  desired_retention   REAL    NOT NULL DEFAULT 0.9,
  new_per_day         INTEGER NOT NULL DEFAULT 12,
  -- Reviews were uncapped, which is how a fortnight away turns into a wall and
  -- a child stops opening the app.
  max_reviews_per_day INTEGER NOT NULL DEFAULT 60,
  -- Seven load levels, Sunday first: 0 normal, 1 reduced, 2 minimum. All
  -- normal by default — Alex's call, 2026-07-27. In this house Sunday may be
  -- the heaviest scripture day rather than the lightest, so the machinery is
  -- built and the assumption is not.
  easy_days           TEXT    NOT NULL DEFAULT '[0,0,0,0,0,0,0]',
  leech_threshold     INTEGER NOT NULL DEFAULT 8,
  params_id           TEXT REFERENCES scheduler_params(id) ON DELETE SET NULL,
  updated_at          TEXT    NOT NULL
);

-- Burying. A day key in the family's timezone, not a timestamp: a card buried
-- on Monday is available again the moment the family's Tuesday starts, which is
-- what "until tomorrow" means to a person and takes no clock arithmetic.
ALTER TABLE review_state ADD COLUMN buried_on TEXT;

-- A card failed over and over. Flagged, never hidden — Alex's call: the
-- grown-ups get told and sit down with her. A verse must not silently leave a
-- child's rotation.
ALTER TABLE review_state ADD COLUMN leech INTEGER NOT NULL DEFAULT 0;
ALTER TABLE review_state ADD COLUMN leech_at TEXT;

CREATE INDEX IF NOT EXISTS review_state_leech ON review_state(user_id, leech);

-- Undo does NOT delete. `reviews` is documented as the permanent record that a
-- schedule rebuilds from, and a log you erase from is not that. An undone
-- answer is marked, skipped by replay, and still readable in 2036.
ALTER TABLE reviews ADD COLUMN undone_at TEXT;

-- Which weights were in force. NULL means stock FSRS-6.
ALTER TABLE reviews ADD COLUMN params_id TEXT;
