/** What a task's row says about where it came from. Apart from the sync, because the task model reads it. */
import type { DB } from '../../../db.ts';

/** "Vikunja, Home" for each task that came from Vikunja, by task id. */
export function vikunjaLabels(db: DB): Map<string, string> {
  const rows = db.query<{ task_id: string; title: string | null }, []>(
    `SELECT l.task_id, (SELECT p.title FROM tasks_vikunja v JOIN tasks_vikunja_projects p ON p.user_id = v.user_id
        WHERE v.server = l.server AND p.project_id = l.project_id LIMIT 1) AS title
       FROM tasks_vikunja_links l WHERE l.user_id IS NULL AND l.state IN ('open', 'done')`,
  ).all();
  return new Map(rows.map((r) => [r.task_id, r.title ? `Vikunja, ${r.title}` : 'Vikunja']));
}
