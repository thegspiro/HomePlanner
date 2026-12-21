/**
 * The calendars a parent chose on the Connections page, all read through the
 * one Google account the house signed in with (design 2026-12-21, sections 3
 * and 4). The sign-in itself is sealed in `connection_secrets` as READ_KEY;
 * nothing here holds or returns it.
 */

import type { DB } from '../../db.ts';
import { calendarSetting } from './settings.ts';
import type { CalendarColor, CalendarFeedId } from './types.ts';

/** The sealed row that holds the house account's read-only refresh token. */
export const READ_KEY = 'calendar:read';

/** The `.env` settings that speak for the house calendar. */
export const HOUSE_SETTINGS = ['HOUSE_CALENDAR_ID', 'HOUSE_CALENDAR_READ_TOKEN', 'HOUSE_CALENDAR_WRITE_TOKEN'] as const;

export type CalendarSource = {
  id: CalendarFeedId;
  google_id: string;
  name: string;
  color: CalendarColor;
};

/**
 * `.env` still speaks for the house calendar when it names one or holds a key
 * for it: the page's calendars then stand aside, so two settings never fight
 * over the `family` feed (section 6).
 */
export function houseSetInEnv(): boolean {
  return HOUSE_SETTINGS.some((name) => calendarSetting(name) !== null);
}

/** The page's calendars, the house one first; none while `.env` holds the house calendar. */
export function calendarSources(db: DB): CalendarSource[] {
  if (houseSetInEnv()) return [];
  return db
    .query<CalendarSource, []>("SELECT id, google_id, name, color FROM calendar_sources ORDER BY id <> 'family', position, id")
    .all();
}

/** Whose a calendar is, in the house's own order; empty is the whole house. */
export function sourcePeople(db: DB, id: CalendarFeedId): { id: string; name: string }[] {
  return db
    // guests: filtered by helper: raw binding is Keeper-only; `forFamily` masks guest identities
    .query<{ id: string; name: string }, [string]>(
      `SELECT u.id, u.name FROM calendar_source_people p JOIN users u ON u.id = p.user_id
        WHERE p.source_id = ? ORDER BY u.sort, u.name`,
    )
    .all(id);
}
