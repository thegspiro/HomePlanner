CREATE TABLE IF NOT EXISTS wellness_daily (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day            TEXT NOT NULL,
  sleep_score    INTEGER,
  activity_score INTEGER,
  steps          INTEGER,
  stress         TEXT,
  fetched_at     TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
