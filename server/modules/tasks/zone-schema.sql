-- Zone Mode (Phase 48): a timed whole-house zones sprint inside Tasks.
-- The clock lives here so a restart resumes the same session; checks stay
-- ordinary tasks_events marks, so nothing done during a session is lost.
CREATE TABLE tasks_zone_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  minutes INTEGER NOT NULL CHECK(minutes BETWEEN 5 AND 120),
  music TEXT,
  lines TEXT NOT NULL CHECK(json_valid(lines)),
  updated_at TEXT NOT NULL
);
CREATE TABLE tasks_zone_sessions (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  part TEXT NOT NULL CHECK(part IN ('morning','evening','anytime')),
  minutes INTEGER NOT NULL CHECK(minutes BETWEEN 5 AND 120),
  music TEXT,
  round INTEGER NOT NULL CHECK(round >= 0),
  started_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  started_by TEXT REFERENCES users(id),
  started_label TEXT NOT NULL,
  via TEXT NOT NULL CHECK(via IN ('home','wall','voice','agent')),
  ended_at TEXT,
  outcome TEXT CHECK(outcome IN ('swept','buzzer','stopped')),
  ended_by TEXT REFERENCES users(id),
  ended_label TEXT,
  ended_via TEXT CHECK(ended_via IN ('home','wall','voice','agent','mark','clock')),
  house_lights TEXT NOT NULL CHECK(house_lights IN ('ok','failed','off')),
  house_voice TEXT NOT NULL CHECK(house_voice IN ('ok','failed','off')),
  house_music TEXT NOT NULL CHECK(house_music IN ('ok','failed','off')),
  CHECK((ended_at IS NULL) = (outcome IS NULL))
);
-- At most one running session in the house.
CREATE UNIQUE INDEX tasks_zone_one_running ON tasks_zone_sessions((ended_at IS NULL)) WHERE ended_at IS NULL;
CREATE TABLE tasks_zone_girls (
  session_id TEXT NOT NULL REFERENCES tasks_zone_sessions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  finished_at TEXT,
  PRIMARY KEY(session_id, user_id)
);
-- One row per moment ever claimed: the key is what makes each moment fire once.
CREATE TABLE tasks_zone_moments (
  session_id TEXT NOT NULL REFERENCES tasks_zone_sessions(id),
  key TEXT NOT NULL,
  cue TEXT NOT NULL CHECK(cue IN ('start','finished','fifteen','five','one','sweep','buzzer','extend','stop','restart')),
  due_at TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('pending','ok','failed','off','skipped','folded')),
  PRIMARY KEY(session_id, key)
);
