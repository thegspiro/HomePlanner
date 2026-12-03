-- Phase 48 (#149, 2026-11-02): two words about each person.
--
-- `pronoun` fills the house prayer's slots: 'her' (her/her) by default, 'him'
-- (him/his) for Alex. `called` is the word the kids call this person by
-- (Alex: Dad, Sam: Mom). It is render-only: applied at the response
-- boundary by the one name seam in server/lib/guests.ts, never written into a
-- name, an audit row, a note, a letter or the export's name fields.
--
-- Both are set at the Keeper's Desk afterwards; the one-time fill below only
-- names the two parents the family already has, and only where nobody has
-- chosen a value yet. A fresh install gets the same words from the seed, and
-- a restore of a pre-Phase-48 export the same fill (PARENT_WORDS in
-- server/lib/person-words.ts; keep the two in step).
ALTER TABLE users ADD COLUMN pronoun TEXT NOT NULL DEFAULT 'her' CHECK (pronoun IN ('her', 'him'));
ALTER TABLE users ADD COLUMN called TEXT;

UPDATE users SET pronoun = 'him' WHERE username = 'alex' AND pronoun = 'her';
UPDATE users SET called = 'Daddy' WHERE username = 'alex' AND called IS NULL;
UPDATE users SET called = 'Mommy' WHERE username = 'sam' AND called IS NULL;
