/**
 * The wall's memories viewer, as plain values (run ISA burrow-wall-memories).
 *
 * Pure functions, no React and no DOM: which photos the viewer holds, where a
 * tap opens it, what next and previous mean, which thumbnails and which years
 * are on screen, and how large a photo is drawn. The component in
 * Memories.tsx only draws what these say.
 *
 * A photo is known by its key, never by its place in a list, so a list that
 * grows or is replaced under the viewer keeps the photo that is showing. The
 * key names the photo's server as well as its id (`photoKey`), so two servers'
 * photos never stand for each other.
 */
import type { PensieveSlide, PensieveWallDay, PensieveWallYearDay } from '../../api.ts';
import { pensieveSrc } from '../../pensieve.ts';
import { SERVER_ID } from '../../../../server/modules/pensieve/server-id.ts';

export type MemoryPhoto = {
  /** The viewer's key for the photo (`photoKey`): its id on `primary`, `<server>:<id>` on any other server. */
  id: string;
  /** The Immich server the photo is on. */
  server: string;
  year: number;
  ago: string;
  people: string[];
  place: string | null;
  /** The whole photo, from the wall's own route. */
  src: string;
  /** Its small picture for the row of thumbnails. */
  thumb: string;
};
/** One year of the day. `photos` is every photo of that year's day, which may be more than `items` holds. */
export type MemoryYear = { year: number; ago: string; photos: number; items: MemoryPhoto[] };
/** What the viewer holds: the day's stored photos, or, until that read lands or when it is refused, the wall's own slides. */
export type MemorySet = { source: 'day' | 'slides'; date: string | null; years: MemoryYear[] };

/** The wall's own photo addresses: `/asset/<server>/<id>/…`, or the older `/asset/<id>/…`, which means `primary`. */
const WALL_PHOTO = new RegExp(`^/api/panel/m/pensieve/asset/(?:(${SERVER_ID})/)?([0-9a-f-]{36})/(?:preview|thumb)$`, 'i');
const PRIMARY = 'primary';

/** The viewer's key for one photo: the id alone on `primary` (as it always was), `<server>:<id>` on any other server. */
export function photoKey(server: string | null | undefined, id: string): string {
  const lower = id.toLowerCase();
  return !server || server === PRIMARY ? lower : `${server}:${lower}`;
}

/** The server and id one of the wall's own photo addresses names, or null for any other address. */
export function photoRef(src: string | null | undefined): { server: string; id: string } | null {
  const safe = pensieveSrc(src);
  const match = safe ? WALL_PHOTO.exec(safe) : null;
  return match ? { server: (match[1] ?? PRIMARY).toLowerCase(), id: match[2]!.toLowerCase() } : null;
}

/** The photo's key (`photoKey`) from one of the wall's own photo addresses, or null for any other address. */
export function photoId(src: string | null | undefined): string | null {
  const ref = photoRef(src);
  return ref ? photoKey(ref.server, ref.id) : null;
}

function byYear(photos: readonly MemoryPhoto[], counts: ReadonlyMap<number, number> = new Map()): MemoryYear[] {
  const years = new Map<number, MemoryYear>();
  for (const photo of photos) {
    let year = years.get(photo.year);
    if (!year) {
      year = { year: photo.year, ago: photo.ago, photos: 0, items: [] };
      years.set(photo.year, year);
    }
    if (!year.items.some((item) => item.id === photo.id)) year.items.push(photo);
  }
  const out = [...years.values()].sort((a, b) => b.year - a.year);
  for (const year of out) year.photos = Math.max(year.items.length, counts.get(year.year) ?? 0);
  return out;
}

/** A wall slide as a viewer photo, or null when its address is not the wall's own. A slide has no thumbnail route, so its own picture stands in. */
export function slidePhoto(slide: PensieveSlide): MemoryPhoto | null {
  const ref = photoRef(slide.src);
  if (!ref) return null;
  return { id: photoKey(ref.server, ref.id), server: ref.server, year: slide.year, ago: slide.ago, people: slide.people, place: slide.place, src: slide.src, thumb: slide.src };
}

/** The set the viewer opens on at once, with no wait: the slides the wall already holds. */
export function slidesSet(slides: readonly PensieveSlide[]): MemorySet {
  const photos = slides.map(slidePhoto).filter((photo): photo is MemoryPhoto => photo !== null);
  return { source: 'slides', date: null, years: byYear(photos) };
}

/** The day read as a set. A photo whose addresses are not the wall's own routes for its own id is dropped, never drawn. */
export function daySet(day: PensieveWallDay): MemorySet {
  const photos: MemoryPhoto[] = [];
  const counts = new Map<number, number>();
  for (const year of day.years) {
    counts.set(year.year, year.photos);
    for (const item of year.items) {
      const server = item.server ?? PRIMARY;
      const key = photoKey(server, item.id);
      // Both addresses must be the wall's own, for this photo on this photo's own server.
      if (photoId(item.src) !== key || photoId(item.thumb) !== key) continue;
      photos.push({ id: key, server, year: year.year, ago: year.ago, people: item.people, place: item.place, src: item.src, thumb: item.thumb });
    }
  }
  return { source: 'day', date: day.date, years: byYear(photos, counts) };
}

/**
 * `set` with `photo` in it. The photo that was tapped is in the set the
 * viewer opens on: when the slides the wall holds lack it, it goes first in
 * its year rather than being swapped for another.
 */
export function withPhoto(set: MemorySet, photo: MemoryPhoto | null): MemorySet {
  if (!photo || allPhotos(set).some((one) => one.id === photo.id)) return set;
  const counts = new Map(set.years.map((year) => [year.year, year.photos] as const));
  const years = byYear([photo, ...allPhotos(set)], counts);
  // One more photo than the read counted in that year.
  for (const year of years) if (year.year === photo.year) year.photos = Math.max(year.photos, (counts.get(year.year) ?? 0) + 1);
  return { ...set, years };
}

/**
 * What the viewer holds once the day read has answered: the day's set, whole
 * and alone, whenever it holds a photo the wall can draw; otherwise the set it
 * already shows. Nothing from outside the read is put into it. So when the
 * stored set changed after the wall last read its slides (a new day at
 * midnight, or a sync on the same day) the viewer shows every photo of the
 * valid read and never a photo of one set among another's; the photo that was
 * tapped, if the read no longer holds it, gives way to the set's first
 * (`stayOrFirst`).
 */
export function takeDay(showing: MemorySet, day: PensieveWallDay): MemorySet {
  const next = daySet(day);
  return allPhotos(next).length > 0 ? next : showing;
}

/** The photo to show in `set`: the one showing while the set holds it, else the set's first. A set with nothing to draw moves nothing. */
export function stayOrFirst(set: MemorySet, id: string | null): string | null {
  const photos = allPhotos(set);
  return photos.length === 0 || photos.some((one) => one.id === id) ? id : photos[0]!.id;
}

/**
 * A year's whole day folded into the set ("+N more"): the year now holds
 * every photo of the read, in the read's order. A fresh answer is the whole
 * day, so the year then counts what it holds; an answer Immich could not give
 * afresh ('stale') is an older list, so the year keeps the count it had and
 * the rest can still be asked for. A
 * photo the viewer already holds that the read lacks stays, first, so the
 * photo showing is never taken away. A read with nothing the wall can draw,
 * for a year the set does not hold, or for another day than the set's (the
 * stored set turned over while the viewer was open) changes nothing.
 */
export function withYearDay(set: MemorySet, day: PensieveWallYearDay): MemorySet {
  if (day.date !== set.date) return set;
  const year = set.years.find((one) => one.year === day.year);
  if (!year) return set;
  const read: MemoryPhoto[] = [];
  for (const item of day.items) {
    const server = item.server ?? PRIMARY;
    const id = photoKey(server, item.id);
    if (photoId(item.src) !== id || photoId(item.thumb) !== id || read.some((photo) => photo.id === id)) continue;
    read.push({ id, server, year: year.year, ago: year.ago, people: item.people, place: item.place, src: item.src, thumb: item.thumb });
  }
  if (read.length === 0) return set;
  const held = year.items.filter((photo) => !read.some((one) => one.id === photo.id));
  const items = [...held, ...read];
  const photos = day.status === 'ok' ? items.length : Math.max(year.photos, items.length);
  return { ...set, years: set.years.map((one) => (one.year === year.year ? { ...one, items, photos } : one)) };
}

/** Every photo, in the order next and previous walk: newest year first, each year in its own order. */
export function allPhotos(set: MemorySet): MemoryPhoto[] {
  return set.years.flatMap((year) => year.items);
}

/** The photo `delta` steps from `id`, wrapping at both ends. The first photo when `id` is not in the set; null when the set is empty. */
export function stepFrom(set: MemorySet, id: string | null, delta: number): MemoryPhoto | null {
  const photos = allPhotos(set);
  if (photos.length === 0) return null;
  const at = photos.findIndex((photo) => photo.id === id);
  if (at < 0) return photos[0]!;
  return photos[(((at + delta) % photos.length) + photos.length) % photos.length]!;
}

/** A sideways swipe: at least this far, and clearly more sideways than up or down. */
export const SWIPE_MIN_PX = 60;
/** -1 for a swipe to the right (the photo before), 1 for one to the left (the next), 0 for anything else. */
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** Thumbnails on screen at once: three rows of three in the label card, at the approved mockup's size. Nothing scrolls. */
export const THUMBS_PER_PAGE = 9;
/** The page of a year's thumbnails that holds the photo showing. */
export function thumbPage(items: readonly MemoryPhoto[], id: string | null): { page: number; pages: number; shown: MemoryPhoto[] } {
  const pages = Math.max(1, Math.ceil(items.length / THUMBS_PER_PAGE));
  const at = Math.max(0, items.findIndex((item) => item.id === id));
  const page = Math.min(pages - 1, Math.floor(at / THUMBS_PER_PAGE));
  return { page, pages, shown: items.slice(page * THUMBS_PER_PAGE, (page + 1) * THUMBS_PER_PAGE) };
}

/** Buttons the year rail has room for: eight of 96 px with their gaps under the label, inside 888 px. */
export const YEAR_RAIL_SLOTS = 8;
export type YearRail = {
  /** The years drawn, newest first. */
  shown: number[];
  /** The nearest newer year that is off the rail, with how many are off it; null when none is. */
  newer: { year: number; count: number } | null;
  /** The nearest older year that is off the rail, with how many are off it; null when none is. */
  older: { year: number; count: number } | null;
};
/**
 * The years on the rail. Every year fits when there are no more than the
 * slots; past that, the rail shows the years around the one showing, and a
 * step at either end says how many more lie that way and goes to the nearest.
 */
export function yearRail(years: readonly number[], current: number, slots = YEAR_RAIL_SLOTS): YearRail {
  if (years.length <= slots) return { shown: [...years], newer: null, older: null };
  const at = Math.max(0, years.indexOf(current));
  const count = years.length;
  const stepOlder = (end: number) => {
    const rest = count - end;
    const target = rest <= slots - 1 ? Math.min(count - 1, end + 2) : Math.min(count - slots, end + 2);
    return { year: years[target]!, count: rest };
  };
  const stepNewer = (start: number) => {
    const target = start <= slots - 1 ? Math.max(0, start - (slots - 4)) : Math.max(slots - 1, start - (slots - 4));
    return { year: years[target]!, count: start };
  };
  if (at <= slots - 2) {
    const shown = years.slice(0, slots - 1);
    return { shown, newer: null, older: stepOlder(shown.length) };
  }
  if (at >= count - (slots - 1)) {
    const start = count - (slots - 1);
    const shown = years.slice(start);
    return { shown, newer: stepNewer(start), older: null };
  }
  const start = at - 2;
  const shown = years.slice(start, start + slots - 2);
  return {
    shown,
    newer: stepNewer(start),
    older: stepOlder(start + shown.length),
  };
}

/** The room a photo has inside its frame, in stage pixels. */
export const PHOTO_MAX_W = 1148;
export const PHOTO_MAX_H = 860;
/** The size a photo is drawn at: whole, never cropped, as large as its room allows. A photo with no known size takes the room's own shape until it loads. */
export function fitPhoto(width: number, height: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: PHOTO_MAX_W, height: PHOTO_MAX_H };
  const scale = Math.min(PHOTO_MAX_W / width, PHOTO_MAX_H / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "November 22" from the stored set's own date key (`2026-11-22`); null for anything else. */
export function dayWords(date: string | null): string | null {
  const match = date ? /^\d{4}-(\d{2})-(\d{2})$/.exec(date) : null;
  const month = match ? MONTHS[Number(match[1]) - 1] : undefined;
  return match && month ? `${month} ${Number(match[2])}` : null;
}

/**
 * How many lines the names may take in the label card: four when the card has
 * the room, down to two when it is full (three rows of thumbnails with their
 * pager, a more-control and a place). The numbers are the card's own boxes in
 * stage pixels (wall-memories.css): its inner height, less everything that is
 * not the names. The real-browser measure holds them to the screen.
 */
export function whoLines(card: { thumbs: number; pager: boolean; more: boolean; place: boolean }): 2 | 3 | 4 {
  const rows = Math.max(1, Math.ceil(Math.min(card.thumbs, THUMBS_PER_PAGE) / 3));
  const others = (26 + 132 + 46 + 18) + (card.place ? 46 : 0) + 18 + 30 + (card.more ? 72 : 0) + 10 + (rows * 84 + (rows - 1) * 10) + (card.pager ? 74 : 0);
  const lines = Math.floor((832 - others) / 44);
  return lines >= 4 ? 4 : lines === 3 ? 3 : 2;
}

/**
 * Who is in the photo, for the label card: as many names in full as its
 * lines hold (four names on two lines, six on three, eight on four), and past
 * that the first of them and how many more. Empty when nobody is named: the
 * card then says nothing about who.
 */
export function whoWords(people: readonly string[], lines: 2 | 3 | 4 = 2): string {
  const names = [...new Set(people.map((name) => name.trim()).filter(Boolean))];
  const room = lines * 2;
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= room) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, room - 1).join(', ')} and ${names.length - (room - 1)} more`;
}

/** "3 photos", "1 photo". */
export function photosWords(count: number): string {
  return `${count} ${count === 1 ? 'photo' : 'photos'}`;
}
