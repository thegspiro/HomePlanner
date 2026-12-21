/**
 * THE MERGE: what every view reads, built from each server's own stored set.
 *
 * Pure functions only. A year on any server appears once, its items ranked
 * again together by `rankYear` and cut to YEAR_ITEMS, its counts added; the
 * library is the union of years; search answers interleave, because one
 * server's smart-search scores mean nothing beside another's. A year page
 * pages with a cursor holding one position per server (`YearCursor`).
 */

import { rankYear, type StoredItem } from './items.ts';
import { SERVER_ID, serverParam } from './server-id.ts';
import { MAX_SERVERS } from './servers.ts';
import type { LibraryYear, StoredYear } from './sync.ts';

/** Round-robin: the first of each list, then the second of each, and so on. */
export function interleave<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  const longest = lists.reduce((n, list) => Math.max(n, list.length), 0);
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) out.push(list[i]!);
  }
  return out;
}

const tagged = (items: readonly StoredItem[], server: string): StoredItem[] => items.map((item) => ({ ...item, server }));

/**
 * Every server's years as one list, newest first. Each item is tagged with
 * its server. Per year: the servers' items, interleaved so a tie falls to no
 * one server, ranked again by `rankYear` (at most YEAR_ITEMS, one video);
 * `count` and `videos` add; `live` is the servers' Live Photos one after
 * another. The wall fields are not carried: the wall merges each server's
 * own pool, already narrowed.
 */
export function mergeYears(sets: readonly { server: string; years: readonly StoredYear[] }[]): StoredYear[] {
  const byYear = new Map<number, { count: number; videos: number; items: StoredItem[][]; live: StoredItem[] }>();
  for (const { server, years } of sets) {
    for (const year of years) {
      let into = byYear.get(year.year);
      if (!into) {
        into = { count: 0, videos: 0, items: [], live: [] };
        byYear.set(year.year, into);
      }
      into.count += year.count;
      into.videos += year.videos;
      into.items.push(tagged(year.items, server));
      if (year.live) into.live.push(...tagged(year.live, server));
    }
  }
  return [...byYear]
    .sort(([a], [b]) => b - a)
    .map(([year, into]) => ({
      year,
      count: into.count,
      videos: into.videos,
      items: rankYear(interleave(into.items)),
      ...(into.live.length ? { live: into.live } : {}),
    }));
}

/** Every year any server's library holds, newest first, its counts added. */
export function mergeLibrary(sets: readonly { server: string; library: readonly LibraryYear[] }[]): LibraryYear[] {
  const counts = new Map<number, number>();
  for (const { library } of sets) for (const { year, count } of library) counts.set(year, (counts.get(year) ?? 0) + count);
  return [...counts].map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year);
}

/** Where a year page goes on: per server, how far into its year it has read. A server not named is done. */
export type YearCursor = Record<string, number>;

const MAX_CURSOR = 512;

/** A cursor as a URL carries it: base64url JSON. */
export function encodeCursor(cursor: YearCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/** A cursor from a URL, or null for anything but `{ server: non-negative integer }` with at most MAX_SERVERS servers. */
export function decodeCursor(raw: string | null): YearCursor | null {
  if (raw === null || raw.length === 0 || raw.length > MAX_CURSOR || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > MAX_SERVERS) return null;
  const out: YearCursor = {};
  for (const [server, at] of entries) {
    if (serverParam(server) !== server || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null;
    out[server] = at;
  }
  return out;
}

const MAX_LANE_CURSOR = 4096;
const LANE_KEY = new RegExp(`^${SERVER_ID}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`);

/**
 * A member page's cursor from a URL: one position per lane, each lane keyed `server:personId` (a server id and a
 * lower-case Immich UUID), at most `maxLanes` of them. Null for anything else. A year page's cursor
 * (`decodeCursor`) stays one position per server.
 */
export function decodeLaneCursor(raw: string | null, maxLanes: number): YearCursor | null {
  if (raw === null || raw.length === 0 || raw.length > MAX_LANE_CURSOR || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > maxLanes) return null;
  const out: YearCursor = {};
  for (const [key, at] of entries) {
    if (!LANE_KEY.test(key) || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null;
    out[key] = at;
  }
  return out;
}
