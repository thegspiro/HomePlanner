/**
 * Every Pensieve surface, built to the run ISA's API contract.
 *
 * `/today`, the home widget and the wall panel all render the one stored set
 * through `todayView`, so the kitchen cannot drift from the phone. Search and
 * a person's photos ask Immich live, because they are questions only Immich
 * can answer; they report `offline` rather than fail when it does not.
 */

import { notFound } from '../../lib/http.ts';
import type { DB } from '../../db.ts';
import { dayOf, tz } from '../calendar/time.ts';
import { immichConfig, searchMetadata, searchMetadataPage, searchSmart, type ImmichConfig } from './immich.ts';
import {
  agoWords, assetPath, facePath, itemRef, rankImages, renderItem, serverOf, storedItems, uuid, type PensieveItem, type PensieveStatus, type StoredItem,
} from './items.ts';
import { familyPerson, mappedNames, mappedUsers, mappingRows } from './mapping.ts';
import { PRIMARY_SERVER, wallFingerprint, wallSettings } from './wall-sources.ts';
import { pullDay, statusOf, storedPeople, storedToday, yearWindow, type LibraryYear, type TodayPayload } from './sync.ts';
import { demoPensieveStoredView, isPensieveDemo } from '../../demo/index.ts';

export type PensieveYear = { year: number; ago: string; count: number; videos: number; items: PensieveItem[] };
export type PensieveToday = { status: PensieveStatus; asOf: string | null; date: string; total: number; years: PensieveYear[] };
export type PensievePerson = { id: string; name: string; immichName: string; userId: string | null; face: string };
export type PensieveSlide = { year: number; ago: string; people: string[]; place: string | null; src: string };
/** Every year the library holds, newest first; `first` and `last` are its oldest and newest (C42). */
export type PensieveLibrary = { status: PensieveStatus; asOf: string | null; first: number | null; last: number | null; years: LibraryYear[] };
/** One page of one year, newest first (C42). */
export type PensieveYearPage = { status: PensieveStatus; year: number; page: number; items: PensieveItem[]; nextPage: number | null };
/** Every photo and video of one year on the stored day's date (C43). */
export type PensieveDay = { status: PensieveStatus; date: string; year: number; ago: string; items: PensieveItem[] };

export const SEARCH_LIMIT = 48;
export const PERSON_LIMIT = 96;
export const YEAR_PAGE = 96;
export const MAX_YEAR_PAGE = 1000;
export const WIDGET_YEARS = 8;
export const SLIDES_PER_YEAR = 3;
export const MAX_SLIDES = 24;
export const MAX_QUERY = 200;

type StoredView = {
  day: string;
  asOf: string;
  years: { year: number; ago: string; count: number; videos: number; items: StoredItem[]; live?: StoredItem[] }[];
  total: number;
  library: LibraryYear[];
  /** The stored payload as parsed once for this request; absent for demo. The wall reads its plan fields from it. */
  payload?: TodayPayload;
};

/**
 * One server's stored set, or null when there is none to show (an unconfigured
 * `.env` server counts as none unless demo mode is active). The views read
 * `primary`'s; the wall's byte checks read the server a URL names.
 */
function storedView(db: DB, server: string): StoredView | null {
  if (server === PRIMARY_SERVER && !immichConfig()) {
    return isPensieveDemo(db) ? demoPensieveStoredView() : null;
  }
  const stored = storedToday(db, server);
  if (!stored) return null;
  const thisYear = Number(stored.day.slice(0, 4));
  return {
    day: stored.day,
    asOf: stored.asOf,
    total: stored.payload.total,
    years: stored.payload.years.map((year) => ({
      ...year,
      // A set stored before the count carried its videos counts the ones it kept.
      videos: typeof year.videos === 'number' ? year.videos : year.items.filter((item) => item.kind === 'video').length,
      live: Array.isArray(year.live) ? year.live : undefined,
      ago: agoWords(thisYear - year.year),
    })),
    library: Array.isArray(stored.payload.library) ? stored.payload.library : [],
    payload: stored.payload,
  };
}

/**
 * What the kitchen wall shows: the stored set, narrowed to the wall pool when
 * the sync filtered one. It fails closed. A set stored under other settings
 * than today's (saved, no sync since) gives the wall no years at all, while
 * `asOf` and `day` stay so the status reads normally. Demo and an unfiltered
 * set are `storedView` itself. The stored payload is parsed once, by
 * `storedView`, and rides on the view (`payload`) for the wall's other reads.
 */
function wallView(db: DB, server: string): StoredView | null {
  const stored = storedView(db, server);
  // Demo carries no payload: it is shown as it is.
  if (!stored?.payload) return stored;
  const payload = stored.payload;
  const was = payload.wallFingerprint ?? 'all|';
  const now = wallFingerprint(wallSettings(db, server));
  if (was === 'all|' && now === 'all|') return stored;
  if (was !== now) return { ...stored, years: [] };
  const pool = new Map(payload.years.map((year) => [year.year, year] as const));
  const years: StoredView['years'] = [];
  for (const year of stored.years) {
    const mine = pool.get(year.year);
    if (!mine?.wall?.length) continue;
    years.push({ ...year, items: mine.wall, live: mine.wallLive, count: mine.wallIds?.length ?? 0, videos: 0 });
  }
  return { ...stored, years };
}

export function todayView(db: DB, at: number, viewerId: string | null): PensieveToday {
  const stored = storedView(db, PRIMARY_SERVER);
  if (!stored) return { status: statusOf(null, at), asOf: null, date: dayOf(at, tz()), total: 0, years: [] };
  const names = mappedNames(db, viewerId);
  return {
    status: statusOf(stored.asOf, at),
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

/** The library's year list (C42), from the last good sync: no Immich call on a read. */
export function libraryView(db: DB, at: number): PensieveLibrary {
  const stored = storedView(db, PRIMARY_SERVER);
  const years = stored?.library ?? [];
  return {
    status: statusOf(stored?.asOf ?? null, at),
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

/**
 * One page of a year's photos and videos, newest first (C42): up to 96, with
 * the next page's number when Immich has more. Every item passes the same
 * visibility filter as today's set, so a page may hold fewer than 96 while
 * `nextPage` still says there is more.
 */
export async function yearView(db: DB, rawYear: unknown, rawPage: string | null, viewerId: string | null, signal?: AbortSignal): Promise<PensieveYearPage> {
  const stored = storedView(db, PRIMARY_SERVER);
  const { year, known } = libraryYear(stored, rawYear);
  const page = pageParam(rawPage);
  if (page === null) throw notFound('no such page');
  const empty = (status: PensieveStatus): PensieveYearPage => ({ status, year, page, items: [], nextPage: null });
  const cfg = immichConfig();
  if (!cfg) return empty('not_connected');
  if (!known) return empty('offline');
  try {
    const answer = await searchMetadataPage(cfg, {
      ...yearWindow(year), page, size: YEAR_PAGE, withExif: true, withPeople: true, order: 'desc',
    }, signal);
    return { status: 'ok', year, page, items: rendered(db, storedItems(answer.items).slice(0, YEAR_PAGE), viewerId), nextPage: answer.nextPage };
  } catch {
    return empty('offline');
  }
}

/**
 * "+N more" (C43): every photo and video of one year on the stored set's
 * date, the same local-day window the sync uses, not only the twelve the
 * chapter holds. Only earlier years: the current year is not a memory (D7).
 */
export async function dayView(db: DB, rawYear: unknown, at: number, viewerId: string | null, signal?: AbortSignal): Promise<PensieveDay> {
  const stored = storedView(db, PRIMARY_SERVER);
  const { year, known } = libraryYear(stored, rawYear);
  const date = stored?.day ?? dayOf(at, tz());
  const thisYear = Number(date.slice(0, 4));
  if (known && year >= thisYear) throw notFound('no such year');
  const empty = (status: PensieveStatus): PensieveDay => ({ status, date, year, ago: agoWords(thisYear - year), items: [] });
  const cfg = immichConfig();
  if (!cfg) return empty('not_connected');
  if (!known) return empty('offline');
  try {
    const items = await pullDay(cfg, year, date, tz(), signal);
    return { status: 'ok', date, year, ago: agoWords(thisYear - year), items: rendered(db, items, viewerId) };
  } catch {
    return empty('offline');
  }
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
  const stored = wallView(db, PRIMARY_SERVER);
  if (!stored) return { asOf: null, slides: [], ids: new Set() };
  return { asOf: stored.asOf, ...slidesFromStored(stored, mappedNames(db, null)) };
}

/**
 * The Daily Burrow's Live Photo pool: Live Photos only, across every year of
 * today's stored set, dealt round-robin newest year first up to MAX_SLIDES.
 */
export function liveSlidesView(db: DB): { asOf: string | null; slides: PensieveSlide[]; ids: Set<string> } {
  const stored = wallView(db, PRIMARY_SERVER);
  if (!stored) return { asOf: null, slides: [], ids: new Set() };
  return { asOf: stored.asOf, ...liveSlidesFromStored(stored, mappedNames(db, null)) };
}

/** Both `liveSlidesView` and `slidesView` from a single `wallView` and one `pensieve_people` read. */
export function bothSlidesView(db: DB): {
  asOf: string | null;
  live: { slides: PensieveSlide[]; ids: Set<string> };
  base: { slides: PensieveSlide[]; ids: Set<string> };
} {
  const stored = wallView(db, PRIMARY_SERVER);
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

/**
 * Who is in a photo, as the login-free wall names them (wall memories ISA,
 * ISC-37; Alex, 2026-11-22: "First names only"). A person matched to someone
 * in the family reads as the family names them; anyone else Immich has named
 * reads by first name only, so no wall answer carries their further names.
 */
export function wallPeople(item: StoredItem, names: ReadonlyMap<string, string>): string[] {
  const people: string[] = [];
  for (const person of item.people) {
    const name = names.get(person.id) ?? wallFirstName(person.name);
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
  const stored = wallView(db, PRIMARY_SERVER);
  if (!stored) return { status: statusOf(null, at), asOf: null, date: dayOf(at, tz()), years: [] };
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
  return { status: statusOf(stored.asOf, at), asOf: stored.asOf, date: stored.day, years };
}

/** Every photo of one year's day, for the wall: more than the twelve the stored set keeps (wall memories ISA, ISC-31). */
export type PensieveWallYearDay = { status: PensieveStatus; date: string; year: number; ago: string; items: PensieveWallPhoto[] };

/** How long one year's whole day is kept before Immich is asked for it again (ISC-36). */
export const WALL_DAY_MS = 10 * 60 * 1000;
/** How long after an ask Immich did not answer before it is asked for that year again. */
export const WALL_DAY_RETRY_MS = 60 * 1000;

type WallDays = {
  day: string;
  years: Map<number, { at: number; items: StoredItem[] }>;
  asking: Map<number, Promise<StoredItem[]>>;
  /** When the last ask for a year went unanswered. */
  failed: Map<number, number>;
};
const wallDays = new WeakMap<DB, WallDays>();

/**
 * The key the whole-day cache lives under: the stored day and the plan the
 * set was stored under. Anything asked under an older day or plan is never
 * kept nor handed out.
 */
function wallDayKey(view: Pick<StoredView, 'day' | 'payload'>): string {
  return `${view.day}|${view.payload?.wallFingerprint ?? 'all|'}`;
}

/** What the wall has asked for on one stored day and plan. When either turns over, everything asked before goes. */
function wallDaysFor(db: DB, day: string): WallDays {
  let held = wallDays.get(db);
  if (!held || held.day !== day) {
    held = { day, years: new Map(), asking: new Map(), failed: new Map() };
    wallDays.set(db, held);
  }
  return held;
}

/**
 * The stored set's photos of the year first, in their stored order, then every
 * other photo of the read in the read's own rank. So the photos the viewer
 * already shows keep their places whatever was named or added since the sync.
 * A stored photo the read no longer holds is left out.
 */
function storedFirst(stored: readonly StoredItem[], read: readonly StoredItem[]): StoredItem[] {
  const byId = new Map(read.map((item) => [item.id, item] as const));
  const first = stored.flatMap((item) => byId.get(item.id) ?? []);
  const taken = new Set(first.map((item) => item.id));
  return [...first, ...read.filter((item) => !taken.has(item.id))];
}

/** The eligible image ids of one year's whole day when the stored set was filtered; null when it was not. */
function wallAllowed(payload: TodayPayload | undefined, year: number): Set<string> | null {
  if ((payload?.wallFingerprint ?? 'all|') === 'all|') return null;
  return new Set(payload?.years.find((one) => one.year === year)?.wallIds ?? []);
}

/** Tests only: forget every whole day the wall has asked for. */
export function forgetWallDays(db: DB): void {
  wallDays.delete(db);
}

/**
 * "+N more" on the wall (ISC-31, ISC-36): every photo of one year on the
 * stored set's date, in the stored set's own order with the rest after it.
 * Only a year the stored set already holds photos for; any other is a 404, so
 * no year reaches Immich unchecked. However often it is asked, Immich is asked
 * once per year and day in WALL_DAY_MS: the answer is kept, and askers that
 * arrive while one ask is out wait on that same ask. An ask Immich did not
 * answer is not made again for WALL_DAY_RETRY_MS. The ask runs to its own
 * deadline, never one caller's, because others may be waiting on it.
 */
export async function wallDayView(db: DB, rawYear: unknown, at: number): Promise<PensieveWallYearDay> {
  const stored = wallView(db, PRIMARY_SERVER);
  const cfg = immichConfig();
  const year = yearParam(rawYear);
  const held = year === null ? undefined : stored?.years.find((one) => one.year === year && one.items.some((item) => item.kind === 'image'));
  if (stored && !cfg && isPensieveDemo(db) && year !== null && held) {
    const names = mappedNames(db, null);
    return {
      status: 'ok',
      date: stored.day,
      year,
      ago: held.ago,
      items: held.items.filter((i) => i.kind === 'image').map((item) => wallPhoto(item, names)),
    };
  }
  if (!stored || !cfg || year === null || !held) throw notFound('no such year');
  const key = wallDayKey(stored);
  const days = wallDaysFor(db, key);
  // A filtering plan names every eligible photo of the day; nothing else of a whole-day read may reach the wall.
  const allowed = wallAllowed(stored.payload, year);
  const names = mappedNames(db, null);
  // A kept list is checked again on every answer: a sync under the same plan can still move a photo out of the
  // eligible set (it was added to a Keep off album), and the photo must leave the wall then, not when the list ages.
  const answer = (status: PensieveStatus, items: readonly StoredItem[]): PensieveWallYearDay => ({
    status, date: stored.day, year, ago: held.ago, items: items.filter((item) => !allowed || allowed.has(item.id)).map((item) => wallPhoto(item, names)),
  });
  const kept = days.years.get(year);
  if (kept && at - kept.at < WALL_DAY_MS) return answer('ok', kept.items);
  // Immich did not answer. An older answer for the year stays good and is said to be old.
  const unanswered = () => (kept ? answer('stale', kept.items) : answer('offline', []));
  const failedAt = days.failed.get(year);
  let asking = days.asking.get(year);
  if (!asking && failedAt !== undefined && at - failedAt < WALL_DAY_RETRY_MS) return unanswered();
  if (!asking) {
    asking = pullDay(cfg, year, stored.day, tz())
      .then((pulled) => storedFirst(held.items, rankImages(pulled).filter((item) => !allowed || allowed.has(item.id))))
      .finally(() => { days.asking.delete(year); });
    days.asking.set(year, asking);
  }
  // The stored set may turn to another day, or drop this year, while Immich is being asked. Then the read is for
  // a set the wall no longer shows: nothing is kept and nothing is handed out, a fresh list or an older one.
  const stillShown = () => {
    const current = wallView(db, PRIMARY_SERVER);
    return !!current && current.day === stored.day && wallDayKey(current) === key && current.years.some((one) => one.year === year && one.items.some((item) => item.kind === 'image'));
  };
  let items: StoredItem[];
  try {
    items = await asking;
  } catch {
    days.failed.set(year, at);
    if (!stillShown()) throw notFound('no such year');
    return unanswered();
  }
  if (!stillShown()) throw notFound('no such year');
  days.years.set(year, { at, items });
  return answer('ok', items);
}

/**
 * Whether a photo past the stored set may give its bytes to the wall (ISC-36).
 * It must be in a year's whole day the wall asked for on the stored set's day,
 * the stored set must still hold a photo for that year (the test
 * `wallDayView` puts to the year itself), and the year's answer must be
 * current: one older than WALL_DAY_MS is asked for again first, through
 * `wallDayView`, which asks Immich once per year in that time. So a year a
 * sync has dropped stops answering at once, and a photo that has left the day
 * stops within ten minutes. When Immich cannot be asked the older list stands,
 * as it does for the list read, and each photo's own answer bounds its bytes.
 */
export async function wallDayHolds(db: DB, server: string, id: string, at: number): Promise<boolean> {
  // Whole days are asked of primary alone until the views merge (Task 6).
  if (server !== PRIMARY_SERVER) return false;
  const stored = wallView(db, PRIMARY_SERVER);
  const held = wallDays.get(db);
  if (!stored || !held || held.day !== wallDayKey(stored)) return false;
  for (const [year, kept] of held.years) {
    if (!kept.items.some((item) => item.id === id)) continue;
    // The eligible set the current sync stored, not the one the list was kept under.
    const allowed = wallAllowed(stored.payload, year);
    if (allowed && !allowed.has(id)) return false;
    if (at - kept.at < WALL_DAY_MS) return stored.years.some((one) => one.year === year && one.items.some((item) => item.kind === 'image'));
    try {
      return (await wallDayView(db, String(year), at)).items.some((item) => item.id === id);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Every photo id of one server's stored set, as the wall shows it: what the
 * wall's own networks may ask that server's bytes for (ISC-21). Never a
 * video's id, and never an id another server's set holds.
 */
export function wallImageIds(db: DB, server: string): Set<string> {
  const stored = wallView(db, server);
  const ids = new Set<string>();
  for (const year of stored?.years ?? []) {
    for (const item of [...year.items, ...(year.live ?? [])]) {
      if (item.kind === 'image' && (item.server ?? server) === server) ids.add(item.id);
    }
  }
  return ids;
}

export function panelView(db: DB, at: number) {
  const { asOf, slides } = slidesView(db);
  return { status: statusOf(asOf, at), asOf, slides };
}

/** Named, unhidden people as the family sees them, mapping applied. */
export function peopleList(db: DB, viewerId: string | null): PensievePerson[] {
  if (!immichConfig()) return [];
  const stored = storedPeople(db, PRIMARY_SERVER);
  if (!stored) return [];
  const names = mappedNames(db, viewerId);
  const users = mappedUsers(db);
  return stored.people.map((person) => ({
    id: person.id,
    name: names.get(person.id) ?? person.name,
    immichName: person.name,
    userId: users.get(person.id) ?? null,
    face: facePath('/api/m/pensieve', PRIMARY_SERVER, person.id),
  }));
}

export function peopleView(db: DB, at: number, viewerId: string | null): { status: PensieveStatus; people: PensievePerson[] } {
  const stored = immichConfig() ? storedPeople(db, PRIMARY_SERVER) : null;
  return { status: statusOf(stored?.asOf ?? null, at), people: peopleList(db, viewerId) };
}

/** A person the family may look at, or null: a UUID Immich named and did not hide. */
export function knownPerson(db: DB, id: unknown, viewerId: string | null): PensievePerson | null {
  const wanted = uuid(id);
  if (!wanted) return null;
  return peopleList(db, viewerId).find((person) => person.id === wanted) ?? null;
}

function rendered(db: DB, items: readonly StoredItem[], viewerId: string | null): PensieveItem[] {
  const names = mappedNames(db, viewerId);
  return items.map((item) => renderItem(item, names));
}

function personAssets(cfg: ImmichConfig, id: string, size: number, signal?: AbortSignal): Promise<unknown[]> {
  return searchMetadata(cfg, { personIds: [id], size, withExif: true, withPeople: true, order: 'desc' }, signal);
}

/** One person's photos and videos, newest first (C19). */
export async function personView(db: DB, id: unknown, viewerId: string | null, signal?: AbortSignal): Promise<{ person: PensievePerson; status: PensieveStatus; items: PensieveItem[] }> {
  const person = knownPerson(db, id, viewerId);
  const cfg = immichConfig();
  if (!person || !cfg) throw notFound('no such person');
  try {
    const items = storedItems(await personAssets(cfg, person.id, PERSON_LIMIT, signal)).slice(0, PERSON_LIMIT);
    return { person, status: 'ok', items: rendered(db, items, viewerId) };
  } catch {
    // Immich did not answer: say so, so the page never shows an outage as "no photos of her".
    return { person, status: 'offline', items: [] };
  }
}

/**
 * Find a photo (C16): a query that IS a person's name (Immich's or the
 * Burrow's, any case) brings that person's photos first; Immich's smart
 * search follows. Archived and trashed never come back; videos do.
 */
export async function searchView(db: DB, raw: string | null, viewerId: string | null, signal?: AbortSignal): Promise<{ query: string; status: PensieveStatus; items: PensieveItem[] }> {
  const query = (raw ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ').trim().slice(0, MAX_QUERY);
  const cfg = immichConfig();
  if (!cfg) return { query, status: 'not_connected', items: [] };
  if (!query) return { query, status: 'ok', items: [] };
  const lower = query.toLowerCase();
  const named = peopleList(db, viewerId)
    .filter((person) => person.immichName.toLowerCase() === lower || person.name.toLowerCase() === lower)
    .slice(0, 4);
  const asks = [
    ...named.map((person) => personAssets(cfg, person.id, SEARCH_LIMIT, signal)),
    searchSmart(cfg, { query, size: SEARCH_LIMIT, withExif: true }, signal),
  ];
  const answers = await Promise.allSettled(asks);
  if (answers.every((answer) => answer.status === 'rejected')) return { query, status: 'offline', items: [] };
  const merged = answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []));
  return { query, status: 'ok', items: rendered(db, storedItems(merged).slice(0, SEARCH_LIMIT), viewerId) };
}

/** The Keeper's view: everyone Immich named, every mapping, and who they can map to. */
export function mappingView(db: DB) {
  // The Keeper's view: a parent reads real names, so no viewer words apply.
  const people = peopleList(db, null);
  const listed = new Set(people.map((person) => person.id));
  const names = mappedNames(db, null);
  for (const row of mappingRows(db)) {
    if (listed.has(row.person_id)) continue;
    // A mapping whose person is not in the current list (Immich offline, or renamed away) stays visible so it can be cleared.
    people.push({
      id: row.person_id,
      name: names.get(row.person_id) ?? row.immich_name,
      immichName: row.immich_name,
      userId: familyPerson(db, row.user_id) ? row.user_id : null,
      face: facePath('/api/m/pensieve', PRIMARY_SERVER, row.person_id),
    });
  }
  const users = db.query<{ id: string; name: string }, []>(
    // guests: Keeper-only route: mappingView serves only the admin /mapping route, so a parent reads real names
    "SELECT id, name FROM users WHERE disabled_at IS NULL AND role <> 'guest' ORDER BY sort, name",
  ).all();
  return { people, users };
}
