/**
 * What an Immich asset becomes in the Burrow.
 *
 * Immich's own JSON never leaves the server: a sync keeps a `StoredItem`
 * (person ids and Immich names, no Burrow names), and every read renders it
 * into the contract's `PensieveItem` with the people mapping applied at that
 * moment, so a parent's mapping shows on the next page load, not the next poll.
 */

import { PRIMARY_SERVER } from './wall-sources.ts';

export type PensieveStatus = 'ok' | 'stale' | 'not_connected' | 'offline';

export type PensieveItem = {
  id: string;
  /** The Immich server the item lives on: `primary` (the `.env` one) or a page server's id. */
  server: string;
  kind: 'image' | 'video';
  year: number;
  takenAt: string;
  people: string[];
  place: string | null;
  durationSec: number | null;
  w: number;
  h: number;
  thumb: string;
  preview: string;
  video: string | null;
};

export type StoredPerson = { id: string; name: string };

export type StoredItem = {
  id: string;
  kind: 'image' | 'video';
  year: number;
  takenAt: string;
  people: StoredPerson[];
  place: string | null;
  durationSec: number | null;
  w: number;
  h: number;
  livePhotoVideoId?: string;
  /** The server it came from, set by the merge; absent means `primary`. */
  server?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An Immich id, lower-cased, or null for anything that is not exactly a UUID. */
export function uuid(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

type Raw = Record<string, unknown> & {
  exifInfo?: Record<string, unknown> | null;
  people?: unknown;
};

function record(value: unknown): Raw | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null;
}

/**
 * Shown in Immich's own timeline: not archived, not trashed, and (on the
 * versions that carry it) `visibility` is `timeline`. The same test as
 * `design/pensieve/pull.ts`, which proved it against the house server.
 */
export function visible(value: unknown): boolean {
  const a = record(value);
  if (!a) return false;
  if (a.isArchived === true || a.isTrashed === true) return false;
  return a.visibility === undefined || a.visibility === null || a.visibility === 'timeline';
}

function positive(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** `0:00:12.34500` → 12. Null for anything that is not a duration. */
export function durationSeconds(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+(:\d+){0,2}(\.\d+)?$/.test(value)) return null;
  const seconds = value.split(':').reduce((sum, part) => sum * 60 + Number.parseFloat(part), 0);
  return Number.isFinite(seconds) ? Math.round(seconds) : null;
}

export function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  return trimmed ? trimmed : null;
}

/** The named, unhidden people Immich found in one asset. */
export function assetPeople(value: unknown): StoredPerson[] {
  if (!Array.isArray(value)) return [];
  const out: StoredPerson[] = [];
  for (const entry of value) {
    const p = record(entry);
    const id = uuid(p?.id);
    const name = text(p?.name);
    if (!p || !id || !name || p.isHidden === true) continue;
    if (!out.some((seen) => seen.id === id)) out.push({ id, name });
  }
  return out;
}

/** One Immich asset as Pensieve keeps it, or null when it is not a usable asset. */
export function storedItem(value: unknown): StoredItem | null {
  const a = record(value);
  const id = uuid(a?.id);
  if (!a || !id) return null;
  const kind = a.type === 'VIDEO' ? 'video' : a.type === 'IMAGE' ? 'image' : null;
  if (!kind) return null;
  const takenAt = typeof a.localDateTime === 'string' ? a.localDateTime
    : typeof a.fileCreatedAt === 'string' ? a.fileCreatedAt : null;
  if (!takenAt || !/^\d{4}-\d{2}-\d{2}/.test(takenAt)) return null;
  const exif = record(a.exifInfo) ?? {};
  let w = positive(exif.exifImageWidth) || positive(a.width);
  let h = positive(exif.exifImageHeight) || positive(a.height);
  // EXIF orientations 5-8 are rotated a quarter turn: the picture is the other way up.
  if (positive(exif.exifImageWidth) && ['5', '6', '7', '8'].includes(String(exif.orientation ?? ''))) [w, h] = [h, w];
  const livePhotoVideoId = kind === 'image' ? uuid(a.livePhotoVideoId) : null;
  return {
    id,
    kind,
    year: Number(takenAt.slice(0, 4)),
    takenAt,
    people: assetPeople(a.people),
    place: text(exif.city),
    durationSec: kind === 'video' ? durationSeconds(a.duration) : null,
    w,
    h,
    ...(livePhotoVideoId ? { livePhotoVideoId } : {}),
  };
}

/** The visible, usable assets of an Immich answer, in the order Immich gave them. */
export function storedItems(values: readonly unknown[]): StoredItem[] {
  const out: StoredItem[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!visible(value)) continue;
    const item = storedItem(value);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

export const YEAR_ITEMS = 12;

/**
 * A year's photos in the order the Burrow shows them: the ones with the most
 * named people first, then landscape ones, then as Immich gave them. The
 * stored twelve are the head of this list, so a longer read of the same day
 * begins with the photos already on screen.
 */
export function rankImages(items: readonly StoredItem[]): StoredItem[] {
  const landscape = (item: StoredItem) => (item.w > item.h ? 1 : 0);
  return items
    .filter((item) => item.kind === 'image')
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (b.item.people.length - a.item.people.length)
      || (landscape(b.item) - landscape(a.item))
      || (a.index - b.index))
    .map(({ item }) => item);
}

/**
 * One year's memories, as `design/pensieve/pull.ts` chose them for the
 * mockups Alex approved: photos with named people first, then landscape
 * ones, then the rest; and at most one video, the shortest that runs three
 * seconds or more (else the first). At most twelve in all.
 */
export function rankYear(items: readonly StoredItem[]): StoredItem[] {
  const videos = items.filter((item) => item.kind === 'video');
  const ranked = rankImages(items);
  const video = [...videos].sort((a, b) => (a.durationSec ?? 0) - (b.durationSec ?? 0))
    .find((v) => (v.durationSec ?? 0) >= 3) ?? videos[0];
  const chosen = ranked.slice(0, video ? YEAR_ITEMS - 1 : YEAR_ITEMS);
  return video ? [...chosen, video] : chosen;
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

/** "last year", "seven years ago", "21 years ago". */
export function agoWords(years: number): string {
  if (years <= 0) return 'this year';
  if (years === 1) return 'last year';
  return `${WORDS[years] ?? String(years)} years ago`;
}

const MOUNT = '/api/m/pensieve';

/** The server an item lives on. */
export function serverOf(item: Pick<StoredItem, 'server'>): string {
  return item.server ?? PRIMARY_SERVER;
}

/** `server:uuid`: one string for one photo, where a set or a map needs a single key. */
export function itemRef(server: string, id: string): string {
  return `${server}:${id}`;
}

/** A photo's or video's byte route under a mount (the family's or the wall's): `<mount>/asset/<server>/<id>/<part>`. */
export function assetPath(mount: string, server: string, id: string, part: 'thumb' | 'preview' | 'video'): string {
  return `${mount}/asset/${server}/${id}/${part}`;
}

/** A person's face route under a mount: `<mount>/person/<server>/<personId>/face`. */
export function facePath(mount: string, server: string, personId: string): string {
  return `${mount}/person/${server}/${personId}/face`;
}

/**
 * A StoredItem as the contract's PensieveItem, people named by the mapping when there is one. `names` is keyed
 * `server:personId` (`mappedNames`); a person is looked up under the item's own server.
 */
export function renderItem(item: StoredItem, names: ReadonlyMap<string, string>): PensieveItem {
  const server = serverOf(item);
  const people: string[] = [];
  for (const person of item.people) {
    const name = names.get(itemRef(server, person.id)) ?? person.name;
    if (!people.includes(name)) people.push(name);
  }
  return {
    id: item.id,
    server,
    kind: item.kind,
    year: item.year,
    takenAt: item.takenAt,
    people,
    place: item.place,
    durationSec: item.kind === 'video' ? item.durationSec : null,
    w: item.w,
    h: item.h,
    thumb: assetPath(MOUNT, server, item.id, 'thumb'),
    preview: assetPath(MOUNT, server, item.id, 'preview'),
    video: item.kind === 'video' ? assetPath(MOUNT, server, item.id, 'video') : null,
  };
}
