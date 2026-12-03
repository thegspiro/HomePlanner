CREATE TABLE IF NOT EXISTS bell_seen (
  user_id TEXT NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (user_id, channel)
);
