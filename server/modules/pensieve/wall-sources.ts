/**
 * WHICH PHOTOS MAY REACH THE WALL: the durable setting.
 *
 * A parent chooses whether the kitchen wall draws on the whole Immich library
 * (less anything excluded) or only on what matches chosen albums, tags and
 * people. The choice is stored as one mode row (`pensieve_wall_mode`) and the
 * picks (`pensieve_wall_sources`), both in migration
 * `pensieve/005_wall_sources.sql`; exported as `pensieve/wall.json` with the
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

export const MIGRATIONS: Migration[] = [
  { name: 'pensieve/005_wall_sources.sql', sql: readFileSync(join(import.meta.dir, '005_wall_sources.sql'), 'utf8') },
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

function modeRow(db: DB): ModeRow | null {
  return db.query<ModeRow, []>('SELECT mode, set_by, set_at FROM pensieve_wall_mode WHERE id = 1').get() ?? null;
}

function pickRows(db: DB): WallPick[] {
  return db.query<WallPick, []>(
    `SELECT server, kind, role, immich_id AS id, immich_name AS name
       FROM pensieve_wall_sources ORDER BY server, kind, role, immich_id`,
  ).all();
}

/** What the wall may draw on now: the parent's, or the whole library until one saves. */
export function wallSettings(db: DB): WallSettings {
  return { mode: modeRow(db)?.mode ?? 'all', picks: pickRows(db) };
}

/** Whether a parent has saved the setting at least once. */
export function wallSettingsSet(db: DB): boolean {
  return modeRow(db) !== null;
}

/** Replaces the mode and the whole set of picks. The caller holds the transaction. */
export function saveWallSettings(db: DB, s: WallSettings, setBy: string, at: string): void {
  db.query(
    `INSERT INTO pensieve_wall_mode (id, mode, set_by, set_at) VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, set_by = excluded.set_by, set_at = excluded.set_at`,
  ).run(s.mode, setBy, at);
  db.query('DELETE FROM pensieve_wall_sources').run();
  const insert = db.query('INSERT INTO pensieve_wall_sources (server, kind, role, immich_id, immich_name) VALUES (?, ?, ?, ?, ?)');
  for (const p of s.picks) insert.run(p.server, p.kind, p.role, p.id, p.name);
}

/** The shape rules for a set of picks: why it cannot be kept, or null when it can. */
export function checkPicks(s: WallSettings): string | null {
  if (!MODES.includes(s.mode)) return 'the mode is all or matching';
  if (s.picks.length > MAX_PICKS) return `at most ${MAX_PICKS} picks`;
  const seen = new Set<string>();
  for (const p of s.picks) {
    if (p.server !== PRIMARY_SERVER) return 'a pick names the house Immich server';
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

/** `pensieve/wall.json`: the mode and picks a parent saved, with who and when. No file until one does. */
export function exportWall(db: DB): ExportFile[] {
  const row = db.query<ModeRow & { who: string }, []>(
    // guests: export/restore/migration: the setter is a parent, named by username
    `SELECT w.mode, w.set_by, w.set_at, COALESCE(u.username, u.name) AS who
       FROM pensieve_wall_mode w JOIN users u ON u.id = w.set_by WHERE w.id = 1`,
  ).get();
  if (!row) return [];
  const out = [{ mode: row.mode, set_by: row.who, set_at: row.set_at, picks: pickRows(db) }];
  return [{ path: FILE, content: `${JSON.stringify(out, null, 2)}\n` }];
}

/** Reads exactly the files named in `FILES`; called inside Pensieve's one restore transaction. */
export function restoreWall(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  const content = fileText(files, FILE);
  if (content === undefined) return;
  const rows = jsonRows(content, FILE);
  if (rows.length !== 1) throw new Error(`${FILE} holds the house's one wall setting`);
  const row = rows[0]!;
  const where = `${FILE} row 0`;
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
  const refusal = checkPicks(settings);
  if (refusal) throw new Error(`${where} has picks a parent could not have saved: ${refusal}`);
  const setBy = people.byUsername(row.set_by) ?? people.byName(row.set_by) ?? undefined;
  if (!setBy) throw new Error(`${where} names no parent`);
  saveWallSettings(db, settings, setBy, row.set_at);
}
