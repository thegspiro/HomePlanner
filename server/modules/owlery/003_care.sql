-- Owl care (2026-08-23). A separate table, never columns on owlery_owls: the owl row is
-- identity (written at claim and by the Keeper's cosmetic edit); care is state a girl
-- writes many times a week. No row = the owl has never been cared for, which is the honest
-- encoding of "resting". No clock lives here: hungry/ruffled are DERIVED from the owl's own
-- letters at read time.
CREATE TABLE IF NOT EXISTS owlery_care (
  user_id    TEXT PRIMARY KEY REFERENCES owlery_owls(user_id),
  fed_at     TEXT,
  preened_at TEXT,
  feeds      INTEGER NOT NULL DEFAULT 0,
  preens     INTEGER NOT NULL DEFAULT 0
);
