-- One-tap reactions to a letter: at most one per reader per letter. Its own table, so a letter's row stays as it was
-- sent. `seen_at` is when the letter's writer was shown it; a changed reaction is news again. Which reactions exist is
-- shared/letter-reactions.ts, checked on every write, so adding one needs no migration.
CREATE TABLE IF NOT EXISTS owlery_reactions (
  letter_id  TEXT NOT NULL REFERENCES owlery_letters(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  reaction   TEXT NOT NULL CHECK (length(reaction) BETWEEN 1 AND 40),
  reacted_at TEXT NOT NULL,
  seen_at    TEXT,
  PRIMARY KEY (letter_id, user_id)
);
