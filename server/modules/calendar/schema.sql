-- The Calendar: a READ-ONLY mirror of two Google calendars.
--
-- Nothing here is family content. Every row is a copy of something Google holds
-- and can hand back on the next sync, which is why both tables are named in
-- `NOT_IN_THE_EXPORT` — a durable export of Alex's work titles would put his
-- business day in a git repository forever, and re-syncing costs one HTTP call.

CREATE TABLE calendar_feeds (
  -- 'family' is the shared house calendar; 'work' is bound to one person.
  id TEXT PRIMARY KEY CHECK (id IN ('family', 'work')),
  person_id TEXT REFERENCES users(id),
  label TEXT NOT NULL,
  account_email TEXT,
  state TEXT NOT NULL
    CHECK (state IN ('not_connected', 'connected', 'disconnected', 'paused')),
  last_synced_at TEXT,
  last_error TEXT,
  paused_at TEXT,
  -- Backoff bookkeeping. Deliberately NOT part of the shared contract: the
  -- family sees `stale`, the Keeper sees `last_error`, and neither the grid nor
  -- the Keeper's desk has any use for the arithmetic behind a retry.
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE calendar_events (
  -- `${feed}:${googleEventId}` — the same instance seen from two feeds is two
  -- rows, because a family invitation that also lands on the work calendar is
  -- genuinely two entries in two places.
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES calendar_feeds(id),
  title TEXT NOT NULL,
  location TEXT,
  all_day INTEGER NOT NULL CHECK (all_day IN (0, 1)),
  -- Timed events carry epoch-ms instants; all-day events carry calendar dates,
  -- with `end_date` EXCLUSIVE exactly as Google sends it. Never both, and the
  -- CHECK below is what stops a half-populated row from reading as either.
  start_at INTEGER,
  end_at INTEGER,
  start_date TEXT,
  end_date TEXT,
  updated_at TEXT NOT NULL,
  CHECK (
    (all_day = 1
       AND start_date IS NOT NULL AND end_date IS NOT NULL
       AND start_at IS NULL AND end_at IS NULL)
    OR
    (all_day = 0
       AND start_at IS NOT NULL AND end_at IS NOT NULL
       AND start_date IS NULL AND end_date IS NULL)
  )
);

-- The range query asks two questions: which timed events overlap an instant
-- window, and which all-day events overlap a date window.
CREATE INDEX calendar_events_timed ON calendar_events (start_at, end_at);
CREATE INDEX calendar_events_all_day ON calendar_events (start_date, end_date);
-- Pause clears one feed's rows; a sync replaces one feed's whole window.
CREATE INDEX calendar_events_feed ON calendar_events (feed_id, start_at);
