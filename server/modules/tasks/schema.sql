-- The replacement is intentional; no Chore Chart state is carried forward.
DROP TABLE IF EXISTS chores_assignments;
DROP TABLE IF EXISTS chores_rotations;
DROP TABLE IF EXISTS chores_ticks;
DROP TABLE IF EXISTS chores_jobs;
DROP TABLE IF EXISTS chores_switches;
DROP TABLE IF EXISTS chores_chores;

CREATE TABLE tasks_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  picture TEXT NOT NULL,
  parts INTEGER NOT NULL CHECK(parts BETWEEN 0 AND 7),
  rule TEXT NOT NULL CHECK(json_valid(rule)),
  anchor TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('each','turns')),
  who TEXT NOT NULL CHECK(json_valid(who)),
  steps TEXT NOT NULL CHECK(json_valid(steps)),
  habit INTEGER NOT NULL CHECK(habit IN (0,1)),
  worth REAL,
  turn_anchor TEXT NOT NULL,
  turn_offset INTEGER NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL
);
-- Day-effective definitions prevent a roster/rule edit from rewriting past duty.
CREATE TABLE tasks_versions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks_tasks(id),
  day TEXT NOT NULL,
  definition TEXT NOT NULL CHECK(json_valid(definition))
);
-- All mark, step and send-back decisions share an ordering, even at identical timestamps.
CREATE TABLE tasks_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks_tasks(id),
  version_seq INTEGER NOT NULL REFERENCES tasks_versions(seq),
  user_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,
  part TEXT NOT NULL CHECK(part IN ('anytime','morning','afternoon','evening')),
  kind TEXT NOT NULL CHECK(kind IN ('mark','step','send_back')),
  step_id TEXT,
  done INTEGER NOT NULL CHECK(done IN (0,1)),
  note TEXT,
  by_person TEXT NOT NULL REFERENCES users(id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX tasks_events_occurrence ON tasks_events(task_id,user_id,day,part,seq);
CREATE TABLE tasks_pardons (
  task_id TEXT NOT NULL REFERENCES tasks_tasks(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,
  by_person TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  PRIMARY KEY(task_id,user_id,day)
);
CREATE TABLE tasks_people (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  read_aloud INTEGER NOT NULL CHECK(read_aloud IN (0,1))
);
CREATE TABLE tasks_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE tasks_pins (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  pin_hash TEXT NOT NULL
);
CREATE TABLE tasks_pin_attempts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  failures INTEGER NOT NULL,
  wait_until INTEGER NOT NULL
);
CREATE TABLE tasks_wall_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  by_person TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent INTEGER NOT NULL CHECK(parent IN (0,1)),
  expires_at INTEGER NOT NULL
);
