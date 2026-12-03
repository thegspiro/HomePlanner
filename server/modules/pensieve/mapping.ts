/**
 * Who is who: the one durable thing Pensieve owns (C26).
 *
 * Immich recognises faces and a parent named them there; this maps each of
 * those Immich people to a person in the Burrow, so a photo of Maya says
 * "Maya" the way the family says it. It exports as `pensieve/people.md`, a
 * table a human can read, and this module's `restore` reads it back.
 */

import { getUser, keeperPerson } from '../../actor.ts';
import type { DB } from '../../db.ts';
import { forbidden } from '../../lib/http.ts';
import { nameFor } from '../../lib/guests.ts';
import { completeFolder, fileText, folderEntries } from '../../lib/restore.ts';
import type { Ctx, ExportFile, RestorePeople } from '../../module.ts';
import { uuid } from './items.ts';

export type MappingRow = { person_id: string; user_id: string; immich_name: string };

export function mappingRows(db: DB): MappingRow[] {
  return db.query<MappingRow, []>('SELECT person_id, user_id, immich_name FROM pensieve_people ORDER BY person_id').all();
}

/** A person who may be named in a photo: in the family, and enabled. Guests never. */
export function familyPerson(db: DB, id: unknown): { id: string; name: string } | null {
  if (typeof id !== 'string') return null;
  const user = getUser(db, id);
  return user && !user.disabled_at && user.role !== 'guest' ? { id: user.id, name: user.name } : null;
}

/** Immich person id → the Burrow name to show this viewer (the one name seam), for every live mapping. */
export function mappedNames(db: DB, viewerId: string | null): Map<string, string> {
  const rows = db.query<{ person_id: string; user_id: string; name: string }, []>(
    // guests: filtered by helper: a guest is never a mapping target; nameFor names each person for the viewer
    `SELECT p.person_id, p.user_id, u.name FROM pensieve_people p JOIN users u ON u.id = p.user_id
      WHERE u.disabled_at IS NULL AND u.role <> 'guest'`,
  ).all();
  return new Map(rows.map((row) => [row.person_id, nameFor(db, row.user_id, row.name, viewerId)]));
}

/** Immich person id → Burrow person id, for every live mapping. */
export function mappedUsers(db: DB): Map<string, string> {
  const rows = db.query<{ person_id: string; user_id: string }, []>(
    // guests: already filters guests: SQL role clause; a guest is never a mapping target
    `SELECT p.person_id, p.user_id FROM pensieve_people p JOIN users u ON u.id = p.user_id
      WHERE u.disabled_at IS NULL AND u.role <> 'guest'`,
  ).all();
  return new Map(rows.map((row) => [row.person_id, row.user_id]));
}

export function setMapping(db: DB, personId: string, userId: string | null, immichName: string): void {
  if (userId === null) {
    db.query('DELETE FROM pensieve_people WHERE person_id = ?').run(personId);
    return;
  }
  db.query(
    `INSERT INTO pensieve_people (person_id, user_id, immich_name) VALUES (?, ?, ?)
     ON CONFLICT(person_id) DO UPDATE SET user_id = excluded.user_id, immich_name = excluded.immich_name`,
  ).run(personId, userId, immichName);
}

/**
 * The live parent check every mapping handler runs itself, independent of
 * the router's admin gate (C28): a signed-in parent, or the agent of one
 * holding `pensieve:keeper`, read from `users` on this request.
 */
export function requireParent(ctx: Ctx): string {
  const id = keeperPerson(ctx.db, ctx.actor);
  if (ctx.actor.kind === 'agent' && !ctx.actor.scopes.includes('pensieve:keeper')) throw forbidden('that one is for grown-ups');
  const person = getUser(ctx.db, id);
  if (!person || person.disabled_at || person.role !== 'admin') throw forbidden('that one is for grown-ups');
  return id;
}

// ── the export ───────────────────────────────────────────────────────────────

const PATH = 'pensieve/people.md';
const HEAD = [
  '# Pensieve: who is who in the photos',
  '',
  'Every photo and video lives in the house Immich. The Burrow keeps only this',
  'list, which says which person Immich recognises is which person in the family.',
  '',
  '| Immich person | Name in Immich | Burrow person |',
  '| --- | --- | --- |',
];

function cell(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

/** Split one table row on unescaped pipes and undo the escaping. */
function cells(line: string): string[] | null {
  if (!line.startsWith('| ') || !line.endsWith(' |')) return null;
  const inner = line.slice(2, -2);
  const out: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === '\\' && i + 1 < inner.length && (inner[i + 1] === '|' || inner[i + 1] === '\\')) {
      current += inner[i + 1];
      i++;
    } else if (ch === '|' && inner[i - 1] === ' ' && inner[i + 1] === ' ') {
      out.push(current.slice(0, -1));
      current = '';
      i++;
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}

export function exportMapping(db: DB): ExportFile[] {
  const rows = db.query<{ person_id: string; immich_name: string; who: string }, []>(
    // guests: export/restore/migration: a mapping names its person by username.
    `SELECT p.person_id, p.immich_name, COALESCE(u.username, u.name) AS who
       FROM pensieve_people p JOIN users u ON u.id = p.user_id ORDER BY p.person_id`,
  ).all();
  // An export from a house with no mappings is byte-identical to one that predates Pensieve.
  if (!rows.length) return [];
  const lines = rows.map((row) => `| ${row.person_id} | ${cell(row.immich_name)} | ${cell(row.who)} |`);
  return [{ path: PATH, content: [...HEAD, ...lines, ''].join('\n') }];
}

export function restoreMapping(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  if (!files.length) return;
  completeFolder('pensieve', folderEntries(files, 'pensieve'), ['people.md']);
  const text = fileText(files, PATH)!;
  const lines = text.split('\n');
  if (lines.at(-1) !== '') throw new Error(`${PATH} must end with a newline`);
  lines.pop();
  if (lines.length < HEAD.length || HEAD.some((line, i) => lines[i] !== line)) throw new Error(`${PATH} is not a Pensieve people list`);
  const seen = new Set<string>();
  const rows: MappingRow[] = [];
  for (const [index, line] of lines.slice(HEAD.length).entries()) {
    const row = cells(line);
    const where = `${PATH} row ${index + 1}`;
    if (!row || row.length !== 3) throw new Error(`${where} is malformed`);
    const [rawId, name, who] = row as [string, string, string];
    const personId = uuid(rawId);
    if (!personId || personId !== rawId) throw new Error(`${where} names no Immich person`);
    if (seen.has(personId)) throw new Error(`${where} repeats an Immich person`);
    seen.add(personId);
    if (!name.trim()) throw new Error(`${where} has no Immich name`);
    const userId = people.byUsername(who) ?? people.byName(who) ?? undefined;
    if (!userId) throw new Error(`${where} names an unknown person`);
    rows.push({ person_id: personId, user_id: userId, immich_name: name });
  }
  db.transaction(() => {
    for (const row of rows) {
      db.query('INSERT INTO pensieve_people (person_id, user_id, immich_name) VALUES (?, ?, ?)')
        .run(row.person_id, row.user_id, row.immich_name);
    }
  }).immediate();
}
