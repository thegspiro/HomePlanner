/**
 * THE KITCHEN WALL'S MONTH (run ISA burrow-wall-command-center, ISC-102 to ISC-107).
 *
 * One login-free read, `GET /api/panel/m/calendar/month?month=YYYY-MM`, for the
 * wall's Month page behind THE DAY. It is the calendar module's `panelApi`, so it
 * lives under `/api/panel/`, and `server/app.ts` refuses every `/api/panel`
 * request that carries `cf-connecting-ip` before a module is asked: the month
 * answers on the LAN only, exactly like the wall's Today block.
 *
 * What it may say is bounded by what the wall is already told:
 *   - events are the Today block's events (`eventsBetween`, the same builder),
 *     with `location` left out because no cell prints one;
 *   - feeds, `synced_at`, `stale` and `work_label` are built exactly as the
 *     Today block builds them, for the same viewer the wall is (`''`);
 *   - only days the Burrow mirrors are asked of the database: the month's grid
 *     is cut to the sync window (30 days back, 60 forward), and a month wholly
 *     outside it is answered with no events at all.
 *
 * It writes nothing. Unlike `rangeView` it never calls `ensureFeeds`: a missing
 * feed row reads as "not connected" through `viewFeeds`, so the wall's read can
 * never be the thing that creates a row.
 */

import type { DB } from '../../db.ts';
import { badRequest, json } from '../../lib/http.ts';
import { firstPanelAnswer } from '../../lib/lane-seams.ts';
import type { PanelApiCtx } from '../../module.ts';
import * as week from './week.ts';
import * as wallWrite from './write/index.ts';
import { anyStale, familyWorkLabel, forFamily, syncedAt, viewFeeds } from './feeds.ts';
import { syncWindow } from './sync.ts';
import { dayOf, shiftDay, tz } from './time.ts';
import type { CalendarEvent, WallCalendarMonth, WallMonthEvent } from './types.ts';
import { eventsBetween } from './view.ts';
import { demoCalendarFeeds, isCalendarDemo } from '../../demo/index.ts';

/** The wall's viewer, as `server/app.ts` names it when it builds `/api/panel`. */
const WALL_VIEWER = '';

/**
 * No year 0000 to 0099: Date.UTC reads those as 1900 to 1999, so the grid would be another year's.
 * No 9999-12: its grid ends on Saturday 1 January 10000, which no YYYY-MM-DD day key can carry.
 */
const MONTH_KEY = /^(?!00)(?!9999-12)(\d{4})-(0[1-9]|1[0-2])$/;

/** `YYYY-MM` checked for shape and a real month; absent means the family's current month. */
export function wallMonthKey(value: string | null, today: string): string {
  if (value === null || value === '') return today.slice(0, 7);
  if (!MONTH_KEY.test(value)) throw badRequest('month must look like 2026-11');
  return value;
}

/** Sunday on or before the 1st through Saturday on or after the last: four to six whole weeks. */
export function wallMonthGrid(month: string): { from: string; to: string } {
  const [year, index] = month.split('-').map(Number) as [number, number];
  const first = `${month}-01`;
  const lead = new Date(Date.UTC(year, index - 1, 1, 12)).getUTCDay();
  const length = new Date(Date.UTC(year, index, 0, 12)).getUTCDate();
  const rows = Math.ceil((lead + length) / 7);
  const from = shiftDay(first, -lead);
  return { from, to: shiftDay(from, rows * 7 - 1) };
}

/** The wall's copy of an event: every field the Today block sends except `location`, named one by one. */
function wallEvent(event: CalendarEvent): WallMonthEvent {
  return {
    id: event.id,
    feed: event.feed,
    title: event.title,
    all_day: event.all_day,
    start: event.start,
    end: event.end,
    start_date: event.start_date,
    end_date: event.end_date,
    days: event.days,
    start_label: event.start_label,
    end_label: event.end_label,
    // Who added it at the wall, only when the Today block carries it too (lane H, `wall-events.ts`).
    ...(event.added_by !== undefined ? { added_by: event.added_by } : {}),
  };
}

export function wallMonth(db: DB, requested: string | null, at: number): WallCalendarMonth {
  const zone = tz();
  const today = dayOf(at, zone);
  const month = wallMonthKey(requested, today);
  const grid = wallMonthGrid(month);
  const window = syncWindow(at, zone);
  const kept = { from: window.fromDay, to: window.toDay };
  const from = grid.from > kept.from ? grid.from : kept.from;
  const to = grid.to < kept.to ? grid.to : kept.to;
  // A month none of whose own days is kept gets nothing, even where its grid's edge days are.
  const keptMonth = month >= kept.from.slice(0, 7) && month <= kept.to.slice(0, 7);
  const workLabel = familyWorkLabel(db, WALL_VIEWER);
  const feeds = isCalendarDemo(db) ? demoCalendarFeeds(at, workLabel) : forFamily(db, viewFeeds(db, at), WALL_VIEWER);
  return {
    month,
    today,
    now: new Date(at).toISOString(),
    tz: zone,
    grid,
    kept,
    events: keptMonth ? eventsBetween(db, from, to, zone, WALL_VIEWER).map(wallEvent) : [],
    work_label: workLabel,
    synced_at: syncedAt(feeds),
    stale: anyStale(feeds),
    feeds,
  };
}

/** The month's wall route. */
function monthPanelApi(ctx: PanelApiCtx): Response | null {
  if (ctx.method !== 'GET' || ctx.subPath !== '/month') return null;
  const month = new URL(ctx.req.url).searchParams.get('month');
  return json(wallMonth(ctx.db, month, Date.now()));
}

/**
 * The calendar's wall routes: the month, then each lane's that is on (the week,
 * then the wall's own adds; run ISA wall-kit, foundation
 * A-R1). With the lanes off the month is the only one, and anything else under
 * `/api/panel/m/calendar/` is a 404.
 */
export function calendarPanelApi(ctx: PanelApiCtx): Promise<Response | null> {
  return firstPanelAnswer(ctx, monthPanelApi, [
    [week, week.weekPanelApi],
    [wallWrite, wallWrite.writePanelApi],
  ]);
}
