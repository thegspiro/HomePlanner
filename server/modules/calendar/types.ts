/**
 * THE SHARED CONTRACT, mirrored on the server side.
 *
 * The authority is `client/src/api.ts` § "The Calendar (module `calendar`) —
 * THE SHARED CONTRACT". Nothing under `server/` imports from `client/src`
 * (no server file does, anywhere in this repo), so the shapes are restated
 * here and `test/calendar-contract.test.ts` holds the two assignments — one in
 * each direction — that make `bunx tsc --noEmit` fail the moment they drift.
 *
 * A field added here and not there is a compile error, not a runtime surprise.
 */

/** 'family' (the house calendar), 'work' (set in .env), or a calendar chosen on the Connections page ('c' and eight hex digits). */
export type CalendarFeedId = string;
/** Whose a feed is: the house's, some people's, or one person's work. */
export type CalendarFeedKind = 'house' | 'people' | 'work';
export type CalendarColor = 'green' | 'plum' | 'blue' | 'ochre';
export type CalendarFeedState =
  | 'not_connected'
  | 'connected'
  | 'disconnected'
  | 'paused';

export type CalendarFeed = {
  id: CalendarFeedId;
  /** 'Family' for the family feed; the bound person's label for work, e.g. 'Dad · work'; the name a parent gave a chosen calendar. */
  label: string;
  /** The work feed is bound to a person; the family feed belongs to the house. */
  person: { id: string; name: string } | null;
  kind: CalendarFeedKind;
  /** The color a parent chose; null for a feed set in .env, which keeps the family and work colors. */
  color: CalendarColor | null;
  /** Whose calendar it is; empty is the whole house. */
  people: { id: string; name: string }[];
  state: CalendarFeedState;
  account_email: string | null;
  /** ISO. null until the first successful sync. */
  last_synced_at: string | null;
  last_error: string | null;
  /** No successful sync within STALE_AFTER (2 h), or never synced. */
  stale: boolean;
};

export type CalendarEvent = {
  /** `${feed}:${googleEventId}` */
  id: string;
  feed: CalendarFeedId;
  title: string;
  location: string | null;
  all_day: boolean;
  /** ISO instants for timed events; null for all-day. */
  start: string | null;
  end: string | null;
  /** YYYY-MM-DD for all-day events (end_date EXCLUSIVE, as Google sends it); null for timed. */
  start_date: string | null;
  end_date: string | null;
  /** Every BURROW_TZ-local calendar day the event touches, ascending. The grid places by this. */
  days: string[];
  /** Clock labels in BURROW_TZ, e.g. '2:00 PM'; null for all-day. */
  start_label: string | null;
  end_label: string | null;
  /**
   * Who added it at the kitchen wall, by the name the viewer calls them; absent
   * on an event the wall did not add (run ISA wall-kit, ISC-62).
   */
  added_by?: { name: string } | null;
};

/** One countdown on the wall (run ISA wall-kit F4). */
export type CalendarCountdown = {
  id: string;
  /** What it counts to, in words: "Maya's birthday", "Christmas". Never an age or a year (ISC-106). */
  label: string;
  /** The day it counts to, YYYY-MM-DD in BURROW_TZ. */
  date: string;
  /** Whole house days from today to `date`: 0 is today (ISC-39). */
  days_left: number;
  /** The time left in words: "4 days", "Tomorrow", "Today!" (ISC-37). */
  words: string;
  /** Found by itself (a birthday, Christmas Day) rather than added by a parent or Pat (ISC-34, ISC-35). */
  auto: boolean;
};

/**
 * Whether the wall may add an event now (ISC-144), how many more this hour
 * (ISC-126), how many earlier adds are still not sure (ISC-141), and why not.
 */
export type CalendarWallAdds = { allowed: boolean; left_this_hour: number; not_sure: number; why_not: string | null };

/** The parents' view (the calendar's `/wall` route): the adding, and the wall's Google account in words. */
export type CalendarWallState = CalendarWallAdds & {
  /** The parents' switch itself, "the wall may add events", whatever else stops an add (H2). */
  switch_on: boolean;
  writer: { state: 'not_set_up' | 'unchecked' | 'ready' | 'refused' | 'busy'; reason: string | null; role: string | null };
};

/** Pat's newest voice add while its Undo still stands (ISC-63). */
export type CalendarVoiceAdd = { id: string; until: string; event: Omit<CalendarEvent, 'location'> };

export type CalendarPill = {
  kind: 'busy' | 'free' | 'unknown';
  /** The work feed's person label, e.g. 'Dad'. */
  label: string;
  /** ISO end of the current busy stretch (latest end across overlapping timed events). */
  until: string | null;
  until_label: string | null;
  /** 'Dad is busy until 3:00 PM' · 'Dad is free' · 'Not sure about Dad — last checked 9:40 AM' */
  text: string;
};

export type CalendarDayView = {
  /** YYYY-MM-DD in BURROW_TZ. */
  date: string;
  /** That day's events: all-day first, then by start. */
  events: CalendarEvent[];
  pill: CalendarPill;
  /** Oldest last_synced_at across connected feeds; null when nothing is connected. */
  synced_at: string | null;
  stale: boolean;
  feeds: CalendarFeed[];
  /** The wall panel only, never the widget or `/today`: the day's countdowns, nearest first. */
  countdowns?: CalendarCountdown[];
  /** The wall panel only: the wall's adding, on or off. */
  adds?: CalendarWallAdds;
  /** The wall panel only: Pat's newest add while it can be undone, or null. */
  voice_add?: CalendarVoiceAdd | null;
};

export type CalendarState = {
  feeds: CalendarFeed[];
  now: string;
  tz: string;
  synced_at: string | null;
  stale: boolean;
  stale_after_ms: number;
};

export type CalendarRange = {
  from: string;
  to: string;
  tz: string;
  events: CalendarEvent[];
  synced_at: string | null;
  stale: boolean;
  feeds: CalendarFeed[];
};

/** The feeds a house with no calendars chosen on the page has, in the order every surface lists them (`feedIds` in feeds.ts adds the rest). */
export const FEED_IDS = ['family', 'work'] as const satisfies readonly CalendarFeedId[];

/**
 * One event as the kitchen wall's month draws it: the Today block's event with
 * its location left out, because a grid cell never prints one (run ISA
 * burrow-wall-command-center, ISC-107: nothing beyond what the wall already gets).
 */
export type WallMonthEvent = Omit<CalendarEvent, 'location'>;

/** GET /api/panel/m/calendar/month: the wall's whole-month read, login-free on the LAN only. */
export type WallCalendarMonth = {
  /** YYYY-MM, the month asked for. */
  month: string;
  /** The family's today and the moment of the answer, in BURROW_TZ. */
  today: string;
  now: string;
  tz: string;
  /** Sunday before the 1st to Saturday after the last: the grid's days, inclusive. */
  grid: { from: string; to: string };
  /** The days the Burrow mirrors (30 back, 60 forward): no event outside them is served. */
  kept: { from: string; to: string };
  events: WallMonthEvent[];
  /** The Today block's own words for the work feed's person, e.g. 'Dad'. */
  work_label: string;
  synced_at: string | null;
  stale: boolean;
  feeds: CalendarFeed[];
};
