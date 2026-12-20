/**
 * WHICH PHOTOS MAY REACH THE WALL: the durable setting.
 *
 * A parent chooses whether the kitchen wall draws on the whole Immich library
 * (less anything excluded) or only on what matches chosen albums, tags and
 * people. The choice is stored per Immich server: one mode row each
 * (`pensieve_wall_mode`, migration `007_wall_mode_per_server.sql`) and the
 * picks (`pensieve_wall_sources`, migration `005_wall_sources.sql`); exported as `pensieve/wall.json` with the
 * setter by username, and read back by Pensieve's own restore.
 *
 * This file is storage only: types, read and write, the shape rules, the
 * fingerprint and the export. It reaches neither Immich nor the wall.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB, Migration } from '../../db.ts';
import { exactKeys, fileText, jsonRows, validIso } from '../../lib/restore.ts';
import type { ExportFile, RestorePeople } from '../../module.ts';

const REBUILD = readFileSync(join(import.meta.dir, '007_wall_mode_per_server.sql'), 'utf8');

export const MIGRATIONS: Migration[] = [
  { name: 'pensieve/005_wall_sources.sql', sql: readFileSync(join(import.meta.dir, '005_wall_sources.sql'), 'utf8') },
  {
    // The rebuild runs only while the table still has its old `id` column, so running it again changes nothing.
    name: 'pensieve/007_wall_mode_per_server.sql',
    sql: 'SELECT 1',
    run: (db) => {
      const old = db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('pensieve_wall_mode')").all().some((c) => c.name === 'id');
      if (old) db.exec(REBUILD);
    },
  },
];

const FILE = 'pensieve/wall.json';

/** The export paths `restoreWall` reads. */
export const FILES: readonly string[] = [FILE];

/** The one Immich server the house has. */
export const PRIMARY_SERVER = 'primary';

/** The most picks a house may keep. */
export const MAX_PICKS = 20;

export type WallMode = 'all' | 'matching';
export type PickKind = 'album' | 'tag' | 'person';
export type PickRole = 'include' | 'exclude';
export type WallPick = { server: string; kind: PickKind; role: PickRole; id: string; name: string };
export type WallSettings = { mode: WallMode; picks: WallPick[] };

const MODES: readonly string[] = ['all', 'matching'];
const KINDS: readonly string[] = ['album', 'tag', 'person'];
const ROLES: readonly string[] = ['include', 'exclude'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ModeRow = { mode: WallMode; set_by: string; set_at: string };

function modeRow(db: DB, server: string): ModeRow | null {
  return db.query<ModeRow, [string]>('SELECT mode, set_by, set_at FROM pensieve_wall_mode WHERE server = ?').get(server) ?? null;
}

function pickRows(db: DB, server: string): WallPick[] {
  return db.query<WallPick, [string]>(
    `SELECT server, kind, role, immich_id AS id, immich_name AS name
       FROM pensieve_wall_sources WHERE server = ? ORDER BY kind, role, immich_id`,
  ).all(server);
}

/** What the wall may draw on from one server: the parent's, or its whole library until one saves. */
export function wallSettings(db: DB, server: string): WallSettings {
  return { mode: modeRow(db, server)?.mode ?? 'all', picks: pickRows(db, server) };
}

/** Every server that has a saved mode or any pick, by id. */
export function allWallSettings(db: DB): Map<string, WallSettings> {
  const servers = db.query<{ server: string }, []>(
    'SELECT server FROM pensieve_wall_mode UNION SELECT server FROM pensieve_wall_sources ORDER BY server',
  ).all();
  return new Map(servers.map(({ server }) => [server, wallSettings(db, server)]));
}

/** Whether a parent has saved this server's setting at least once. */
export function wallSettingsSet(db: DB, server: string): boolean {
  return modeRow(db, server) !== null;
}

/** Replaces one server's mode and its whole set of picks; no other server's. The caller holds the transaction. */
export function saveWallSettings(db: DB, server: string, s: WallSettings, setBy: string, at: string): void {
  for (const p of s.picks) if (p.server !== server) throw new Error(`a pick for ${p.server} cannot be saved under ${server}`);
  db.query(
    `INSERT INTO pensieve_wall_mode (server, mode, set_by, set_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server) DO UPDATE SET mode = excluded.mode, set_by = excluded.set_by, set_at = excluded.set_at`,
  ).run(server, s.mode, setBy, at);
  db.query('DELETE FROM pensieve_wall_sources WHERE server = ?').run(server);
  const insert = db.query('INSERT INTO pensieve_wall_sources (server, kind, role, immich_id, immich_name) VALUES (?, ?, ?, ?, ?)');
  for (const p of s.picks) insert.run(p.server, p.kind, p.role, p.id, p.name);
}

/** The shape rules for a set of picks: why it cannot be kept, or null when it can. */
export function checkPicks(s: WallSettings, server: string = PRIMARY_SERVER): string | null {
  if (!MODES.includes(s.mode)) return 'the mode is all or matching';
  if (s.picks.length > MAX_PICKS) return `at most ${MAX_PICKS} picks`;
  const seen = new Set<string>();
  for (const p of s.picks) {
    if (p.server !== server) return 'a pick names the server it is saved under';
    if (!KINDS.includes(p.kind)) return 'a pick is an album, a tag or a person';
    if (!ROLES.includes(p.role)) return 'a pick is included or excluded';
    if (p.kind === 'person' && p.role === 'exclude') return 'a person can only be included';
    if (typeof p.id !== 'string' || !UUID.test(p.id)) return 'a pick carries its Immich id';
    if (typeof p.name !== 'string') return 'a pick carries its name';
    const key = `${p.kind}:${p.id}`;
    if (seen.has(key)) return 'a pick cannot be both included and excluded, or listed twice';
    seen.add(key);
  }
  return null;
}

/**
 * A short key for what the wall may draw on: the same key means the same
 * photos qualify. Whole library, only the excludes count; matching, every pick.
 * The order the picks were made in does not matter.
 */
export function wallFingerprint(s: WallSettings): string {
  const counted = s.mode === 'all' ? s.picks.filter((p) => p.role === 'exclude') : s.picks;
  const keys = counted.map((p) => `${p.server}:${p.kind}:${p.role}:${p.id}`).sort();
  return `${s.mode}|${keys.join(',')}`;
}

// ── the export ───────────────────────────────────────────────────────────────

const KEYS = ['mode', 'set_by', 'set_at', 'picks'];
const PICK_KEYS = ['server', 'kind', 'role', 'id', 'name'];
const SERVER_ID = /^(primary|s[0-9]+)$/;

/**
 * `pensieve/wall.json`: `{ servers: { [server]: { mode, set_by, set_at, picks } } }`, each server's
 * saved mode and picks, with who and when. A server a parent never saved has no entry; no file
 * until one does.
 */
export function exportWall(db: DB): ExportFile[] {
  const rows = db.query<ModeRow & { server: string; who: string }, []>(
    // guests: export/restore/migration: the setter is a parent, named by username
    `SELECT w.server, w.mode, w.set_by, w.set_at, COALESCE(u.username, u.name) AS who
       FROM pensieve_wall_mode w JOIN users u ON u.id = w.set_by ORDER BY w.server`,
  ).all();
  if (rows.length === 0) return [];
  const servers: Record<string, unknown> = {};
  for (const r of rows) servers[r.server] = { mode: r.mode, set_by: r.who, set_at: r.set_at, picks: pickRows(db, r.server) };
  return [{ path: FILE, content: `${JSON.stringify({ servers }, null, 2)}\n` }];
}

/** Reads exactly the files named in `FILES`; called inside Pensieve's one restore transaction. Also reads the old one-setting file as `primary`'s. */
export function restoreWall(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  const content = fileText(files, FILE);
  if (content === undefined) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`${FILE} must contain valid JSON`);
  }
  const entries: [string, unknown][] = [];
  if (Array.isArray(parsed)) {
    const rows = jsonRows(content, FILE);
    if (rows.length !== 1) throw new Error(`${FILE} holds the house's one wall setting`);
    entries.push([PRIMARY_SERVER, rows[0]]);
  } else if (parsed && typeof parsed === 'object' && exactKeys(parsed as Record<string, unknown>, ['servers'])) {
    const servers = (parsed as { servers: unknown }).servers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error(`${FILE} is malformed`);
    entries.push(...Object.entries(servers as Record<string, unknown>));
  } else {
    throw new Error(`${FILE} is malformed`);
  }
  for (const [server, value] of entries) {
    const where = `${FILE} server ${server}`;
    if (!SERVER_ID.test(server)) throw new Error(`${where} is malformed`);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} is malformed`);
    const row = value as Record<string, unknown>;
    if (!exactKeys(row, KEYS) || !validIso(row.set_at) || typeof row.mode !== 'string' || !MODES.includes(row.mode) || typeof row.set_by !== 'string') {
      throw new Error(`${where} is malformed`);
    }
    if (!Array.isArray(row.picks)) throw new Error(`${where} is malformed`);
    const picks: WallPick[] = row.picks.map((p: unknown, i: number) => {
      if (!p || typeof p !== 'object' || Array.isArray(p) || !exactKeys(p as Record<string, unknown>, PICK_KEYS)) {
        throw new Error(`${where} pick ${i} is malformed`);
      }
      return p as WallPick;
    });
    const settings: WallSettings = { mode: row.mode as WallMode, picks };
    const refusal = checkPicks(settings, server);
    if (refusal) throw new Error(`${where} has picks a parent could not have saved: ${refusal}`);
    const setBy = people.byUsername(row.set_by) ?? people.byName(row.set_by) ?? undefined;
    if (!setBy) throw new Error(`${where} names no parent`);
    saveWallSettings(db, server, settings, setBy, row.set_at);
  }
}
