-- Zone Mode (Phase 48, F6): the house lock. ONE lock for the whole house, held
-- on the session that took it: the TV and the girls' computers stay locked from
-- the start until the zones are done or a parent ends it. Home Assistant decides
-- how each device locks; this row decides whether the house is locked.
ALTER TABLE tasks_zone_sessions ADD COLUMN lock_state TEXT CHECK(lock_state IN ('locked','lifted'));
ALTER TABLE tasks_zone_sessions ADD COLUMN locked_at TEXT;
ALTER TABLE tasks_zone_sessions ADD COLUMN lock_lifted_at TEXT;
ALTER TABLE tasks_zone_sessions ADD COLUMN lock_reason TEXT CHECK(lock_reason IN ('swept','all_done','stopped','parent','superseded'));
ALTER TABLE tasks_zone_sessions ADD COLUMN lock_lifted_by TEXT REFERENCES users(id);
ALTER TABLE tasks_zone_sessions ADD COLUMN lock_lifted_label TEXT;
-- At most one locked session in the house: a new session takes the lock over.
CREATE UNIQUE INDEX tasks_zone_one_locked ON tasks_zone_sessions(lock_state) WHERE lock_state = 'locked';
-- The lock and unlock cues are moments like the others, so the cue CHECK is
-- widened; SQLite changes a CHECK only by rebuilding the table. Nothing
-- references this table, and every row is copied as it was.
CREATE TABLE tasks_zone_moments_next (
  session_id TEXT NOT NULL REFERENCES tasks_zone_sessions(id),
  key TEXT NOT NULL,
  cue TEXT NOT NULL CHECK(cue IN ('start','finished','fifteen','five','one','sweep','buzzer','extend','stop','restart','lock','unlock')),
  due_at TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('pending','ok','failed','off','skipped','folded')),
  PRIMARY KEY(session_id, key)
);
INSERT INTO tasks_zone_moments_next(session_id,key,cue,due_at,result) SELECT session_id,key,cue,due_at,result FROM tasks_zone_moments;
DROP TABLE tasks_zone_moments;
ALTER TABLE tasks_zone_moments_next RENAME TO tasks_zone_moments;
