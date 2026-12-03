-- @no-transaction
--
-- Groceries are one shared family list. SQLite cannot narrow the existing
-- state CHECK or remove the store and order columns in place, so the items
-- table is rebuilt while foreign-key enforcement is paused. The transaction
-- keeps the rebuild atomic; the migration runner restores enforcement before
-- returning.

PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

CREATE TABLE grocery_items_new (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  norm_name   TEXT NOT NULL,
  qty_note    TEXT,
  state       TEXT NOT NULL CHECK (state IN ('active', 'done')) DEFAULT 'active',
  added_by    TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL,
  resolved_at TEXT
);

INSERT INTO grocery_items_new (
  id,
  name,
  norm_name,
  qty_note,
  state,
  added_by,
  created_at,
  resolved_at
)
SELECT
  id,
  name,
  norm_name,
  qty_note,
  CASE WHEN state = 'active' THEN 'active' ELSE 'done' END,
  added_by,
  created_at,
  resolved_at
FROM grocery_items;

DROP TABLE grocery_items;
ALTER TABLE grocery_items_new RENAME TO grocery_items;

DROP TABLE grocery_order_lines;
DROP TABLE grocery_switches;
DROP TABLE grocery_staples;
DROP TABLE grocery_orders;
DROP TABLE grocery_stores;

COMMIT;

PRAGMA foreign_keys = ON;
