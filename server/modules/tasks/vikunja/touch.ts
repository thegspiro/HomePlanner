/**
 * A task changed here. `saveTask` and every tick call `touchVikunja` inside their own transaction, so the moment of the
 * change is kept with it, and a sync that is running soon carries it to Vikunja. Alone in its file: the task model
 * imports it, and it imports nothing of the sync.
 */
import type { DB } from '../../../db.ts';

const wake = new WeakMap<DB, () => void>();
let syncing = false;

/** The running sync's own nudge, set once when the server starts it; a test or a script has none. */
export function onTaskTouched(db: DB, nudge: () => void): void {
  wake.set(db, nudge);
}

/** Runs the sync's own writes, which are not a person's change and so are not sent back. Synchronous work only. */
export function bySync<T>(work: () => T): T {
  const before = syncing;
  syncing = true;
  try {
    return work();
  } finally {
    syncing = before;
  }
}

export function touchVikunja(db: DB, taskId: string): void {
  if (syncing) return;
  db.query("UPDATE tasks_vikunja_links SET local_at = ? WHERE task_id = ? AND state IN ('open', 'done')").run(new Date().toISOString(), taskId);
  wake.get(db)?.();
}
