/**
 * THE CALENDAR — a read-only mirror of two Google calendars.
 *
 * Machine id `calendar`, family name "The Calendar". Two feeds: `family` (the
 * shared house calendar) and `work` (Alex's business primary, bound to one
 * person, whom the family calls Dad). Work titles are shown as they are — the
 * decision was that a redacted 'Busy' block is less useful to a family than the
 * truth, and the pill is the only place the distinction matters.
 *
 * THE SHAPE OF THIS MODULE, against the house rule that shared content carries
 * per-person interaction: the mirror has NO per-person interaction. Its two
 * feeds only read (`google.ts`), and both mirror tables are named in
 * `NOT_IN_THE_EXPORT` — the mirror is transient by construction, and a durable
 * copy of Alex's work day committed to a git repository nightly would be a
 * genuine harm rather than a durability win.
 *
 * The one write, on Alex's decision of 2026-11-22 (run ISA
 * wall-kit F7): the kitchen wall adds events to the FAMILY
 * calendar through a third key on a wall-only Google account, and only
 * `write/writer.ts` sends it. Which events the wall added is kept by id alone
 * (`wall-events.ts`), the only durable calendar rows, and the only export file
 * besides the countdowns'. The work calendar is never written to.
 *
 * THE SEAMS (run ISA wall-kit, foundation A-R1). Countdowns
 * (`countdowns.ts`), the week (`week.ts`) and the wall's own adds
 * (`wall-events.ts`, `write/`) are lane stubs, each off until its lane sets
 * `READY` (`server/lib/lane-seams.ts`). Off, they add no migration, route,
 * panel field, wall route or export file, and everything above holds as
 * written. The mirror tables stay out of the export whatever the lanes do: the
 * only calendar files an export may ever hold are the ones those lanes name.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../../audit.ts';
import { actorPerson } from '../../actor.ts';
import type { DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { laneFiles, laneList, unclaimedFiles, withLaneFields } from '../../lib/lane-seams.ts';
import type { TextNormalization } from '../../lib/text.ts';
import type { BurrowModule, Ctx, ExportFile, RestorePeople, ViewCtx } from '../../module.ts';
import * as countdowns from './countdowns.ts';
import { KEPT_HERE } from './sources.ts';
import * as wallEvents from './wall-events.ts';
import * as wallWrite from './write/index.ts';
import { ensureFeeds, feedIds, feedRow, viewFeed } from './feeds.ts';
import { startCalendar, syncFeed } from './sync.ts';
import { dayOf, daySpan, tz } from './time.ts';
import type { CalendarFeed, CalendarFeedId } from './types.ts';
import {
  MAX_RANGE_DAYS,
  dayView,
  rangeView,
  sortEvents,
  stateView,
  toEvent,
  todayView,
  validDay,
} from './view.ts';
import { calendarPanelApi } from './wall.ts';
import { demoCalendarEventRecords, isCalendarDemo } from '../../demo/index.ts';
import type { CalendarEvent } from './types.ts';

export { STALE_AFTER_MS } from './feeds.ts';
export { MAX_RANGE_DAYS } from './view.ts';

function feedIdOf(db: DB, value: string | undefined): CalendarFeedId {
  const id = feedIds(db).find((feed) => feed === value);
  if (!id) throw notFound('no such calendar feed');
  return id;
}

/** The moment a request is answered. One read, so a handler cannot disagree with itself. */
function nowMs(): number {
  return Date.now();
}

function feedView(db: DB, id: CalendarFeedId, at: number): CalendarFeed {
  const row = feedRow(db, id);
  if (!row) throw notFound('no such calendar feed');
  return viewFeed(db, row, at);
}

function mergeDemoEvents<T extends { events: CalendarEvent[] }>(
  db: DB,
  view: T,
  from: string,
  to: string,
  at = Date.now(),
): T {
  if (!isCalendarDemo(db)) return view;
  const zone = tz();
  const existingIds = new Set(view.events.map((e) => e.id));
  const demoEvents = demoCalendarEventRecords(at, zone)
    .map((row) => toEvent(row, zone))
    .filter((event) => !existingIds.has(event.id) && event.days.some((d) => d >= from && d <= to));
  if (demoEvents.length === 0) return view;
  return { ...view, events: sortEvents([...view.events, ...demoEvents]) };
}

function rangeHandler(ctx: Ctx) {
  const at = nowMs();
  const from = validDay(ctx.url.searchParams.get('from') ?? undefined, 'from');
  const to = validDay(ctx.url.searchParams.get('to') ?? undefined, 'to');
  if (to < from) throw badRequest('from must not be after to');
  const span = daySpan(from, to);
  if (span > MAX_RANGE_DAYS) {
    throw badRequest(`that is ${span} days; ask for ${MAX_RANGE_DAYS} or fewer`);
  }
  return mergeDemoEvents(ctx.db, rangeView(ctx.db, from, to, at, actorPerson(ctx.actor)), from, to, at);
}

/**
 * Pause is not a soft switch: it CLEARS the feed's events.
 *
 * A paused feed that kept showing yesterday's mirror would be the stale-pill
 * failure with no pill to warn about it, so pausing empties the mirror and
 * every surface honestly reports that it does not know. An event The Burrow
 * keeps itself is no copy, and no sync could bring it back, so it stays.
 */
function pauseFeed(ctx: Ctx) {
  const at = nowMs();
  const id = feedIdOf(ctx.db, ctx.params.id);
  ensureFeeds(ctx.db, at);
  const stamp = new Date(at).toISOString();
  ctx.db.transaction(() => {
    ctx.db.query(`DELETE FROM calendar_events WHERE feed_id = ? AND NOT ${KEPT_HERE}`).run(id);
    ctx.db.query(
      `UPDATE calendar_feeds
          SET state = 'paused', paused_at = ?, last_synced_at = NULL,
              attempts = 0, next_attempt_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(stamp, stamp, id);
    audit(ctx.db, ctx.actor, 'calendar.feed.pause', id, { feed: id });
  }).immediate();
  return feedView(ctx.db, id, at);
}

async function resumeFeed(ctx: Ctx) {
  const at = nowMs();
  const id = feedIdOf(ctx.db, ctx.params.id);
  ensureFeeds(ctx.db, at);
  const stamp = new Date(at).toISOString();
  ctx.db.transaction(() => {
    ctx.db.query(
      `UPDATE calendar_feeds
          SET state = 'not_connected', paused_at = NULL, last_error = NULL,
              attempts = 0, next_attempt_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(stamp, id);
    audit(ctx.db, ctx.actor, 'calendar.feed.resume', id, { feed: id });
  }).immediate();
  await syncFeed(ctx.db, id, at);
  return feedView(ctx.db, id, nowMs());
}

async function syncNow(ctx: Ctx) {
  const at = nowMs();
  const id = feedIdOf(ctx.db, ctx.params.id);
  ensureFeeds(ctx.db, at);
  audit(ctx.db, ctx.actor, 'calendar.feed.sync', id, { feed: id });
  // A paused feed is not woken by a sync — pause is the Keeper's word, and
  // `syncFeed` says so rather than quietly overriding it.
  await syncFeed(ctx.db, id, at);
  return feedView(ctx.db, id, nowMs());
}

/**
 * Home widget and wall panel are THE SAME BUILDER as `/today`.
 *
 * Three callers, one function: the panel in the kitchen cannot drift from the
 * phone in a pocket, because there is no second implementation to drift.
 */
function todayFor(ctx: ViewCtx) {
  const at = ctx.today.getTime();
  const day = dayOf(at, tz());
  return mergeDemoEvents(ctx.db, dayView(ctx.db, day, at, ctx.userId), day, day, at);
}

/**
 * The wall panel: the same day as the widget and `/today`, plus the fields
 * only the kitchen wall reads. Each is a lane's, and with every lane off the
 * panel is `todayFor` to the byte.
 */
function panelFor(ctx: ViewCtx) {
  return withLaneFields(todayFor(ctx), [
    ['countdowns', countdowns, () => countdowns.panelCountdowns(ctx)],
    ['adds', wallWrite, () => wallWrite.panelAdds(ctx)],
    ['voice_add', wallWrite, () => wallWrite.panelVoiceAdd(ctx)],
  ]);
}

/**
 * The mirror is never written: it is Google's, and Google still has it. The
 * only files are the lanes' own (the wall's events by id, the countdowns), and
 * a house with none of those rows writes none, so no `calendar/` folder.
 */
function exportCalendar(db: DB, text?: TextNormalization): ExportFile[] {
  return [
    ...(wallEvents.READY ? wallEvents.exportWallEvents(db, text) : []),
    ...(countdowns.READY ? countdowns.exportCountdowns(db, text) : []),
  ];
}

/**
 * The calendar's one restore: each lane reads exactly the files it names,
 * inside one transaction, and a file no lane names is refused.
 */
function restoreCalendar(db: DB, files: readonly ExportFile[], people: RestorePeople, text: TextNormalization): void {
  const events = laneFiles(files, wallEvents, wallEvents.FILES);
  const counts = laneFiles(files, countdowns, countdowns.FILES);
  const unknown = unclaimedFiles(files, [events, counts]);
  if (unknown.length) throw new Error(`calendar export holds files no reader knows: ${unknown.map(({ path }) => path).join(', ')}`);
  db.transaction(() => {
    if (wallEvents.READY) wallEvents.restoreWallEvents(db, events, people, text);
    if (countdowns.READY) countdowns.restoreCountdowns(db, counts, people, text);
  })();
}

export const calendar: BurrowModule = {
  id: 'calendar',
  title: 'The Calendar',
  nav: { label: 'The Calendar', glyph: '🗓', href: '/calendar', order: 18 },
  migrations: [
    {
      name: 'calendar/001_schema.sql',
      sql: readFileSync(join(import.meta.dir, 'schema.sql'), 'utf8'),
    },
    ...laneList(wallEvents, wallEvents.MIGRATIONS),
    ...laneList(countdowns, countdowns.MIGRATIONS),
    {
      name: 'calendar/004_sources.sql',
      sql: readFileSync(join(import.meta.dir, '004_sources.sql'), 'utf8'),
    },
    {
      name: 'calendar/005_countdown_events.sql',
      sql: readFileSync(join(import.meta.dir, '005_countdown_events.sql'), 'utf8'),
    },
  ],
  routes: [
    { method: 'GET', path: '/state', scope: 'calendar:read', handler: (ctx) => stateView(ctx.db, nowMs(), { viewerId: actorPerson(ctx.actor) }) },
    { method: 'GET', path: '/events', scope: 'calendar:read', handler: rangeHandler },
    { method: 'GET', path: '/today', scope: 'calendar:read', handler: (ctx) => {
      const at = nowMs();
      const day = dayOf(at, tz());
      return mergeDemoEvents(ctx.db, todayView(ctx.db, at, actorPerson(ctx.actor)), day, day, at);
    } },
    {
      method: 'GET',
      path: '/keeper',
      scope: 'calendar:read',
      admin: true,
      handler: (ctx) => stateView(ctx.db, nowMs(), { keeper: true }),
    },
    { method: 'POST', path: '/feeds/:id/pause', scope: 'calendar:write', admin: true, handler: pauseFeed },
    { method: 'POST', path: '/feeds/:id/resume', scope: 'calendar:write', admin: true, handler: resumeFeed },
    { method: 'POST', path: '/feeds/:id/sync', scope: 'calendar:write', admin: true, handler: syncNow },
    ...laneList(countdowns, countdowns.ROUTES),
    ...laneList(wallWrite, wallWrite.ROUTES),
  ],
  widget: todayFor,
  panel: panelFor,
  /** The kitchen wall's month behind THE DAY, then the lanes' wall routes (`wall.ts`); LAN only. */
  panelApi: calendarPanelApi,
  exportContent: exportCalendar,
  restore: restoreCalendar,
  start: (db: DB) => startCalendar(db),
};
