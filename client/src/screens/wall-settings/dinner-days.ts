/**
 * The parents' Dinner page (run ISA wall-kit F10, ISC-91):
 * what GET /api/m/grocery/dinner answers and the small pure rules the page
 * draws from. Lane D10's file.
 */
import { words as houseWords } from '../../words.ts';

export type DinnerVia = 'phone' | 'voice';
export type DinnerDayRow = { day: string; dish: string | null; via: DinnerVia | null };
/** Today and the next seven days, each with its line or none, and the dishes had before. */
export type DinnerPage = { today: string; days: DinnerDayRow[]; recent: string[] };

export const DINNER_PATH = '/api/m/grocery/dinner';
/** The parents' hub the Back button returns to: sections.ts's WALL_SETTINGS_PATH, written here because sections.ts imports this page. */
export const DINNER_HUB = '/wall-settings';
/** The longest line the server takes (server/modules/grocery/dinner.ts, DISH_MAX). */
export const DISH_LETTERS = 60;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const LONG_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** A day's tile: its short weekday and its date, read from YYYY-MM-DD by the calendar alone. */
export function dayTile(day: string): { weekday: string; date: number; long: string } {
  const at = new Date(`${day}T00:00:00.000Z`);
  return { weekday: WEEKDAYS[at.getUTCDay()]!, date: at.getUTCDate(), long: LONG_WEEKDAYS[at.getUTCDay()]! };
}

/** What a row is called for a person who cannot see the tile: "Tonight", or "Tuesday 24". */
export function dayName(day: string, today: string): string {
  if (day === today) return 'Tonight';
  const tile = dayTile(day);
  return `${tile.long} ${tile.date}`;
}

/** A typed line as the server will keep it: spaces collapsed and trimmed. Empty is no line. */
export function typedDish(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** The error a request ended in, as words for the page. */
export function dinnerProblem(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return `${houseWords().house.name} did not answer. Try again.`;
}
