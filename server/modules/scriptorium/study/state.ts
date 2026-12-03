import type { DB } from '../../../db.ts';

/**
 * The switch marker of the Remembrall rebuilt to behave like Anki .
 *
 * Every piece of the new card store is dormant until the one row in
 * `scriptorium_switch` exists: before it, nothing the family sees and no stored
 * row changes. This is the only gate, and it is read live on every call, never
 * cached, so the switch (and a rollback to a snapshot) takes effect at once.
 *
 * A database whose schema predates migration 014 (an older snapshot in a
 * rehearsal, a restore drill on an old export) has no table at all, which
 * reads as "not switched" rather than an error.
 */
export function studySwitched(db: DB): boolean {
  if (!hasSwitchTable(db)) return false;
  return db.query('SELECT 1 FROM scriptorium_switch WHERE id = 1').get() != null;
}

export type SwitchRecord = {
  switched_at: string;
  switched_by: string;
  code_commit: string;
  snapshot_sha256: string;
  counts: Record<string, unknown>;
};

/** The marker row with its counts parsed, or null before the switch. */
export function switchRecord(db: DB): SwitchRecord | null {
  if (!hasSwitchTable(db)) return null;
  const row = db
    .query<Omit<SwitchRecord, 'counts'> & { counts: string }, []>(
      'SELECT switched_at, switched_by, code_commit, snapshot_sha256, counts FROM scriptorium_switch WHERE id = 1',
    )
    .get();
  if (!row) return null;
  return { ...row, counts: JSON.parse(row.counts) as Record<string, unknown> };
}

function hasSwitchTable(db: DB): boolean {
  return (
    db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'scriptorium_switch'").get() != null
  );
}
