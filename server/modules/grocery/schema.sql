-- Groceries: one shared household intake, with ordering authority per person.

CREATE TABLE grocery_stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  norm_name TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL,
  archived_at TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE grocery_orders (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES grocery_stores(id),
  ordered_by TEXT NOT NULL REFERENCES users(id),
  ordered_at TEXT NOT NULL
);

CREATE TABLE grocery_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  norm_name TEXT NOT NULL,
  qty_note TEXT,
  store_id TEXT REFERENCES grocery_stores(id),
  state TEXT NOT NULL CHECK (state IN ('active', 'ordered', 'dismissed')) DEFAULT 'active',
  added_by TEXT REFERENCES users(id),
  order_id TEXT REFERENCES grocery_orders(id),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE grocery_item_requests (
  item_id TEXT NOT NULL REFERENCES grocery_items(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, user_id)
);

CREATE TABLE grocery_staples (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES grocery_stores(id),
  name TEXT NOT NULL,
  norm_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'live')),
  proposed_by TEXT REFERENCES users(id),
  promoted_by TEXT REFERENCES users(id),
  position INTEGER,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (store_id, norm_name)
);

CREATE TABLE grocery_order_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES grocery_orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('need', 'staple')),
  name TEXT NOT NULL,
  norm_name TEXT NOT NULL,
  item_id TEXT REFERENCES grocery_items(id),
  staple_id TEXT REFERENCES grocery_staples(id)
);

CREATE TABLE grocery_switches (
  user_id TEXT NOT NULL REFERENCES users(id),
  feature TEXT NOT NULL CHECK (feature IN ('order')),
  enabled INTEGER NOT NULL DEFAULT 0,
  set_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, feature)
);
