-- THE VERSE IS THE THING BEING SCHEDULED
--
-- `review_state` schedules a CARD. That was right while a card was a fact, and
-- it is wrong for scripture: a verse Leo has never met is six to nine cards,
-- so the scheduler treats one verse as nine unknown facts, gives each its own
-- 1m/10m retry loop, and serves them back to back. Measured on the family's own
-- export: 102 answers, 63% Again, 78 minutes, across three verses (8/26).
--
-- So the unit of scheduling moves up one level. One row per (verse, person),
-- carrying ONE FSRS schedule and a `level` — which rung of the ladder she has
-- earned. The rungs themselves are computed, never stored: `ladder-order.ts`
-- derives them from the note's own masks, so re-preparing a verse cannot strand
-- a level pointing at a card that no longer exists.
--
-- Verse-note rows are removed from `review_state` by the migration tool, not by
-- this file: their history lives in `reviews` and rebuilds from it, and a
-- DELETE in a schema migration would run before the code that can prove the
-- rebuild worked.

CREATE TABLE IF NOT EXISTS verse_state (
  note_id        TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- Which rung she has earned. 0 = not yet read through; `ladder-order.ts`
  -- owns what each number renders as, and the cap is that ladder's length.
  level          INTEGER NOT NULL DEFAULT 0,

  -- One FSRS schedule for the whole verse, same columns and meanings as
  -- `review_state` so `scheduler.ts` grades both without knowing the
  -- difference.
  due            TEXT NOT NULL,
  stability      REAL NOT NULL DEFAULT 0,
  difficulty     REAL NOT NULL DEFAULT 0,
  elapsed_days   REAL NOT NULL DEFAULT 0,
  scheduled_days REAL NOT NULL DEFAULT 0,
  learning_steps INTEGER NOT NULL DEFAULT 0,
  reps           INTEGER NOT NULL DEFAULT 0,
  lapses         INTEGER NOT NULL DEFAULT 0,
  state          INTEGER NOT NULL DEFAULT 0,  -- 0 New 1 Learning 2 Review 3 Relearning
  last_review    TEXT,

  -- When she first read it whole. The read-through is a rating 0 review, so
  -- this is derivable from the log — kept as a column because "has she met
  -- this verse at all" is asked on every queue build.
  read_at        TEXT,

  -- The family day key of the last answer that counted for FSRS. At most one
  -- per day: three recalls of one verse in one sitting are worth about one
  -- (Karpicke & Bauernschmidt 2011), so the later ones move the ladder and
  -- leave the schedule alone.
  graded_on      TEXT,

  -- Today's sitting. All three reset the moment the family's day changes,
  -- which is why the day key is stored beside them rather than inferred.
  session_day    TEXT,
  climbs         INTEGER NOT NULL DEFAULT 0,   -- rungs gained today, cap 3
  shows          INTEGER NOT NULL DEFAULT 0,   -- prompts today, cap 6
  pending        INTEGER NOT NULL DEFAULT 0,   -- come back later in this sitting

  -- Parking and flagging, per person, same meanings as on a card.
  suspended      INTEGER NOT NULL DEFAULT 0,
  buried_on      TEXT,
  leech          INTEGER NOT NULL DEFAULT 0,
  leech_at       TEXT,

  PRIMARY KEY (note_id, user_id)
);

CREATE INDEX IF NOT EXISTS verse_state_due ON verse_state(user_id, due);
CREATE INDEX IF NOT EXISTS verse_state_leech ON verse_state(user_id, leech);

-- Which rung was on screen. NULL means a row written before this migration,
-- and the grader treats those differently on purpose: back then a Good on the
-- fattest cloze was an answer about a card, not a claim about the ladder.
ALTER TABLE reviews ADD COLUMN level_before INTEGER;

-- How many VERSES a person meets for the first time in a day, as against
-- `new_per_day`, which counts cards — and is why a day's new work was every
-- rung of two or three verses. Three is a design call: no study gives a number
-- for children, and the family's own days say a handful is a sitting.
ALTER TABLE scheduler_prefs
  ADD COLUMN new_verses_per_day INTEGER NOT NULL DEFAULT 3;
