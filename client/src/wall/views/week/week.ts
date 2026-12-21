/**
 * THE DAY's Week page, worked out with no React and no DOM (run ISA
 * wall-kit F2, ISC-20 to ISC-29, ISC-104; approved mockup
 * beats-2-week.html). The page is `WallWeek.tsx`; everything it decides about
 * a week is decided here, so it is proven with plain values.
 *
 * Days are `YYYY-MM-DD` in the house's zone, worked at noon UTC as the Month
 * page's helpers are (month.ts). An event's clock is read in the zone the
 * week's own answer names (`tz`), as the month reads its labels.
 *
 * The grid is honest about time: every hour is the same height, every block's
 * top is its real start, and its real length is the stripe down its left edge.
 * A block whose real length is too short for its words is drawn taller (64 px
 * at least, ISC-104); where that would run into the next event, the two sit
 * side by side, and past two at once the day says "+N more" (ISC-21). The
 * hours shown fit one screen; anything outside them is named on its day in an
 * "earlier" or "later" line (ISC-25).
 */
import { call, type CalendarEvent, type CalendarFeed } from '../../../api.ts';
import type { WallPerson } from '../../../api.ts';
import { eventFaces, ownersOf, workOf, type EventFaces } from '../../people/match.ts';
import { PANEL_POLL_MS, PANEL_READ_TIMEOUT_MS } from '../../home/reader.ts';
import { showsFor } from '../../people/filter.ts';
import {
  addDays,
  calendarHealth,
  LONG_EVENT_DAYS,
  longDay,
  noonUtc,
  rangeWords,
  shortDay,
  shortMonth,
  wallToday,
  workMark,
  workOwner,
  type DayCard,
  type DayRow,
} from '../month.ts';

// ── what the wall's week read answers (server/modules/calendar/week.ts) ──

/** GET /api/panel/m/calendar/week?from=YYYY-MM-DD. test/wall-week.test.ts holds it equal to the server's shape. */
export type WallCalendarWeek = {
  from: string;
  to: string;
  today: string;
  now: string;
  tz: string;
  kept: { from: string; to: string };
  events: CalendarEvent[];
  work_label: string;
  synced_at: string | null;
  stale: boolean;
  feeds: CalendarFeed[];
};

export const WALL_WEEK_PATH = '/api/panel/m/calendar/week';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

// ── weeks ──

/** The Sunday on or before a day: the family's week begins on Sunday, as the month's grid does. */
export function weekOf(day: string): string {
  return addDays(day, -noonUtc(day).getUTCDay());
}

/** The week the house is in now, by the header's house day. */
export function thisWeekFrom(now: number): string {
  return weekOf(wallToday(now));
}

/** The week `delta` weeks from `from` (ISC-26). */
export function moveWeek(from: string, delta: number): string {
  return addDays(from, delta * 7);
}

export function weekDays(from: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDays(from, index));
}

/** 'Nov 22', the label of a step to another week. */
export function stepLabel(from: string): string {
  const at = noonUtc(from);
  return `${shortMonth(at.getUTCMonth())} ${at.getUTCDate()}`;
}

/** 'Nov 22 – 28', or 'Nov 29 – Dec 5' across a month's end. */
export function weekTitle(from: string): string {
  const a = noonUtc(from), b = noonUtc(addDays(from, 6));
  const end = a.getUTCMonth() === b.getUTCMonth() ? `${b.getUTCDate()}` : stepLabel(addDays(from, 6));
  return `${stepLabel(from)} – ${end}`;
}

// ── clocks ──

/** Minutes after midnight, in words the grid prints: '9 AM', '2:30 PM'; `meridiem` false leaves the AM/PM off. */
export function clockWords(minutes: number, meridiem = true): string {
  const whole = ((minutes % 1440) + 1440) % 1440;
  const hour = Math.floor(whole / 60), minute = whole % 60;
  const twelve = hour % 12 || 12;
  return `${twelve}${minute ? `:${String(minute).padStart(2, '0')}` : ''}${meridiem ? (hour >= 12 ? ' PM' : ' AM') : ''}`;
}

/** '9–10 AM', '11 AM–12 PM', '10:30–11:30 AM': the meridiem once when both ends share it. */
export function rangeClock(start: number, end: number): string {
  const sameHalf = (start % 1440 < 720) === (end % 1440 < 720) && end - start < 720;
  return sameHalf ? `${clockWords(start, false)}–${clockWords(end)}` : `${clockWords(start)}–${clockWords(end)}`;
}

/** A start on a half-width block: '9:00', '10:45', as the mockup writes a time with no room for its end. */
export function shortClock(minutes: number): string {
  const words = clockWords(minutes, false);
  return words.includes(':') ? words : `${words}:00`;
}

/** '1 hour', '45 minutes', '2 hours 30 minutes'. */
export function lengthWords(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}${rest ? ` ${rest} minutes` : ''}`;
}

const zoneParts = new Map<string, Intl.DateTimeFormat>();

/** An instant's house day and minutes after its midnight, in `zone`. */
export function houseMinutes(iso: string, zone: string): { day: string; minutes: number } | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  let fmt = zoneParts.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    zoneParts.set(zone, fmt);
  }
  const parts = fmt.formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  return { day: `${part('year')}-${part('month')}-${part('day')}`, minutes: Number(part('hour')) * 60 + Number(part('minute')) };
}

// ── the hours ──

/** The hours always shown: 9 AM to 8 PM. */
export const DAY_FROM = 9 * 60;
export const DAY_TO = 20 * 60;
/** How far they reach when the week needs them: 7 AM to 10 PM. Anything outside is named in a line. */
export const REACH_FROM = 7 * 60;
export const REACH_TO = 22 * 60;
/** A timed event over this many days or more lies in the band with the all-day ones. */
export const BAND_TIMED_DAYS = 3;
/** At most this many lanes in the top band; extra all-day events fold into "+N more" per day. */
export const WEEK_BAR_LANES = 3;

// ── the week as the page draws it ──

/** One event's part of one day, in that day's minutes. */
export type WeekPart = {
  id: string;
  day: string;
  column: number;
  start: number;
  end: number;
  event: CalendarEvent;
  faces: EventFaces;
  work: boolean;
};

export type WeekBar = {
  id: string;
  title: string;
  work: boolean;
  from: number;
  to: number;
  lane: number;
  /** False when the event began before this week, or runs on after it: drawn with an arrow. */
  startsHere: boolean;
  endsHere: boolean;
  /** 'Fri–Sun' on an event over several days. */
  range: string | null;
  past: boolean;
  faces: EventFaces;
  event: CalendarEvent;
};

/** All-day / multi-day events left past WEEK_BAR_LANES on one day column. */
export type WeekBandMore = { count: number; events: CalendarEvent[] };

/** An "earlier" or "later" line on one day: the first event outside the hours, and how many more. */
export type WeekLine = { first: WeekPart; more: number; ids: string[] };

export type WeekDayHead = {
  day: string;
  column: number;
  /** 'SUN' */
  name: string;
  date: number;
  today: boolean;
  past: boolean;
  /** Outside the days the wall keeps: the column says so and lists nothing. */
  kept: 'kept' | 'before' | 'after';
  /** Everything on this day the person filter lets through, the band included. */
  count: number;
};

export type WeekCorner = { warn: boolean; lines: string[] };

export type WeekModel = {
  from: string;
  to: string;
  title: string;
  /** Whose week, in words: "everyone's week", "Beatrix + family" (ISC-17). */
  whose: string;
  thisWeek: boolean;
  prev: string;
  next: string;
  days: WeekDayHead[];
  /** The hours shown, minutes after midnight: R0 to R1. */
  hours: { from: number; to: number };
  bars: WeekBar[];
  lanes: number;
  bandMore: (WeekBandMore | null)[];
  /** Each day's timed events inside the hours, by column, by start. */
  timed: WeekPart[][];
  earlier: (WeekLine | null)[];
  later: (WeekLine | null)[];
  /** Today's column and the minute now, while both are on this page and inside the hours; else null. */
  now: { column: number; minutes: number } | null;
  /** The calendar's state in the corner, in words (ISC-28). */
  corner: WeekCorner;
  /** Said over the grid when an empty week would not mean a free one (ISC-28); null otherwise. */
  cover: { title: string; body: string; since: string | null } | null;
  /** The newest read failed or a feed is not fresh: the columns say "not read". */
  unread: boolean;
  /** 'Dad': whose work the work mark stands for. */
  work: string;
  workPerson: string | null;
  /** The calendars these events came from: their colors, names and people. */
  feeds: readonly CalendarFeed[];
  /** Every event this page holds, by id, for opening one. */
  events: Map<string, CalendarEvent>;
};

export type WeekInput = {
  from: string;
  /** This week's answer, or null before the first one. */
  data: WallCalendarWeek | null;
  now: number;
  /** The newest read of this week failed. */
  failed: boolean;
  /** The person filter: a family member's id, or null for everyone (ISC-17). */
  person: string | null;
  people: readonly WallPerson[];
};

function houseClockOf(iso: string | null, zone: string): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(at)).replace(/ /g, ' ');
}

/** "everyone's week", or "Beatrix + family" while one person's week shows (ISC-17). */
export function whoseWeek(person: string | null, people: readonly WallPerson[]): string {
  const name = person ? people.find((one) => one.id === person)?.name : null;
  return name ? `${name} + family` : "everyone's week";
}

/**
 * Each event's parts on the days of this week. An all-day event, or a timed
 * one over BAND_TIMED_DAYS days or more, is a bar; any other timed event is
 * one part per day it touches: its start to midnight on its first day,
 * midnight to its end on its last.
 */
export function splitWeek(events: readonly CalendarEvent[], from: string, zone: string): { band: CalendarEvent[]; parts: Omit<WeekPart, 'faces' | 'work'>[] } {
  const days = weekDays(from);
  const band: CalendarEvent[] = [];
  const parts: Omit<WeekPart, 'faces' | 'work'>[] = [];
  for (const event of events) {
    if (!event.days.some((day) => days.includes(day))) continue;
    if (event.all_day || event.days.length >= BAND_TIMED_DAYS) { band.push(event); continue; }
    const start = event.start ? houseMinutes(event.start, zone) : null;
    const end = event.end ? houseMinutes(event.end, zone) : null;
    if (!start) continue;
    for (const day of event.days) {
      const column = days.indexOf(day);
      if (column < 0) continue;
      const a = day === start.day ? start.minutes : 0;
      let b = end && day === end.day ? end.minutes : end && day < end.day ? 1440 : a;
      // On a fall DST rollback (e.g. 1:45 AM CDT to 1:15 AM CST), local clock end <= start while real duration is positive.
      if (end && day === start.day && day === end.day && b <= a) {
        const elapsed = Math.round((Date.parse(event.end!) - Date.parse(event.start!)) / 60_000);
        if (elapsed > 0) b = Math.min(1440, a + elapsed);
      }
      if (b < a || (b === a && day !== start.day)) continue;
      parts.push({ id: event.id, day, column, start: a, end: b, event });
    }
  }
  return { band, parts };
}

export function buildWeek({ from, data, now, failed, person, people }: WeekInput): WeekModel {
  const today = wallToday(now);
  const days = weekDays(from);
  const to = days[6]!;
  const held = data && data.from === from ? data : null;
  const zone = held?.tz ?? 'America/Chicago';
  const workPerson = held ? workOf(held, 'work:') : null;
  const facesOf = (event: CalendarEvent) => eventFaces(event.title, people, event.feed === 'work' ? workPerson : null, ownersOf(held, event.id, people));
  const shows = (faces: EventFaces) => showsFor(person, faces);
  const keptOf = (day: string): WeekDayHead['kept'] => (!held ? 'kept' : day < held.kept.from ? 'before' : day > held.kept.to ? 'after' : 'kept');

  const split = held ? splitWeek(held.events, from, zone) : { band: [], parts: [] };
  const parts: WeekPart[] = split.parts
    .map((part) => ({ ...part, faces: facesOf(part.event), work: part.event.feed === 'work' }))
    .filter((part) => shows(part.faces));
  const band = split.band.map((event) => ({ event, faces: facesOf(event) })).filter(({ faces }) => shows(faces));

  // The hours: 9 AM to 8 PM, reaching to 7 AM and 10 PM when the week, or now, needs them.
  const fits = (part: WeekPart) => part.start >= REACH_FROM && part.end <= REACH_TO;
  const inGrid = parts.filter(fits);
  const todayColumn = days.indexOf(today);
  const nowAt = houseMinutes(new Date(now).toISOString(), zone);
  // To the second, so the line is never behind by more than the page's clock tick (ISC-22): zones move by whole minutes.
  const nowMinutes = nowAt && nowAt.day === today ? nowAt.minutes + (((now % 60_000) + 60_000) % 60_000) / 60_000 : null;
  const nowIn = todayColumn >= 0 && nowMinutes !== null && nowMinutes >= REACH_FROM && nowMinutes <= REACH_TO;
  const r0 = Math.min(DAY_FROM, ...inGrid.map((part) => Math.floor(part.start / 60) * 60), ...(nowIn ? [Math.floor(nowMinutes! / 60) * 60] : []));
  const r1 = Math.max(DAY_TO, ...inGrid.map((part) => Math.ceil(part.end / 30) * 30), ...(nowIn ? [Math.min(REACH_TO, Math.ceil((nowMinutes! + 1) / 60) * 60)] : []));

  const timed: WeekPart[][] = days.map(() => []);
  const outside: { earlier: WeekPart[][]; later: WeekPart[][] } = { earlier: days.map(() => []), later: days.map(() => []) };
  for (const part of parts) {
    if (keptOf(part.day) !== 'kept') continue;
    if (fits(part)) timed[part.column]!.push(part);
    else (part.start < r0 ? outside.earlier : outside.later)[part.column]!.push(part);
  }
  const byStart = (a: WeekPart, b: WeekPart) => a.start - b.start || b.end - a.end || (a.event.title < b.event.title ? -1 : a.event.title > b.event.title ? 1 : 0) || (a.id < b.id ? -1 : 1);
  for (const list of [...timed, ...outside.earlier, ...outside.later]) list.sort(byStart);
  const line = (list: WeekPart[]): WeekLine | null => (list.length ? { first: list[0]!, more: list.length - 1, ids: list.map((part) => part.id) } : null);

  // The band: one bar per event across the days it covers this week, in the first lane free over all of them.
  const ordered = [...band].sort((a, b) => (a.event.days[0]! !== b.event.days[0]! ? (a.event.days[0]! < b.event.days[0]! ? -1 : 1) : b.event.days.length - a.event.days.length));
  const lanes: boolean[][] = [];
  const bars: WeekBar[] = [];
  const bandOverflow: CalendarEvent[][] = days.map(() => []);
  for (const { event, faces } of ordered) {
    const covered = days.map((day, column) => (event.days.includes(day) && keptOf(day) === 'kept' ? column : -1)).filter((column) => column >= 0);
    if (!covered.length) continue;
    const a = covered[0]!, b = covered[covered.length - 1]!;
    let lane = lanes.findIndex((busy) => covered.every((column) => !busy[column]));
    if (lane < 0 && lanes.length < WEEK_BAR_LANES) { lanes.push(Array(7).fill(false)); lane = lanes.length - 1; }
    if (lane < 0) {
      for (const column of covered) bandOverflow[column]!.push(event);
      continue;
    }
    for (let column = a; column <= b; column += 1) lanes[lane]![column] = true;
    bars.push({
      id: event.id,
      title: event.title,
      work: event.feed === 'work',
      from: a,
      to: b,
      lane,
      startsHere: event.days[0] === days[a],
      endsHere: event.days[event.days.length - 1] === days[b],
      range: event.days.length > 1 ? rangeWords(event) : null,
      past: days[b]! < today,
      faces,
      event,
    });
  }
  const bandMore: (WeekBandMore | null)[] = bandOverflow.map((list) => (list.length ? { count: list.length, events: list } : null));

  const heads: WeekDayHead[] = days.map((day, column) => {
    const at = noonUtc(day);
    return {
      day,
      column,
      name: WEEKDAYS[at.getUTCDay()]!.slice(0, 3).toUpperCase(),
      date: at.getUTCDate(),
      today: day === today,
      past: day < today,
      kept: keptOf(day),
      count: keptOf(day) === 'kept'
        ? parts.filter((part) => part.day === day).length + bars.filter((bar) => bar.from <= column && bar.to >= column).length + bandOverflow[column]!.length
        : 0,
    };
  });

  // What the wall can vouch for (ISC-28): every connected feed fresh and the newest read answered.
  const health = held ? calendarHealth(held.feeds, zone) : null;
  const since = held ? houseClockOf(held.synced_at, zone) : null;
  const unread = failed || !held || !health?.fresh;
  const corner: WeekCorner = !held
    ? (failed ? { warn: true, lines: ['not read', 'yet'] } : { warn: false, lines: ['reading', 'the week'] })
    : health?.none ? { warn: true, lines: ['calendar', 'not set up'] }
    : failed ? { warn: true, lines: ['not read', since ? `since ${since.replace(/ [AP]M$/, '')}` : 'just now'] }
    : !health?.fresh ? { warn: true, lines: ['last read', since ?? 'not yet'] }
    : { warn: false, lines: [since ? since.replace(/ [AP]M$/, '') : 'now', 'calendar', 'up to date'] };

  const shownAnything = bars.length > 0 || parts.length > 0 || bandMore.some(Boolean);
  const allOut = held !== null && heads.every((head) => head.kept !== 'kept');
  const cover = allOut
    ? {
      title: `This week is ${heads[0]!.kept === 'before' ? 'further back' : 'further ahead'} than the wall keeps`,
      body: `The wall holds the calendar from ${longDay(held!.kept.from)} to ${longDay(held!.kept.to)}. Tap the week's name to come back to this week.`,
      since: null,
    }
    : health?.none ? {
      title: 'The calendar is not connected yet',
      body: 'The wall cannot see the family\'s calendar, so an empty week here does not mean a free one.',
      since: null,
    }
    : !held && failed ? {
      title: 'The family calendar could not be read',
      body: 'The wall could not read this week from the house, and keeps trying. An empty week here does not mean a free one.',
      since: null,
    }
    : held && (failed || !health?.fresh) && !shownAnything ? {
      title: 'The family calendar could not be read',
      body: 'An empty week here does not mean a free one. Its events come back here as soon as the calendar answers.',
      since,
    }
    : null;

  const thisWeek = from === weekOf(today);
  return {
    from,
    to,
    title: weekTitle(from),
    whose: whoseWeek(person, people),
    thisWeek,
    prev: stepLabel(moveWeek(from, -1)),
    next: stepLabel(moveWeek(from, 1)),
    days: heads,
    hours: { from: r0, to: r1 },
    bars,
    lanes: lanes.length,
    bandMore,
    timed,
    earlier: outside.earlier.map(line),
    later: outside.later.map(line),
    now: nowIn && thisWeek ? { column: todayColumn, minutes: nowMinutes! } : null,
    corner,
    cover,
    unread,
    work: (held?.work_label ?? '').trim() || 'Work',
    workPerson,
    feeds: held?.feeds ?? [],
    events: new Map([...(held?.events ?? [])].map((event) => [event.id, event])),
  };
}

// ── one day's blocks ──

export type DayItem = { id: string; start: number; end: number };

export type PlacedEvent = {
  kind: 'event';
  id: string;
  start: number;
  /** Where the block is drawn, in px from the page's top, and how tall. */
  top: number;
  height: number;
  /** The real start and length, for the stripe: never moved, never stretched. */
  realTop: number;
  realHeight: number;
  lane: 0 | 1;
  lanes: 1 | 2;
};
export type PlacedMore = { kind: 'more'; ids: string[]; start: number; top: number; height: number; lane: 0 | 1; lanes: 2 };
export type Placed = PlacedEvent | PlacedMore;

/** The least a block is drawn: tall enough for its time and a line of words, and a finger (ISC-104). */
export const BLOCK_MIN = 64;
/** The gap left under each block. */
export const BLOCK_GAP = 3;

export type DayLayoutInput = {
  items: readonly DayItem[];
  /** The page's y for a minute of the day. */
  y: (minutes: number) => number;
  /** The lowest a block may reach. */
  bottom: number;
  /** What a block's words need at full width (`half` false) or half width, measured in the face the wall draws. */
  wordsHeight: (id: string, half: boolean) => number;
  /** What a "+N more" tile's words need. */
  moreHeight: (count: number) => number;
};

/**
 * One day's blocks, in one sweep down the day with two lanes. Every block's
 * top is its real start; its height is BLOCK_MIN, its real length or what its
 * words need, whichever is most. A block takes the full width unless the next
 * event would run into it; then the two sit side by side. An event that comes
 * while both lanes are busy joins a "+N more" tile in the lane that frees
 * first, which names the first one's time. Every placement waits for its lane,
 * so no two blocks overlap; drawn plus counted is every item (ISC-21).
 */
export function layoutDay({ items, y, bottom, wordsHeight, moreHeight }: DayLayoutInput): Placed[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const rows = sorted.map((item) => {
    const top = y(item.start), real = y(item.end) - top;
    const size = (half: boolean) => Math.max(BLOCK_MIN, Math.round(real) - BLOCK_GAP, Math.ceil(wordsHeight(item.id, half)));
    return { item, top, real, full: size(false), half: size(true) };
  });
  const free = [0, 0];
  const out: Placed[] = [];
  let tile: PlacedMore | null = null;
  rows.forEach((row, index) => {
    const at = row.top, next = rows[index + 1];
    const open0 = free[0]! <= at + 1, open1 = free[1]! <= at + 1;
    const place = (lane: 0 | 1, lanes: 1 | 2, height: number) => {
      out.push({ kind: 'event', id: row.item.id, start: row.item.start, top: at, height, realTop: at, realHeight: row.real, lane, lanes });
      if (lanes === 1) free[0] = free[1] = at + height + BLOCK_GAP;
      else free[lane] = at + height + BLOCK_GAP;
    };
    if (open0 && open1) {
      const meets = next !== undefined && next.top < at + row.full + BLOCK_GAP - 1;
      if (!meets) return place(0, 1, row.full);
      return place(0, 2, row.half);
    }
    if (open0 || open1) return place(open0 ? 0 : 1, 2, row.half);
    if (tile && tile.top + tile.height + BLOCK_GAP > at) { tile.ids.push(row.item.id); return; }
    const lane: 0 | 1 = free[0]! <= free[1]! ? 0 : 1;
    tile = { kind: 'more', ids: [row.item.id], start: row.item.start, top: Math.max(at, free[lane]!), height: 0, lane, lanes: 2 };
    tile.height = Math.max(BLOCK_MIN, Math.ceil(moreHeight(1)));
    free[lane] = tile.top + tile.height + BLOCK_GAP;
    out.push(tile);
  });
  // A late block's words stay on the paper; its stripe still marks the real time. Swept from the bottom up,
  // each lane's lowest reach is the paper's bottom or the block below's new top, so a moved block never
  // lands on one above it (the 1 px is the sweep's own tolerance: an unmoved lane is never nudged).
  const sized = out.map((placed) => ({ ...placed, height: placed.kind === 'more' ? Math.max(placed.height, Math.ceil(moreHeight(placed.ids.length))) : placed.height }));
  const reach = [bottom, bottom];
  for (let i = sized.length - 1; i >= 0; i--) {
    const placed = sized[i]!, lanes = placed.lanes === 1 ? [0, 1] : [placed.lane];
    const limit = Math.min(...lanes.map((lane) => reach[lane]!));
    if (placed.top + placed.height > limit + (limit === bottom ? 0 : 1)) placed.top = Math.max(0, limit - placed.height);
    for (const lane of lanes) reach[lane] = Math.min(reach[lane]!, placed.top - BLOCK_GAP);
  }
  return sized;
}

// ── an event, opened (ISC-29) ──

export type EventFacts = {
  /** 'Wednesday 25 November' */
  day: string;
  /** "Dad's work", 'Family calendar', or the name a parent gave the calendar on the Connections page. */
  calendar: string;
  title: string;
  /** 'Tomorrow, 3:30 PM to 4:30 PM' */
  when: string;
  /** '1 hour', or 'Fri–Sun · 3 days'. */
  length: string | null;
  where: string | null;
};

function dayWord(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  if (day === addDays(today, -1)) return 'Yesterday';
  return WEEKDAYS[noonUtc(day).getUTCDay()]!;
}

export function eventFacts(event: CalendarEvent, day: string, today: string, zone: string, workLabel: string, feeds: readonly CalendarFeed[] = []): EventFacts {
  const owner = workOwner(workLabel);
  const from = feeds.find((feed) => feed.id === event.feed);
  const calendar = event.feed === 'work' ? (owner ? `${owner}'s work` : 'Work calendar') : from?.color ? from.label : 'Family calendar';
  const base = { day: longDay(day), calendar, title: event.title, where: event.location?.trim() || null };
  if (event.all_day || !event.start) {
    const many = event.days.length;
    return many > 1
      ? { ...base, when: `${longDay(event.days[0]!)} to ${longDay(event.days[many - 1]!)}`, length: `${many} days` }
      : { ...base, when: `${dayWord(day, today)}, all day`, length: null };
  }
  const start = houseMinutes(event.start, zone)!;
  const end = event.end ? houseMinutes(event.end, zone) : null;
  const minutes = event.end ? Math.round((Date.parse(event.end) - Date.parse(event.start)) / 60_000) : 0;
  const endWords = end ? `${end.day !== start.day ? `${dayWord(end.day, today)} ` : ''}${clockWords(end.minutes)}` : null;
  return {
    ...base,
    when: `${dayWord(start.day, today)}, ${clockWords(start.minutes)}${endWords ? ` to ${endWords}` : ''}`,
    length: minutes > 0 ? lengthWords(minutes) : null,
  };
}

// ── a day, opened: the Month page's day card, for this week's day ──

/**
 * A day of this week as the Month page's day card draws it (WallDaySheet),
 * with only what the person filter lets through and the filter said in words.
 */
export function weekDayCard(day: string, model: WeekModel, data: WallCalendarWeek | null, now: number, person: string | null, people: readonly WallPerson[]): DayCard {
  const today = wallToday(now);
  const column = model.days.findIndex((head) => head.day === day);
  const isToday = day === today;
  const title = longDay(day);
  if (column < 0 || !data || data.from !== model.from) {
    return { day, title, today: isToday, sub: 'Not sure what is on', rows: [], none: 'The wall could not read this week from the house yet. It keeps trying.' };
  }
  const head = model.days[column]!;
  if (head.kept !== 'kept') {
    return {
      day, title, today: isToday, sub: 'Not kept on the wall', rows: [],
      none: `The wall keeps the calendar from ${shortDay(data.kept.from)} to ${shortDay(data.kept.to)}. This day is outside it.`,
    };
  }
  const zone = data.tz;
  const bandEvents = [
    ...model.bars.filter((bar) => bar.from <= column && bar.to >= column).map((bar) => bar.event),
    ...(model.bandMore?.[column]?.events ?? []),
  ];
  const timed = data ? splitWeek(data.events, model.from, zone).parts
    .filter((part) => part.day === day)
    .map((part) => ({ ...part, faces: eventFaces(part.event.title, people, part.event.feed === 'work' ? model.workPerson : null, ownersOf(data, part.event.id, people)) }))
    .filter((part) => showsFor(person, part.faces))
    .sort((a, b) => a.start - b.start || (a.event.title < b.event.title ? -1 : 1)) : [];
  const rows: DayRow[] = [
    ...bandEvents.map((event): DayRow => {
      const long = event.days.length >= LONG_EVENT_DAYS;
      let time = long ? 'All day' : event.days.length > 1 ? rangeWords(event) : 'All day';
      if (!event.all_day && event.start) {
        const start = houseMinutes(event.start, zone);
        const end = event.end ? houseMinutes(event.end, zone) : null;
        if (start && day === start.day) time = clockWords(start.minutes);
        else if (end && day === end.day) time = `Until ${clockWords(end.minutes)}`;
      }
      return {
        id: event.id,
        time,
        title: event.title,
        work: event.feed === 'work',
        done: false,
        next: false,
        nth: event.days.length > 1 ? `Day ${event.days.indexOf(day) + 1} of ${event.days.length}` : null,
        span: long ? rangeWords(event) : null,
      };
    }),
    ...timed.map((part): DayRow => ({
      id: part.id,
      time: clockWords(part.start),
      title: part.event.title,
      work: part.event.feed === 'work',
      done: isToday && part.event.end !== null && Date.parse(part.event.end) <= now,
      next: false,
      nth: null,
      span: null,
    })),
  ];
  const work = rows.filter((row) => row.work).length;
  const owner = workOwner(data.work_label);
  const whose = person ? whoseWeek(person, people).replace(' + family', ' and the whole family') : null;
  const sub = [
    rows.length ? `${rows.length} ${rows.length === 1 ? 'thing' : 'things'}` : model.unread ? 'Not sure what is on' : 'Nothing on',
    work ? `${work} on ${owner ? `${owner}'s` : 'the'} work calendar` : null,
    whose,
  ].filter(Boolean).join(' · ');
  const none = rows.length ? null : model.unread ? 'Not sure what is on: the wall cannot vouch for the calendar right now.' : 'Nothing on the calendar this day.';
  // A work row wears its person's face, as its block does (ISC-16).
  return { day, title, today: isToday, sub, rows, none, workPerson: model.workPerson, feeds: model.feeds };
}

/** The work mark on a block or a row: 'DAD'. */
export function weekWorkMark(model: WeekModel): string {
  return workMark(model.work);
}

// ── reading the week on the wall's cadence ──

/** A week answer the page can trust: the week it asked for, with lists where lists belong. */
export function isWallWeek(value: unknown, from: string): value is WallCalendarWeek {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<WallCalendarWeek>;
  return v.from === from && typeof v.today === 'string' && typeof v.tz === 'string'
    && Array.isArray(v.events) && Array.isArray(v.feeds)
    && !!v.kept && typeof v.kept.from === 'string' && typeof v.kept.to === 'string';
}

export type WeekReader = {
  read: (from: string) => Promise<void>;
  start: (current: () => string, schedule: (run: () => void, ms: number) => number, cancel: (id: number) => void) => () => void;
};

/**
 * The week's reader, the Month page's rule (month.ts createMonthReader): each
 * week's answer is kept under its own first day and the page draws only the
 * one it shows, so a late answer for a week left behind never shows; a failed
 * read keeps what was on screen and says so; reads of one week never overlap;
 * a read with no answer by PANEL_READ_TIMEOUT_MS is a failure.
 */
export function createWeekReader(deps: {
  load: (from: string) => Promise<unknown>;
  apply: (from: string, data: WallCalendarWeek) => void;
  fail: (from: string) => void;
  timeoutMs?: number;
}): WeekReader {
  const inFlight = new Map<string, Promise<void>>();
  const readOnce = async (from: string): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The house did not answer in time.')), deps.timeoutMs ?? PANEL_READ_TIMEOUT_MS);
    });
    try {
      const answer = await Promise.race([deps.load(from), timeout]);
      if (!isWallWeek(answer, from)) throw new Error('The house answered with something that is not a week.');
      deps.apply(from, answer);
    } catch {
      deps.fail(from);
    } finally {
      clearTimeout(timer);
    }
  };
  const read = (from: string): Promise<void> => {
    const running = inFlight.get(from);
    if (running) return running;
    const next = readOnce(from).finally(() => { inFlight.delete(from); });
    inFlight.set(from, next);
    return next;
  };
  return {
    read,
    start(current, schedule, cancel) {
      let live = true;
      let id = 0;
      const tick = () => {
        if (!live) return;
        id = schedule(tick, PANEL_POLL_MS);
        void read(current());
      };
      id = schedule(tick, PANEL_POLL_MS);
      return () => { live = false; cancel(id); };
    },
  };
}

/** The page's one network call: the calendar module's wall route. */
export function loadWallWeek(from: string): Promise<WallCalendarWeek> {
  return call<WallCalendarWeek>(`${WALL_WEEK_PATH}?from=${encodeURIComponent(from)}`);
}
