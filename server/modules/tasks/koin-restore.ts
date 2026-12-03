/**
 * Burrow Koin in the export (run ISA wall-kit F9: ISC-86, ISC-151).
 *
 * One optional file, `tasks/koin.json`, holding `{people, items, ledger}`. It
 * appears once anything Koin exists, the way `zone-mode.json` does, so an export
 * from before Burrow Koin, or from a house that never used it, restores as it
 * always did. People are written by name; an actor `user:<id>` is written
 * `person:<name>`, as `tasks/ledger.json` writes it. No balance is written
 * anywhere: it would be a stored number that could disagree with the rows.
 *
 * The restore inserts the ledger in `seq` order after the task history, so the
 * table's own checks and triggers judge every restored row again.
 */
import type { DB } from '../../db.ts';
import { exactKeys, validIso } from '../../lib/restore.ts';

export const KOIN_EXPORT_PATH = 'tasks/koin.json';

const PEOPLE_KEYS = ['user_id', 'earns', 'set_by', 'set_at'] as const;
const ITEM_KEYS = ['id', 'name', 'picture', 'price', 'archived_at', 'created_at', 'updated_at'] as const;
const LEDGER_KEYS = ['seq', 'user_id', 'kind', 'amount', 'task_id', 'day', 'part', 'round', 'event_seq', 'item_id', 'item_name', 'request_key', 'decides', 'reason', 'by_person', 'actor', 'via', 'at'] as const;

/** True once any Koin row exists; the restore must start from none of them. */
export function anyKoin(db: DB): boolean {
  return !!db.query("SELECT 1 FROM tasks_koin UNION ALL SELECT 1 FROM tasks_koin_people UNION ALL SELECT 1 FROM tasks_koin_items LIMIT 1").get();
}

export function exportKoin(db: DB, name: (id: string) => string): { path: string; content: string } | null {
  if (!anyKoin(db)) return null;
  const actor = (value: string) => (value.startsWith('user:') ? `person:${name(value.slice(5))}` : value);
  const people = db.query<Record<string, unknown>, []>(`SELECT ${PEOPLE_KEYS.join(',')} FROM tasks_koin_people`).all()
    .map((r) => ({ ...r, user_id: name(String(r.user_id)), set_by: name(String(r.set_by)) }))
    .sort((a, b) => a.user_id.localeCompare(b.user_id));
  const items = db.query<Record<string, unknown>, []>(`SELECT ${ITEM_KEYS.join(',')} FROM tasks_koin_items ORDER BY id`).all();
  const ledger = db.query<Record<string, unknown>, []>(`SELECT ${LEDGER_KEYS.join(',')} FROM tasks_koin ORDER BY seq`).all()
    .map((r) => ({ ...r, user_id: name(String(r.user_id)), by_person: name(String(r.by_person)), actor: actor(String(r.actor)) }));
  return { path: KOIN_EXPORT_PATH, content: JSON.stringify({ people, items, ledger }, null, 2) + '\n' };
}

/**
 * Read `tasks/koin.json` back. Runs inside the Tasks restore's transaction, after
 * the task history; the Koin tables must hold nothing (a ledger row is never deleted).
 */
export function restoreKoin(db: DB, content: string, byName: (value: unknown) => string | null): void {
  const fail = (what: string): never => { throw new Error(`${KOIN_EXPORT_PATH}: malformed ${what}`); };
  let data: unknown;
  try { data = JSON.parse(content); } catch { throw new Error(`${KOIN_EXPORT_PATH} must contain valid JSON`); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !exactKeys(data as Record<string, unknown>, ['people', 'items', 'ledger'])) fail('file');
  const { people, items, ledger } = data as Record<string, unknown>;
  if (!Array.isArray(people) || !Array.isArray(items) || !Array.isArray(ledger)) fail('file');
  const row = (value: unknown, keys: readonly string[], what: string): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) && exactKeys(value as Record<string, unknown>, [...keys]) ? value as Record<string, unknown> : fail(what);
  const person = (value: unknown, what: string): string => byName(value) ?? fail(what);
  const insert = (what: string, run: () => void) => {
    try { run(); } catch (error) { throw new Error(`${KOIN_EXPORT_PATH}: ${what} refused by the ledger's checks (${error instanceof Error ? error.message : String(error)})`); }
  };
  for (const r of (people as unknown[]).map((p) => row(p, PEOPLE_KEYS, 'person'))) {
    if (!validIso(r.set_at)) fail('person');
    insert('a person', () => db.query('INSERT INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,?,?,?)').run(person(r.user_id, 'person'), r.earns as number, person(r.set_by, 'person'), String(r.set_at)));
  }
  for (const r of (items as unknown[]).map((i) => row(i, ITEM_KEYS, 'item'))) {
    if (typeof r.id !== 'string' || !r.id || !validIso(r.created_at) || !validIso(r.updated_at) || !(r.archived_at === null || validIso(r.archived_at))) fail('item');
    insert('an item', () => db.query('INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(String(r.id), r.name as string, r.picture as string, r.price as number, r.archived_at as string | null, String(r.created_at), String(r.updated_at)));
  }
  let last = 0;
  for (const r of (ledger as unknown[]).map((l) => row(l, LEDGER_KEYS, 'ledger row'))) {
    const named = r.actor;
    if (!Number.isSafeInteger(r.seq) || Number(r.seq) <= last || !validIso(r.at) || typeof named !== 'string') fail('ledger row');
    last = Number(r.seq);
    const actor = String(named).startsWith('person:') ? `user:${person(String(named).slice(7), 'ledger row')}` : String(named);
    if (!/^(user|agent):.+$/.test(actor)) fail('ledger row');
    // Each value goes in as written; the table's own checks judge it (a fraction, a NULL reason, a wrong kind).
    const scalar = (value: unknown): string | number | null => (value === null || typeof value === 'string' || typeof value === 'number' ? value : fail('ledger row'));
    const values: (string | number | null)[] = [last, person(r.user_id, 'ledger row'), ...LEDGER_KEYS.slice(2, 14).map((k) => scalar(r[k])), person(r.by_person, 'ledger row'), actor, scalar(r.via), String(r.at)];
    insert(`ledger row ${last}`, () => db.query(`INSERT INTO tasks_koin(${LEDGER_KEYS.join(',')}) VALUES (${LEDGER_KEYS.map(() => '?').join(',')})`).run(...values));
  }
}
