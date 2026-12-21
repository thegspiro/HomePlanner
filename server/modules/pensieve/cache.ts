/**
 * The bounded disk cache of thumbnails, previews and faces (C24).
 *
 * Files live under BURROW_PENSIEVE_CACHE (default `var/pensieve-cache`,
 * repository-relative like every other Burrow default), one file per
 * `<kind>-<uuid>` for the `.env` server (`primary`, the names it always had)
 * and `<kind>-<server>-<uuid>` for a page server, indexed by the transient
 * `pensieve_cache` table. The whole
 * folder is capped by BURROW_PENSIEVE_CACHE_MB (default 2048): after every
 * write, the least recently used files go until the total fits.
 *
 * It is a cache, not a copy: Immich holds every original, nothing here is
 * exported, and deleting the folder costs only a re-read.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DB } from '../../db.ts';
import { PAGE_SERVER_ID, PRIMARY_SERVER } from './server-id.ts';

const ROOT = resolve(import.meta.dir, '../../..');
const DEFAULT_CAP_MB = 2048;

export type CacheKind = 'thumb' | 'preview' | 'face';

export function cacheDir(): string {
  return resolve(process.env.BURROW_PENSIEVE_CACHE || join(ROOT, 'var/pensieve-cache'));
}

export function cacheCapBytes(): number {
  const raw = Number(process.env.BURROW_PENSIEVE_CACHE_MB);
  const mb = process.env.BURROW_PENSIEVE_CACHE_MB && Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CAP_MB;
  return Math.floor(mb * 1024 * 1024);
}

/** The media type of an image, decided by its magic bytes, never by what anyone claims. */
export function imageType(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

type Row = { key: string; bytes: number; type: string; used_at: number };

/** Strictly increasing, so "least recently used" is never a tie. */
function tick(db: DB): number {
  const last = db.query<{ m: number | null }, []>('SELECT MAX(used_at) AS m FROM pensieve_cache').get()?.m ?? 0;
  return Math.max(Date.now(), last + 1);
}

/** One cached image's name. `primary` keeps the name it had before there were other servers, so its files stay good. */
export function cacheKey(kind: CacheKind, server: string, id: string): string {
  return server === PRIMARY_SERVER ? `${kind}-${id}` : `${kind}-${server}-${id}`;
}

export function cacheRead(db: DB, key: string): { bytes: Uint8Array; type: string } | null {
  const row = db.query<Row, [string]>('SELECT * FROM pensieve_cache WHERE key = ?').get(key);
  if (!row) return null;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(join(cacheDir(), key)));
  } catch {
    db.query('DELETE FROM pensieve_cache WHERE key = ?').run(key);
    return null;
  }
  if (imageType(bytes) !== row.type) {
    db.query('DELETE FROM pensieve_cache WHERE key = ?').run(key);
    rmSync(join(cacheDir(), key), { force: true });
    return null;
  }
  db.query('UPDATE pensieve_cache SET used_at = ? WHERE key = ?').run(tick(db), key);
  return { bytes, type: row.type };
}

export function cacheWrite(db: DB, key: string, bytes: Uint8Array, type: string): void {
  const cap = cacheCapBytes();
  if (bytes.byteLength > cap) return;
  const dir = cacheDir();
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.${key}.${process.pid}.tmp`);
    writeFileSync(tmp, bytes);
    renameSync(tmp, join(dir, key));
  } catch {
    // A full or unwritable disk costs only the cache, never the answer.
    return;
  }
  db.query(
    `INSERT INTO pensieve_cache (key, bytes, type, used_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET bytes = excluded.bytes, type = excluded.type, used_at = excluded.used_at`,
  ).run(key, bytes.byteLength, type, tick(db));
  evict(db, cap);
}

/** Every cached image of one asset on one server, gone: that server's Immich has hidden it. */
export function cacheForget(db: DB, server: string, id: string): void {
  for (const kind of ['thumb', 'preview'] as const) {
    const key = cacheKey(kind, server, id);
    rmSync(join(cacheDir(), key), { force: true });
    db.query('DELETE FROM pensieve_cache WHERE key = ?').run(key);
  }
}

/** Least recently used out until the folder fits under the cap. */
export function evict(db: DB, cap = cacheCapBytes()): void {
  let total = db.query<{ n: number | null }, []>('SELECT SUM(bytes) AS n FROM pensieve_cache').get()?.n ?? 0;
  if (total <= cap) return;
  const rows = db.query<Row, []>('SELECT * FROM pensieve_cache ORDER BY used_at ASC').all();
  for (const row of rows) {
    if (total <= cap) break;
    rmSync(join(cacheDir(), row.key), { force: true });
    db.query('DELETE FROM pensieve_cache WHERE key = ?').run(row.key);
    total -= row.bytes;
  }
}

/** A name this cache writes: a cached image, or a write that never finished. */
const OURS = new RegExp(`^\\.?(thumb|preview|face)-(${PAGE_SERVER_ID}-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\\.\\d+\\.tmp)?$`);

/**
 * At start: cache files the index does not know, and index rows with no
 * file, both go. Only names this cache itself writes are ever deleted, so a
 * BURROW_PENSIEVE_CACHE pointed at the wrong folder loses nothing else.
 */
export function sweepOrphans(db: DB): void {
  const dir = cacheDir();
  if (!existsSync(dir)) {
    db.query('DELETE FROM pensieve_cache').run();
    return;
  }
  const known = new Set(db.query<{ key: string }, []>('SELECT key FROM pensieve_cache').all().map((r) => r.key));
  const present = new Set<string>();
  for (const name of readdirSync(dir)) {
    if (known.has(name)) present.add(name);
    else if (OURS.test(name)) rmSync(join(dir, name), { force: true });
  }
  for (const key of known) if (!present.has(key)) db.query('DELETE FROM pensieve_cache WHERE key = ?').run(key);
}
