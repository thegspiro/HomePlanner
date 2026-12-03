-- Dinner: one line a day (run ISA wall-kit F10, ISC-91 to ISC-94).
--
-- Shared, like the grocery list: one row per house day for the whole family.
-- The line is the family's and durable: past days stay as the record of what
-- the house ate, and every row exports to grocery/dinner.md and comes back
-- through the grocery module's own restore. `via` says whether it was typed on
-- a parent's phone or said to Pat; `set_by` is the person (or the person Pat's
-- token is bound to) who set it. A day with no row has no dinner.

CREATE TABLE grocery_dinners (
  day    TEXT PRIMARY KEY
           CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  dish   TEXT NOT NULL
           CHECK (length(dish) BETWEEN 1 AND 60 AND dish = trim(dish)),
  via    TEXT NOT NULL CHECK (via IN ('phone', 'voice')),
  set_by TEXT NOT NULL REFERENCES users(id),
  set_at TEXT NOT NULL
);
