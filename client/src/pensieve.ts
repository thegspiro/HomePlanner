import type { PensieveItem, PensieveLibrary, PensieveStatus, PensieveWidget } from './api.ts';

/**
 * PENSIEVE — the words the three surfaces share (run ISA burrow-pensieve, F5).
 *
 * Pure functions only, so the home row, the kitchen wall and the page say the
 * same thing in the same words, and a test can read every one of them without
 * a browser. Status is always said in words (C33): Alex is colourblind, and a
 * card that has lost the photo server must say so, never go blank.
 */

const WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen', 'twenty',
];

/** "last year", "seven years ago", "this year" — the server's own words for a year, for items that arrive without them. */
export function agoWords(year: number, nowYear: number): string {
  const n = nowYear - year;
  if (n <= 0) return 'this year';
  if (n === 1) return 'last year';
  return `${WORDS[n] ?? n} years ago`;
}

/** "Nora", "Nora and Eli", "Sam, Nora and Eli", "Sam, Nora, Eli and 2 more". */
export function namesLine(people: readonly string[]): string {
  const unique = [...new Set(people.map((name) => name.trim()).filter(Boolean))];
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0]!;
  if (unique.length <= 3) return `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
  return `${unique.slice(0, 3).join(', ')} and ${unique.length - 3} more`;
}

/** "Nora and Eli · Pine Ridge" — whichever halves exist. */
export function whoAndWhere(people: readonly string[], place: string | null): string {
  return [namesLine(people), place?.trim() ?? ''].filter(Boolean).join(' · ');
}

/**
 * Images load from the contract's Burrow URLs and nowhere else. A URL that is
 * not a Pensieve route on this origin is dropped rather than drawn, so a bad
 * payload can never point a family screen at another host.
 */
const BURROW_PHOTO_URL = /^\/api\/(?:panel\/)?m\/pensieve\/[A-Za-z0-9/_-]+(?:\?[A-Za-z0-9=&_.-]*)?$/;
export function pensieveSrc(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !BURROW_PHOTO_URL.test(url) || url.includes('//')) return null;
  return url;
}

/** "9:40 AM" today, "Oct 30, 9:40 AM" on an earlier day. Null when the server has never looked. */
export function formatAsOf(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  if (sameDay) return time;
  return `${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

/**
 * The one plain line a surface shows when it has no photos to show. Null means
 * "there is something to draw". `stale` still draws its photos: its words are
 * the "as of" beside them, from `staleLine`.
 */
export function statusLine(status: PensieveStatus, hasPhotos: boolean): string | null {
  if (status === 'not_connected') return 'The Pensieve is not connected to the house photo server yet.';
  if (status === 'offline' && !hasPhotos) return 'The house photo server is not answering right now.';
  if (!hasPhotos) return 'No photos from this day yet.';
  return null;
}

/** "as of 9:40 AM" for stale (and offline-with-photos) sets; null when current. */
export function staleLine(status: PensieveStatus, asOf: string | null, now: Date = new Date()): string | null {
  if (status !== 'stale' && status !== 'offline') return null;
  const at = formatAsOf(asOf, now);
  return at ? `as of ${at}` : 'not current';
}

/** The local date-time parts of `takenAt`, read as written: it is already the house's wall clock. */
function takenParts(takenAt: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(takenAt);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** "Thursday, October 31, 2019". */
export function takenDateLine(takenAt: string): string {
  const parts = takenParts(takenAt);
  if (!parts) return '';
  return new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

/**
 * A video badge's words, beside the play mark: "0:42", or "video" when the
 * length is unknown. The badge says "video" once at most (C44).
 */
export function durationLabel(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return 'video';
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** In a sentence, where no play mark stands beside it: "video 0:42", or "video" alone when the length is unknown. */
export function videoWords(seconds: number | null): string {
  const length = durationLabel(seconds);
  return length === 'video' ? 'video' : `video ${length}`;
}

const DAY_NAMES: Record<string, [string, string]> = {
  '10-31': ['Halloween', 'Halloweens'],
  '12-25': ['Christmas', 'Christmases'],
};

/** "8 Halloweens", "3 years of this day", "one year of this day". */
export function yearsOfThisDay(count: number, monthDay: string | null): string {
  const named = monthDay ? DAY_NAMES[monthDay] : undefined;
  if (named) return count === 1 ? `one ${named[0]}` : `${count} ${named[1]}`;
  return count === 1 ? 'one year of this day' : `${count} years of this day`;
}

export function monthDayOf(takenAt: string | undefined): string | null {
  if (!takenAt) return null;
  const parts = takenParts(takenAt);
  return parts ? `${String(parts.m).padStart(2, '0')}-${String(parts.d).padStart(2, '0')}` : null;
}

/** "581 photos, 6 videos", "1 photo", "2 videos": photos and videos named apart (C44). */
export function photoVideoWords(photos: number, videos: number): string {
  const parts: string[] = [];
  if (photos > 0 || videos === 0) parts.push(`${photos} ${photos === 1 ? 'photo' : 'photos'}`);
  if (videos > 0) parts.push(`${videos} ${videos === 1 ? 'video' : 'videos'}`);
  return parts.join(', ');
}

/** The same words from a count of everything and how many of it are videos. */
export function photosAndVideos(count: number, videos: number): string {
  return photoVideoWords(Math.max(0, count - videos), Math.min(Math.max(0, videos), Math.max(0, count)));
}

/** The words for a list already in hand. */
export function itemWords(items: readonly PensieveItem[]): string {
  const videos = items.filter((item) => item.kind === 'video').length;
  return photoVideoWords(items.length - videos, videos);
}

/** The page's subtitle: "The family’s photos · 1969 to today", once the library's first year is known. */
export function librarySubtitle(library: PensieveLibrary | null): string {
  return library?.first ? `The family’s photos · ${library.first} to today` : 'The family’s photos';
}

export type PensieveHomeRowModel =
  | { kind: 'line'; line: string }
  | {
    kind: 'photos';
    title: string;
    strip: { year: number; ago: string; thumb: string }[];
    more: number;
    meta: string;
  };

/**
 * Home mockup A: one line naming the memory, a strip of three photos (one per
 * year) and a "+N more" tile, then how many years. The strip leads with the
 * years whose photo has a named person in it, newest first — the ones a girl
 * stops for — and only then the rest (C44). The year count and span are every
 * year of today's set, the same count the page gives, not only the years that
 * had a photo for the strip.
 */
export function pensieveHomeRow(widget: PensieveWidget, now: Date = new Date()): PensieveHomeRowModel {
  const years = widget.years.filter((entry) => pensieveSrc(entry.item.thumb) !== null);
  const line = statusLine(widget.status, years.length > 0);
  if (line) return { kind: 'line', line };
  const named = years.filter((entry) => entry.item.people.length > 0);
  const strip = [...named, ...years.filter((entry) => entry.item.people.length === 0)].slice(0, 3);
  const lead = strip[0]!;
  const dayYears = [...new Set([...(Array.isArray(widget.dayYears) ? widget.dayYears : []), ...years.map((entry) => entry.year)])]
    .sort((a, b) => a - b);
  const span = dayYears.length > 1 ? `, ${dayYears[0]} to ${dayYears.at(-1)}` : `, ${dayYears[0]}`;
  const stale = staleLine(widget.status, widget.asOf, now);
  const who = namesLine(lead.item.people);
  return {
    kind: 'photos',
    title: `On this day · ${lead.year}, ${lead.ago}${who ? ` · ${who}` : ''}`,
    strip: strip.map((entry) => ({ year: entry.year, ago: entry.ago, thumb: entry.item.thumb })),
    more: Math.max(0, widget.total - strip.length),
    meta: `${yearsOfThisDay(dayYears.length, monthDayOf(lead.item.takenAt))}${span}${stale ? ` · ${stale}` : ''}`,
  };
}
