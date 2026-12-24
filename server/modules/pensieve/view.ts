/**
 * Every Pensieve surface, built to the run ISA's API contract.
 *
 * `/today`, the home widget and the wall panel all render the one merged set
 * through `todayView`, so the kitchen cannot drift from the phone. Each Immich
 * server keeps its own stored set (`sync.ts`); a view merges every server
 * whose key works (`registeredIds`) when it is read (`merge.ts`). Search, a
 * year page and "+N more" ask each server live and merge the answers; they
 * report `offline` rather than fail when no server answers.
 */

import { badRequest, notFound } from '../../lib/http.ts';
import type { DB } from '../../db.ts';
import { nameFor } from '../../lib/guests.ts';
import { dayOf, tz } from '../calendar/time.ts';
import { searchMetadata, searchMetadataPage, searchSmart, type ImmichConfig } from './immich.ts';
import {
  agoWords, assetPath, facePath, itemRef, rankImages, renderItem, serverOf, storedItems, uuid, type PensieveItem, type PensieveStatus, type StoredItem,
} from './items.ts';
import { familyPerson, mappedNames, mappedUsers, mappingRows } from './mapping.ts';
import { decodeCursor, decodeLaneCursor, encodeCursor, interleave, mergeLibrary, mergeYears, type YearCursor } from './merge.ts';
import { immichServers, PRIMARY_SERVER, registeredIds, serverById, serverNames, serverParam, type ImmichServer } from './servers.ts';
import { wallFingerprint, wallSettings } from './wall-sources.ts';
import { pullDay, statusOf, storedPeoples, storedTodays, yearWindow, type LibraryYear, type TodayPayload } from './sync.ts';
import { demoPensieveStoredView, isPensieveDemo } from '../../demo/index.ts';

export type PensieveYear = { year: number; ago: string; count: number; videos: number; items: PensieveItem[] };
export type PensieveToday = { status: PensieveStatus; asOf: string | null; date: string; total: number; years: PensieveYear[] };
/** A person Immich named on one server: `server` and its `serverName`, the family's name for them, and their face. */
export type PensievePerson = { id: string; server: string; serverName: string; name: string; immichName: string; userId: string | null; face: string };
/** One family member on the People page, once however many servers link them: `servers` are the ones that do. */
export type PensieveFamilyRow = { userId: string; name: string; face: string | null; servers: { id: string; name: string }[]; href: string };
/** One server's people that no family member is linked to. */
export type PensieveUnlinked = { server: string; serverName: string; people: PensievePerson[] };
/** A family member's page: every linked person's photos on every server, newest first, a page at a time. */
export type PensieveMemberPage = {
  member: { userId: string; name: string; face: string | null };
  status: PensieveStatus;
  items: PensieveItem[];
  nextCursor: string | null;
};
export type PensieveSlide = { year: number; ago: string; people: string[]; place: string | null; src: string };
/** Every year the library holds, newest first; `first` and `last` are its oldest and newest (C42). */
export type PensieveLibrary = { status: PensieveStatus; asOf: string | null; first: number | null; last: number | null; years: LibraryYear[] };
/**
 * One page of one year, newest first (C42). `nextCursor` goes on across every
 * server; `page` and `nextPage` are the older numbered paging, which a house
 * of the `.env` server alone still answers so an older page keeps working.
 */
export type PensieveYearPage = { status: PensieveStatus; year: number; page: number; items: PensieveItem[]; nextPage: number | null; nextCursor: string | null };
/** Every photo and video of one year on the stored day's date (C43). */
export type PensieveDay = { status: PensieveStatus; date: string; year: number; ago: string; items: PensieveItem[] };

export const SEARCH_LIMIT = 48;
export const PERSON_LIMIT = 96;
export const YEAR_PAGE = 96;
export const MAX_YEAR_PAGE = 1000;
/** The furthest one server's position in a year cursor may be: the start of the last page numbered paging allowed. */
const MAX_YEAR_OFFSET = (MAX_YEAR_PAGE - 1) * YEAR_PAGE;
export const WIDGET_YEARS = 8;
export const SLIDES_PER_YEAR = 3;
export const MAX_SLIDES = 24;
export const MAX_QUERY = 200;

type ViewYear = { year: number; ago: string; count: number; videos: number; items: StoredItem[]; live?: StoredItem[] };
type StoredView = {
  day: string;
  asOf: string;
  years: ViewYear[];
  total: number;
  library: LibraryYear[];
  /** One server's stored payload as parsed once for this request; absent on a merged or demo view. */
  payload?: TodayPayload;
};
/** One server's stored set as a view: its items carry the server. */
type ServerSet = { server: string; view: StoredView & { payload: TodayPayload } };

const isImage = (item: StoredItem) => item.kind === 'image';
const tag = (items: readonly StoredItem[], server: string): StoredItem[] => items.map((item) => ({ ...item, server }));
/** A year's Live Photos: the stored list, or for a set stored before it carried one, the Live Photos among its items. */
const liveOf = (live: readonly StoredItem[] | undefined, items: readonly StoredItem[]) =>
  live ?? items.filter((item) => isImage(item) && Boolean(item.livePhotoVideoId));

function serverStored(server: string, stored: { day: string; asOf: string; payload: TodayPayload }): ServerSet {
  const thisYear = Number(stored.day.slice(0, 4));
  return {
    server,
    view: {
      day: stored.day,
      asOf: stored.asOf,
      total: stored.payload.total,
      years: stored.payload.years.map((year) => ({
        year: year.year,
        ago: agoWords(thisYear - year.year),
        count: year.count,
        // A set stored before the count carried its videos counts the ones it kept.
        videos: typeof year.videos === 'number' ? year.videos : year.items.filter((item) => item.kind === 'video').length,
        items: tag(year.items, server),
        live: tag(liveOf(Array.isArray(year.live) ? year.live : undefined, year.items), server),
      })),
      library: Array.isArray(stored.payload.library) ? stored.payload.library : [],
      payload: stored.payload,
    },
  };
}

/**
 * Every merged server's last stored set, in registry order: only servers whose
 * key works (`storedTodays` reads `registeredIds`), whatever day each holds.
 * The library index reads these: a library's years do not turn with the day.
 */
function everyServerSet(db: DB): ServerSet[] {
  return storedTodays(db).map((set) => serverStored(set.server, set));
}

/** Only the sets of the newest day any of them holds. */
function newestDay(sets: readonly ServerSet[]): ServerSet[] {
  const day = sets.reduce((newest, set) => (set.view.day > newest ? set.view.day : newest), '');
  return sets.filter((set) => set.view.day === day);
}

/**
 * Every merged server's stored set of the newest day any of them holds, so a
 * server whose sync has not yet turned the day never puts yesterday's
 * memories under today's date.
 */
function serverSets(db: DB): ServerSet[] {
  return newestDay(everyServerSet(db));
}

/**
 * The servers' sets as one view: On This Day from the newest day's sets, each
 * server's years picked by `years`; the library from every server's last set
 * (`all`), so a server lagging a day keeps its years on the rail. `asOf` is
 * the newest, so the status is the best of theirs.
 */
function merged(all: readonly ServerSet[], years: (set: ServerSet) => readonly ViewYear[]): StoredView | null {
  const sets = newestDay(all);
  const first = sets[0];
  if (!first) return null;
  const thisYear = Number(first.view.day.slice(0, 4));
  return {
    day: first.view.day,
    asOf: sets.reduce((newest, set) => (set.view.asOf > newest ? set.view.asOf : newest), first.view.asOf),
    total: sets.reduce((sum, set) => sum + set.view.total, 0),
    years: mergeYears(sets.map((set) => ({ server: set.server, years: years(set) })))
      .map((year) => ({ ...year, ago: agoWords(thisYear - year.year) })),
    library: mergeLibrary(all.map((set) => ({ server: set.server, library: set.view.library }))),
  };
}

/** Whether any server is merged; with none, demo mode may stand in for `primary`. */
const connected = (db: DB) => registeredIds(db).length > 0;

/** What every family view reads: every server's set merged, demo when no server is set up, null when there is none. */
function storedView(db: DB): StoredView | null {
  if (!connected(db)) return isPensieveDemo(db) ? demoPensieveStoredView() : null;
  return merged(everyServerSet(db), (set) => set.view.years);
}

/**
 * One server's part of the kitchen wall: its stored set, narrowed to its wall
 * pool when its sync filtered one. It fails closed, per server: a set stored
 * under other settings than that server's own today (saved, no sync since)
 * gives the wall none of that server's years, and the other servers' stand.
 */
function wallYears(db: DB, set: ServerSet): ViewYear[] {
  const { payload } = set.view;
  const was = payload.wallFingerprint ?? 'all|';
  const now = wallFingerprint(wallSettings(db, set.server));
  if (was === 'all|' && now === 'all|') return set.view.years;
  if (was !== now) return [];
  const pool = new Map(payload.years.map((year) => [year.year, year] as const));
  const years: ViewYear[] = [];
  for (const year of set.view.years) {
    const mine = pool.get(year.year);
    if (!mine?.wall?.length) continue;
    const items = tag(mine.wall, set.server);
    years.push({ ...year, items, live: tag(liveOf(mine.wallLive, mine.wall), set.server), count: mine.wallIds?.length ?? 0, videos: 0 });
  }
  return years;
}

/**
 * What the kitchen wall shows: every server's wall part merged. `asOf` and
 * `day` stay when a server's part is empty, so the status reads normally.
 * Demo is `storedView` itself.
 */
function wallView(db: DB): StoredView | null {
  if (!connected(db)) return isPensieveDemo(db) ? demoPensieveStoredView() : null;
  return merged(everyServerSet(db), (set) => wallYears(db, set));
}

export function todayView(db: DB, at: number, viewerId: string | null): PensieveToday {
  const stored = storedView(db);
  if (!stored) return { status: statusOf(db, null, at), asOf: null, date: dayOf(at, tz()), total: 0, years: [] };
  const names = mappedNames(db, viewerId);
  return {
    status: statusOf(db, stored.asOf, at),
    asOf: stored.asOf,
    date: stored.day,
    total: stored.total,
    years: stored.years.map((year) => ({
      year: year.year, ago: year.ago, count: year.count, videos: year.videos, items: year.items.map((item) => renderItem(item, names)),
    })),
  };
}

/**
 * The home row: one photo per year, newest year first, at most eight years.
 *
 * `dayYears` is every year of today's set, the same count the page shows
 * (C44): a year that holds only a video has no photo for the strip, but it is
 * still a year of this day. When there are more than eight years with a
 * photo, the years whose photo has a named person are kept first.
 */
export function widgetView(db: DB, at: number, viewerId: string | null) {
  const today = todayView(db, at, viewerId);
  const candidates: { year: number; ago: string; item: PensieveItem }[] = [];
  for (const year of today.years) {
    // Items arrive people-first (rankYear), so the first photo is the one with the most named people.
    const item = year.items.find((candidate) => candidate.kind === 'image');
    if (item) candidates.push({ year: year.year, ago: year.ago, item });
  }
  const named = candidates.filter((entry) => entry.item.people.length > 0);
  const kept = new Set([...named, ...candidates.filter((entry) => entry.item.people.length === 0)].slice(0, WIDGET_YEARS));
  const years = candidates.filter((entry) => kept.has(entry));
  return { status: today.status, asOf: today.asOf, total: today.total, dayYears: today.years.map((year) => year.year), years };
}

/** The library's year list (C42), every server's merged, from the last good syncs: no Immich call on a read. */
export function libraryView(db: DB, at: number): PensieveLibrary {
  const stored = storedView(db);
  const years = stored?.library ?? [];
  return {
    status: statusOf(db, stored?.asOf ?? null, at),
    asOf: stored?.asOf ?? null,
    first: years.length ? years[years.length - 1]!.year : null,
    last: years.length ? years[0]!.year : null,
    years,
  };
}

/** A year as a route gives it: four digits, nothing else. Null for anything else. */
function yearParam(raw: unknown): number | null {
  return typeof raw === 'string' && /^\d{4}$/.test(raw) ? Number(raw) : null;
}

/** A page number: 1 when absent, a whole number up to MAX_YEAR_PAGE, else null. */
function pageParam(raw: string | null): number | null {
  if (raw === null || raw === '') return 1;
  if (!/^\d{1,4}$/.test(raw)) return null;
  const page = Number(raw);
  return page >= 1 && page <= MAX_YEAR_PAGE ? page : null;
}

/**
 * The year a route asked for, checked against the library (C42): an integer
 * from the library's first year to its last, or a 404. Dormant, or never
 * synced, the range is unknown; the caller answers in words without asking
 * Immich, so no year reaches Immich unchecked.
 */
function libraryYear(stored: StoredView | null, raw: unknown): { year: number; known: boolean } {
  const year = yearParam(raw);
  if (year === null) throw notFound('no such year');
  if (!stored || stored.library.length === 0) return { year, known: false };
  const first = stored.library[stored.library.length - 1]!.year;
  const last = stored.library[0]!.year;
  if (year < first || year > last) throw notFound('no such year');
  return { year, known: true };
}

/** One server's read of a year from its position on: its visible items, each with where in the read it stood. */
type Lane = {
  server: ImmichServer;
  /** The lane's name in the page's cursor: the server's id on a year page, `server:personId` on a member's page. */
  key: string;
  offset: number;
  found: { item: StoredItem; at: number }[];
  /** How many of Immich's rows the read held, visible or not. */
  width: number;
  more: boolean;
  failed: boolean;
  taken: number;
};

/**
 * One server's year from `offset` on, newest first: the page the offset falls
 * in, from the offset, and the page after it when the offset fell mid-page,
 * so a lane holds a whole page's worth whenever the server has one.
 */
async function readLane(server: ImmichServer, filter: Record<string, unknown>, offset: number, signal?: AbortSignal, key = server.id): Promise<Lane> {
  const lane: Lane = { server, key, offset, found: [], width: 0, more: false, failed: false, taken: 0 };
  const ask = (page: number) => searchMetadataPage(server, {
    ...filter, page, size: YEAR_PAGE, withExif: true, withPeople: true, order: 'desc',
  }, signal);
  const page = Math.floor(offset / YEAR_PAGE) + 1;
  const skip = offset % YEAR_PAGE;
  try {
    const first = await ask(page);
    const raw = first.items.slice(skip);
    let more = first.nextPage !== null;
    if (skip > 0 && more) {
      const second = await ask(page + 1);
      raw.push(...second.items);
      more = second.nextPage !== null;
    }
    const seen = new Set<string>();
    raw.forEach((value, at) => {
      const [item] = storedItems([value]);
      if (!item || seen.has(item.id)) return;
      seen.add(item.id);
      lane.found.push({ item: { ...item, server: server.id }, at });
    });
    lane.width = raw.length;
    // A read that holds nothing cannot move the position on, so it ends the server's year.
    lane.more = more && raw.length > 0;
  } catch {
    lane.failed = true;
  }
  return lane;
}

/**
 * One page of a year's photos and videos across every server, newest first
 * (C42): up to 96, merged by taking whichever server's next item is newest,
 * each server's own order kept. Every item passes the same visibility filter
 * as today's set, so a page may hold fewer than 96 while there is more; a page
 * also ends early where one server's read runs out with more to come, so the
 * next page never holds an item newer than this one's.
 *
 * `nextCursor` holds each unfinished server's position (`YearCursor`); a
 * server that did not answer keeps its position and is asked again on the
 * next page. `?page=` still pages a house of the `.env` server alone, as
 * before; in any other house only page 1 means anything, and `nextPage` is null.
 */
export async function yearView(
  db: DB, rawYear: unknown, rawPage: string | null, viewerId: string | null, signal?: AbortSignal, rawCursor: string | null = null,
): Promise<PensieveYearPage> {
  const stored = storedView(db);
  const { year, known } = libraryYear(stored, rawYear);
  const page = pageParam(rawPage);
  if (page === null) throw notFound('no such page');
  let cursor: YearCursor | null = null;
  if (rawCursor !== null) {
    cursor = decodeCursor(rawCursor);
    if (!cursor || Object.values(cursor).some((at) => at > MAX_YEAR_OFFSET)) throw badRequest('That is not a place in this year.');
  }
  const empty = (status: PensieveStatus): PensieveYearPage => ({ status, year, page, items: [], nextPage: null, nextCursor: null });
  const servers = await immichServers(db);
  if (!servers.length) return empty('not_connected');
  if (!known) return empty('offline');
  const primaryOnly = servers.length === 1 && servers[0]!.id === PRIMARY_SERVER;
  if (!cursor && page > 1 && !primaryOnly) throw notFound('no such page');
  const start: YearCursor = cursor ?? Object.fromEntries(servers.map((server) => [server.id, (page - 1) * YEAR_PAGE]));
  // A server the cursor does not name has finished its year; one it names that has gone since is passed over.
  const lanes = await Promise.all(servers.filter((server) => start[server.id] !== undefined)
    .map((server) => readLane(server, yearWindow(year), start[server.id]!, signal)));
  if (lanes.length && lanes.every((lane) => lane.failed)) return empty('offline');
  const { items, next } = walkLanes(lanes);
  const more = Object.keys(next).length > 0;
  const primaryNext = next[PRIMARY_SERVER];
  const nextPage = primaryOnly && primaryNext !== undefined && primaryNext % YEAR_PAGE === 0 ? primaryNext / YEAR_PAGE + 1 : null;
  // In a house of the one server a cursor is a page boundary, so it still says which page this is.
  const at = start[PRIMARY_SERVER];
  const shown = cursor && primaryOnly && at !== undefined && at % YEAR_PAGE === 0 ? at / YEAR_PAGE + 1 : page;
  return { status: 'ok', year, page: shown, items: rendered(db, items, viewerId), nextPage, nextCursor: more ? encodeCursor(next) : null };
}

/**
 * Up to a page of the lanes' items, newest first: whichever lane's next item is newest goes next, each lane's
 * own order kept. The page ends early where one lane's read runs out with more to come, so the next page never
 * holds an item newer than this one's. `next` holds each unfinished lane's position, under its `key`; a lane that
 * did not answer keeps its own, and is asked again on the next page.
 *
 * Two lanes may hold the same photo (on a member's page, one photo can show two of their people on one server):
 * it goes on the page once, told apart by server and id, and a lane whose next item is a photo already on the page
 * moves past it before its position is written, so the copy is not the next page's first item either.
 */
function walkLanes(lanes: Lane[]): { items: StoredItem[]; next: YearCursor } {
  const items: StoredItem[] = [];
  const shown = new Set<string>();
  const ref = (item: StoredItem) => itemRef(serverOf(item), item.id);
  const skipShown = (lane: Lane) => {
    while (lane.found[lane.taken] && shown.has(ref(lane.found[lane.taken]!.item))) lane.taken += 1;
  };
  while (items.length < YEAR_PAGE) {
    let pick: Lane | null = null;
    let runOut = false;
    for (const lane of lanes) {
      if (lane.failed) continue;
      skipShown(lane);
      const head = lane.found[lane.taken];
      if (!head) {
        if (lane.more) runOut = true;
        continue;
      }
      if (!pick || head.item.takenAt > pick.found[pick.taken]!.item.takenAt) pick = lane;
    }
    if (runOut || !pick) break;
    const item = pick.found[pick.taken]!.item;
    items.push(item);
    shown.add(ref(item));
    pick.taken += 1;
  }
  const next: YearCursor = {};
  for (const lane of lanes) {
    if (!lane.failed) skipShown(lane);
    const head = lane.found[lane.taken];
    const at = lane.failed ? lane.offset : head ? lane.offset + head.at : lane.more ? lane.offset + lane.width : null;
    if (at !== null && at <= MAX_YEAR_OFFSET) next[lane.key] = at;
  }
  return { items, next };
}

/** Lists each oldest first, as one list oldest first: whichever list's next item was taken earliest goes next. */
function oldestFirst(lists: readonly (readonly StoredItem[])[]): StoredItem[] {
  const at = lists.map(() => 0);
  const out: StoredItem[] = [];
  for (;;) {
    let pick = -1;
    lists.forEach((list, i) => {
      const head = list[at[i]!];
      if (head && (pick < 0 || head.takenAt < lists[pick]![at[pick]!]!.takenAt)) pick = i;
    });
    if (pick < 0) return out;
    out.push(lists[pick]![at[pick]!]!);
    at[pick]! += 1;
  }
}

/**
 * "+N more" (C43): every photo and video of one year on the stored set's
 * date, from every merged server, the same local-day window the sync uses,
 * not only the twelve the chapter holds. Only earlier years: the current year
 * is not a memory (D7).
 */
export async function dayView(db: DB, rawYear: unknown, at: number, viewerId: string | null, signal?: AbortSignal): Promise<PensieveDay> {
  const stored = storedView(db);
  const { year, known } = libraryYear(stored, rawYear);
  const date = stored?.day ?? dayOf(at, tz());
  const thisYear = Number(date.slice(0, 4));
  if (known && year >= thisYear) throw notFound('no such year');
  const empty = (status: PensieveStatus): PensieveDay => ({ status, date, year, ago: agoWords(thisYear - year), items: [] });
  const servers = await immichServers(db);
  if (!servers.length) return empty('not_connected');
  if (!known) return empty('offline');
  const merging = new Set(serverSets(db).map((set) => set.server));
  const answers = await Promise.allSettled(servers.filter((server) => merging.has(server.id))
    .map(async (server) => tag(await pullDay(server, year, date, tz(), signal), server.id)));
  const lists = answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : []));
  if (!lists.length) return empty('offline');
  return { status: 'ok', date, year, ago: agoWords(thisYear - year), items: rendered(db, oldestFirst(lists), viewerId) };
}

/**
 * The kitchen wall's slides: photos only (D3), up to three a year, dealt one
 * year at a time newest first so the wall moves across the years quickly.
 */
function slidesFromStored(stored: StoredView, names: ReadonlyMap<string, string>): { slides: PensieveSlide[]; ids: Set<string> } {
  // The wall is for the family: when any of today's photos has a named person,
  // only those go up (C41). A day with none falls back to its other photos.
  // "Named" is whom Immich names in the photo, as the family's own page shows
  // it, never what the wall may print of the name: a photo whose only person
  // has a label the wall prints nothing from is still a named photo, so
  // shortening names changes no photo's place in or out of this set.
  const named = (item: StoredItem) => item.kind === 'image' && renderItem(item, names).people.length > 0;
  const anyNamed = stored.years.some((year) => year.items.some(named));
  const perYear = stored.years.map((year) => ({
    year, images: year.items.filter((item) => item.kind === 'image' && (!anyNamed || named(item))).slice(0, SLIDES_PER_YEAR),
  }));
  const slides: PensieveSlide[] = [];
  const ids = new Set<string>();
  for (let round = 0; round < SLIDES_PER_YEAR && slides.length < MAX_SLIDES; round++) {
    for (const { year, images } of perYear) {
      const image = images[round];
      if (!image || slides.length >= MAX_SLIDES) continue;
      slides.push({ year: year.year, ago: year.ago, people: wallPeople(image, names), place: image.place, src: assetPath(WALL_MOUNT, serverOf(image), image.id, 'preview') });
      ids.add(itemRef(serverOf(image), image.id));
    }
  }
  return { slides, ids };
}

function liveSlidesFromStored(stored: StoredView, names: ReadonlyMap<string, string>): { slides: PensieveSlide[]; ids: Set<string> } {
  const rawPerYear = stored.years.map((year) => ({
    year,
    candidates: (year.live ?? year.items.filter((item) => item.kind === 'image' && Boolean(item.livePhotoVideoId)))
      .filter((item) => item.kind === 'image'),
  }));
  const named = (item: StoredItem) => item.kind === 'image' && renderItem(item, names).people.length > 0;
  const anyNamed = rawPerYear.some(({ candidates }) => candidates.some(named));
  const perYear = rawPerYear.map(({ year, candidates }) => ({
    year,
    images: candidates.filter((item) => !anyNamed || named(item)),
  }));
  const slides: PensieveSlide[] = [];
  const ids = new Set<string>();
  for (let round = 0; slides.length < MAX_SLIDES; round++) {
    let progressed = false;
    for (const { year, images } of perYear) {
      const image = images[round];
      if (!image) continue;
      progressed = true;
      const ref = itemRef(serverOf(image), image.id);
      if (ids.has(ref) || slides.length >= MAX_SLIDES) continue;
      slides.push({ year: year.year, ago: year.ago, people: wallPeople(image, names), place: image.place, src: assetPath(WALL_MOUNT, serverOf(image), image.id, 'preview') });
      ids.add(ref);
    }
    if (!progressed) break;
  }
  return { slides, ids };
}

/**
 * The kitchen wall's slides: photos only (D3), up to three a year, dealt one
 * year at a time newest first so the wall moves across the years quickly.
 * `ids` holds each slide as `server:uuid` (`itemRef`).
 */
export function slidesView(db: DB): { asOf: string | null; slides: PensieveSlide[]; ids: Set<string> } {
  const stored = wallView(db);
  if (!stored) return { asOf: null, slides: [], ids: new Set() };
  return { asOf: stored.asOf, ...slidesFromStored(stored, mappedNames(db, null)) };
}

/**
 * The Daily Burrow's Live Photo pool: Live Photos only, across every year of
 * today's stored set, dealt round-robin newest year first up to MAX_SLIDES.
 */
export function liveSlidesView(db: DB): { asOf: string | null; slides: PensieveSlide[]; ids: Set<string> } {
  const stored = wallView(db);
  if (!stored) return { asOf: null, slides: [], ids: new Set() };
  return { asOf: stored.asOf, ...liveSlidesFromStored(stored, mappedNames(db, null)) };
}

/** Both `liveSlidesView` and `slidesView` from a single `wallView` and one `pensieve_people` read. */
export function bothSlidesView(db: DB): {
  asOf: string | null;
  live: { slides: PensieveSlide[]; ids: Set<string> };
  base: { slides: PensieveSlide[]; ids: Set<string> };
} {
  const stored = wallView(db);
  if (!stored) {
    return {
      asOf: null,
      live: { slides: [], ids: new Set() },
      base: { slides: [], ids: new Set() },
    };
  }
  const names = mappedNames(db, null);
  return {
    asOf: stored.asOf,
    live: liveSlidesFromStored(stored, names),
    base: slidesFromStored(stored, names),
  };
}

const WALL_MOUNT = '/api/panel/m/pensieve';

/** A photo from another day standing in on the Daily Burrow: a slide, and the date it was taken (YYYY-MM-DD). */
export type PensieveStandIn = PensieveSlide & { taken: string };

/**
 * The Daily Burrow's stand-ins: photos from the rest of the library, only
 * while no server gives the wall a photo of this day. Each server's are held
 * to its wall settings as its slides are (`wallYears`): a set stored under
 * other settings than today's gives none. Named photos win, as for the slides (C41).
 * `ids` holds each as `server:uuid` (`itemRef`).
 */
export function standInsView(db: DB): { slides: PensieveStandIn[]; ids: Set<string> } {
  const none = { slides: [], ids: new Set<string>() };
  if (!connected(db)) return none;
  const sets = serverSets(db);
  if (sets.some((set) => wallYears(db, set).some((year) => [...year.items, ...(year.live ?? [])].some(isImage)))) return none;
  const items = interleave(sets.map(({ server, view }) => {
    const current = (view.payload.wallFingerprint ?? 'all|') === wallFingerprint(wallSettings(db, server));
    return current && Array.isArray(view.payload.standIns) ? tag(view.payload.standIns, server) : [];
  })).filter(isImage);
  const named = items.filter((item) => item.people.length > 0);
  const chosen = (named.length ? named : items).slice(0, MAX_SLIDES);
  const names = mappedNames(db, null);
  const thisYear = Number(sets[0]?.view.day.slice(0, 4));
  return {
    slides: chosen.map((item) => ({
      year: item.year, ago: agoWords(thisYear - item.year), people: wallPeople(item, names), place: item.place,
      src: assetPath(WALL_MOUNT, serverOf(item), item.id, 'preview'), taken: item.takenAt.slice(0, 10),
    })),
    ids: new Set(chosen.map((item) => itemRef(serverOf(item), item.id))),
  };
}

/**
 * Who is in a photo, as the login-free wall names them (wall memories ISA,
 * ISC-37; Alex, 2026-11-22: "First names only"). A person matched to someone
 * in the family reads as the family names them; anyone else Immich has named
 * reads by first name only, so no wall answer carries their further names.
 */
export function wallPeople(item: StoredItem, names: ReadonlyMap<string, string>): string[] {
  // `names` is keyed `server:personId` (`mappedNames`): each person under the photo's own server.
  const people: string[] = [];
  for (const person of item.people) {
    const name = names.get(itemRef(serverOf(item), person.id)) ?? wallFirstName(person.name);
    if (name && !people.includes(name)) people.push(name);
  }
  return people;
}

const TITLES = /^(mr|mrs|ms|miss|mx|dr|prof|rev|sir|lady)\.?$/i;
const SUFFIXES = /^(jr|sr|ii|iii|iv|phd|md|esq)\.?$/i;
/** Words that open a surname of more than one word ("Van Buren", "de la Cruz") and are never taken for a given name. */
const SURNAME_OPENERS = /^(van|von|de|del|della|der|den|di|da|dos|das|du|la|le|los|las|san|santa|st|ter|ten|bin|ibn|al|el)\.?$/i;

/**
 * The first given name in a label Immich holds for someone outside the
 * family, or nothing. A person is named only from a label whose shape shows a
 * given name first; any other label names nobody, so a surname never stands in.
 * The shapes that name someone: one plain word ("Mawmaw", the name the family
 * uses); plain words with the given name leading ("Ada Lovelace", "Ada
 * Lovelace Jr."); and the words after a comma, where the label itself says the
 * given names follow ("Lovelace, Ada", "Lovelace, Dr. Ada").
 * With no comma these name nobody: a title in front ("Mrs Lovelace", "Mrs. Van
 * Buren", and "Dr. Ada Lovelace" too, because the shape cannot tell them
 * apart); a suffix beside a single word ("Lovelace Jr."); and a label that
 * begins with a surname's opening word ("Van Buren", "de la Cruz").
 */
export function wallFirstName(label: string): string {
  const comma = label.indexOf(',');
  const words = (comma >= 0 ? label.slice(comma + 1) : label).trim().split(/\s+/).filter(Boolean);
  const plain = words.filter((part) => !TITLES.test(part) && !SUFFIXES.test(part));
  const first = plain[0] ?? '';
  if (comma < 0) {
    if (words.some((part) => TITLES.test(part))) return '';
    if (plain.length === 1 && words.length > 1) return '';
    if (SURNAME_OPENERS.test(first)) return '';
  }
  return first.replace(/[.,;:]+$/, '');
}

/** One photo in the wall's memories viewer: who and where, its server, and the wall's own routes to its bytes. */
export type PensieveWallPhoto = { id: string; server: string; people: string[]; place: string | null; src: string; thumb: string };
/** One year of this day on the wall. `photos` counts every photo of the year's day, which may be more than `items` holds. */
export type PensieveWallYear = { year: number; ago: string; photos: number; items: PensieveWallPhoto[] };
export type PensieveWallDay = { status: PensieveStatus; asOf: string | null; date: string; years: PensieveWallYear[] };

function wallPhoto(item: StoredItem, names: ReadonlyMap<string, string>): PensieveWallPhoto {
  const server = serverOf(item);
  return {
    id: item.id,
    server,
    people: wallPeople(item, names),
    place: item.place,
    src: assetPath(WALL_MOUNT, server, item.id, 'preview'),
    thumb: assetPath(WALL_MOUNT, server, item.id, 'thumb'),
  };
}

/**
 * The wall's memories viewer (wall memories ISA, ISC-20): every photo of the
 * stored set, by year, newest year first, in the set's own people-first
 * order. Photos only, as on the rest of the wall (D3); a year that holds only
 * a video is left out. Built from the stored set alone: it asks Immich nothing.
 */
export function memoriesView(db: DB, at: number): PensieveWallDay {
  const stored = wallView(db);
  if (!stored) return { status: statusOf(db, null, at), asOf: null, date: dayOf(at, tz()), years: [] };
  const names = mappedNames(db, null);
  const years: PensieveWallYear[] = [];
  for (const year of stored.years) {
    const seen = new Set<string>();
    const images: StoredItem[] = [];
    for (const item of [...year.items, ...(year.live ?? [])]) {
      const ref = itemRef(serverOf(item), item.id);
      if (item.kind !== 'image' || seen.has(ref)) continue;
      seen.add(ref);
      images.push(item);
    }
    if (images.length === 0) continue;
    years.push({
      year: year.year,
      ago: year.ago,
      photos: Math.max(images.length, year.count - year.videos),
      items: images.map((item) => wallPhoto(item, names)),
    });
  }
  return { status: statusOf(db, stored.asOf, at), asOf: stored.asOf, date: stored.day, years };
}

/** Every photo of one year's day, for the wall: more than the twelve the stored set keeps (wall memories ISA, ISC-31). */
export type PensieveWallYearDay = { status: PensieveStatus; date: string; year: number; ago: string; items: PensieveWallPhoto[] };

/** How long one year's whole day is kept before Immich is asked for it again (ISC-36). */
export const WALL_DAY_MS = 10 * 60 * 1000;
/** How long after an ask Immich did not answer before it is asked for that year again. */
export const WALL_DAY_RETRY_MS = 60 * 1000;

type WallDays = {
  /** The key the asks were made under (`wallDayKey`): when it turns over, everything asked before goes. */
  day: string;
  years: Map<number, { at: number; items: StoredItem[] }>;
  asking: Map<number, Promise<StoredItem[]>>;
  /** When the last ask for a year went unanswered. */
  failed: Map<number, number>;
};
/** Per house, per server: what the wall has asked that server for. */
const wallDays = new WeakMap<DB, Map<string, WallDays>>();

/**
 * The key one server's whole-day cache lives under: its stored day and the
 * plan its set was stored under. Anything asked under an older day or plan is
 * never kept nor handed out.
 */
function wallDayKey(view: Pick<StoredView, 'day' | 'payload'>): string {
  return `${view.day}|${view.payload?.wallFingerprint ?? 'all|'}`;
}

/** What the wall has asked one server for on one stored day and plan. When either turns over, everything asked before goes. */
function wallDaysFor(db: DB, server: string, key: string): WallDays {
  let house = wallDays.get(db);
  if (!house) {
    house = new Map();
    wallDays.set(db, house);
  }
  let held = house.get(server);
  if (!held || held.day !== key) {
    held = { day: key, years: new Map(), asking: new Map(), failed: new Map() };
    house.set(server, held);
  }
  return held;
}

const refOf = (item: StoredItem) => itemRef(serverOf(item), item.id);

/**
 * The stored set's photos of the year first, in their stored order, then every
 * other photo of the read in the read's own rank. So the photos the viewer
 * already shows keep their places whatever was named or added since the sync.
 * A stored photo the read no longer holds is left out. Photos are told apart
 * by server and id.
 */
function storedFirst(stored: readonly StoredItem[], read: readonly StoredItem[]): StoredItem[] {
  const byRef = new Map(read.map((item) => [refOf(item), item] as const));
  const first = stored.flatMap((item) => byRef.get(refOf(item)) ?? []);
  const taken = new Set(first.map(refOf));
  return [...first, ...read.filter((item) => !taken.has(refOf(item)))];
}

/** The eligible image ids of one year's whole day when one server's stored set was filtered; null when it was not. */
function wallAllowed(payload: TodayPayload | undefined, year: number): Set<string> | null {
  if ((payload?.wallFingerprint ?? 'all|') === 'all|') return null;
  return new Set(payload?.years.find((one) => one.year === year)?.wallIds ?? []);
}

/** A year of a view that holds a photo, or undefined. */
function heldYear(years: readonly ViewYear[], year: number): ViewYear | undefined {
  return years.find((one) => one.year === year && one.items.some(isImage));
}

/** Tests only: forget every whole day the wall has asked for. */
export function forgetWallDays(db: DB): void {
  wallDays.delete(db);
}

type ServerDay = { status: 'ok' | 'stale' | 'offline'; items: StoredItem[] };

/**
 * One server's part of a year's whole day, by the rules `wallDayView` gives,
 * kept per server. Null when that server's set no longer shows the year (or
 * the server has gone) by the time Immich answers: nothing of it is kept or
 * handed out then.
 */
async function serverDay(db: DB, set: ServerSet, year: number, held: readonly StoredItem[], at: number): Promise<ServerDay | null> {
  const { server, view } = set;
  const key = wallDayKey(view);
  const days = wallDaysFor(db, server, key);
  // A filtering plan names every eligible photo of the day; nothing else of a whole-day read may reach the wall.
  const allowed = wallAllowed(view.payload, year);
  // A kept list is checked again on every answer: a sync under the same plan can still move a photo out of the
  // eligible set (it was added to a Keep off album), and the photo must leave the wall then, not when the list ages.
  const eligible = (items: readonly StoredItem[]) => items.filter((item) => !allowed || allowed.has(item.id));
  const kept = days.years.get(year);
  if (kept && at - kept.at < WALL_DAY_MS) return { status: 'ok', items: eligible(kept.items) };
  // Immich did not answer. An older answer for the year stays good and is said to be old.
  const unanswered = (): ServerDay => (kept ? { status: 'stale', items: eligible(kept.items) } : { status: 'offline', items: [] });
  const failedAt = days.failed.get(year);
  let asking = days.asking.get(year);
  if (!asking && failedAt !== undefined && at - failedAt < WALL_DAY_RETRY_MS) return unanswered();
  if (!asking) {
    // Set before the first await, so askers that arrive meanwhile wait on this same ask.
    asking = (async () => {
      const cfg = await serverById(db, server);
      if (!cfg) throw new Error('the server is gone');
      const pulled = tag(await pullDay(cfg, year, view.day, tz()), server);
      return storedFirst(held, rankImages(pulled).filter((item) => !allowed || allowed.has(item.id)));
    })().finally(() => { days.asking.delete(year); });
    days.asking.set(year, asking);
  }
  // The stored set may turn to another day, or drop this year, while Immich is being asked. Then the read is for
  // a set the wall no longer shows: nothing is kept and nothing is handed out, a fresh list or an older one.
  const stillShown = () => {
    const current = serverSets(db).find((one) => one.server === server);
    return !!current && wallDayKey(current.view) === key && !!heldYear(wallYears(db, current), year);
  };
  let items: StoredItem[];
  try {
    items = await asking;
  } catch {
    days.failed.set(year, at);
    return stillShown() ? unanswered() : null;
  }
  if (!stillShown()) return null;
  days.years.set(year, { at, items });
  return { status: 'ok', items: eligible(items) };
}

const STATUS_RANK: Record<ServerDay['status'], number> = { ok: 2, stale: 1, offline: 0 };

/**
 * "+N more" on the wall (ISC-31, ISC-36): every photo of one year on the
 * stored set's date, from every server whose wall part holds a photo of that
 * year, in the merged set's own order with the rest after it, ranked
 * together. Only a year the merged set already holds photos for; any other is
 * a 404, so no year reaches Immich unchecked. However often it is asked, each
 * Immich is asked once per year and day in WALL_DAY_MS: the answer is kept,
 * and askers that arrive while one ask is out wait on that same ask. An ask
 * Immich did not answer is not made again for WALL_DAY_RETRY_MS. The ask runs
 * to its own deadline, never one caller's, because others may be waiting on
 * it. The status is the best of the servers' answers.
 */
export async function wallDayView(db: DB, rawYear: unknown, at: number): Promise<PensieveWallYearDay> {
  const stored = wallView(db);
  const year = yearParam(rawYear);
  const held = year === null || !stored ? undefined : heldYear(stored.years, year);
  if (stored && !connected(db) && isPensieveDemo(db) && year !== null && held) {
    const names = mappedNames(db, null);
    return {
      status: 'ok',
      date: stored.day,
      year,
      ago: held.ago,
      items: held.items.filter(isImage).map((item) => wallPhoto(item, names)),
    };
  }
  if (!stored || !connected(db) || year === null || !held) throw notFound('no such year');
  const asks = serverSets(db).flatMap((set) => {
    const mine = heldYear(wallYears(db, set), year);
    return mine ? [serverDay(db, set, year, mine.items, at)] : [];
  });
  const answers = (await Promise.all(asks)).filter((answer): answer is ServerDay => answer !== null);
  if (!answers.length) throw notFound('no such year');
  const status = answers.reduce<ServerDay['status']>((best, answer) => (STATUS_RANK[answer.status] > STATUS_RANK[best] ? answer.status : best), 'offline');
  const names = mappedNames(db, null);
  const items = storedFirst(held.items, rankImages(interleave(answers.map((answer) => answer.items))));
  return { status, date: stored.day, year, ago: held.ago, items: items.map((item) => wallPhoto(item, names)) };
}

/**
 * Whether a photo past the stored set may give its bytes to the wall (ISC-36).
 * It must be in a year's whole day the wall asked its server for on that
 * server's stored day, that server's wall part must still hold a photo for
 * that year (the test `wallDayView` puts to the year itself), and the year's
 * answer must be current: one older than WALL_DAY_MS is asked for again first,
 * through `wallDayView`, which asks each Immich once per year in that time. So
 * a year a sync has dropped stops answering at once, and a photo that has left
 * the day stops within ten minutes. When Immich cannot be asked the older list
 * stands, as it does for the list read, and each photo's own answer bounds its
 * bytes. A server no longer merged answers nothing.
 */
export async function wallDayHolds(db: DB, server: string, id: string, at: number): Promise<boolean> {
  const set = serverSets(db).find((one) => one.server === server);
  const held = wallDays.get(db)?.get(server);
  if (!set || !held || held.day !== wallDayKey(set.view)) return false;
  for (const [year, kept] of held.years) {
    if (!kept.items.some((item) => item.id === id)) continue;
    // The eligible set the current sync stored, not the one the list was kept under.
    const allowed = wallAllowed(set.view.payload, year);
    if (allowed && !allowed.has(id)) return false;
    if (at - kept.at < WALL_DAY_MS) return !!heldYear(wallYears(db, set), year);
    try {
      return (await wallDayView(db, String(year), at)).items.some((item) => item.id === id && item.server === server);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Every photo id of one server's wall part, as the wall shows it: what the
 * wall's own networks may ask that server's bytes for (ISC-21). Never a
 * video's id, never an id another server's set holds, and nothing for a
 * server that is not merged.
 */
export function wallImageIds(db: DB, server: string): Set<string> {
  let years: readonly ViewYear[] = [];
  if (!connected(db)) {
    if (server === PRIMARY_SERVER && isPensieveDemo(db)) years = demoPensieveStoredView().years;
  } else {
    const set = serverSets(db).find((one) => one.server === server);
    if (set) years = wallYears(db, set);
  }
  const ids = new Set<string>();
  for (const year of years) {
    for (const item of [...year.items, ...(year.live ?? [])]) {
      if (isImage(item) && (item.server ?? server) === server) ids.add(item.id);
    }
  }
  return ids;
}

export function panelView(db: DB, at: number) {
  const { asOf, slides } = slidesView(db);
  return { status: statusOf(db, asOf, at), asOf, slides };
}

const MOUNT = '/api/m/pensieve';

/**
 * Named, unhidden people as the family sees them, mapping applied, on every merged server in registry order
 * (`storedPeoples`), or on one `server` alone. The same Immich id on two servers is two people.
 */
export function peopleList(db: DB, viewerId: string | null, server?: string): PensievePerson[] {
  const sets = storedPeoples(db).filter((set) => server === undefined || set.server === server);
  if (!sets.length) return [];
  const names = mappedNames(db, viewerId);
  const users = mappedUsers(db);
  const serverName = serverNames(db);
  return sets.flatMap((set) => set.people.map((person) => {
    const ref = itemRef(set.server, person.id);
    return {
      id: person.id,
      server: set.server,
      serverName: serverName.get(set.server) ?? set.server,
      name: names.get(ref) ?? person.name,
      immichName: person.name,
      userId: users.get(ref) ?? null,
      face: facePath(MOUNT, set.server, person.id),
    };
  }));
}

/** A person the family may look at, or null: a UUID that `server` named and did not hide. */
export function knownPerson(db: DB, server: unknown, id: unknown, viewerId: string | null): PensievePerson | null {
  const wanted = uuid(id);
  const on = serverParam(server);
  if (!wanted || !on) return null;
  return peopleList(db, viewerId, on).find((person) => person.id === wanted) ?? null;
}

/** The face a parent chose for a family member, as a family address, while its server still knows the person. */
function memberFace(db: DB, userId: string): string | null {
  const hasFaces = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pensieve_faces'").get();
  const row = hasFaces
    ? db.query<{ server: string; person_id: string | null }, [string]>('SELECT server, person_id FROM pensieve_faces WHERE user_id = ?').get(userId)
    : null;
  return row?.person_id && knownPerson(db, row.server, row.person_id, null) ? facePath(MOUNT, row.server, row.person_id) : null;
}

type Member = { id: string; name: string };

function familyMembers(db: DB): Member[] {
  return db.query<Member, []>(
    // guests: filtered by helper: SQL role clause; every name handed out goes through nameFor for its viewer
    "SELECT id, name FROM users WHERE disabled_at IS NULL AND role <> 'guest' ORDER BY sort, name",
  ).all();
}

/** Every family member's linked people, by member: each a person a merged server still names, in registry order. */
function linkedPeople(people: readonly PensievePerson[]): Map<string, PensievePerson[]> {
  const out = new Map<string, PensievePerson[]>();
  for (const person of people) {
    if (!person.userId) continue;
    const list = out.get(person.userId) ?? [];
    list.push(person);
    out.set(person.userId, list);
  }
  return out;
}

/**
 * The People page: each family member once, however many servers link them, in family order, opening their own
 * page (`/pensieve/member/<userId>`); then, per server, the people no one is linked to yet, with that server's
 * name. `people` is every person on every server, as before, so an older page and the viewer's chips still read it.
 */
export function peopleView(db: DB, at: number, viewerId: string | null): {
  status: PensieveStatus; people: PensievePerson[]; family: PensieveFamilyRow[]; unlinked: PensieveUnlinked[];
} {
  const sets = storedPeoples(db);
  const asOf = sets.reduce<string | null>((newest, set) => (newest === null || set.asOf > newest ? set.asOf : newest), null);
  const people = peopleList(db, viewerId);
  const linked = linkedPeople(people);
  const family: PensieveFamilyRow[] = [];
  for (const member of familyMembers(db)) {
    const mine = linked.get(member.id);
    if (!mine) continue;
    const servers: { id: string; name: string }[] = [];
    for (const person of mine) if (!servers.some((s) => s.id === person.server)) servers.push({ id: person.server, name: person.serverName });
    family.push({
      userId: member.id,
      name: nameFor(db, member.id, member.name, viewerId),
      face: memberFace(db, member.id),
      servers,
      href: `/pensieve/member/${member.id}`,
    });
  }
  const unlinked: PensieveUnlinked[] = [];
  for (const set of sets) {
    const mine = people.filter((person) => person.server === set.server && person.userId === null);
    if (mine.length) unlinked.push({ server: set.server, serverName: mine[0]!.serverName, people: mine });
  }
  return { status: statusOf(db, asOf, at), people, family, unlinked };
}

function rendered(db: DB, items: readonly StoredItem[], viewerId: string | null): PensieveItem[] {
  const names = mappedNames(db, viewerId);
  return items.map((item) => renderItem(item, names));
}

function personAssets(cfg: ImmichConfig, id: string, size: number, signal?: AbortSignal): Promise<unknown[]> {
  return searchMetadata(cfg, { personIds: [id], size, withExif: true, withPeople: true, order: 'desc' }, signal);
}

/** One person's photos and videos on their own server, newest first (C19). */
export async function personView(
  db: DB, server: unknown, id: unknown, viewerId: string | null, signal?: AbortSignal,
): Promise<{ person: PensievePerson; status: PensieveStatus; items: PensieveItem[] }> {
  const person = knownPerson(db, server, id, viewerId);
  const cfg = person ? await serverById(db, person.server) : null;
  if (!person || !cfg) throw notFound('no such person');
  try {
    const items = tag(storedItems(await personAssets(cfg, person.id, PERSON_LIMIT, signal)).slice(0, PERSON_LIMIT), cfg.id);
    return { person, status: 'ok', items: rendered(db, items, viewerId) };
  } catch {
    // Immich did not answer: say so, so the page never shows an outage as "no photos of her".
    return { person, status: 'offline', items: [] };
  }
}

/** The most lanes a member's page reads at once: one per linked Immich person, across every server. */
export const MEMBER_LANES = 16;

/**
 * A family member's page (`/member/:userId`): the photos of every Immich person linked to them, on every merged
 * server, newest first, a page of up to 96 at a time. Immich's `personIds` asks for photos holding ALL the ids
 * given, so each linked person is read in a lane of their own, and the page's cursor holds one position per lane,
 * keyed `server:personId` (`decodeLaneCursor`, at most MEMBER_LANES; a member linked to more people reads the first
 * MEMBER_LANES in registry and people-list order). A photo showing two of the member's people is on the page once.
 * A forged cursor is a 400 before any Immich is asked; someone not in the family, or linked on no merged server,
 * is a 404.
 */
export async function memberView(db: DB, rawUserId: unknown, rawCursor: string | null, viewerId: string | null, signal?: AbortSignal): Promise<PensieveMemberPage> {
  const found = familyPerson(db, rawUserId);
  if (!found) throw notFound('no such person');
  let cursor: YearCursor | null = null;
  if (rawCursor !== null) {
    cursor = decodeLaneCursor(rawCursor, MEMBER_LANES);
    if (!cursor || Object.values(cursor).some((at) => at > MAX_YEAR_OFFSET)) throw badRequest('That is not a place on this page.');
  }
  const linked = (linkedPeople(peopleList(db, viewerId)).get(found.id) ?? []).slice(0, MEMBER_LANES);
  if (!linked.length) throw notFound('no such person');
  const member = { userId: found.id, name: nameFor(db, found.id, found.name, viewerId), face: memberFace(db, found.id) };
  const servers = new Map((await immichServers(db)).map((server) => [server.id, server] as const));
  const lanesOf = linked.flatMap((person) => {
    const server = servers.get(person.server);
    return server ? [{ server, person: person.id, key: itemRef(server.id, person.id) }] : [];
  });
  if (!lanesOf.length) return { member, status: 'offline', items: [], nextCursor: null };
  const start: YearCursor = cursor ?? Object.fromEntries(lanesOf.map((lane) => [lane.key, 0]));
  // A lane the cursor does not name has finished; one it names that is no longer linked is passed over.
  const lanes = await Promise.all(lanesOf.filter((lane) => start[lane.key] !== undefined)
    .map((lane) => readLane(lane.server, { personIds: [lane.person] }, start[lane.key]!, signal, lane.key)));
  if (lanes.length && lanes.every((lane) => lane.failed)) return { member, status: 'offline', items: [], nextCursor: null };
  const { items, next } = walkLanes(lanes);
  return { member, status: 'ok', items: rendered(db, items, viewerId), nextCursor: Object.keys(next).length ? encodeCursor(next) : null };
}

/**
 * Find a photo (C16), on every server: a query that IS a person's name
 * (Immich's or the Burrow's, any case) brings that person's photos first, each
 * server asked for its own people of that name; Immich's smart search follows.
 * Each server's answer keeps its own rank and the servers' answers interleave,
 * because one server's smart-search scores mean nothing beside another's.
 * Archived and trashed never come back; videos do.
 */
export async function searchView(db: DB, raw: string | null, viewerId: string | null, signal?: AbortSignal): Promise<{ query: string; status: PensieveStatus; items: PensieveItem[] }> {
  const query = (raw ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ').trim().slice(0, MAX_QUERY);
  const servers = await immichServers(db);
  if (!servers.length) return { query, status: 'not_connected', items: [] };
  if (!query) return { query, status: 'ok', items: [] };
  const lower = query.toLowerCase();
  const people = peopleList(db, viewerId);
  const named = (server: string) => people
    .filter((person) => person.server === server && (person.immichName.toLowerCase() === lower || person.name.toLowerCase() === lower))
    .slice(0, 4);
  const perServer = await Promise.all(servers.map((server) => Promise.allSettled([
    ...named(server.id).map((person) => personAssets(server, person.id, SEARCH_LIMIT, signal)),
    searchSmart(server, { query, size: SEARCH_LIMIT, withExif: true }, signal),
  ])));
  if (perServer.every((answers) => answers.every((answer) => answer.status === 'rejected'))) return { query, status: 'offline', items: [] };
  const lists = perServer.map((answers, i) => tag(storedItems(answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []))), servers[i]!.id));
  return { query, status: 'ok', items: rendered(db, interleave(lists).slice(0, SEARCH_LIMIT), viewerId) };
}

/**
 * The Keeper's view: everyone Immich named on every server, every mapping, and who they can map to. `people`
 * comes grouped by server, in registry order, each with its server's name; `servers` names the groups.
 */
export function mappingView(db: DB) {
  // The Keeper's view: a parent reads real names, so no viewer words apply.
  const people = peopleList(db, null);
  const listed = new Set(people.map((person) => itemRef(person.server, person.id)));
  const names = mappedNames(db, null);
  const serverName = serverNames(db);
  for (const row of mappingRows(db)) {
    const ref = itemRef(row.server, row.person_id);
    if (listed.has(ref)) continue;
    // A mapping whose person is not in the current list (Immich offline, or renamed away) stays visible so it can be cleared.
    people.push({
      id: row.person_id,
      server: row.server,
      serverName: serverName.get(row.server) ?? row.server,
      name: names.get(ref) ?? row.immich_name,
      immichName: row.immich_name,
      userId: familyPerson(db, row.user_id) ? row.user_id : null,
      face: facePath(MOUNT, row.server, row.person_id),
    });
  }
  const order = [...registeredIds(db)];
  for (const person of people) if (!order.includes(person.server)) order.push(person.server);
  people.sort((a, b) => order.indexOf(a.server) - order.indexOf(b.server));
  const servers = order.map((id) => ({ id, name: serverName.get(id) ?? id }));
  const users = db.query<{ id: string; name: string }, []>(
    // guests: Keeper-only route: mappingView serves only the admin /mapping route, so a parent reads real names
    "SELECT id, name FROM users WHERE disabled_at IS NULL AND role <> 'guest' ORDER BY sort, name",
  ).all();
  return { people, users, servers };
}
