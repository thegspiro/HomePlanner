/**
 * On this day, kept current.
 *
 * The start hook (and nothing else, C13) polls the house Immich every
 * BURROW_PENSIEVE_POLL_MS: the named people, and every year's assets on
 * today's America/Chicago date (D1: years from `/timeline/buckets`, each year
 * asked with that local day's UTC window through `/search/metadata`). A good
 * sync replaces the stored set; a failed one leaves the last good set serving
 * with its `asOf` (C14), and it reads as `stale` once that is 45 minutes old.
 *
 * The lane may also be nudged (`nudgePensieve`) when the wall photo sources
 * are saved, so the stored wall pool follows the new setting without waiting
 * for the next poll; a nudge runs one more sync once any sync in flight ends.
 *
 * Every Immich server the registry lists (`immichServers`) is synced in
 * turn, one after another, and keeps its own rows (`pensieve_sync` is keyed by
 * `(server, kind)`, migration `008_sync_per_server.sql`): a server that fails
 * keeps its last good set and records its own error while the others update.
 * Its wall plan, and the Immich version gate behind it, are its own too.
 * Adding, editing, re-keying or removing a server nudges the lane.
 *
 * Reads never reach Immich from here. The home row, the wall and `/today`
 * render the stored set, so a slow or absent Immich cannot slow them down.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB, Migration } from '../../db.ts';
import { dayOf, shiftDay, startOfDay, tz } from '../calendar/time.ts';
import { ImmichError, listAlbums, listPeople, listTags, MIN_FILTER_VERSION, searchMetadataAll, searchMetadataPage, serverVersion, timelineBuckets, versionAtLeast, type ImmichConfig, type TimelineBucket } from './immich.ts';
import { assetPeople, rankImages, rankYear, YEAR_ITEMS, storedItems, type PensieveStatus, type StoredItem, type StoredPerson } from './items.ts';
import { sweepOrphans } from './cache.ts';
import { isPensieveDemo } from '../../demo/index.ts';
import { eligibleImages, filtering, wallPlan, type DayMembership, type WallPlan } from './wall-filter.ts';
import { wallFingerprint, wallSettings } from './wall-sources.ts';
import { immichServers, onServersChanged, registeredIds, type ImmichServer } from './servers.ts';

const REBUILD = readFileSync(join(import.meta.dir, '008_sync_per_server.sql'), 'utf8');

export const MIGRATIONS: Migration[] = [
  {
    // The rebuild runs only while the table has no `server` column, so running it again changes nothing.
    name: 'pensieve/008_sync_per_server.sql',
    sql: 'SELECT 1',
    run: (db) => {
      const cols = db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('pensieve_sync')").all();
      if (cols.length && !cols.some((c) => c.name === 'server')) db.exec(REBUILD);
    },
  },
];

const syncListeners: Array<(db: DB) => void> = [];

/** Register a background listener invoked whenever `startPensieve` records a good `today` sync. */
export function onPensieveSynced(fn: (db: DB) => void): void {
  syncListeners.push(fn);
}

export const STALE_AFTER_MS = 45 * 60 * 1000;
export const DEFAULT_POLL_MS = 900_000;
export const MIN_POLL_MS = 300_000;

export function pollMs(): number {
  const raw = Number(process.env.BURROW_PENSIEVE_POLL_MS);
  if (!process.env.BURROW_PENSIEVE_POLL_MS || !Number.isFinite(raw) || raw <= 0) return DEFAULT_POLL_MS;
  return Math.max(MIN_POLL_MS, Math.round(raw));
}

/** One day's year: every visible asset counted, `videos` of them videos, up to twelve kept to show, plus ranked Live Photos. */
export type StoredYear = { year: number; count: number; videos: number; items: StoredItem[]; live?: StoredItem[];
  /** Only with a filtering wall plan: the photos the wall may show, ranked; its Live Photos; every eligible image id of the day. */
  wall?: StoredItem[]; wallLive?: StoredItem[]; wallIds?: string[] };
/** One year of the whole library, from Immich's month buckets (C42). */
export type LibraryYear = { year: number; count: number };
/**
 * A good sync: today's memories, and every year the library holds, newest
 * first. `library` rides with the day because the same bucket read finds
 * both; a set stored before it existed reads as an empty library.
 */
export type TodayPayload = { total: number; years: StoredYear[]; library?: LibraryYear[];
  /** The plan's fingerprint; present only when the wall pool was filtered. */
  wallFingerprint?: string;
  /** Present only when the wall may show no photo from this day: photos from the rest of the library to stand in (`pullStandIns`). */
  standIns?: StoredItem[] };

type SyncRow = {
  server: string;
  kind: 'today' | 'people';
  day: string | null;
  as_of: string | null;
  attempted_at: string | null;
  error: string | null;
  payload: string | null;
};

function syncRow(db: DB, server: string, kind: SyncRow['kind']): SyncRow | null {
  return db.query<SyncRow, [string, string]>('SELECT * FROM pensieve_sync WHERE server = ? AND kind = ?').get(server, kind) ?? null;
}

function todayOf(row: SyncRow | null): { day: string; asOf: string; payload: TodayPayload } | null {
  if (!row?.payload || !row.as_of || !row.day) return null;
  try {
    return { day: row.day, asOf: row.as_of, payload: JSON.parse(row.payload) as TodayPayload };
  } catch {
    return null;
  }
}

function peopleOf(row: SyncRow | null): { asOf: string; people: StoredPerson[] } | null {
  if (!row?.payload || !row.as_of) return null;
  try {
    return { asOf: row.as_of, people: JSON.parse(row.payload) as StoredPerson[] };
  } catch {
    return null;
  }
}

/** One server's last good on-this-day set, or null when it has never had one. */
export function storedToday(db: DB, server: string): { day: string; asOf: string; payload: TodayPayload } | null {
  return todayOf(syncRow(db, server, 'today'));
}

/** One server's last good list of named, unhidden people, or null. */
export function storedPeople(db: DB, server: string): { asOf: string; people: StoredPerson[] } | null {
  return peopleOf(syncRow(db, server, 'people'));
}

/**
 * Every server's rows of one kind, in registry order (`registeredIds`: `.env`
 * first, then the page's by position, at most MAX_SERVERS), read without
 * opening a key. A server whose key is missing or cannot be read is left out:
 * its set counts in no view until its key is entered again.
 */
function rowsOf(db: DB, kind: SyncRow['kind']): SyncRow[] {
  const rows = new Map(db.query<SyncRow, [string]>('SELECT * FROM pensieve_sync WHERE kind = ?').all(kind).map((r) => [r.server, r]));
  return registeredIds(db).map((id) => rows.get(id)).filter((r): r is SyncRow => r !== undefined);
}

/** Every registered server's last good on-this-day set, in registry order; a server with none is left out. */
export function storedTodays(db: DB): { server: string; day: string; asOf: string; payload: TodayPayload }[] {
  return rowsOf(db, 'today').flatMap((r) => {
    const t = todayOf(r);
    return t ? [{ server: r.server, ...t }] : [];
  });
}

/** Every registered server's last good people list, in registry order; a server with none is left out. */
export function storedPeoples(db: DB): { server: string; asOf: string; people: StoredPerson[] }[] {
  return rowsOf(db, 'people').flatMap((r) => {
    const p = peopleOf(r);
    return p ? [{ server: r.server, ...p }] : [];
  });
}

/**
 * Each registered server's on-this-day sync, for the Connections cards: when
 * its set was last good, and why its last try failed (null once one works).
 * The error is the sync's own words, which never carry a key.
 */
export function serverSyncState(db: DB): { server: string; asOf: string | null; error: string | null }[] {
  const rows = new Map(rowsOf(db, 'today').map((r) => [r.server, r]));
  return registeredIds(db).map((server) => {
    const r = rows.get(server);
    return { server, asOf: r?.as_of ?? null, error: r?.error ?? null };
  });
}

/** Each registered server's people-sync error, by server id (a server whose people lane last worked is left out). */
export function serverPeopleErrors(db: DB): Map<string, string> {
  return new Map(rowsOf(db, 'people').filter((r) => r.error).map((r) => [r.server, r.error!]));
}

/**
 * The contract's status in one place, so every surface answers the same.
 * `asOf` is the newest of the merged servers' sets, so the status is the best
 * of theirs: `ok` while any one is current. No server at all is
 * `not_connected`, unless demo mode stands in.
 */
export function statusOf(db: DB, asOf: string | null, at: number): PensieveStatus {
  if (registeredIds(db).length === 0 && !isPensieveDemo(db)) return 'not_connected';
  if (!asOf) return 'offline';
  const stamp = Date.parse(asOf);
  return Number.isNaN(stamp) || at - stamp > STALE_AFTER_MS ? 'stale' : 'ok';
}

/** Whether the server is still in the registry; a server removed while its sync ran must leave no rows behind. */
function stillListed(db: DB, server: string): boolean {
  return registeredIds(db).includes(server);
}

function recordGood(db: DB, server: string, kind: SyncRow['kind'], day: string | null, payload: unknown, at: number): void {
  if (!stillListed(db, server)) return;
  const stamp = new Date(at).toISOString();
  db.query(
    `INSERT INTO pensieve_sync (server, kind, day, as_of, attempted_at, error, payload) VALUES (?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(server, kind) DO UPDATE SET day = excluded.day, as_of = excluded.as_of,
       attempted_at = excluded.attempted_at, error = NULL, payload = excluded.payload`,
  ).run(server, kind, day, stamp, stamp, JSON.stringify(payload));
}

/** A failure keeps the server's last good payload and its asOf; it records only when and why. */
function recordFailure(db: DB, server: string, kind: SyncRow['kind'], message: string, at: number): void {
  if (!stillListed(db, server)) return;
  const stamp = new Date(at).toISOString();
  db.query(
    `INSERT INTO pensieve_sync (server, kind, attempted_at, error) VALUES (?, ?, ?, ?)
     ON CONFLICT(server, kind) DO UPDATE SET attempted_at = excluded.attempted_at, error = excluded.error`,
  ).run(server, kind, stamp, message);
}

function failureText(error: unknown): string {
  return error instanceof ImmichError ? error.message : 'Pensieve could not read Immich';
}

/** `2016-02-29` exists; `2017-02-29` does not, and that year simply has no such day. */
export function realDay(key: string): boolean {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Run `work` over `items`, `width` at a time. */
async function pooled<T, R>(items: readonly T[], width: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]!);
    }
  }));
  return out;
}

/** A local calendar day as the UTC window Immich searches: its first instant to the last before the next day. */
export function dayWindow(key: string, zone = tz()): { takenAfter: string; takenBefore: string } {
  return {
    takenAfter: new Date(startOfDay(key, zone)).toISOString(),
    takenBefore: new Date(startOfDay(shiftDay(key, 1), zone) - 1).toISOString(),
  };
}

/** A local calendar year as the same kind of window: 1 January to the last instant of 31 December. */
export function yearWindow(year: number, zone = tz()): { takenAfter: string; takenBefore: string } {
  return {
    takenAfter: new Date(startOfDay(`${year}-01-01`, zone)).toISOString(),
    takenBefore: new Date(startOfDay(`${year + 1}-01-01`, zone) - 1).toISOString(),
  };
}

/** The most one day of one year can hold in a single ask; the sync and "+N more" share it. */
export const DAY_SIZE = 1000;

/**
 * Every asset of one year on `day`'s date, visible ones only, in the order
 * Immich keeps them: every page Immich has, so a day of more than one page
 * is counted and ranked whole (review fix: pagination).
 */
export async function pullDay(cfg: ImmichConfig, year: number, day: string, zone = tz(), signal?: AbortSignal): Promise<StoredItem[]> {
  const key = `${year}${day.slice(4)}`;
  if (!realDay(key)) return [];
  return storedItems(await searchMetadataAll(cfg, {
    ...dayWindow(key, zone), size: DAY_SIZE, withExif: true, withPeople: true, order: 'asc',
  }, signal));
}

/** The year a bucket is in, when it is a believable one: after 1900 and not after `thisYear`. */
function bucketYear(bucket: TimelineBucket, thisYear: number): number | null {
  const year = Number(bucket.timeBucket.slice(0, 4));
  return bucket.count > 0 && Number.isInteger(year) && year > 1900 && year <= thisYear ? year : null;
}

/** Every year the library holds, newest first, with how many assets Immich counts in it. */
export function libraryYears(buckets: readonly TimelineBucket[], thisYear: number): LibraryYear[] {
  const counts = new Map<number, number>();
  for (const bucket of buckets) {
    const year = bucketYear(bucket, thisYear);
    if (year !== null) counts.set(year, (counts.get(year) ?? 0) + bucket.count);
  }
  return [...counts].map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year);
}

/**
 * Which of one day's assets the plan's albums and tags hold: one ask per id,
 * unioned. A failed ask throws, so the sync keeps its last good set.
 */
export function dayMembership(cfg: ImmichConfig, key: string, plan: WallPlan, zone = tz(), signal?: AbortSignal): Promise<DayMembership> {
  return windowMembership(cfg, dayWindow(key, zone), plan, signal);
}

/** The same for any window of time. */
async function windowMembership(
  cfg: ImmichConfig, window: { takenAfter: string; takenBefore: string }, plan: WallPlan, signal?: AbortSignal,
): Promise<DayMembership> {
  const ask = async (field: 'albumIds' | 'tagIds', id: string): Promise<string[]> =>
    (await searchMetadataAll(cfg, { ...window, [field]: [id], size: DAY_SIZE, order: 'asc' }, signal))
      .map((raw) => (raw as { id?: unknown })?.id)
      .filter((id): id is string => typeof id === 'string');
  const asks = [
    ...plan.includeAlbums.map((id) => ({ side: 'included' as const, field: 'albumIds' as const, id })),
    ...plan.includeTags.map((id) => ({ side: 'included' as const, field: 'tagIds' as const, id })),
    ...plan.excludeAlbums.map((id) => ({ side: 'excluded' as const, field: 'albumIds' as const, id })),
    ...plan.excludeTags.map((id) => ({ side: 'excluded' as const, field: 'tagIds' as const, id })),
  ];
  // Sequential: the year pool above is already width 4, so total searches in flight stay at 4.
  const found = await pooled(asks, 1, (a) => ask(a.field, a.id));
  const included = new Set<string>();
  const excluded = new Set<string>();
  asks.forEach((a, i) => { for (const id of found[i]!) (a.side === 'included' ? included : excluded).add(id); });
  return { included, excluded };
}

/**
 * Every earlier year's assets on `day` (a local date), as D1 decided, and the
 * library's whole year list from the same bucket read (C42).
 *
 * The current year is not a memory, so it is left out of the day. A month
 * bucket in Immich is keyed by the asset's local date, which is the date this
 * asks for.
 */
export async function pullToday(cfg: ImmichConfig, day: string, zone = tz(), signal?: AbortSignal, plan?: WallPlan): Promise<TodayPayload> {
  const walled = plan && filtering(plan) ? plan : null;
  const thisYear = Number(day.slice(0, 4));
  const month = day.slice(5, 7);
  const buckets = await timelineBuckets(cfg, signal);
  const years = [...new Set(buckets
    .filter((bucket) => bucket.timeBucket.slice(5, 7) === month)
    .map((bucket) => bucketYear(bucket, thisYear))
    .filter((year): year is number => year !== null && year < thisYear))]
    .sort((a, b) => b - a);
  const found = await pooled(years, 4, async (year): Promise<StoredYear | null> => {
    const items = await pullDay(cfg, year, day, zone, signal);
    if (!items.length) return null;
    const videos = items.filter((item) => item.kind === 'video').length;
    const live = rankImages(items.filter((item) => item.kind === 'image' && Boolean(item.livePhotoVideoId))).slice(0, 24);
    const base: StoredYear = { year, count: items.length, videos, items: rankYear(items), ...(live.length ? { live } : {}) };
    if (!walled) return base;
    const eligible = eligibleImages(items, walled, await dayMembership(cfg, `${year}${day.slice(4)}`, walled, zone, signal));
    const wallLive = rankImages(eligible.filter((item) => Boolean(item.livePhotoVideoId))).slice(0, 24);
    return {
      ...base,
      wall: rankImages(eligible).slice(0, YEAR_ITEMS),
      ...(wallLive.length ? { wallLive } : {}),
      wallIds: eligible.map((item) => item.id),
    };
  });
  const kept = found.filter((year): year is StoredYear => year !== null);
  const wallHasPhoto = kept.some((year) => (walled ? year.wall ?? [] : year.items).some((item) => item.kind === 'image'));
  const standIns = wallHasPhoto ? [] : await pullStandIns(cfg, buckets, day, zone, signal, walled ?? undefined).catch(() => {
    // The day itself was read well: its set is kept, and the next poll asks for stand-ins again.
    console.warn('[pensieve] no photos from this day, and the rest of the library could not be read; trying again at the next poll');
    return [];
  });
  return {
    total: kept.reduce((sum, year) => sum + year.count, 0), years: kept, library: libraryYears(buckets, thisYear),
    ...(walled ? { wallFingerprint: walled.fingerprint } : {}),
    ...(standIns.length ? { standIns } : {}),
  };
}

/** At most this many months of the library are read for one day's stand-ins, and this many photos kept from each. */
export const STAND_IN_MONTHS = 8;
export const STAND_INS_PER_MONTH = 3;
/** How many photos of a month are looked through for its three. */
const STAND_IN_LOOK = 100;
/** How many albums, tags and people of a "matching" wall are asked which months they hold. */
const STAND_IN_SOURCES = 8;

type SourceFilter = { albumIds?: string[]; tagIds?: string[]; personIds?: string[] };

/** The same list in an order that belongs to `day`: the same all day, another tomorrow. */
function dealt<T>(items: readonly T[], day: string, key: (item: T) => string): T[] {
  return items.map((item) => ({ item, at: Bun.hash.crc32(`${day}|${key(item)}`), key: key(item) }))
    .sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))
    .map(({ item }) => item);
}

/** A local calendar month (`2019-08`) as the UTC window Immich searches. */
function monthWindow(month: string, zone: string): { takenAfter: string; takenBefore: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return {
    takenAfter: new Date(startOfDay(`${month}-01`, zone)).toISOString(),
    takenBefore: new Date(startOfDay(next, zone) - 1).toISOString(),
  };
}

/** Taken by a camera, as far as Immich knows: a screenshot or a saved picture names no camera. */
function byCamera(raw: unknown): boolean {
  const make = (raw as { exifInfo?: { make?: unknown } | null } | null)?.exifInfo?.make;
  return typeof make === 'string' && make.trim() !== '';
}

/**
 * Photos from the rest of the library, for a day the wall has none of its own:
 * a few from each of up to STAND_IN_MONTHS months, drawn by the date, so every
 * poll of a day finds the same ones and the next day finds others. Only photos
 * the wall may show: a "matching" wall draws from its own albums, tags and
 * people alone, and nothing kept off the wall is taken. In each month, photos
 * a camera took come before screenshots, and photos of named people first.
 */
export async function pullStandIns(
  cfg: ImmichConfig, buckets: readonly TimelineBucket[], day: string, zone = tz(), signal?: AbortSignal, plan?: WallPlan,
): Promise<StoredItem[]> {
  const thisYear = Number(day.slice(0, 4));
  const earlier = (item: StoredItem) => item.kind === 'image' && item.takenAt.slice(0, 10) < day;
  let months: { month: string; filter: SourceFilter }[];
  if (plan?.mode === 'matching') {
    const sources: SourceFilter[] = [
      ...plan.includeAlbums.map((id) => ({ albumIds: [id] })),
      ...plan.includeTags.map((id) => ({ tagIds: [id] })),
      ...[...plan.includePeople].map((id) => ({ personIds: [id] })),
    ];
    const found = await pooled(dealt(sources, day, (s) => JSON.stringify(s)).slice(0, STAND_IN_SOURCES), 4, async (filter) => {
      const { items } = await searchMetadataPage(cfg, { ...filter, type: 'IMAGE', size: DAY_SIZE, order: 'desc' }, signal);
      return [...new Set(storedItems(items).filter(earlier).map((item) => item.takenAt.slice(0, 7)))].map((month) => ({ month, filter }));
    });
    months = found.flat();
  } else {
    months = buckets
      .filter((bucket) => bucketYear(bucket, thisYear) !== null && /^\d{4}-\d{2}/.test(bucket.timeBucket) && bucket.timeBucket.slice(0, 7) <= day.slice(0, 7))
      .map((bucket) => ({ month: bucket.timeBucket.slice(0, 7), filter: {} }));
  }
  const excluding = plan && (plan.excludeAlbums.length || plan.excludeTags.length) ? { ...plan, includeAlbums: [], includeTags: [] } : null;
  const picked = await pooled(dealt(months, day, (m) => JSON.stringify(m)).slice(0, STAND_IN_MONTHS), 4, async ({ month, filter }) => {
    const window = monthWindow(month, zone);
    const { items } = await searchMetadataPage(cfg, {
      ...window, ...filter, type: 'IMAGE', size: STAND_IN_LOOK, withExif: true, withPeople: true, order: 'asc',
    }, signal);
    const off = excluding && items.length ? (await windowMembership(cfg, window, excluding, signal)).excluded : new Set<string>();
    const allowed = (raws: readonly unknown[]) => storedItems(raws).filter((item) => earlier(item) && !off.has(item.id));
    const camera = allowed(items.filter(byCamera));
    return rankImages(dealt(camera.length ? camera : allowed(items), day, (item) => item.id)).slice(0, STAND_INS_PER_MONTH);
  });
  const seen = new Set<string>();
  const out: StoredItem[] = [];
  for (let round = 0; round < STAND_INS_PER_MONTH; round++) {
    for (const month of picked) {
      const item = month[round];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** Named, unhidden people, in Immich's own order. */
export async function pullPeople(cfg: ImmichConfig, signal?: AbortSignal): Promise<StoredPerson[]> {
  return assetPeople(await listPeople(cfg, signal));
}

/** One server's part of a poll. */
export type ServerOutcome = { id: string; result: 'synced' | 'failed'; error?: string };

/**
 * One poll over every server. `result` is `synced` when any server synced
 * whole; `years`, `total` and `people` add up the servers whose sets were
 * stored; `error` is the first server's error when none synced whole.
 */
export type SyncOutcome = {
  result: 'dormant' | 'synced' | 'failed'; day?: string; years?: number; total?: number; people?: number; error?: string;
  servers?: ServerOutcome[];
};

/** A server's lane, as today's one-server sync answered it. */
type LaneOutcome = { result: 'synced' | 'failed'; years?: number; total?: number; people?: number; error?: string };

type Runtime = { timer?: ReturnType<typeof setInterval>; flight?: Promise<SyncOutcome>; run?: () => void; nudged?: boolean; armed?: boolean };
const runtimes = new WeakMap<DB, Runtime>();
function runtime(db: DB): Runtime {
  let rt = runtimes.get(db);
  if (!rt) { rt = {}; runtimes.set(db, rt); }
  return rt;
}

/**
 * One server's poll: the people, then today's set. Each half keeps its own
 * last good copy, so a failed people read never throws away a good
 * on-this-day set. The wall plan is this server's own: its picks, its albums
 * and tags, its version gate; a plan that cannot be computed fails this
 * server's set only.
 */
async function syncServer(db: DB, server: ImmichServer, day: string, at: number): Promise<LaneOutcome> {
  const cfg: ImmichConfig = server;
  let people: StoredPerson[] | null = null;
  let error: string | undefined;
  try {
    people = await pullPeople(cfg);
    recordGood(db, server.id, 'people', null, people, at);
  } catch (e) {
    error = failureText(e);
    recordFailure(db, server.id, 'people', error, at);
  }
  try {
    const settings = wallSettings(db, server.id);
    let plan: WallPlan | undefined;
    if (wallFingerprint(settings) !== 'all|') {
      // An Immich older than the filter fields ignores them, which would read as "everything included": refuse instead.
      if (!versionAtLeast(await serverVersion(cfg), MIN_FILTER_VERSION)) {
        throw new ImmichError(null, 'Immich 1.135 or newer is needed to choose wall photos');
      }
      const albums = await listAlbums(cfg);
      const tags = settings.picks.some((p) => p.kind === 'tag') ? await listTags(cfg) : null;
      plan = wallPlan(settings, albums, tags).plan;
    }
    const payload = await pullToday(cfg, day, tz(), undefined, plan);
    recordGood(db, server.id, 'today', day, payload, at);
    return error
      ? { result: 'failed', years: payload.years.length, total: payload.total, error }
      : { result: 'synced', years: payload.years.length, total: payload.total, people: people?.length ?? 0 };
  } catch (e) {
    const message = failureText(e);
    recordFailure(db, server.id, 'today', message, at);
    return { result: 'failed', error: message };
  }
}

/**
 * One poll: every server in turn, one after another, so each Immich sees no
 * more load than it did alone. A server's failure is its own; the loop goes
 * on. Concurrent calls share one flight.
 */
export function syncPensieve(db: DB, at = Date.now()): Promise<SyncOutcome> {
  const rt = runtime(db);
  if (rt.flight) return rt.flight;
  const flight = (async (): Promise<SyncOutcome> => {
    const servers = await immichServers(db);
    if (!servers.length) return { result: 'dormant' };
    const day = dayOf(at, tz());
    const lanes: LaneOutcome[] = [];
    const parts: ServerOutcome[] = [];
    for (const server of servers) {
      let lane: LaneOutcome;
      try {
        lane = await syncServer(db, server, day, at);
      } catch (e) {
        // syncServer records its own failures; this guards the loop against anything it did not foresee.
        lane = { result: 'failed', error: failureText(e) };
      }
      lanes.push(lane);
      parts.push(lane.result === 'synced' ? { id: server.id, result: 'synced' } : { id: server.id, result: 'failed', ...(lane.error ? { error: lane.error } : {}) });
    }
    const stored = lanes.filter((l) => l.years !== undefined);
    const sum = (pick: (l: LaneOutcome) => number | undefined) => stored.reduce((n, l) => n + (pick(l) ?? 0), 0);
    if (lanes.some((l) => l.result === 'synced')) {
      return { result: 'synced', day, years: sum((l) => l.years), total: sum((l) => l.total), people: sum((l) => l.people), servers: parts };
    }
    const error = lanes.find((l) => l.error)?.error;
    return stored.length
      ? { result: 'failed', day, years: sum((l) => l.years), total: sum((l) => l.total), error, servers: parts }
      : { result: 'failed', day, error, servers: parts };
  })();
  rt.flight = flight;
  void flight.finally(() => { if (rt.flight === flight) rt.flight = undefined; });
  return flight;
}

function logOutcome(outcome: SyncOutcome): void {
  if (outcome.result === 'synced') {
    console.log(`Pensieve · ${outcome.day}: ${outcome.total} memories across ${outcome.years} years, ${outcome.people} named people`);
  } else if (outcome.result === 'failed' && outcome.years !== undefined) {
    console.log(`Pensieve · ${outcome.day}: ${outcome.total} memories across ${outcome.years} years; people sync failed, keeping the last good list: ${outcome.error}`);
  } else if (outcome.result === 'failed') {
    console.log(`Pensieve · sync failed, keeping the last good set: ${outcome.error}`);
  }
  // With more than one server, say which one failed; its own last good set stands.
  if ((outcome.servers?.length ?? 0) > 1) {
    for (const part of outcome.servers!) {
      if (part.result === 'failed') console.log(`Pensieve · server ${part.id} failed, keeping its last good set: ${part.error ?? 'unknown error'}`);
    }
  }
}

/**
 * The background lane, started by the SERVER ENTRY POINT alone.
 *
 * Unconfigured is a normal, supported state (C11): one line, no timer, no
 * request, and every surface answers `not_connected`. Configured, the first
 * poll runs at once and then every pollMs(); a poll after local midnight
 * finds the new date, so the set rolls within one poll (C13).
 */
export function startPensieve(db: DB): void {
  const rt = runtime(db);
  if (registeredIds(db).length === 0) {
    // Armed: a page server added later starts the lane (`onServersChanged` below), without a restart.
    if (!rt.armed) console.log('Pensieve is dormant: BURROW_IMMICH_URL and BURROW_IMMICH_KEY are not both set');
    rt.armed = true;
    return;
  }
  rt.armed = false;
  if (rt.timer) return;
  sweepOrphans(db);
  const run = () => {
    void syncPensieve(db, Date.now())
      .then((outcome) => {
        logOutcome(outcome);
        if (outcome.result === 'synced' || outcome.years !== undefined) {
          for (const fn of syncListeners) {
            try {
              fn(db);
            } catch {
              console.warn('Pensieve sync listener failed');
            }
          }
        }
      })
      .catch(() => console.error('Pensieve poll failed'));
  };
  rt.run = run;
  run();
  rt.timer = setInterval(run, pollMs());
  (rt.timer as unknown as { unref?: () => void }).unref?.();
  console.log(`Pensieve is reading the house Immich every ${Math.round(pollMs() / 1000)}s`);
}

/** Tests only: stop the lane a test started. */
export function stopPensieve(db: DB): void {
  const rt = runtime(db);
  if (rt.timer) clearInterval(rt.timer);
  rt.timer = undefined;
  rt.run = undefined;
  rt.armed = false;
}

/**
 * A settings save asks the lane for one more sync, after the one in flight
 * (which read the old setting) settles. Several nudges share one rerun.
 * Nothing happens unless `startPensieve`'s lane is running.
 */
export function nudgePensieve(db: DB): void {
  const rt = runtime(db);
  if (!rt.timer || !rt.run || rt.nudged) return;
  if (!rt.flight) { rt.run(); return; }
  rt.nudged = true;
  void rt.flight.catch(() => undefined).finally(() => {
    rt.nudged = false;
    rt.run?.();
  });
}

/**
 * A server added, edited, given a new key or removed: the lane syncs again
 * once any sync in flight ends, so the change shows within one sync rather
 * than one poll. A lane the start hook left dormant (no server then) starts
 * now that there is one. Nothing happens unless the start hook ran.
 */
onServersChanged((db) => {
  const rt = runtime(db);
  if (rt.armed && !rt.timer) startPensieve(db);
  else nudgePensieve(db);
});
