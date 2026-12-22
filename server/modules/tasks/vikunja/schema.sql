-- EACH ADULT'S OWN VIKUNJA (docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md).
--
-- One connection a person at most: where their Vikunja is, which account the
-- token signed in as, and the project their new tasks go to. The token is not
-- here: it is sealed in `connection_secrets` under `vikunja:<user_id>`.
-- `tasks_vikunja_projects` holds only the projects they ticked, with the title
-- as last read. Durable: exported as `tasks/vikunja.json` (no token) and
-- restored by Tasks' own restore, which then asks for the token again.
--
-- ROLLBACK (removes the connections, no task):
--   DROP TABLE IF EXISTS tasks_vikunja_projects;
--   DROP TABLE IF EXISTS tasks_vikunja;
--   DELETE FROM connection_secrets WHERE kind = 'vikunja';
--   DELETE FROM _migrations WHERE name = 'tasks/006_vikunja.sql';
CREATE TABLE IF NOT EXISTS tasks_vikunja (
  user_id     TEXT PRIMARY KEY REFERENCES users(id),
  url         TEXT NOT NULL,
  -- which Vikunja this is, whatever address reaches it: two addresses of one server share it (connection.ts serverFor)
  server      TEXT NOT NULL,
  account_id  INTEGER NOT NULL CHECK (typeof(account_id) = 'integer' AND account_id > 0),
  account     TEXT NOT NULL,
  -- one of their ticked projects, or NULL while none they can write to is ticked
  new_project INTEGER CHECK (new_project IS NULL OR (typeof(new_project) = 'integer' AND new_project > 0)),
  set_by      TEXT NOT NULL REFERENCES users(id),
  set_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks_vikunja_projects (
  user_id    TEXT NOT NULL REFERENCES tasks_vikunja(user_id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL CHECK (typeof(project_id) = 'integer' AND project_id > 0),
  title      TEXT NOT NULL,
  -- when Vikunja made it: with the id, it tells one server from another
  created    TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id)
);
