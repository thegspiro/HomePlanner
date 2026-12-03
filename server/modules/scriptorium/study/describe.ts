import { BUTTONS, intervalOf, type Interval, type NextStates, type SchedClock } from './sched.ts';

/**
 * Button times in Anki's words: `<1m`, `<10m`, `4d`, `1.2mo`, `1.3y` (rslib `scheduler/timespan.rs`
 * and `describe_next_states`). The approved study-screen mockup uses the same forms.
 *
 * Pure: no database, no clock.
 */

/** Anki's learn-ahead limit, `collapseTime`: a time under it reads with a leading `<`. */
export const LEARN_AHEAD_SECS = 1200;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
const MONTH = YEAR / 12;

/** Anki's natural unit for a span, then its amount: whole seconds, minutes and days; tenths otherwise. */
export function answerButtonTime(secs: number): string {
  const abs = Math.abs(secs);
  const [unit, size, whole] =
    abs < MINUTE
      ? (['s', 1, true] as const)
      : abs < HOUR
        ? (['m', MINUTE, true] as const)
        : abs < DAY
          ? (['h', HOUR, false] as const)
          : abs < MONTH
            ? (['d', DAY, true] as const)
            : abs < YEAR
              ? (['mo', MONTH, false] as const)
              : (['y', YEAR, false] as const);
  const amount = whole ? Math.round(abs / size) : Math.round((abs / size) * 10) / 10;
  return `${amount}${unit}`;
}

/** An interval as a grade button shows it. */
export function describeInterval(interval: Interval, collapseSecs = LEARN_AHEAD_SECS): string {
  const secs = 'secs' in interval ? interval.secs : interval.days * DAY;
  const text = answerButtonTime(secs);
  if (secs === 0) return 'End';
  return secs < collapseSecs ? `<${text}` : text;
}

/** The four button times, Again to Easy, for the states the same answer would write. */
export function describeStates(states: NextStates, clock: SchedClock, collapseSecs = LEARN_AHEAD_SECS): string[] {
  return BUTTONS.map((button) => describeInterval(intervalOf(states[button], clock), collapseSecs));
}
