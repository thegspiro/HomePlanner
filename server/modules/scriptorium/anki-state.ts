import type { DB } from '../../db.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../../lib/http.ts';

const freezeSql = readFileSync(join(import.meta.dir, 'anki-freeze.sql'), 'utf8');
const freezeGuards = freezeSql.match(/CREATE TRIGGER IF NOT EXISTS anki_freeze_[\s\S]+?END;/g) ?? [];
const appendGuards = freezeSql.match(/CREATE TRIGGER IF NOT EXISTS guided_events_no_(?:delete|update)[\s\S]+?END;/g) ?? [];
if (freezeGuards.length !== 27) throw new Error('Anki freeze guard corpus is incomplete');
if (appendGuards.length !== 2) throw new Error('Guided append-only guard corpus is incomplete');
const guards = [...freezeGuards, ...appendGuards].map(sql => {
  const name = /CREATE TRIGGER IF NOT EXISTS (\w+)/.exec(sql)?.[1];
  const table = /BEFORE (?:INSERT|UPDATE|DELETE) ON (\w+)/.exec(sql)?.[1];
  if (!name || !table) throw new Error('invalid Anki freeze guard');
  // sqlite_master omits IF NOT EXISTS and the final semicolon.
  return { name, table, sql, storedSql: sql.replace('CREATE TRIGGER IF NOT EXISTS', 'CREATE TRIGGER').slice(0, -1) };
});
const schemaNames = ['anki_switch', ...new Set(guards.map(guard => guard.table)), ...guards.map(guard => guard.name)];
const schemaQuery = `SELECT type,name,sql FROM sqlite_master WHERE name COLLATE NOCASE IN (${schemaNames.map(() => '?').join(',')})`;

/** Older-schema rehearsals have no guided tables. Guard every table actually
 * present, and reconcile live definitions before returning a DB, before parent
 * transitions and at boot. Matching guards incur no DDL; absent/altered guards
 * are repaired together under the write lock. No connection-local cache. */
export function installAnkiFreeze(db: DB): void {
  db.transaction(() => {
    const schema = db.query<{ type: string; name: string; sql: string | null }, string[]>(schemaQuery).all(...schemaNames);
    // SQLite object identity is case-insensitive; a case-variant altered guard
    // must be found and dropped before IF NOT EXISTS can recreate it safely.
    const tables = new Set(schema.filter(row => row.type === 'table').map(row => row.name.toLowerCase()));
    if (!tables.has('anki_switch')) return;
    const installed = new Map(schema.filter(row => row.type === 'trigger').map(row => [row.name.toLowerCase(), row.sql]));
    const changes = guards.filter(guard => tables.has(guard.table) && installed.get(guard.name) !== guard.storedSql);
    if (changes.length) db.exec(changes.map(guard =>
      installed.has(guard.name) ? `DROP TRIGGER ${guard.name};\n${guard.sql}` : guard.sql,
    ).join('\n'));
  }).immediate();
}

export type AnkiMark = 'off' | 'switching' | 'on';
export const ANKI_REFUSAL = 'Your verses are in Anki now: open the Remembrall';
/** Live lookup, also usable during old-schema restore rehearsals. Never cached. */
export function ankiMark(db: DB, user: string): AnkiMark {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='anki_switch'").get()) return 'off';
  return db.query<{ state: AnkiMark }, [string]>('SELECT state FROM anki_switch WHERE user_id=?').get(user)?.state ?? 'off';
}
/** Trusted code supplies the SQL column; no request input enters this fragment. */
export function oldSchedulerSql(db: DB, userColumn: string): string {
  return db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='anki_switch'").get()
    ? `NOT EXISTS (SELECT 1 FROM anki_switch sw WHERE sw.user_id = ${userColumn} AND sw.state <> 'off')` : '1';
}
export function usesOldScheduler(db: DB, user: string): boolean { return ankiMark(db, user) === 'off'; }
export function requireOldScheduler(db: DB, user: string): void {
  const state = ankiMark(db, user);
  if (state !== 'off') throw new HttpError(409, state === 'on' ? ANKI_REFUSAL : 'Your verses are moving to Anki: open the Remembrall', 'anki_required');
}

export function ankiDeletionRefusal(kind: string): HttpError {
  const label = kind === 'verse' ? 'verse' : `${kind} note`;
  return new HttpError(409, `This ${label} has study history and cannot be deleted here. Anki keeps its copy.`, 'anki_history');
}
