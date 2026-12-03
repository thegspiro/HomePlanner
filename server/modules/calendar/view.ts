/**
 * Rows in, contract out.
 *
 * Every surface — `/state`, `/events`, `/today`, the home widget and the wall
 * panel — is built from the four functions here, so the day the family sees on
 * the panel is the same day the phone sees, computed once.
 */

import type { DB } from '../../db.ts';
import { badRequest } from '../../lib/http.ts';
import {
  STALE_AFTER_MS,
  anyStale,
  ensureFeeds,
  forFamily,
  syncedAt,
  viewFeeds,
  familyWorkLabel,
} from './feeds.ts';
import { buildPill } from './pill.ts';
import * as wallEvents from './wall-events.ts';
import { allDayDays, clockLabel, dayOf, shiftDay, startOfDay, timedDays, tz } from './time.ts';
import { demoCalendarEventRecords, demoCalendarFeeds, isCalendarDemo } from '../../demo/index.ts';
import type {
  CalendarDayView,
  CalendarEvent,
  CalendarFeedId,
  CalendarRange,
  CalendarState,
} from './types.ts';

/** Two months either side is the most a range request may ask for. */
export const MAX_RANGE_DAYS = 62;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

type EventRecord = {
  id: string;
  feed_id: CalendarFeedId;
  title: string;
  location: string | null;
  all_day: number;
  start_at: number | null;
  end_at: number | null;
  start_date: string | null;
  end_date: string | null;
};

const EVENT_COLUMNS =
  'id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date';

/** One stored row as the contract's event, with its local days worked out. */
export function toEvent(row: EventRecord, zone = tz()): CalendarEvent {
  if (row.all_day === 1) {
    const startDate = row.start_date!;
    const endDate = row.end_date!;
    return {
      id: row.id,
      feed: row.feed_id,
      title: row.title,
      location: row.location,
      all_day: true,
      start: null,
      end: null,
      start_date: startDate,
      end_date: endDate,
      days: allDayDays(startDate, endDate),
      start_label: null,
      end_label: null,
    };
  }
  const startAt = row.start_at!;
  const endAt = row.end_at!;
  return {
    id: row.id,
    feed: row.feed_id,
    title: row.title,
    location: row.location,
    all_day: false,
    start: new Date(startAt).toISOString(),
    end: new Date(endAt).toISOString(),
    start_date: null,
    end_date: null,
    days: timedDays(startAt, endAt, zone),
    start_label: clockLabel(startAt, zone),
    end_label: clockLabel(endAt, zone),
  };
}

/** All-day banners first, then by start; ties broken by title then id so the order never wobbles. */
export function sortEvents(events: CalendarEvent[]): CalendarEvent[] {
  return [...events].sort((a, b) => {
    if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
    const aKey = a.all_day ? a.start_date! : a.start!;
    const bKey = b.all_day ? b.start_date! : b.start!;
    if (aKey !== bKey) return aKey < bKey ? -1 : 1;
    if (a.title !== b.title) return a.title < b.title ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * `2026-02-30` does NOT fail to parse — JavaScript rolls it forward to March 2
 * and hands back a perfectly good instant. A shape check alone therefore
 * accepts days that do not exist and then answers about a different one, so the
 * date is formatted back and compared to what was asked for.
 */
export function validDay(value: unknown, field: string): string {
  if (typeof value !== 'string' || !DAY_KEY.test(value)) {
    throw badRequest(`${field} must be a date like 2026-08-29`);
  }
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw badRequest(`${field} must be a real date`);
  }
  return value;
}

/**
 * Events touching any day from `from` to `to`, inclusive.
 *
 * SQL narrows generously and the DAYS decide. The grid places by `days`, so
 * letting anything else be the authority on membership is how a row ends up
 * fetched but unplaceable, or placed on a day the query said it wasn't in.
 *
 * Every surface's events pass through here, so this is where an event the wall
 * added gains `added_by`, named for `viewerId` (lane H's `wall-events.ts`; off,
 * it returns the events untouched).
 */
export function eventsBetween(db: DB, from: string, to: string, zone = tz(), viewerId: string | null = null): CalendarEvent[] {
  const fromMs = startOfDay(from, zone);
  const toMsExclusive = startOfDay(shiftDay(to, 1), zone);
  const toExclusiveDate = shiftDay(to, 1);

  let rows = db
    .query<EventRecord, [number, number, string, string]>(
      `SELECT ${EVENT_COLUMNS} FROM calendar_events
        WHERE (all_day = 0 AND start_at < ? AND (end_at > ? OR end_at = start_at))
           OR (all_day = 1 AND start_date < ? AND end_date > ?)`,
    )
    .all(toMsExclusive, fromMs, toExclusiveDate, from);

  if (rows.length === 0 && isCalendarDemo(db)) {
    rows = demoCalendarEventRecords(Date.now(), zone) as EventRecord[];
  }

  const events = sortEvents(
    rows
      .map((row) => toEvent(row, zone))
      .filter((event) => event.days.some((day) => day >= from && day <= to)),
  );
  return wallEvents.READY ? wallEvents.withAddedBy(db, events, viewerId) : events;
}

export function rangeView(db: DB, from: string, to: string, at: number, viewerId: string | null = null): CalendarRange {
  const demo = isCalendarDemo(db);
  if (!demo) ensureFeeds(db, at);
  const zone = tz();
  const feeds = demo ? demoCalendarFeeds(at, familyWorkLabel(db, viewerId)) : forFamily(db, viewFeeds(db, at), viewerId);
  return {
    from,
    to,
    tz: zone,
    events: eventsBetween(db, from, to, zone, viewerId),
    synced_at: syncedAt(feeds),
    stale: anyStale(feeds),
    feeds,
  };
}

/** One day, with the pill that answers the question the day is really about. */
export function dayView(db: DB, day: string, at: number, viewerId: string | null = null): CalendarDayView {
  const demo = isCalendarDemo(db);
  if (!demo) ensureFeeds(db, at);
  const zone = tz();
  const feeds = demo ? demoCalendarFeeds(at, familyWorkLabel(db, viewerId)) : forFamily(db, viewFeeds(db, at), viewerId);
  const events = eventsBetween(db, day, day, zone, viewerId);
  const work = feeds.find((feed) => feed.id === 'work') ?? null;
  return {
    date: day,
    events,
    pill: buildPill({ label: familyWorkLabel(db, viewerId), feed: work, events, now: at }, zone),
    synced_at: syncedAt(feeds),
    stale: anyStale(feeds),
    feeds,
  };
}

export function todayView(db: DB, at: number, viewerId: string | null = null): CalendarDayView {
  return dayView(db, dayOf(at, tz()), at, viewerId);
}

export function stateView(db: DB, at: number, opts: { keeper?: boolean; viewerId?: string | null } = {}): CalendarState {
  const demo = isCalendarDemo(db);
  if (!demo) ensureFeeds(db, at);
  const all = demo ? demoCalendarFeeds(at, familyWorkLabel(db, opts.viewerId ?? null)) : viewFeeds(db, at);
  const feeds = opts.keeper ? all : forFamily(db, all, opts.viewerId);
  return {
    feeds,
    now: new Date(at).toISOString(),
    tz: tz(),
    synced_at: syncedAt(feeds),
    stale: anyStale(feeds),
    stale_after_ms: STALE_AFTER_MS,
  };
}
