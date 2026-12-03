/**
 * THE WEEK: lane C's file (run ISA wall-kit F2, ISC-20 to
 * ISC-29, ISC-104).
 *
 * One login-free read, `GET /api/panel/m/calendar/week?from=YYYY-MM-DD`, for
 * the wall's Week page behind THE DAY: seven days from `from`, each event with
 * its place, because the Week page opens an event large and says where it is
 * (ISC-29). It is asked through the calendar's `panelApi` after the month
 * (`wall.ts`), so it lives under `/api/panel/` and `server/app.ts` refuses it
 * with a 404 whenever the request carries `cf-connecting-ip`: LAN only, like
 * the wall's Today block.
 *
 * What it may say is bounded by what the wall is already told: each event is
 * the Today block's event (`eventsBetween`, the same builder), place included,
 * as the Today block carries it; feeds, `synced_at`, `stale` and `work_label`
 * are built exactly as the month builds them. Only days the Burrow mirrors are
 * asked of the database, as the month does, and a week wholly outside the
 * mirror gets no events at all.
 *
 * It writes nothing and needs no table: like the month it never calls
 * `ensureFeeds`, so a missing feed row reads as "not connected".
 */

import type { DB } from '../../db.ts';
import { badRequest, json } from '../../lib/http.ts';
import type { PanelAnswer } from '../../lib/lane-seams.ts';
import type { PanelApiCtx } from '../../module.ts';
import { anyStale, familyWorkLabel, forFamily, syncedAt, viewFeeds } from './feeds.ts';
import { syncWindow } from './sync.ts';
import { dayOf, shiftDay, tz } from './time.ts';
import type { CalendarEvent, CalendarFeed } from './types.ts';
import { eventsBetween, validDay } from './view.ts';
import { demoCalendarFeeds, isCalendarDemo } from '../../demo/index.ts';

export const READY: boolean = true;

/** The wall's viewer, as `server/app.ts` names it when it builds `/api/panel`. */
const WALL_VIEWER = '';

/** The last first day a week may have: its seventh day must still be a YYYY-MM-DD key. */
const LAST_FROM = '9999-12-25';

/** GET /api/panel/m/calendar/week: the wall's seven-day read. test/wall-week.test.ts holds the client's copy equal to it. */
export type WallCalendarWeek = {
  /** The first and last of the seven days, YYYY-MM-DD in BURROW_TZ. */
  from: string;
  to: string;
  /** The family's today and the moment of the answer. */
  today: string;
  now: string;
  tz: string;
  /** The days the Burrow mirrors (30 back, 60 forward): no event outside them is served. */
  kept: { from: string; to: string };
  /** The Today block's events for these days, place included. */
  events: CalendarEvent[];
  /** The Today block's own words for the work feed's person, e.g. 'Dad'. */
  work_label: string;
  synced_at: string | null;
  stale: boolean;
  feeds: CalendarFeed[];
};

/** The Sunday on or before a day: where the family's week begins, as the month's grid does. */
export function sundayOf(day: string): string {
  return shiftDay(day, -new Date(Date.parse(`${day}T12:00:00Z`)).getUTCDay());
}

/** `from` checked as a real day; absent, the Sunday of the family's today. */
export function wallWeekFrom(value: string | null, today: string): string {
  if (value === null || value === '') return sundayOf(today);
  const day = validDay(value, 'from');
  if (day > LAST_FROM) throw badRequest('from is too late for a whole week');
  return day;
}

export function wallWeek(db: DB, requested: string | null, at: number): WallCalendarWeek {
  const zone = tz();
  const today = dayOf(at, zone);
  const from = wallWeekFrom(requested, today);
  const to = shiftDay(from, 6);
  const window = syncWindow(at, zone);
  const kept = { from: window.fromDay, to: window.toDay };
  const askFrom = from > kept.from ? from : kept.from;
  const askTo = to < kept.to ? to : kept.to;
  const workLabel = familyWorkLabel(db, WALL_VIEWER);
  const feeds = isCalendarDemo(db) ? demoCalendarFeeds(at, workLabel) : forFamily(db, viewFeeds(db, at), WALL_VIEWER);
  return {
    from,
    to,
    today,
    now: new Date(at).toISOString(),
    tz: zone,
    kept,
    events: askFrom <= askTo ? eventsBetween(db, askFrom, askTo, zone, WALL_VIEWER) : [],
    work_label: workLabel,
    synced_at: syncedAt(feeds),
    stale: anyStale(feeds),
    feeds,
  };
}

/** The week's login-free wall read; null passes the request on. */
export function weekPanelApi(ctx: PanelApiCtx): PanelAnswer {
  if (ctx.method !== 'GET' || ctx.subPath !== '/week') return null;
  const from = new URL(ctx.req.url).searchParams.get('from');
  return json(wallWeek(ctx.db, from, Date.now()));
}
