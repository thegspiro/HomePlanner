/**
 * The calendar's `.env` settings, by the names a person reads and the names
 * they had before (design 2026-12-21, section 1).
 *
 * Each setting is named for the calendar it belongs to (`HOUSE_CALENDAR_*`,
 * `WORK_CALENDAR_*`). Its old `BURROW_CAL_*` name is still read, so a house set
 * up before the change edits nothing. A new name with a value wins; a blank one
 * is not a value. The per-feed OAuth clients and the poll interval keep their
 * old names and are read where they always were.
 */

export type Env = Record<string, string | undefined>;

/** New name to the old name still read. */
export const CALENDAR_SETTINGS = {
  HOUSE_CALENDAR_CLIENT_ID: 'BURROW_CAL_CLIENT_ID',
  HOUSE_CALENDAR_CLIENT_SECRET: 'BURROW_CAL_CLIENT_SECRET',
  HOUSE_CALENDAR_ID: 'BURROW_CAL_FAMILY_CALENDAR_ID',
  HOUSE_CALENDAR_READ_TOKEN: 'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  HOUSE_CALENDAR_WRITE_TOKEN: 'BURROW_CAL_WALL_REFRESH_TOKEN',
  HOUSE_CALENDAR_WRITE_ACCOUNT: 'BURROW_CAL_WALL_ACCOUNT',
  WORK_CALENDAR_ID: 'BURROW_CAL_WORK_CALENDAR_ID',
  WORK_CALENDAR_READ_TOKEN: 'BURROW_CAL_WORK_REFRESH_TOKEN',
  WORK_CALENDAR_PERSON: 'BURROW_CAL_WORK_PERSON',
  WORK_CALENDAR_LABEL: 'BURROW_CAL_WORK_LABEL',
} as const;

export type CalendarSetting = keyof typeof CALENDAR_SETTINGS;

/** The settings whose presence means this house has started connecting Google. */
export const CONNECTING_SETTINGS = [
  'HOUSE_CALENDAR_CLIENT_ID',
  'HOUSE_CALENDAR_CLIENT_SECRET',
  'HOUSE_CALENDAR_READ_TOKEN',
  'HOUSE_CALENDAR_ID',
  'WORK_CALENDAR_READ_TOKEN',
  'HOUSE_CALENDAR_WRITE_TOKEN',
] as const satisfies readonly CalendarSetting[];

/** One variable, trimmed; blank is unset. */
export function envValue(name: string, env: Env = process.env): string | null {
  return env[name]?.trim() || null;
}

/** A setting's value under its new name, else its old one. */
export function calendarSetting(name: CalendarSetting, env: Env = process.env): string | null {
  return envValue(name, env) ?? envValue(CALENDAR_SETTINGS[name], env);
}

/** The name to say to the person: the old one only when that is what this house has set. */
export function settingName(name: CalendarSetting, env: Env = process.env): string {
  const old = CALENDAR_SETTINGS[name];
  return !envValue(name, env) && envValue(old, env) ? old : name;
}

/**
 * Whether `.env` sets up a calendar of its own. The client ID and secret do not
 * count: they are what the Connections page signs in with, and a house that has
 * only set those keeps its demo or its own calendar until a calendar is chosen.
 */
export function anyCalendarSetting(env: Env = process.env): boolean {
  return CONNECTING_SETTINGS.some((name) => name !== 'HOUSE_CALENDAR_CLIENT_ID' && name !== 'HOUSE_CALENDAR_CLIENT_SECRET'
    && calendarSetting(name, env) !== null);
}

/**
 * The shared OAuth client's two names, new naming first. A client is read as a
 * pair from ONE naming: an ID from one Google client beside the secret of
 * another could only fail at Google, with nothing here to say why.
 */
export const SHARED_CLIENT_NAMES: readonly (readonly [string, string])[] = [
  ['HOUSE_CALENDAR_CLIENT_ID', 'HOUSE_CALENDAR_CLIENT_SECRET'],
  [CALENDAR_SETTINGS.HOUSE_CALENDAR_CLIENT_ID, CALENDAR_SETTINGS.HOUSE_CALENDAR_CLIENT_SECRET],
];

/** The shared client's names to say: the old pair only when the house has set any of it and none of the new. */
export function sharedClientNames(env: Env = process.env): readonly [string, string] {
  const [fresh, old] = SHARED_CLIENT_NAMES as [readonly [string, string], readonly [string, string]];
  const some = (names: readonly [string, string]) => names.some((name) => envValue(name, env));
  return !some(fresh) && some(old) ? old : fresh;
}
