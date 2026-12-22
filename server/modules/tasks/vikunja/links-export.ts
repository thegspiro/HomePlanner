/** The pairs' part of `tasks/vikunja.json`: written with people by name, and read back. */
import type { DB } from '../../../db.ts';
import { exactKeys, validIso } from '../../../lib/restore.ts';
import { validTaskDay } from '../rules.ts';
import { vikunjaId } from './client.ts';

type Row = { server: string; vikunja_id: number; project_id: number; task_id: string; user_id: string | null; state: string; agreed: string; due_at: string | null; local_at: string | null; changed_at: string };
const KEYS = ['server', 'vikunja_id', 'project_id', 'task_id', 'user_id', 'state', 'agreed', 'due_at', 'local_at', 'changed_at'];
const STATES = ['open', 'done', 'away', 'removed', 'kept'];

export function exportLinks(db: DB, name: (id: string) => string): Record<string, unknown>[] {
  return db.query<Row, []>('SELECT * FROM tasks_vikunja_links ORDER BY server, vikunja_id').all().map((row) => {
    const agreed = JSON.parse(row.agreed) as { who: string[] };
    return { ...row, user_id: row.user_id === null ? null : name(row.user_id), agreed: { ...agreed, who: agreed.who.map(name) } };
  });
}

/** Puts one pair back; false when it is malformed or names a task that is not in the export. */
export function restoreLink(db: DB, value: unknown, person: (value: unknown) => string | null | undefined): boolean {
  const instant = (v: unknown): v is string | null => v === null || (typeof v === 'string' && !Number.isNaN(Date.parse(v)));
  if (!value || typeof value !== 'object' || Array.isArray(value) || !exactKeys(value as Record<string, unknown>, KEYS)) return false;
  const r = value as Record<string, unknown>;
  const agreed = r.agreed as Record<string, unknown> | null;
  if (typeof r.server !== 'string' || !/^vikunja_[A-Za-z0-9_-]{1,64}$/.test(r.server) || !vikunjaId(r.vikunja_id) || !vikunjaId(r.project_id) || !STATES.includes(String(r.state))
    || !instant(r.due_at) || !instant(r.local_at) || !validIso(r.changed_at)
    || typeof r.task_id !== 'string' || !db.query('SELECT 1 FROM tasks_tasks WHERE id = ?').get(r.task_id)
    || db.query('SELECT 1 FROM tasks_vikunja_links WHERE server = ? AND vikunja_id = ?').get(r.server, r.vikunja_id)
    || !agreed || typeof agreed !== 'object' || !exactKeys(agreed, ['name', 'date', 'done', 'who']) || typeof agreed.name !== 'string' || typeof agreed.done !== 'boolean'
    || !(agreed.date === null || validTaskDay(agreed.date)) || !Array.isArray(agreed.who)) return false;
  const who = agreed.who.map(person);
  const user = r.user_id === null ? null : person(r.user_id);
  if (!who.every((id): id is string => !!id) || user === undefined || (r.user_id !== null && !user)) return false;
  if (db.query("SELECT 1 FROM tasks_vikunja_links WHERE server = ? AND task_id = ? AND COALESCE(user_id, '') = COALESCE(?, '')").get(r.server, r.task_id, user)) return false;
  db.query('INSERT INTO tasks_vikunja_links (server, vikunja_id, project_id, task_id, user_id, state, agreed, due_at, local_at, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(r.server, r.vikunja_id, r.project_id, r.task_id, user, String(r.state), JSON.stringify({ name: agreed.name, date: agreed.date, done: agreed.done, who }), r.due_at, r.local_at, r.changed_at);
  return true;
}
