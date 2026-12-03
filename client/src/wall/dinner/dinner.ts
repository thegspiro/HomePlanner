/**
 * Dinner on the wall (run ISA wall-kit F10, ISC-92, ISC-93):
 * the pure rules lane D10's components draw from, and lanes C (the Week page)
 * and F (the front page) may import.
 *
 * The grocery block's `dinner` lists today's and the next seven days' lines,
 * by day; a day with none is absent, and the field itself is absent while no
 * day has one. The wall's one day rule (`todaysPanel`) has already withheld the
 * field from a panel held from another house day, so a line is looked up by
 * the day it is for and never carried from one day to the next.
 */
import type { GroceryDinner } from '../../api.ts';

/** The day's dinner line, or null when that day has none: a day with no dinner says nothing about dinner. */
export function dinnerOn(dinner: readonly GroceryDinner[] | null | undefined, day: string): string | null {
  if (!Array.isArray(dinner)) return null;
  const line = dinner.find((entry) => entry && entry.day === day)?.dish;
  return typeof line === 'string' && line.trim() ? line.trim() : null;
}

/**
 * The type sizes the home board's dinner steps through until the dish fits its
 * line, largest first (the approved mockup's 32 down to 24); a dish too long
 * even at 24 ends in an ellipsis.
 */
export const DISH_SIZES = [32, 30, 28, 26, 24] as const;
