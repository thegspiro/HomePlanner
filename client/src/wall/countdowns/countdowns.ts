/**
 * Countdowns on the wall (run ISA wall-kit F4, ISC-37,
 * ISC-38, ISC-106): the pure rules lane D4's line draws from, and the front
 * page (lane F) may import.
 *
 * The calendar block's `countdowns` come nearest first, each with its days
 * left and its words worked out by the house for the panel's own house day.
 * The wall's one day rule (`todaysPanel`) has already withheld the whole block
 * from a panel held from another house day, so yesterday's count is never
 * shown as today's; a countdown whose day is behind the header's is dropped
 * here as well, so none shows the day after its date.
 */
import type { CalendarCountdown } from '../../api.ts';

/** How long each countdown stays before the line turns to the next, when there are several. */
export const TURN_EVERY_MS = 8_000;

/** The type sizes the line's name steps through until it fits, largest first (the approved mockup's 32 down to 26). */
export const NAME_SIZES = [32, 30, 28, 26] as const;

/**
 * A name still too long for one line at the smallest step goes on two lines at
 * this size. The approved mockup wraps it at 26 px in a line that grows; the
 * built place is a fixed 496 by 62 with 46.5 px inside, and two lines of 22 px
 * at 1.05 are 46.2 px, so the whole name is read where one line would cut it.
 */
export const NAME_TWO_LINES_PX = 22;

/** With more countdowns than this the line says "2 of 9" in words in place of a dot for each. */
export const MAX_DOTS = 5;

/**
 * The line's fixed parts, in CSS px, for the fit claim (the approved mockup's,
 * beats-1-home.html at ?state=fullest): the mark's box, the gap between
 * parts, the time left at 32 px, and a dot, the one shown and the gap between.
 */
export const LINE_PX = { mark: 46, gap: 10, words: 32, dot: 12, dotOn: 26, dotGap: 6, dotsPad: 6, ofWords: 20 } as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The countdowns still to come on `today` (the header's house day), in the order the house sent them. */
export function comingCountdowns(list: readonly CalendarCountdown[] | null | undefined, today: string): CalendarCountdown[] {
  if (!Array.isArray(list)) return [];
  return list.filter((entry) =>
    entry && typeof entry.id === 'string' && typeof entry.label === 'string' && entry.label.trim() !== ''
    && typeof entry.words === 'string' && DAY.test(entry.date) && entry.date >= today);
}

/** Which countdown the line shows: the one it showed while it is still there, else the nearest. */
export function shownIndex(list: readonly CalendarCountdown[], shownId: string | null): number {
  const at = shownId === null ? -1 : list.findIndex((entry) => entry.id === shownId);
  return at === -1 ? 0 : at;
}

/** The countdown the line turns to next: after the last, the first. */
export function turn(list: readonly CalendarCountdown[], shownId: string | null): string | null {
  if (list.length === 0) return null;
  return list[(shownIndex(list, shownId) + 1) % list.length]!.id;
}

/** Where the line is among several, in words: "2 of 9". */
export function ofWords(index: number, count: number): string {
  return `${index + 1} of ${count}`;
}
