/**
 * The family's clock, for a calendar that arrives in UTC.
 *
 * Google hands back `2026-11-01T19:00:00Z` and `2026-11-01` in the same
 * payload, and the grid places both by BURROW_TZ-local DAY. Everything in this
 * file is `Intl` arithmetic — no dependency, no offset table, and no assumption
 * that a day is 24 hours long (it isn't, twice a year).
 *
 * `server/modules/scriptorium/day.ts` pins its TZ at module load because its
 * callers are long-lived. This one reads the environment per call so a test can
 * stand in a different zone without a fresh process.
 */

/** The configurable house timezone: `BURROW_TZ`, then the local system timezone, then `'America/Chicago'`. */
export function houseTimeZone(): string {
  return (
    (process.env.BURROW_TZ || '').trim() ||
    (process.env.NODE_ENV === 'test'
      ? 'America/Chicago'
      : Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago')
  );
}

/** The zone every calendar day in this module is measured in. */
export function tz(): string {
  return houseTimeZone();
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
const clockFormatters = new Map<string, Intl.DateTimeFormat>();
const partFormatters = new Map<string, Intl.DateTimeFormat>();

function dayFormatter(zone: string): Intl.DateTimeFormat {
  let fmt = dayFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayFormatters.set(zone, fmt);
  }
  return fmt;
}

function clockFormatter(zone: string): Intl.DateTimeFormat {
  let fmt = clockFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
    clockFormatters.set(zone, fmt);
  }
  return fmt;
}

function partFormatter(zone: string): Intl.DateTimeFormat {
  let fmt = partFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partFormatters.set(zone, fmt);
  }
  return fmt;
}

/** `2026-11-01` — the local calendar day an instant falls on. */
export function dayOf(ms: number, zone = tz()): string {
  return dayFormatter(zone).format(new Date(ms));
}

/**
 * `2:00 PM`.
 *
 * ICU puts U+202F (narrow no-break space) before the meridiem in recent
 * versions and a plain space in older ones. Both are normalised to one ASCII
 * space, because the contract's example is literally `'2:00 PM'` and a label
 * that renders identically but compares unequal is the worst kind of drift.
 */
export function clockLabel(ms: number, zone = tz()): string {
  return clockFormatter(zone)
    .format(new Date(ms))
    .replace(/[   ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The same label, for an ISO string — null when the string is not a time.
 *
 * `Intl.DateTimeFormat.format` THROWS on a non-finite date rather than
 * returning 'Invalid Date', so an unreadable stamp on one feed row would
 * otherwise take down the whole day view for everybody. Callers get null and
 * say something honest instead.
 */
export function clockLabelOf(iso: string, zone = tz()): string | null {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : clockLabel(ms, zone);
}

type Parts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function partsOf(ms: number, zone: string): Parts {
  const out: Record<string, number> = {};
  for (const part of partFormatter(zone).formatToParts(new Date(ms))) {
    if (part.type === 'literal') continue;
    out[part.type] = Number(part.value);
  }
  // `hourCycle: 'h23'` should never produce 24, but some ICU builds have; a
  // silent off-by-one-day is exactly the class of bug this module cannot have.
  const hour = out.hour === 24 ? 0 : (out.hour ?? 0);
  return {
    year: out.year ?? 1970,
    month: out.month ?? 1,
    day: out.day ?? 1,
    hour,
    minute: out.minute ?? 0,
    second: out.second ?? 0,
  };
}

/** How far the zone is ahead of UTC at this instant, in ms. */
export function offsetAt(ms: number, zone = tz()): number {
  const p = partsOf(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(ms / 1000) * 1000;
}

/**
 * The instant at which a local wall-clock time occurs.
 *
 * Guess by treating the wall clock as UTC, correct by the offset there, then
 * correct once more — one iteration is enough for every real zone, and the
 * second read is what makes a DST boundary land on the right side. A wall time
 * that does not exist (2:30 AM on a spring-forward day) resolves forward, which
 * is what every calendar UI does.
 */
export function instantOf(
  dayKey: string,
  hhmmss = '00:00:00',
  zone = tz(),
): number {
  const guess = Date.parse(`${dayKey}T${hhmmss}Z`);
  if (Number.isNaN(guess)) throw new Error(`not a calendar day: ${dayKey}`);
  const first = guess - offsetAt(guess, zone);
  const second = guess - offsetAt(first, zone);
  return second;
}

/** Midnight that starts a local day, as an instant. */
export function startOfDay(dayKey: string, zone = tz()): number {
  return instantOf(dayKey, '00:00:00', zone);
}

const DAY_MS = 86_400_000;

/** Calendar-date arithmetic on `YYYY-MM-DD`, with no zone involved at all. */
export function shiftDay(dayKey: string, days: number): string {
  const parsed = Date.parse(`${dayKey}T00:00:00Z`);
  if (Number.isNaN(parsed)) throw new Error(`not a calendar day: ${dayKey}`);
  return new Date(parsed + days * DAY_MS).toISOString().slice(0, 10);
}

/** How many calendar days from `from` to `to`, inclusive of both ends. */
export function daySpan(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) throw new Error('not a calendar day');
  return Math.round((b - a) / DAY_MS) + 1;
}

/** Every day from `from` to `to` inclusive, ascending. Capped so a bad row cannot run away. */
export function daysFromTo(from: string, to: string, cap = 400): string[] {
  const out: string[] = [];
  let day = from;
  for (let i = 0; i < cap; i += 1) {
    out.push(day);
    if (day >= to) return out;
    day = shiftDay(day, 1);
  }
  return out;
}

/**
 * Every local day an ALL-DAY event touches. Google's `end.date` is EXCLUSIVE,
 * so a one-day event arrives as `start 2026-11-01 / end 2026-11-02` and must
 * render on one day, not two.
 */
export function allDayDays(startDate: string, endDateExclusive: string): string[] {
  const last = shiftDay(endDateExclusive, -1);
  if (last < startDate) return [startDate];
  return daysFromTo(startDate, last);
}

/**
 * Every local day a TIMED event touches.
 *
 * The last instant that counts is `end - 1ms`: an event that ends at exactly
 * midnight belongs to the day it was in, not to the one that starts as it
 * finishes. A zero-length event still occupies its own day.
 */
export function timedDays(startMs: number, endMs: number, zone = tz()): string[] {
  const first = dayOf(startMs, zone);
  const last = dayOf(Math.max(startMs, endMs - 1), zone);
  if (last <= first) return [first];
  return daysFromTo(first, last);
}
