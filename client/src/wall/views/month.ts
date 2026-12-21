/**
 * THE DAY's Month page, worked out with no React and no DOM (run ISA
 * burrow-wall-command-center, ISC-102 to ISC-107; approved look
 * design/wall-month-mockup.html). The page is `WallMonth.tsx`; everything it
 * decides about a month is decided here, so it is proven with plain values.
 *
 * Days are `YYYY-MM-DD` strings in the house's zone throughout, worked at noon
 * UTC as the phone calendar's helpers are (`screens/Calendar.tsx`), so no
 * arithmetic falls through a daylight-saving seam. A month cursor's `month` is
 * 0-based, as there. The helpers are written out here rather than imported,
 * because that screen imports the member app (`App.tsx`), and the wall page
 * reaches no file of it (test/wall-network.test.ts, ISC-6).
 */
import { call, type CalendarEvent, type CalendarFeed } from '../../api.ts';
import { createAnswerOrder } from '../../answer-order.ts';
import { houseDay } from '../home/header.ts';
import { workOf } from '../people/match.ts';
import { PANEL_POLL_MS, PANEL_READ_TIMEOUT_MS } from '../home/reader.ts';

// ── days as YYYY-MM-DD, at noon UTC (the same arithmetic as screens/Calendar.tsx) ──

/** A year and a 0-based month. */
export type MonthCursor = { year: number; month: number };

export function noonUtc(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1, 12));
}

function dayKey(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export function addDays(day: string, count: number): string {
  const date = noonUtc(day);
  date.setUTCDate(date.getUTCDate() + count);
  return dayKey(date);
}

export function shiftMonth({ year, month }: MonthCursor, delta: number): MonthCursor {
  const moved = new Date(Date.UTC(year, month + delta, 1, 12));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() };
}

export function monthOf(day: string): MonthCursor {
  const date = noonUtc(day);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
}

/** Sunday-first whole weeks, four to six of them: the month's days and the days either side that complete its weeks. */
export function monthWeeks({ year, month }: MonthCursor): string[][] {
  const first = new Date(Date.UTC(year, month, 1, 12));
  const lead = first.getUTCDay();
  const length = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate();
  const from = addDays(dayKey(first), -lead);
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, row) => Array.from({ length: 7 }, (_, column) => addDays(from, row * 7 + column)));
}

// ── what the wall's one month read answers (server/modules/calendar/wall.ts) ──

/** The Today block's event with `location` left out: a cell never prints one (ISC-107). */
export type WallMonthEvent = Omit<CalendarEvent, 'location'>;

/** GET /api/panel/m/calendar/month?month=YYYY-MM. test/wall-month.test.ts holds it equal to the server's shape. */
export type WallCalendarMonth = {
  month: string;
  today: string;
  now: string;
  tz: string;
  grid: { from: string; to: string };
  kept: { from: string; to: string };
  events: WallMonthEvent[];
  work_label: string;
  synced_at: string | null;
  stale: boolean;
  feeds: CalendarFeed[];
};

export const WALL_MONTH_PATH = '/api/panel/m/calendar/month';

/** The days the Burrow mirrors: 30 back and 60 forward of the family's today. */
export type KeptWindow = { from: string; to: string };

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export const shortMonth = (month: number): string => (MONTHS[month] ?? '').slice(0, 3);

export function monthKey({ year, month }: MonthCursor): string {
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
}

/** 'Wednesday 25 November', as the mockup's day card titles a day. */
export function longDay(day: string): string {
  const at = noonUtc(day);
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

/** '22 October': a window's edge in words. */
export function shortDay(day: string): string {
  const at = noonUtc(day);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

/**
 * The family's today: the house day the wall's header names (`houseDay` in
 * header.ts), never the device's day and never a zone a read reports, so the
 * month and the header can never disagree about which day is today.
 */
export function wallToday(now: number): string {
  return houseDay(new Date(now));
}

/** '2:00 PM' reads '2 PM' in a cell, as the mockup writes it; '9:30 AM' stays. */
export function compactClock(label: string | null): string {
  return (label ?? '').replace(/:00(?=\s?[AP]M)/, '');
}

function houseClock(iso: string | null, zone: string): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(at));
}

/** An event is done once it has ended; one with no end once it has begun (the Today card's rule). */
export function eventDone(event: WallMonthEvent, now: number): boolean {
  if (event.all_day) return false;
  const end = event.end ? Date.parse(event.end) : event.start ? Date.parse(event.start) : NaN;
  return !Number.isNaN(end) && end <= now;
}

const startOf = (event: WallMonthEvent): string => (event.all_day ? event.start_date ?? '' : event.start ?? '');

function byStart(left: WallMonthEvent, right: WallMonthEvent): number {
  if (left.all_day !== right.all_day) return left.all_day ? -1 : 1;
  const a = startOf(left), b = startOf(right);
  if (a !== b) return a < b ? -1 : 1;
  if (left.title !== right.title) return left.title < right.title ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/** A timed event's own part of one day: its start on its first day, its end on its last, all day on the days between. */
function timedPart(event: WallMonthEvent, day: string): string {
  if (event.days[0] === day) return compactClock(event.start_label);
  if (event.days[event.days.length - 1] === day) return `till ${compactClock(event.end_label)}`;
  return 'All day';
}

/**
 * What a timed event's line on a tile says for one day. A week or longer, it names its dates on every day it
 * lists (ISC-199): beside its start time on its first day and its end time on its last, and in place of
 * 'All day' on the days between; the tile lists it after the day's own events (buildMonth). Shorter, it
 * reads as `timedPart` alone.
 */
function chipTime(event: WallMonthEvent, day: string): { time: string; dates: string | null } {
  const time = timedPart(event, day);
  const dates = longDates(event);
  if (!dates) return { time, dates: null };
  return time === 'All day' ? { time: dates, dates: null } : { time, dates };
}

/** An event of this many days or more is said by its dates wherever the wall lists it (ISC-199). */
export const LONG_EVENT_DAYS = 7;

/**
 * 'Fri–Sun' for an event over several days, and its dates when it lasts a week
 * or longer ('2–11 Nov', '30 Nov–7 Dec', '28 Dec–4 Jan'): two weekday names
 * alone read as one short span however long the event runs (ISC-199). Dates
 * without years are only ever read as the span to the next such date, so both
 * years are named whenever that reading would be wrong: a span into a later
 * year's same month or after ('20 Nov 2026–25 Nov 2027'), or two years on.
 */
export function rangeWords(event: WallMonthEvent): string {
  const first = event.days[0]!, last = event.days[event.days.length - 1]!;
  if (event.days.length < LONG_EVENT_DAYS) {
    const name = (day: string) => WEEKDAYS[noonUtc(day).getUTCDay()]!.slice(0, 3);
    return `${name(first)}–${name(last)}`;
  }
  const from = noonUtc(first), to = noonUtc(last);
  const fromYear = from.getUTCFullYear(), toYear = to.getUTCFullYear();
  const yearless = fromYear === toYear || (toYear === fromYear + 1 && to.getUTCMonth() < from.getUTCMonth());
  const date = (at: Date, year: boolean) => `${at.getUTCDate()} ${shortMonth(at.getUTCMonth())}${year ? ` ${at.getUTCFullYear()}` : ''}`;
  if (!yearless) return `${date(from, true)}–${date(to, true)}`;
  if (fromYear === toYear && from.getUTCMonth() === to.getUTCMonth()) return `${from.getUTCDate()}–${date(to, false)}`;
  return `${date(from, false)}–${date(to, false)}`;
}

/** An event's dates where the wall lists it for a day, or null when it is shorter than a week and reads as it always has. */
function longDates(event: WallMonthEvent): string | null {
  return event.days.length >= LONG_EVENT_DAYS ? rangeWords(event) : null;
}

/** The work feed's person in the Today block's own words ('Dad'), uppercased for the mark on a work event. */
export function workMark(workLabel: string): string {
  return (workLabel.trim() || 'Work').toUpperCase();
}

/**
 * The person whose work the work calendar is, or null when it names nobody: no
 * answer yet, or the server's own last resort, the plain word "Work"
 * (`workLabel` in server/modules/calendar/feeds.ts), which a possessive would
 * turn into "Work's work".
 */
export function workOwner(workLabel: string): string | null {
  const name = workLabel.trim();
  return name && name.toLowerCase() !== 'work' ? name : null;
}

// ── a month's calendar health in words (ISC-90 on this page) ──

function feedNotice(feed: CalendarFeed, zone: string): string | null {
  if (feed.state === 'not_connected') return null;
  if (feed.state === 'disconnected') return `${feed.label} calendar is not connected`;
  if (feed.state === 'paused') return `${feed.label} calendar is paused`;
  if (!feed.stale) return null;
  const at = houseClock(feed.last_synced_at, zone);
  return at === null ? `${feed.label} calendar has not synced yet` : `${feed.label} calendar last checked ${at}`;
}

export type CalendarHealth = {
  /** Every connected feed has synced within two hours, and at least one is connected. */
  fresh: boolean;
  /** Nothing is connected at all: an empty grid here means nothing. */
  none: boolean;
  /** The problems, in words; empty when fresh. */
  notices: string[];
  /** How many feeds are wired (connected, disconnected or paused). */
  wired: number;
};

export function calendarHealth(feeds: readonly CalendarFeed[], zone: string): CalendarHealth {
  const wired = feeds.filter((feed) => feed.state !== 'not_connected');
  if (wired.length === 0) return { fresh: false, none: true, notices: ['The calendar is not connected yet'], wired: 0 };
  const notices = wired.map((feed) => feedNotice(feed, zone)).filter((line): line is string => line !== null);
  return { fresh: notices.length === 0, none: false, notices, wired: wired.length };
}

// ── the month as the page draws it ──

/**
 * What the wall can say about a day. `before`/`after`: outside the newest window
 * it has been told, so not kept. `unread`: inside that window but past the one
 * the held month's own read covered, so the wall has not read it and says
 * nothing about it until that month's own read answers. `unknown`: no window
 * told and no month held. `kept`: inside both, drawn from the held read.
 */
export type KeptState = 'kept' | 'before' | 'after' | 'unread' | 'unknown';

export type MonthChip = {
  id: string;
  title: string;
  /**
   * '9 AM', 'till 2 AM' on an event's last day, 'All day' on the days between or for an all-day event that
   * has no lane left; on the days between of a timed event a week or longer, its dates ('25 Nov–3 Dec').
   */
  time: string;
  /** A timed event a week or longer, on its first and last day: its dates beside its time. Otherwise null. */
  dates: string | null;
  work: boolean;
  /** Today, and already over: struck, listed last, folded first. */
  done: boolean;
};

export type MonthBar = {
  id: string;
  title: string;
  work: boolean;
  /** 0 to 6: the columns this week the bar lies across. */
  from: number;
  to: number;
  lane: number;
  /** False when the event began in an earlier week, or runs on into a later one: drawn with an arrow. */
  startsHere: boolean;
  endsHere: boolean;
  /** 'Fri–Sun' on the first piece of an event over several days, or dates ('2–11 Nov') on every piece of one a week or longer. */
  range: string | null;
  /** Dates ('2–11 Nov') when the event lasts at least LONG_EVENT_DAYS, else null. */
  dates?: string | null;
  past: boolean;
};

export type MonthCell = {
  day: string;
  date: number;
  column: number;
  inMonth: boolean;
  past: boolean;
  today: boolean;
  kept: KeptState;
  /** 'Nov' beside the 1st and beside every day of the months either side. */
  monthLabel: string | null;
  /** Timed events (and all-day ones past the lanes), in the order they are listed. */
  chips: MonthChip[];
  /** Everything on this day, bars included: what the day card lists and the cell's label counts. */
  count: number;
  /** The lane under which this day's list starts: one past the last bar that crosses it. */
  listRow: number;
};

export type MonthWeek = {
  days: MonthCell[];
  bars: MonthBar[];
  lanes: number;
  /** Seven days of this month, all kept, nothing on any: said once across the week. */
  quiet: boolean;
  /** Wholly before this week while weeks to come are on the page: drawn a little shorter. */
  goneBy: boolean;
};

export type MonthStatus = { warn: boolean; text: string };

export type MonthModel = {
  key: string;
  title: string;
  sub: string;
  prev: string;
  next: string;
  thisMonth: boolean;
  /** The weekday column of today, underlined in the weekday row, on this month only. */
  todayColumn: number | null;
  weeks: MonthWeek[];
  /** A month the wall keeps no day of, said in words over the grid. */
  gone: { title: string; body: string } | null;
  /** Nothing is connected, or every read of this month has failed: said in words over the grid, so an empty month never reads as a free one. */
  blind: { title: string; body: string } | null;
  status: MonthStatus;
  /** 'Dad': whose work the work mark stands for. */
  work: string;
  /**
   * The family member the work calendar is bound to, so a work event wears their face first (run ISA
   * wall-kit ISC-16, match.ts `workOf`); null when it names nobody.
   */
  workPerson: string | null;
  /** The calendars these events came from: their colors, names and people. */
  feeds: readonly CalendarFeed[];
  /** The words a quiet week says: a quiet week is only quiet when the newest read succeeded and the calendar is fresh. */
  quietWords: string;
  /** The newest read failed or the calendar is not fresh: a day with nothing drawn is not known to be empty. */
  unsure: boolean;
};

/** At most this many lanes of all-day bars a week; any more become lines in each day's list. */
export const MONTH_BAR_LANES = 2;

export type MonthInput = {
  cursor: MonthCursor;
  /** This month's answer, or null before the first one. */
  data: WallCalendarMonth | null;
  /**
   * The newest mirror's window the wall has been told, from any month's answer, so a month far away says so
   * before its own read is back. A day is drawn from `data` only inside both this and `data.kept`.
   */
  kept: KeptWindow | null;
  /** The wall's clock: today is the house day of this moment (`wallToday`). */
  now: number;
  /** The last read for this month failed. */
  failed: boolean;
};

/**
 * A day's state from the newest window told (`newest`) and the window the held read covered (`held`). The
 * newest outranks the held one for what is kept at all: the mirror only moves on, so a held month never brings
 * a day back inside it. The held one bounds what the held read can speak for: a day the window has since
 * moved onto is one that read never saw, so it is `unread`, not empty.
 */
function keptOf(day: string, newest: KeptWindow | null, held: KeptWindow | null): KeptState {
  const window = newest ?? held;
  if (!window) return 'unknown';
  if (day < window.from) return 'before';
  if (day > window.to) return 'after';
  if (held && (day < held.from || day > held.to)) return 'unread';
  return 'kept';
}

const notKept = (state: KeptState): boolean => state === 'before' || state === 'after';

export function buildMonth({ cursor, data, kept, now, failed }: MonthInput): MonthModel {
  const key = monthKey(cursor);
  const today = wallToday(now);
  const held = data && data.month === key ? data.kept : null;
  const window = kept ?? held;
  const stateOf = (day: string) => keptOf(day, kept, held);
  const thisMonth = key === today.slice(0, 7);
  const grid = monthWeeks(cursor);
  const inMonth = (day: string) => day.slice(0, 7) === key;
  const events = data && data.month === key ? [...data.events].sort(byStart) : [];
  const health = data ? calendarHealth(data.feeds, data.tz) : null;
  const thisSunday = addDays(today, -noonUtc(today).getUTCDay());
  const anyAhead = grid.some((week) => week[0]! >= thisSunday);

  const weeks: MonthWeek[] = grid.map((days) => {
    const first = days[0]!, last = days[6]!;
    // All-day events lie in lanes across the week; a lane is the first one free over all its columns.
    const allDay = events
      .filter((event) => event.all_day && event.days.some((day) => day >= first && day <= last && stateOf(day) === 'kept'))
      .sort((a, b) => (a.days[0]! !== b.days[0]! ? (a.days[0]! < b.days[0]! ? -1 : 1) : b.days.length - a.days.length || byStart(a, b)));
    const lanes: boolean[][] = [];
    const bars: MonthBar[] = [];
    const overflow = new Map<string, WallMonthEvent[]>();
    for (const event of allDay) {
      const covered = days.map((day, column) => (event.days.includes(day) && stateOf(day) === 'kept' ? column : -1)).filter((c) => c >= 0);
      const from = covered[0]!, to = covered[covered.length - 1]!;
      let lane = lanes.findIndex((busy) => covered.every((column) => !busy[column]));
      if (lane < 0 && lanes.length < MONTH_BAR_LANES) { lanes.push(Array(7).fill(false)); lane = lanes.length - 1; }
      if (lane < 0) {
        for (const column of covered) overflow.set(days[column]!, [...(overflow.get(days[column]!) ?? []), event]);
        continue;
      }
      for (let column = from; column <= to; column += 1) lanes[lane]![column] = true;
      const multi = event.days.length > 1;
      const startsHere = event.days[0] === days[from];
      const dates = longDates(event);
      bars.push({
        id: event.id,
        title: event.title,
        work: event.feed === 'work',
        from,
        to,
        lane,
        startsHere,
        endsHere: event.days[event.days.length - 1] === days[to],
        range: multi && (startsHere || dates !== null) ? rangeWords(event) : null,
        dates,
        past: days[to]! < today,
      });
    }

    const cells: MonthCell[] = days.map((day, column) => {
      const at = noonUtc(day);
      const state = stateOf(day);
      const onDay = state === 'kept' ? events.filter((event) => event.days.includes(day)) : [];
      const isToday = day === today;
      // A timed event a week or longer comes after the day's own: its dates make its line wider than 'All day'
      // (measured: no date wording fits inside it), so listed last it folds first and never pushes another out.
      const ownTimed = onDay.filter((event) => !event.all_day);
      const timed = [...ownTimed.filter((event) => !longDates(event)), ...ownTimed.filter((event) => longDates(event))].map((event): MonthChip => ({
        id: event.id,
        title: event.title,
        ...chipTime(event, day),
        work: event.feed === 'work',
        done: isToday && eventDone(event, now),
      }));
      // Today lists what is still to come first; what is over goes last, struck, and folds first.
      if (isToday) timed.sort((a, b) => Number(a.done) - Number(b.done));
      const spilled = (overflow.get(day) ?? []).map((event): MonthChip => ({
        id: event.id, title: event.title, time: 'All day', dates: longDates(event), work: event.feed === 'work', done: false,
      }));
      const top = bars.reduce((lane, bar) => (bar.from <= column && bar.to >= column ? Math.max(lane, bar.lane) : lane), -1);
      return {
        day,
        date: at.getUTCDate(),
        column,
        inMonth: inMonth(day),
        past: day < today,
        today: isToday,
        kept: state,
        monthLabel: at.getUTCDate() === 1 || !inMonth(day) ? shortMonth(at.getUTCMonth()) : null,
        chips: [...spilled, ...timed],
        count: onDay.length,
        listRow: top + 1,
      };
    });
    const ownDays = cells.filter((cell) => cell.inMonth && cell.kept === 'kept');
    return {
      days: cells,
      bars,
      lanes: lanes.length,
      quiet: data !== null && ownDays.length === 7 && ownDays.every((cell) => cell.count === 0),
      goneBy: anyAhead && first < thisSunday,
    };
  });

  const ownDays = weeks.flatMap((week) => week.days).filter((cell) => cell.inMonth);
  const backTo = MONTHS[Number(today.slice(5, 7)) - 1]!;
  const gone = window && ownDays.every((cell) => notKept(cell.kept))
    ? {
      title: `${MONTHS[cursor.month]} is ${ownDays[0]!.kept === 'before' ? 'further back' : 'further ahead'} than the wall keeps`,
      body: `The wall holds the calendar from ${shortDay(window.from)} to ${shortDay(window.to)}. Tap the month's name to come back to ${backTo}.`,
    }
    : null;
  const blind = gone ? null
    : health?.none ? {
      title: 'The calendar is not connected yet',
      body: 'The wall cannot see the family\'s calendar, so an empty day here does not mean a free one.',
    }
    : !data && failed ? {
      title: `Not sure what is on in ${MONTHS[cursor.month]}`,
      body: 'The wall could not read this month from the house, so an empty day here does not mean a free one. It keeps trying.',
    }
    : null;

  return {
    key,
    title: `${MONTHS[cursor.month]} ${cursor.year}`,
    sub: thisMonth ? 'this month' : `tap for ${backTo}`,
    prev: shortMonth(shiftMonth(cursor, -1).month),
    next: shortMonth(shiftMonth(cursor, 1).month),
    thisMonth,
    todayColumn: thisMonth ? noonUtc(today).getUTCDay() : null,
    weeks,
    gone,
    blind,
    status: monthStatus({ key: MONTHS[cursor.month]!, data: data && data.month === key ? data : null, failed, ownDays, window, health }),
    work: (data?.work_label ?? '').trim() || 'Work',
    workPerson: data && data.month === key ? workOf(data, 'work:') : null,
    feeds: data?.feeds ?? [],
    quietWords: health?.fresh && !failed ? 'A quiet week: nothing on the calendar' : 'Not sure about this week: the wall cannot tell what is on',
    unsure: !(health?.fresh && !failed),
  };
}

function monthStatus(input: {
  key: string;
  data: WallCalendarMonth | null;
  failed: boolean;
  ownDays: MonthCell[];
  window: KeptWindow | null;
  health: CalendarHealth | null;
}): MonthStatus {
  const { key, data, failed, ownDays, window, health } = input;
  if (!data) {
    return failed
      ? { warn: true, text: `Could not read ${key} from the house · trying again` }
      : { warn: false, text: `Reading ${key}…` };
  }
  if (failed) {
    const at = houseClock(data.now, data.tz);
    return { warn: true, text: `Lost the house · showing ${key} as it was${at ? ` at ${at}` : ''}` };
  }
  if (health && !health.fresh) return { warn: true, text: health.notices.join(' · ') };
  // Days the window has moved onto since this month was read: the month's own read is on its way (a failed one is said above).
  const unread = ownDays.filter((cell) => cell.kept === 'unread');
  if (unread.length > 0) {
    const a = unread[0]!.day, b = unread[unread.length - 1]!.day;
    return { warn: true, text: `${a === b ? shortDay(a) : `${shortDay(a)} to ${shortDay(b)}`} not read yet · reading ${key} again` };
  }
  const cut = ownDays.filter((cell) => notKept(cell.kept));
  if (window && cut.length > 0 && cut.length < ownDays.length) {
    return cut[0]!.kept === 'before'
      ? { warn: true, text: `Before ${shortDay(window.from)} is not kept on the wall` }
      : { warn: true, text: `After ${shortDay(window.to)} is not on the wall yet` };
  }
  const at = houseClock(data.synced_at, data.tz);
  const which = health && health.wired > 2 ? 'All calendars' : health && health.wired > 1 ? 'Both calendars' : 'The calendar';
  return { warn: false, text: `${which} up to date${at ? ` · ${at}` : ''}` };
}

/** How often the page looks at the clock between day turns: what is over today. */
export const MONTH_CLOCK_MS = 30_000;

/**
 * Milliseconds from `now` to the first moment of the next house day, found by
 * the house's own clock (`houseDay`), so a 23- or 25-hour day is measured as it is.
 */
export function msToHouseDayTurn(now: number): number {
  const day = wallToday(now);
  let before = now;
  let after = now + 26 * 3_600_000;
  while (after - before > 1) {
    const mid = before + Math.floor((after - before) / 2);
    if (wallToday(mid) === day) before = mid;
    else after = mid;
  }
  return after - now;
}

/**
 * The page's clock: `tick` every MONTH_CLOCK_MS and again at each turn of the
 * house day, so a month held from yesterday's read marks the new day today the
 * moment it begins (the header's clock turns then too), not up to a tick later.
 */
export function startMonthClock(deps: {
  now: () => number;
  schedule: (run: () => void, ms: number) => number;
  cancel: (id: number) => void;
  tick: (at: number) => void;
}): () => void {
  let live = true;
  let every = 0;
  let turn = 0;
  const beat = () => {
    if (!live) return;
    every = deps.schedule(beat, MONTH_CLOCK_MS);
    deps.tick(deps.now());
  };
  const armTurn = () => {
    turn = deps.schedule(() => {
      if (!live) return;
      armTurn();
      deps.tick(deps.now());
    }, msToHouseDayTurn(deps.now()));
  };
  every = deps.schedule(beat, MONTH_CLOCK_MS);
  armTurn();
  return () => {
    live = false;
    deps.cancel(every);
    deps.cancel(turn);
  };
}

export function moveMonth(cursor: MonthCursor, delta: number): MonthCursor {
  return shiftMonth(cursor, delta);
}

/** The month the house is in now, by the header's house day. */
export function thisMonthCursor(now: number): MonthCursor {
  return monthOf(wallToday(now));
}

// ── "+N more": what a cell lists is decided by measuring, in the face the wall draws ──

/**
 * How many of a cell's lines fit: every one when they all fit, otherwise the
 * most that leave room for the "+N more" line under them. Heights are measured
 * in the browser after the lines are laid out at the cell's real width.
 */
export function fitCount(heights: readonly number[], gap: number, available: number, moreHeight: number): number {
  const total = heights.reduce((sum, h) => sum + h, 0) + gap * Math.max(0, heights.length - 1);
  if (total <= available + 0.5) return heights.length;
  let used = moreHeight;
  let count = 0;
  for (const h of heights) {
    const next = used + h + gap;
    if (next > available + 0.5) break;
    used = next;
    count += 1;
  }
  return count;
}

/** One day's list as the page measured it: its week, the lanes that week is drawn with, how many lines it holds, its room under the bars. */
export type MeasuredList = { week: string; drawn: number; lines: number; room: number };

/**
 * What gives way when a day's list has something to say but less room under
 * its week's all-day bars than one count line (ISC-168): that week gives up
 * its lowest lane, so its count, or its lines, can be drawn whole. Returns the
 * lanes each narrowed week is drawn with next, the weeks already narrowed
 * kept, or null when every day has room. A week with no lane left has nothing
 * more to give, so the measure always ends.
 */
export function narrowLanes(lanes: Readonly<Record<string, number>>, lists: readonly MeasuredList[], countLine: number): Record<string, number> | null {
  const next = { ...lanes };
  let narrowed = false;
  for (const list of lists) {
    if (list.lines === 0 || list.room + 0.5 >= countLine || list.drawn === 0) continue;
    next[list.week] = list.drawn - 1;
    narrowed = true;
  }
  return narrowed ? next : null;
}

/**
 * A week drawn with at most `lanes` lanes of all-day bars: each bar past them
 * becomes an "All day" line at the head of every day it covered, as an event
 * past MONTH_BAR_LANES does, so it is still drawn or counted.
 */
export function capLanes(week: MonthWeek, lanes: number): MonthWeek {
  if (week.lanes <= lanes) return week;
  const bars = week.bars.filter((bar) => bar.lane < lanes);
  const moved = week.bars.filter((bar) => bar.lane >= lanes);
  const covers = (bar: MonthBar, column: number) => bar.from <= column && bar.to >= column;
  return {
    ...week,
    bars,
    lanes,
    days: week.days.map((cell) => ({
      ...cell,
      chips: [
        ...moved.filter((bar) => covers(bar, cell.column)).map((bar): MonthChip => ({ id: bar.id, title: bar.title, time: 'All day', dates: bar.dates ?? null, work: bar.work, done: false })),
        ...cell.chips,
      ],
      listRow: bars.reduce((row, bar) => (covers(bar, cell.column) ? Math.max(row, bar.lane + 1) : row), 0),
    })),
  };
}

/** The line under a cell's list when some of it is folded away. */
export function moreWords(total: number, shown: number, foldedAllDone: boolean): string {
  const left = total - shown;
  if (left <= 0) return '';
  if (shown === 0) return `${total} ${total === 1 ? 'thing' : 'things'}`;
  return foldedAllDone ? `+${left} done earlier` : `+${left} more`;
}

// ── a day, opened ──

export type DayRow = {
  id: string;
  /** '8 AM', 'All day', or 'Fri–Sun' for an all-day event over two to six days. */
  time: string;
  title: string;
  work: boolean;
  done: boolean;
  next: boolean;
  /** 'Day 2 of 3' on an event over several days; 'Next up' is shown in its place on the next one. */
  nth: string | null;
  /** An event a week or longer: its dates ('25 Nov–3 Dec'), drawn with `nth` or 'Next up' (ISC-199). Otherwise null. */
  span: string | null;
};

export type DayCard = {
  day: string;
  title: string;
  today: boolean;
  /** '6 things · 2 on Dad's work calendar · already past' */
  sub: string;
  rows: DayRow[];
  /** What the card says when it lists nothing. */
  none: string | null;
  /**
   * The person whose work the work calendar is (match.ts `workOf`), so a work row wears their face
   * (run ISA wall-kit ISC-16); null or absent when the calendar names nobody.
   */
  workPerson?: string | null;
  /** The calendars these rows came from: their colors, names and people. */
  feeds?: readonly CalendarFeed[];
};

/**
 * `failed`: the newest read of this month failed, so `data` is the last answer, not the current one,
 * or, with `data` null, no read has answered at all. WallMonth passes its own `failed` here, which
 * WallDayDoor takes from useWallMonth (the cursor's month), so an open day follows every read.
 */
export function dayCard(day: string, data: WallCalendarMonth | null, kept: KeptWindow | null, now: number, failed: boolean): DayCard {
  const today = wallToday(now);
  // As in buildMonth: the newest window told decides what is kept; the held month speaks only for the days its read covered.
  const held = data?.kept ?? null;
  const window = kept ?? held;
  const state = keptOf(day, kept, held);
  const title = longDay(day);
  const isToday = day === today;
  if (notKept(state)) {
    return {
      day, title, today: isToday, sub: 'Not kept on the wall', rows: [],
      none: `The wall keeps the calendar from ${shortDay(window!.from)} to ${shortDay(window!.to)}. This day is outside it.`,
    };
  }
  // A day the window moved onto after this month was read: the held answer never saw it, so it says nothing of it.
  if (state === 'unread') {
    return {
      day, title, today: isToday, sub: 'Not sure what is on', rows: [],
      none: failed
        ? 'The wall could not read this day from the house yet, so it cannot tell what is on. It keeps trying.'
        : 'The wall has not read this day yet. It is reading this month from the house again.',
    };
  }
  // Nothing held yet: still reading, or every read so far has failed, said as the month's never-read overlay says it.
  if (!data) {
    return failed
      ? { day, title, today: isToday, sub: 'Not sure what is on', rows: [], none: 'The wall could not read this month from the house, so it cannot tell what is on this day. It keeps trying.' }
      : { day, title, today: isToday, sub: 'Reading the calendar…', rows: [], none: 'The wall is still reading this month from the house.' };
  }
  const events = data.events.filter((event) => event.days.includes(day)).sort(byStart);
  const work = events.filter((event) => event.feed === 'work').length;
  const health = calendarHealth(data.feeds, data.tz);
  // Why an empty day cannot be called free; none when the newest read succeeded and the calendar is fresh.
  const unsure = [...(failed ? ['the wall lost the house'] : []), ...health.notices];
  // Next up is the first event that has not started: one already running is not next (the mockup's start-time rule).
  const next = isToday ? events.find((event) => !event.all_day && Date.parse(event.start ?? '') > now) ?? null : null;
  const owner = workOwner(data.work_label);
  const sub = [
    events.length ? `${events.length} ${events.length === 1 ? 'thing' : 'things'}` : unsure.length ? 'Not sure what is on' : 'Nothing on',
    work ? `${work} on ${owner ? `${owner}'s` : 'the'} work calendar` : null,
    day < today ? 'already past' : null,
  ].filter(Boolean).join(' · ');
  const rows = events.map((event): DayRow => ({
    id: event.id,
    // An event a week or longer keeps its dates on the line above its title (`span`), where a span with years
    // has the title's width; the time column keeps the day's own part of it.
    time: event.all_day
      ? (event.days.length > 1 && !longDates(event) ? rangeWords(event) : 'All day')
      : timedPart(event, day),
    title: event.title,
    work: event.feed === 'work',
    done: isToday && eventDone(event, now),
    next: event === next,
    nth: event.days.length > 1 ? `Day ${event.days.indexOf(day) + 1} of ${event.days.length}` : null,
    span: longDates(event),
  }));
  const none = rows.length > 0 ? null
    : unsure.length === 0 ? 'Nothing on the calendar this day.'
    : `Not sure what is on: ${unsure.join(' · ').replace(/^./, (c) => c.toLowerCase())}.`;
  return { day, title, today: isToday, sub, rows, none, workPerson: workOf(data, 'work:'), feeds: data.feeds };
}

/**
 * How a day card fits its rows with no scroll: the first step that holds them
 * all, larger type first, then more columns. Titles never go under 32 px (ISC-105).
 */
export const DAY_CARD_STEPS = [
  { columns: 1, title: 42 },
  { columns: 1, title: 36 },
  { columns: 2, title: 36 },
  { columns: 2, title: 32 },
  { columns: 3, title: 32 },
] as const;

// ── reading the month on the wall's cadence ──

export type MonthReader = {
  /** Read this month now; resolves when the answer is applied or the failure recorded. */
  read: (key: string) => Promise<void>;
  /** Read `current()` again every PANEL_POLL_MS until the returned stop is called. */
  start: (current: () => string, schedule: (run: () => void, ms: number) => number, cancel: (id: number) => void) => () => void;
};

/** A month answer the page can trust: the month it asked for, with lists where lists belong. */
export function isWallMonth(value: unknown, key: string): value is WallCalendarMonth {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<WallCalendarMonth>;
  return v.month === key && typeof v.today === 'string' && typeof v.tz === 'string'
    && Array.isArray(v.events) && Array.isArray(v.feeds)
    && !!v.kept && typeof v.kept.from === 'string' && typeof v.kept.to === 'string';
}

/**
 * The month's reader. A failed read is recorded and never clears what is on
 * screen; reads of one month never overlap, so a slow answer is never
 * overtaken by an older one; a read with no answer by PANEL_READ_TIMEOUT_MS
 * is a failure.
 *
 * Each month's answer is kept under its own month (`apply`), and the page draws
 * only the cursor's, so a late answer for a month left behind never shows. The
 * one piece every month's answer writes is the mirror's window (`keep`): reads
 * of different months do overlap, so it takes the answer-order rule
 * (answer-order.ts), and a window asked for before the one on screen never
 * replaces it.
 */
export function createMonthReader(deps: {
  load: (key: string) => Promise<unknown>;
  apply: (key: string, data: WallCalendarMonth) => void;
  /** The mirror's window from the newest-asked answer so far. */
  keep: (window: KeptWindow) => void;
  fail: (key: string) => void;
  timeoutMs?: number;
}): MonthReader {
  const inFlight = new Map<string, Promise<void>>();
  const windowOrder = createAnswerOrder();
  const readOnce = async (key: string): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The house did not answer in time.')), deps.timeoutMs ?? PANEL_READ_TIMEOUT_MS);
    });
    const asked = windowOrder.ask();
    try {
      const answer = await Promise.race([deps.load(key), timeout]);
      if (!isWallMonth(answer, key)) throw new Error('The house answered with something that is not a month.');
      deps.apply(key, answer);
      if (windowOrder.show(asked)) deps.keep(answer.kept);
    } catch {
      deps.fail(key);
    } finally {
      clearTimeout(timer);
    }
  };
  const read = (key: string): Promise<void> => {
    const running = inFlight.get(key);
    if (running) return running;
    const next = readOnce(key).finally(() => { inFlight.delete(key); });
    inFlight.set(key, next);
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
export function loadWallMonth(key: string): Promise<WallCalendarMonth> {
  return call<WallCalendarMonth>(`${WALL_MONTH_PATH}?month=${encodeURIComponent(key)}`);
}
