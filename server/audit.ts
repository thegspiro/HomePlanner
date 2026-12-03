import type { DB } from './db.ts';
import type { Actor } from './auth.ts';
import { actorRef, actorVia } from './actor.ts';
import { now } from './lib/ids.ts';

/**
 * Every mutation leaves a row here (ISC-45). Reads do not — the log is for
 * answering "who changed this", and drowning that in page views defeats it.
 */
export function audit(
  db: DB,
  actor: Actor,
  action: string,
  target: string | null,
  meta?: Record<string, unknown>,
): void {
  db.query(
    'INSERT INTO audit_log (at, actor, action, target, meta, via) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(now(), actorRef(actor), action, target, meta ? JSON.stringify(meta) : null, actorVia(actor));
}

export type AuditRow = {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  meta: string | null;
  via: string | null;
};

export function recentAudit(db: DB, limit = 100): AuditRow[] {
  return db
    .query<AuditRow, [number]>('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?')
    .all(limit);
}
