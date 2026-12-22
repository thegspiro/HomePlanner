-- WHICH TASK HERE IS WHICH TASK IN VIKUNJA (docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md).
--
-- One row per Vikunja task that has a task here. `agreed` is what both sides last held in common, so a change is
-- whichever side differs from it. Durable: without it a restore would bring every Vikunja task in a second time.
-- Exported in `tasks/vikunja.json`.
--
-- ROLLBACK (keeps every task; they stop following Vikunja):
--   DROP TABLE IF EXISTS tasks_vikunja_links;
--   DELETE FROM _migrations WHERE name = 'tasks/007_vikunja_links.sql';
CREATE TABLE IF NOT EXISTS tasks_vikunja_links (
  -- the Vikunja (tasks_vikunja.server) and the task's id there
  server     TEXT NOT NULL,
  vikunja_id INTEGER NOT NULL CHECK (typeof(vikunja_id) = 'integer' AND vikunja_id > 0),
  project_id INTEGER NOT NULL CHECK (typeof(project_id) = 'integer' AND project_id > 0),
  task_id    TEXT NOT NULL REFERENCES tasks_tasks(id),
  -- NULL for a task that came from Vikunja; for one copied there, whose copy it is
  user_id    TEXT REFERENCES users(id),
  -- open: both sides follow it · done: finished on both · away: archived here because it left the ticked projects ·
  -- removed: archived here by a person · kept: changed here, and Vikunja will not take the change
  state      TEXT NOT NULL CHECK (state IN ('open', 'done', 'away', 'removed', 'kept')),
  -- {"name","date","done","who"}: date is YYYY-MM-DD or null, who the people here Vikunja gave it to
  agreed     TEXT NOT NULL CHECK (json_valid(agreed)),
  -- Vikunja's own due instant, kept for its time of day; NULL with no date
  due_at     TEXT,
  -- when it was last changed here and Vikunja has not been told; NULL when it has
  local_at   TEXT,
  changed_at TEXT NOT NULL,
  PRIMARY KEY (server, vikunja_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_vikunja_links_task ON tasks_vikunja_links (server, task_id, COALESCE(user_id, ''));
CREATE INDEX IF NOT EXISTS tasks_vikunja_links_open ON tasks_vikunja_links (server, state);
