/**
 * THE IMMICH SERVERS PENSIEVE READS: the registry.
 *
 * Up to four servers in all. The `.env` one (BURROW_IMMICH_URL /
 * BURROW_IMMICH_KEY, read by `immichConfig()`) is server `primary`, named by
 * BURROW_IMMICH_NAME or "Immich"; it is not a row. A parent adds the rest on
 * the page: one `pensieve_servers` row each, id `s2`, `s3`, … never reused
 * (`pensieve_server_seq` keeps the last number issued), its key sealed in
 * `connection_secrets` under `immich:<id>` (`server/secrets.ts`).
 *
 * A row whose key is missing (a restore) or cannot be opened (the master key
 * changed) is left out of `immichServers` and reported by `serverRows`, so the
 * other servers keep working. No key ever leaves this file except inside an
 * `ImmichServer`, and no error message carries one.
 *
 * Writes here are plain functions: the routes that call them audit.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB, Migration } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { exactKeys, fileText, validIso } from '../../lib/restore.ts';
import type { ExportFile, RestorePeople } from '../../module.ts';
import {
  dropSecret, encryptSecret, openSealed, readSealed, sameSealed, secretsReady, secretState, writeSealed, type SealedSecret,
} from '../../secrets.ts';
import { immichConfig, immichEnvName, type ImmichConfig } from './immich.ts';
import { isPageServerId, PRIMARY_SERVER, serverParam } from './server-id.ts';

export { PRIMARY_SERVER, serverParam };

export const MIGRATIONS: Migration[] = [
  { name: 'pensieve/006_servers.sql', sql: readFileSync(join(import.meta.dir, '006_servers.sql'), 'utf8') },
];

const FILE = 'pensieve/servers.json';

/** The export paths `restoreServers` reads. */
export const FILES: readonly string[] = [FILE];

/** The most Immich servers a house may read, counting the `.env` one. */
export const MAX_SERVERS = 4;

const MAX_NAME = 40;
const DEFAULT_NAME = 'Immich';
const SECRET_KIND = 'immich';

export type ImmichServer = ImmichConfig & { id: string; name: string; source: 'env' | 'page' };
export type ServerProblem = { id: string; name: string; problem: 'unreadable' | 'no_key' };
export type ServerRow = { id: string; name: string; url: string; position: number; problem: ServerProblem['problem'] | null };

type Row = { id: string; name: string; url: string; position: number; set_by: string; set_at: string };

const secretId = (id: string) => `immich:${id}`;
const apiBase = (url: string) => (url.endsWith('/api') ? url : `${url}/api`);

// ── who hears of a change ───────────────────────────────────────────────────

const listeners: ((db: DB) => void)[] = [];

/** Called after a server is added, edited, given a new key or removed (the sync registers a nudge). */
export function onServersChanged(fn: (db: DB) => void): void {
  listeners.push(fn);
}

function changed(db: DB): void {
  for (const fn of listeners) {
    try {
      fn(db);
    } catch (err) {
      console.error('pensieve: a servers-changed listener failed', err instanceof Error ? err.message : err);
    }
  }
}

// ── reading ─────────────────────────────────────────────────────────────────

function envServer(): ImmichServer | null {
  const cfg = immichConfig();
  if (!cfg) return null;
  const named = immichEnvName();
  const name = named && [...named].length <= MAX_NAME ? named : DEFAULT_NAME;
  return { id: PRIMARY_SERVER, name, source: 'env', ...cfg };
}

function rows(db: DB): Row[] {
  return db.query<Row, []>('SELECT id, name, url, position, set_by, set_at FROM pensieve_servers ORDER BY position, id').all();
}

function row(db: DB, id: string): Row | null {
  return db.query<Row, [string]>('SELECT id, name, url, position, set_by, set_at FROM pensieve_servers WHERE id = ?').get(id) ?? null;
}

/** How often a read whose row or key changed while its key was opened is tried again before the server is left out. */
const READ_TRIES = 3;

/**
 * A page server with its key, its address and key from one state of the database. The row and the sealed key
 * are read together, synchronously (every write that changes either changes both in one transaction); after the
 * key is opened both are read again, and if the address or the sealed key changed meanwhile the pair is stale and
 * is read afresh. So a key never travels with an address it was not stored beside. Null when the row is gone,
 * the key is missing or cannot be opened, or the row kept changing.
 */
async function pageServer(db: DB, id: string): Promise<ImmichServer | null> {
  for (let attempt = 0; attempt < READ_TRIES; attempt++) {
    const before = row(db, id);
    const sealed = before && readSealed(db, secretId(id));
    if (!before || !sealed) return null;
    const key = await openSealed(sealed);
    const after = row(db, id);
    if (!after) return null;
    if (after.url !== before.url || !sameSealed(sealed, readSealed(db, secretId(id)))) continue;
    if (key === 'unreadable') return null;
    return { id, name: after.name, source: 'page', base: apiBase(after.url), key };
  }
  return null;
}

/**
 * Every server Pensieve can read now: the `.env` one first, then the page's by position, at most MAX_SERVERS.
 * A row with a key problem is left out. Adding refuses a fifth, but a house with four page servers that later
 * sets the `.env` one would hold five: the last by position is then not read.
 */
export async function immichServers(db: DB): Promise<ImmichServer[]> {
  const out: ImmichServer[] = [];
  const env = envServer();
  if (env) out.push(env);
  for (const r of rows(db).slice(0, MAX_SERVERS - out.length)) {
    const s = await pageServer(db, r.id);
    if (s) out.push(s);
  }
  return out;
}

/**
 * The ids of the servers the views merge and the byte routes serve, in
 * registry order: `primary` first when `.env` sets it, then the page's by
 * position, cut at MAX_SERVERS as `immichServers` cuts, and without a row
 * whose key is missing or cannot be opened. Read from the rows and the key
 * checks alone, so it is synchronous and opens no key.
 */
export function registeredIds(db: DB): string[] {
  const out = immichConfig() ? [PRIMARY_SERVER] : [];
  const page = serverRows(db).slice(0, MAX_SERVERS - out.length).filter((r) => r.problem === null).map((r) => r.id);
  return [...out, ...page];
}

/** One server by id, or null when there is none, it is past the cap, or its key cannot be used. */
export async function serverById(db: DB, id: string): Promise<ImmichServer | null> {
  if (!registeredIds(db).includes(id)) return null;
  if (id === PRIMARY_SERVER) return envServer();
  return pageServer(db, id);
}

/** Each server's name by id, for the views that say which server a person is on: `.env`'s, then every page row's. */
export function serverNames(db: DB): Map<string, string> {
  const out = new Map<string, string>();
  const env = envServer();
  if (env) out.set(env.id, env.name);
  for (const r of rows(db)) out.set(r.id, r.name);
  return out;
}

/** Every page server's row for the page, with its key problem if any. Never the key. */
export function serverRows(db: DB): ServerRow[] {
  return rows(db).map((r) => {
    const state = secretState(db, secretId(r.id));
    const problem = state === null ? 'no_key' : state === 'unreadable' ? 'unreadable' : null;
    return { id: r.id, name: r.name, url: r.url, position: r.position, problem };
  });
}

// ── the shape rules ─────────────────────────────────────────────────────────

export function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  const length = [...n].length;
  if (length < 1 || length > MAX_NAME) throw badRequest(`a server's name is 1 to ${MAX_NAME} characters`);
  return n;
}

/** `http(s)://host[:port][/path]`, no credentials, no query or fragment; trailing slashes trimmed. */
export function cleanUrl(url: unknown): string {
  const raw = typeof url === 'string' ? url.trim() : '';
  const refuse = () => badRequest('the address is http:// or https://, a host, an optional port and path, with no user, password, query or fragment');
  if (!/^https?:\/\//i.test(raw) || /[?#\s]/.test(raw)) throw refuse();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw refuse();
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password || raw.includes('@')) {
    throw refuse();
  }
  const trimmed = raw.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]/i.test(trimmed)) throw refuse();
  return trimmed;
}

export function cleanKey(key: unknown): string {
  const k = typeof key === 'string' ? key.trim() : '';
  if (!k || k.length > 512 || /\s/.test(k)) throw badRequest('enter the Immich API key');
  return k;
}

// ── writing ─────────────────────────────────────────────────────────────────

/** Adds a page server with its key, sealed. Returns its new id. */
export async function addServer(db: DB, input: { name: string; url: string; key: string }, setBy: string): Promise<string> {
  const name = cleanName(input.name);
  const url = cleanUrl(input.url);
  const key = cleanKey(input.key);
  if (!secretsReady()) throw badRequest('set BURROW_SECRET_KEY (at least 32 bytes, base64 or hex) before adding a server');
  const at = new Date().toISOString();
  const id = db.transaction(() => {
    const count = (envServer() ? 1 : 0) + db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM pensieve_servers').get()!.n;
    if (count >= MAX_SERVERS) throw badRequest(`at most ${MAX_SERVERS} Immich servers, counting the one in .env`);
    const last = db.query<{ last: number }, []>(
      `INSERT INTO pensieve_server_seq (id, last) VALUES (1, 2)
       ON CONFLICT (id) DO UPDATE SET last = last + 1 RETURNING last`,
    ).get()!.last;
    const next = `s${last}`;
    const position = db.query<{ p: number }, []>('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM pensieve_servers').get()!.p;
    db.query('INSERT INTO pensieve_servers (id, name, url, position, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)').run(next, name, url, position, setBy, at);
    return next;
  }).immediate();
  let sealed: SealedSecret;
  try {
    sealed = await encryptSecret(secretId(id), key);
  } catch (err) {
    db.query('DELETE FROM pensieve_servers WHERE id = ?').run(id);
    throw err;
  }
  // Removed while the key was encrypted: storeKey answers not found and stores nothing, so no key outlives its
  // server. Moved to another origin meanwhile (a keyed edit on the new id): the key is refused, never stored there.
  storeKey(db, id, sealed, setBy, at, (now) => {
    if (new URL(now.url).origin !== new URL(url).origin) throw badRequest(MOVED_WHILE_SAVING);
  });
  changed(db);
  return id;
}

/**
 * Stores a key sealed for page server `id` and makes `change` to its row, in one synchronous IMMEDIATE
 * transaction, after checking the row is still there (it may have been removed, or moved, while the key was
 * encrypted). `change` may refuse by throwing; then nothing is written. A server that is gone answers not found
 * and leaves no key behind.
 */
function storeKey(db: DB, id: string, sealed: SealedSecret, setBy: string, at: string, change: (now: Row) => void): void {
  db.transaction(() => {
    const now = row(db, id);
    if (!now) throw notFound('no such server');
    change(now);
    writeSealed(db, sealed, SECRET_KIND, setBy, at);
  }).immediate();
}

/** The message for an address moved to a new origin without its key. */
export const NEW_ORIGIN_NEEDS_KEY = 'Enter the key again to use a new address.';

/**
 * A rename or new address, checked: a page server only, a known row, a valid name and address. A sealed key is
 * never carried to a new origin (scheme, host and port): moving there needs the key entered again, or one PATCH to
 * a host the caller controls would hand the stored key over at the next probe or sync.
 */
function editPlan(db: DB, id: string, input: { name?: unknown; url?: unknown }, withKey: boolean): { name: string; url: string } {
  if (id === PRIMARY_SERVER) throw badRequest('this server is set in .env');
  const r = row(db, id);
  if (!r) throw notFound('no such server');
  const name = input.name === undefined ? r.name : cleanName(input.name);
  const url = input.url === undefined ? r.url : cleanUrl(input.url);
  if (!withKey && new URL(url).origin !== new URL(r.url).origin) throw badRequest(NEW_ORIGIN_NEEDS_KEY);
  return { name, url };
}

/** Renames a page server or changes its address at the same origin. The `.env` server is changed in `.env`. */
export function editServer(db: DB, id: string, input: { name?: string; url?: string }, setBy: string): void {
  const { name, url } = editPlan(db, id, input, false);
  db.query('UPDATE pensieve_servers SET name = ?, url = ?, set_by = ?, set_at = ? WHERE id = ?').run(name, url, setBy, new Date().toISOString(), id);
  changed(db);
}

/**
 * Renames a page server and/or moves it, with a new key, as one change: everything is checked before anything is
 * written, the new key is encrypted first, then the key and the row are written in one transaction, so neither key
 * is ever stored beside the other's address. The listeners (the sync) hear of it once, when both are in.
 */
export async function editServerWithKey(db: DB, id: string, input: { name?: string; url?: string; key: string }, setBy: string): Promise<void> {
  const { name, url } = editPlan(db, id, input, true);
  const key = cleanKey(input.key);
  const at = new Date().toISOString();
  const sealed = await encryptSecret(secretId(id), key);
  storeKey(db, id, sealed, setBy, at, () => {
    db.query('UPDATE pensieve_servers SET name = ?, url = ?, set_by = ?, set_at = ? WHERE id = ?').run(name, url, setBy, at, id);
  });
  changed(db);
}

/** The message for a key whose server moved to a new origin while the key was being saved. */
export const MOVED_WHILE_SAVING = 'The address changed while the key was saved. Enter the key again.';

/** Seals a new key for a page server. The key is stored only beside the origin it was entered for. */
export async function replaceKey(db: DB, id: string, key: string, setBy: string): Promise<void> {
  if (id === PRIMARY_SERVER) throw badRequest('this server is set in .env');
  const r = row(db, id);
  if (!r) throw notFound('no such server');
  const k = cleanKey(key);
  const sealed = await encryptSecret(secretId(id), k);
  storeKey(db, id, sealed, setBy, new Date().toISOString(), (now) => {
    if (new URL(now.url).origin !== new URL(r.url).origin) throw badRequest(MOVED_WHILE_SAVING);
  });
  changed(db);
}

/** Removes a page server: its row, its key, and every Pensieve row that names it. Its id is never issued again. */
export function removeServer(db: DB, id: string): void {
  if (id === PRIMARY_SERVER) throw badRequest('this server is set in .env');
  if (!row(db, id)) throw notFound('no such server');
  db.transaction(() => {
    db.query('DELETE FROM pensieve_wall_sources WHERE server = ?').run(id);
    db.query('DELETE FROM pensieve_wall_mode WHERE server = ?').run(id);
    db.query('DELETE FROM pensieve_sync WHERE server = ?').run(id);
    // Its face links go, and a face chosen on it goes back to the letter (a row that held nothing else goes too).
    db.query('DELETE FROM pensieve_people WHERE server = ?').run(id);
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pensieve_faces'").get()) {
      db.query("DELETE FROM pensieve_faces WHERE server = ? AND json_array_length(names) = 0").run(id);
      db.query(`UPDATE pensieve_faces SET server = '${PRIMARY_SERVER}', person_id = NULL WHERE server = ?`).run(id);
    }
    dropSecret(db, secretId(id));
    db.query('DELETE FROM pensieve_servers WHERE id = ?').run(id);
  }).immediate();
  changed(db);
}

// ── the export ──────────────────────────────────────────────────────────────

const KEYS = ['last', 'servers'];
const SERVER_KEYS = ['id', 'name', 'url', 'position', 'set_by', 'set_at'];

/** `pensieve/servers.json`: the last id issued and each page server's name, address and position, the setter by username. Never a key. */
export function exportServers(db: DB): ExportFile[] {
  const seq = db.query<{ last: number }, []>('SELECT last FROM pensieve_server_seq WHERE id = 1').get();
  if (!seq) return [];
  const servers = db.query<Row, []>(
    // guests: export/restore/migration: the setter is a parent, named by username
    `SELECT s.id, s.name, s.url, s.position, COALESCE(u.username, u.name) AS set_by, s.set_at
       FROM pensieve_servers s JOIN users u ON u.id = s.set_by ORDER BY s.position, s.id`,
  ).all();
  return [{ path: FILE, content: `${JSON.stringify({ last: seq.last, servers }, null, 2)}\n` }];
}

/** Reads exactly the files named in `FILES`; called inside Pensieve's one restore transaction. Servers come back keyless. */
export function restoreServers(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  const content = fileText(files, FILE);
  if (content === undefined) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`${FILE} must contain valid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !exactKeys(parsed as Record<string, unknown>, KEYS)) {
    throw new Error(`${FILE} is malformed`);
  }
  const { last, servers } = parsed as { last: unknown; servers: unknown };
  if (!Number.isSafeInteger(last) || (last as number) < 2 || !Array.isArray(servers) || servers.length > MAX_SERVERS) {
    throw new Error(`${FILE} is malformed`);
  }
  let highest = 0;
  const seen = new Set<string>();
  const insert = db.query('INSERT INTO pensieve_servers (id, name, url, position, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)');
  servers.forEach((s: unknown, i: number) => {
    const where = `${FILE} server ${i}`;
    if (!s || typeof s !== 'object' || Array.isArray(s) || !exactKeys(s as Record<string, unknown>, SERVER_KEYS)) throw new Error(`${where} is malformed`);
    const r = s as Record<string, unknown>;
    // exactly the ids a URL accepts (server-id.ts), so a restored server is always servable
    if (!isPageServerId(r.id) || seen.has(r.id)) throw new Error(`${where} has no valid id`);
    const n = Number(r.id.slice(1));
    if (!Number.isSafeInteger(r.position) || typeof r.set_by !== 'string' || !validIso(r.set_at)) throw new Error(`${where} is malformed`);
    let name: string;
    let url: string;
    try {
      name = cleanName(r.name);
      url = cleanUrl(r.url);
    } catch (err) {
      throw new Error(`${where} could not have been saved: ${(err as Error).message}`);
    }
    const setBy = people.byUsername(r.set_by) ?? people.byName(r.set_by) ?? undefined;
    if (!setBy) throw new Error(`${where} names no parent`);
    seen.add(r.id as string);
    highest = Math.max(highest, n);
    insert.run(r.id as string, name, url, r.position as number, setBy, r.set_at);
  });
  db.query(
    `INSERT INTO pensieve_server_seq (id, last) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET last = MAX(last, excluded.last)`,
  ).run(Math.max(last as number, highest));
}
