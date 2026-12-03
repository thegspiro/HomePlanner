-- Durable control state; absence is off. Restored only after frozen history.
CREATE TABLE anki_switch (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  state TEXT NOT NULL CHECK(state IN ('off','switching','on')),
  updated_at TEXT NOT NULL
);
