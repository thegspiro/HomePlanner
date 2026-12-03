/**
 * What the wall's day picker and time picker show and do with a tap (run ISA
 * wall-kit ISC-61, ISC-119): pure rules for DayPicker.tsx
 * and TimePicker.tsx. A day is the house's `YYYY-MM-DD`, read at noon UTC so a
 * clock change never moves it; the screen that holds a picker passes the
 * house's today in (`wallToday`), so a picker never reads a clock of its own.
 */

// ---------------------------------------------------------------- days

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The column heads, Sunday first, as the wall's month does. */
export const WEEK_HEADS = WEEKDAYS.map((name) => name.slice(0, 3).toUpperCase());

/** A page of the day picker is two weeks: fourteen tiles, the mockup's grid. */
export const DAY_PAGE_DAYS = 14;

function noon(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1, 12));
}

const key = (at: Date): string =>
  `${String(at.getUTCFullYear()).padStart(4, '0')}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-${String(at.getUTCDate()).padStart(2, '0')}`;

export function dayAfter(day: string, count: number): string {
  const at = noon(day);
  at.setUTCDate(at.getUTCDate() + count);
  return key(at);
}

/** The Sunday on or before a day: where its week's row starts. */
export const weekStart = (day: string): string => dayAfter(day, -noon(day).getUTCDay());

/** "Saturday 28 November": a day in words, as the event card writes it. */
export function dayWords(day: string): string {
  const at = noon(day);
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

const shortWords = (day: string): string => `${noon(day).getUTCDate()} ${MONTHS[noon(day).getUTCMonth()]}`;

/** Whole days from one day to another. */
export const daysBetween = (from: string, to: string): number => Math.round((noon(to).getTime() - noon(from).getTime()) / 86_400_000);

/** Why a tile cannot be picked, in the word it shows: a day gone by, or past the last day the screen allows. */
export type DayShut = 'past' | 'too far' | null;

export type DayTile = {
  day: string;
  /** The date's number, the tile's big figure. */
  date: number;
  /** TODAY, TOMORROW, or the month's first three letters on the 1st and on a page's first tile; else empty. */
  top: string;
  shut: DayShut;
  /** The whole day in words, for a person who cannot see the tile. */
  words: string;
};

export type DayPage = {
  /** The page's number: 0 holds this week and next. */
  page: number;
  tiles: DayTile[];
  /** "22 November to 5 December". */
  range: string;
  earlier: boolean;
  later: boolean;
};

/** The page a day sits on, counted in two-week steps from this week; a day gone by is on page 0. */
export function pageOf(today: string, day: string): number {
  return Math.max(0, Math.floor(daysBetween(weekStart(today), day) / DAY_PAGE_DAYS));
}

/** The last page a picker may show: the one holding `last`, or one year of pages when nothing bounds it. */
export const lastPage = (today: string, last?: string): number => (last ? pageOf(today, last) : pageOf(today, dayAfter(today, 365)));

export function dayPage(today: string, page: number, last?: string): DayPage {
  const final = lastPage(today, last);
  const at = Math.min(Math.max(0, Math.floor(page)), final);
  const from = dayAfter(weekStart(today), at * DAY_PAGE_DAYS);
  const tiles = Array.from({ length: DAY_PAGE_DAYS }, (_, index): DayTile => {
    const day = dayAfter(from, index);
    const date = noon(day).getUTCDate();
    const ahead = daysBetween(today, day);
    const top = ahead === 0 ? 'TODAY' : ahead === 1 ? 'TOMORROW' : date === 1 || index === 0 ? MONTHS[noon(day).getUTCMonth()]!.slice(0, 3).toUpperCase() : '';
    const shut: DayShut = ahead < 0 ? 'past' : last && day > last ? 'too far' : null;
    return { day, date, top, shut, words: `${ahead === 0 ? 'Today, ' : ahead === 1 ? 'Tomorrow, ' : ''}${dayWords(day)}` };
  });
  return { page: at, tiles, range: `${shortWords(from)} to ${shortWords(dayAfter(from, DAY_PAGE_DAYS - 1))}`, earlier: at > 0, later: at < final };
}

// ---------------------------------------------------------------- times

/**
 * An event's time as the picker holds it. `start` is minutes after the house's
 * midnight, on a quarter hour; `length` is minutes. All day keeps the clock's
 * last setting, so switching it off again brings that time back.
 */
export type WallTime = { allDay: boolean; start: number; length: number };
export type DayHalf = 'AM' | 'PM';

/** The minutes the picker offers: the quarter hours. */
export const QUARTERS = [0, 15, 30, 45] as const;

/** The lengths the picker offers, in minutes. */
export const LENGTHS = [30, 60, 90, 120, 180] as const;

/** The mockup's starting time: half past six in the evening, for an hour. */
export const DEFAULT_TIME: WallTime = { allDay: false, start: 18 * 60 + 30, length: 60 };

const DAY_MINUTES = 24 * 60;
const wrap = (minutes: number): number => ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;

/** The clock face's reading of a start: an hour from 1 to 12, its minutes, and which half of the day. */
export function timeParts(start: number): { hour: number; minute: number; half: DayHalf } {
  const at = wrap(start);
  const hour24 = Math.floor(at / 60);
  return { hour: hour24 % 12 || 12, minute: at % 60, half: hour24 < 12 ? 'AM' : 'PM' };
}

const startOf = (hour: number, minute: number, half: DayHalf): number => ((hour % 12) + (half === 'PM' ? 12 : 0)) * 60 + minute;

export function withHour(time: WallTime, hour: number): WallTime {
  const { minute, half } = timeParts(time.start);
  return { ...time, start: startOf(hour, minute, half) };
}

export function withMinute(time: WallTime, minute: number): WallTime {
  const { hour, half } = timeParts(time.start);
  return { ...time, start: startOf(hour, minute, half) };
}

export function withHalf(time: WallTime, half: DayHalf): WallTime {
  const { hour, minute } = timeParts(time.start);
  return { ...time, start: startOf(hour, minute, half) };
}

/** "6:30 PM". */
export function clockWords(minutes: number): string {
  const { hour, minute, half } = timeParts(minutes);
  return `${hour}:${String(minute).padStart(2, '0')} ${half}`;
}

/** "30 min", "1 hour", "1½ hours", "2 hours", "2 hours 15 min". */
export function lengthWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 30) return `${hours}½ hours`;
  const whole = `${hours} hour${hours === 1 ? '' : 's'}`;
  return rest ? `${whole} ${rest} min` : whole;
}

/**
 * The time in words, as the event card writes it: "6:30 – 7:30 PM" when both
 * ends share a half of the day, "10:30 AM – 12:00 PM" when they do not, "the
 * next day" when it ends after midnight, and "all day".
 */
export function timeWords(time: WallTime): string {
  if (time.allDay) return 'all day';
  const start = timeParts(time.start);
  const endAt = time.start + time.length;
  const end = timeParts(endAt);
  const first = clockWords(time.start).replace(start.half === end.half && endAt < DAY_MINUTES ? ` ${start.half}` : '', '');
  return `${first} – ${clockWords(endAt)}${endAt >= DAY_MINUTES ? ' the next day' : ''}`;
}

/** The two hands' angles in degrees from twelve, for the dial. */
export function handAngles(start: number): { hour: number; minute: number } {
  const { hour, minute } = timeParts(start);
  return { hour: ((hour % 12) + minute / 60) * 30, minute: minute * 6 };
}

/** Where an hour sits on the dial: its offset from the dial's centre, in px, at the given radius. */
export function hourSpot(hour: number, radius: number): { x: number; y: number } {
  const angle = (((hour % 12) * 30 - 90) * Math.PI) / 180;
  return { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius) };
}
