/**
 * THE DAY's Month page on the kitchen wall (run ISA burrow-wall-command-center,
 * ISC-102 to ISC-107, approved mockup design/wall-month-mockup.html).
 *
 *   route  the calendar's one login-free wall read: LAN only, mirrored days only,
 *          nothing per event beyond what the wall's Today block already carries;
 *          the month route writes nothing, and the wall's writes are other routes,
 *          tested in calendar-wall-*.test.ts
 *   grid   a month of events lands in a Sunday-to-Saturday grid, every day once
 *   move   the month before and after, and a month outside the mirror in words
 *   day    a tap opens the day's whole list large, and one tap closes it
 *   marks  today, the past, several-day events and the two calendars, by word and shape
 *   read   the page reads again on the wall's cadence and keeps its month through a failed read
 *
 * Layout (what fits in a cell, the 20 px floor, 64 px targets, no scroll) is
 * measured in a real browser in the Pi's face, not here.
 */
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { rid } from '../server/lib/ids.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { seedFeeds } from '../server/modules/calendar/feeds.ts';
import type { WallCalendarMonth as ServerMonth, WallMonthEvent as ServerWallEvent } from '../server/modules/calendar/types.ts';
import { seedUsers } from '../server/seed.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarFeed } from '../client/src/api.ts';
import { addDays as phoneAddDays, monthGrid, monthOf as phoneMonthOf, shiftMonth as phoneShiftMonth } from '../client/src/screens/Calendar.tsx';
import {
  addDays,
  buildMonth,
  calendarHealth,
  createMonthReader,
  DAY_CARD_STEPS,
  dayCard,
  fitCount,
  capLanes,
  narrowLanes,
  rangeWords,
  monthKey,
  monthOf,
  monthWeeks,
  moreWords,
  moveMonth,
  msToHouseDayTurn,
  shiftMonth,
  startMonthClock,
  thisMonthCursor,
  type WallCalendarMonth,
  type WallMonthEvent,
} from '../client/src/wall/views/month.ts';
import { WallDaySheet, WallMonth } from '../client/src/wall/views/WallMonth.tsx';
import type { SheetLayout, SheetProbe } from '../client/src/wall/views/day-sheet.ts';
import { windowStarts } from '../client/src/wall/views/fit-rows.ts';
import { WallViewHost } from '../client/src/wall/views/WallViewHost.tsx';
import { WALL_DAY_PAGES } from '../client/src/wall/views/WallDayDoor.tsx';
import { PANEL_POLL_MS } from '../client/src/wall/home/reader.ts';
import { houseDay } from '../client/src/wall/home/header.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';

const ROOT = join(import.meta.dir, '..');
/** Saturday 21 November 2026, 2:34 PM in the house's zone (CST, UTC-6). */
const NOW = Date.parse('2026-11-21T20:34:00Z');

const ENV = [
  'BURROW_CAL_CLIENT_ID', 'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_CLIENT_ID', 'BURROW_CAL_FAMILY_CLIENT_SECRET',
  'BURROW_CAL_WORK_CLIENT_ID', 'BURROW_CAL_WORK_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN', 'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN', 'BURROW_CAL_WORK_CALENDAR_ID',
  'BURROW_CAL_WORK_PERSON', 'BURROW_CAL_WORK_LABEL',
] as const;

let tmp: string;
/** What the suite found in each variable it changes, put back as found, unset included. */
const saved = new Map<string, string | undefined>();
type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('wall-month')}.sqlite`));
  seedUsers(app.db);
  seedFeeds(app.db, NOW);
  // Both feeds connected and fresh, so the read is the ordinary one.
  app.db.query(`UPDATE calendar_feeds SET state = 'connected', last_synced_at = ?`).run(new Date(NOW - 3 * 60_000).toISOString());
  return app;
}

/** A timed event at a house-local clock time (CST, UTC-6, all November). */
function timed(app: App, id: string, feed: 'family' | 'work', title: string, day: string, hour: number, minutes = 0, location: string | null = null) {
  const start = Date.parse(`${day}T${String(hour + 6).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00Z`);
  app.db.query(
    `INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?)`,
  ).run(`${feed}:${id}`, feed, title, location, start, start + 3_600_000, new Date(NOW).toISOString());
}

/** An all-day event; `endExclusive` as Google sends it. */
function allDay(app: App, id: string, feed: 'family' | 'work', title: string, start: string, endExclusive: string) {
  app.db.query(
    `INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
     VALUES (?, ?, ?, 'The farm', 1, NULL, NULL, ?, ?, ?)`,
  ).run(`${feed}:${id}`, feed, title, start, endExclusive, new Date(NOW).toISOString());
}

async function month(app: App, query = '', headers: Record<string, string> = {}): Promise<Response> {
  return app.fetch(new Request(`http://burrow.local/api/panel/m/calendar/month${query}`, { headers }));
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-month-'));
  for (const name of [...ENV, 'BURROW_TZ']) saved.set(name, process.env[name]);
  for (const name of ENV) delete process.env[name];
  process.env.BURROW_TZ = 'America/Chicago';
});
afterEach(() => { setSystemTime(); });
afterAll(() => {
  setSystemTime();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe('route: the wall reads a month, on the LAN only (ISC-107)', () => {
  test('route: the calendar module answers the wall with a month', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    timed(app, 'a', 'family', 'Gingerbread houses', '2026-11-21', 16);
    const res = await month(app, '?month=2026-11');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ServerMonth;
    expect(body.month).toBe('2026-11');
    expect(body.today).toBe('2026-11-21');
    expect(body.grid).toEqual({ from: '2026-11-01', to: '2026-12-05' });
    expect(body.kept).toEqual({ from: '2026-10-22', to: '2027-01-20' });
    expect(body.events.map((e) => e.title)).toEqual(['Gingerbread houses']);
    expect(typeof calendar.panelApi).toBe('function');
  });

  test('route: a request that came through the public door is refused with 404', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    timed(app, 'a', 'family', 'Gingerbread houses', '2026-11-21', 16);
    const res = await month(app, '?month=2026-11', { 'cf-connecting-ip': '203.0.113.9' });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Gingerbread');
  });

  test('route: no month means this month; a malformed month is a 400; other paths and methods are 404', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    expect(((await (await month(app)).json()) as ServerMonth).month).toBe('2026-11');
    expect((await month(app, '?month=2026-13')).status).toBe(400);
    expect((await month(app, '?month=November')).status).toBe(400);
    // Date.UTC reads the years 0 to 99 as 1900 to 1999, so such a month's grid would be another year's.
    expect((await month(app, '?month=0000-02')).status).toBe(400);
    expect((await month(app, '?month=0099-12')).status).toBe(400);
    expect((await month(app, '?month=0100-01')).status).toBe(200);
    // The last month accepted is the last whose grid ends inside year 9999: December 9999's last
    // Saturday is 1 January 10000, which no YYYY-MM-DD day key can carry.
    expect((await month(app, '?month=9999-12')).status).toBe(400);
    const last = (await (await month(app, '?month=9999-11')).json()) as ServerMonth;
    expect(last.grid).toEqual({ from: '9999-10-31', to: '9999-12-04' });
    expect((await app.fetch(new Request('http://burrow.local/api/panel/m/calendar/events?from=2026-11-01&to=2026-11-30'))).status).toBe(404);
    expect((await app.fetch(new Request('http://burrow.local/api/panel/m/calendar/month', { method: 'POST' }))).status).toBe(404);
  });

  test('route: each event carries nothing the Today block does not, and feeds match it exactly', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    timed(app, 'a', 'family', 'Pancake breakfast', '2026-11-21', 8, 30, 'The church hall');
    timed(app, 'b', 'work', 'Sponsor call', '2026-11-21', 11, 0, 'Zoom');
    allDay(app, 'c', 'family', 'Cousins sleepover', '2026-11-20', '2026-11-23');
    timed(app, 'd', 'family', 'Piano lessons', '2026-11-24', 16);

    const panel = (await (await app.fetch(new Request('http://burrow.local/api/panel'))).json()) as {
      blocks: { calendar: { events: Record<string, unknown>[]; feeds: unknown; synced_at: unknown; stale: unknown; pill: { label: string } } };
    };
    const today = panel.blocks.calendar;
    const body = (await (await month(app, '?month=2026-11')).json()) as ServerMonth;

    // Audit the audit: both sides hold real events, and today's are in both.
    expect(today.events.length).toBe(3);
    expect(body.events.length).toBe(4);
    const todayKeys = new Set(today.events.flatMap((event) => Object.keys(event)));
    expect(todayKeys.size).toBeGreaterThan(5);
    for (const event of body.events) {
      for (const key of Object.keys(event)) expect(todayKeys.has(key)).toBe(true);
      expect(Object.keys(event)).not.toContain('location');
    }
    // An event both carry is the same event, field for field.
    for (const event of today.events) {
      const twin = body.events.find((one) => one.id === event.id) as Record<string, unknown> | undefined;
      expect(twin).toBeDefined();
      for (const [key, value] of Object.entries(twin!)) expect(value).toEqual(event[key]);
    }
    expect(body.feeds).toEqual(today.feeds as ServerMonth['feeds']);
    expect(body.synced_at).toEqual(today.synced_at as string | null);
    expect(body.stale).toEqual(today.stale as boolean);
    expect(body.work_label).toBe(today.pill.label);
    // The body's own top level adds only the month's frame: no account, token or error text.
    expect(Object.keys(body).sort()).toEqual(['events', 'feeds', 'grid', 'kept', 'month', 'now', 'stale', 'synced_at', 'today', 'tz', 'work_label']);
    expect(JSON.stringify(body)).not.toContain('The church hall');
  });

  test('route: only mirrored days are served, and a month wholly outside the mirror gets no events', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    // Rows the mirror would never hold, planted to prove the read does not reach past its window.
    timed(app, 'old', 'family', 'Long ago', '2026-10-05', 9);
    timed(app, 'edge', 'family', 'Last kept day', '2027-01-20', 9);
    timed(app, 'far', 'family', 'Too far ahead', '2027-01-25', 9);
    timed(app, 'sept', 'family', 'September thing', '2026-09-10', 9);

    const october = (await (await month(app, '?month=2026-10')).json()) as ServerMonth;
    expect(october.events.map((e) => e.title)).toEqual([]);
    const january = (await (await month(app, '?month=2027-01')).json()) as ServerMonth;
    expect(january.grid).toEqual({ from: '2026-12-27', to: '2027-02-06' });
    expect(january.events.map((e) => e.title)).toEqual(['Last kept day']);
    const september = (await (await month(app, '?month=2026-09')).json()) as ServerMonth;
    expect(september.events).toEqual([]);
    expect(september.kept).toEqual({ from: '2026-10-22', to: '2027-01-20' });
  });

  test('route: a month wholly outside the mirror returns no event, its grid\'s leading and trailing days included', async () => {
    // 1 December 2025: the mirror starts 1 November, the last day of October's grid.
    setSystemTime(new Date('2025-12-01T18:00:00Z'));
    const before = freshApp();
    timed(before, 'first', 'family', 'First kept day', '2025-11-01', 9);
    const october = (await (await month(before, '?month=2025-10')).json()) as ServerMonth;
    expect(october.grid.to).toBe('2025-11-01');
    expect(october.kept.from).toBe('2025-11-01');
    expect(october.events.map((e) => e.title)).toEqual([]);
    expect(((await (await month(before, '?month=2025-11')).json()) as ServerMonth).events.map((e) => e.title)).toEqual(['First kept day']);
    // 2 December 2026: the mirror ends 31 January, the first day of February's grid.
    setSystemTime(new Date('2026-12-02T18:00:00Z'));
    const after = freshApp();
    timed(after, 'last', 'family', 'Last kept day', '2027-01-31', 9);
    const february = (await (await month(after, '?month=2027-02')).json()) as ServerMonth;
    expect(february.grid.from).toBe('2027-01-31');
    expect(february.kept.to).toBe('2027-01-31');
    expect(february.events.map((e) => e.title)).toEqual([]);
  });

  test('route: reading the month writes nothing, even on a database with no feed rows', async () => {
    setSystemTime(new Date(NOW));
    const app = createApp(join(tmp, `${rid('wall-month-bare')}.sqlite`));
    seedUsers(app.db);
    const changes = () => app.db.query<{ n: number }, []>('SELECT total_changes() AS n').get()!.n;
    const rows = () => app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_feeds').get()!.n;
    const before = changes();
    expect(rows()).toBe(0);
    const body = (await (await month(app, '?month=2026-11')).json()) as ServerMonth;
    expect(body.feeds.map((feed) => feed.state)).toEqual(['not_connected', 'not_connected']);
    expect(changes()).toBe(before);
    expect(rows()).toBe(0);
  });
});

// ── the page: pure month logic, rendered markup, and the reader ──────────────

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameMonth: Exact<WallCalendarMonth, ServerMonth> = true;
const sameEvent: Exact<WallMonthEvent, ServerWallEvent> = true;

const ZONE = 'America/Chicago';
const FRESH = '2026-11-21T20:31:00.000Z';
const CSS = () => readFileSync(join(ROOT, 'client/src/wall/wall-month.css'), 'utf8');
const feeds = (state: CalendarFeed['state'] = 'connected', stale = false): CalendarFeed[] => [
  { id: 'family', label: 'Family', person: null, kind: 'house', color: null, people: [], state, account_email: null, last_synced_at: stale ? '2026-11-21T14:40:00.000Z' : FRESH, last_error: null, stale },
  { id: 'work', label: 'Dad · work', person: { id: '', name: 'Dad' }, kind: 'work', color: null, people: [{ id: '', name: 'Dad' }], state, account_email: null, last_synced_at: stale ? '2026-11-21T14:40:00.000Z' : FRESH, last_error: null, stale },
];

/** A house clock time (CST, UTC-6 all November) as the server labels it. */
function clockOf(at: number): string {
  const hours = new Date(at).getUTCHours() - 6;
  const h = ((hours % 24) + 24) % 24;
  return `${((h + 11) % 12) + 1}:${String(new Date(at).getUTCMinutes()).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** A made-up timed event at a house clock time on a November day. */
function ev(id: string, day: string, clock: string, title: string, feed: 'family' | 'work' = 'family', hours = 1): WallMonthEvent {
  const [h, m] = clock.split(':').map(Number) as [number, number];
  const start = Date.parse(`${day}T00:00:00Z`) + (h + 6) * 3_600_000 + m * 60_000;
  const end = start + hours * 3_600_000;
  return {
    id: `${feed}:${id}`, feed, title, all_day: false,
    start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    start_date: null, end_date: null, days: [day], start_label: clockOf(start), end_label: clockOf(end),
  };
}

/** A made-up all-day event over the given days (end date exclusive, as Google sends it). */
function span(id: string, days: string[], title: string, feed: 'family' | 'work' = 'family'): WallMonthEvent {
  const after = new Date(Date.parse(`${days[days.length - 1]!}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { id: `${feed}:${id}`, feed, title, all_day: true, start: null, end: null, start_date: days[0]!, end_date: after, days, start_label: null, end_label: null };
}

function answer(month: string, events: WallMonthEvent[], over: Partial<WallCalendarMonth> = {}): WallCalendarMonth {
  return {
    month, today: '2026-11-21', now: '2026-11-21T20:34:00.000Z', tz: ZONE,
    grid: { from: '2026-11-01', to: '2026-12-05' }, kept: { from: '2026-10-22', to: '2027-01-20' },
    events, work_label: 'Dad', synced_at: FRESH, stale: false, feeds: feeds(), ...over,
  };
}

const NOVEMBER = [
  ev('a', '2026-11-04', '13:00', 'Sponsor call', 'work'), ev('b', '2026-11-04', '19:00', 'Small group'),
  ev('c', '2026-11-21', '08:30', 'Pancake breakfast'), ev('d', '2026-11-21', '11:00', 'Soccer games'), ev('e', '2026-11-21', '16:00', 'Gingerbread houses'),
  ev('f', '2026-11-25', '08:00', 'Team standup', 'work'), ev('g', '2026-11-25', '09:30', 'Grocery run'),
  span('h', ['2026-11-26'], 'Thanksgiving'), span('i', ['2026-11-27', '2026-11-28', '2026-11-29'], 'Cousins sleepover'),
  ev('j', '2026-12-01', '16:00', 'Piano lessons'),
];
const NOV = { year: 2026, month: 10 };
const model = (data: WallCalendarMonth | null, cursor = NOV, failed = false) =>
  buildMonth({ cursor, data, kept: data?.kept ?? { from: '2026-10-22', to: '2027-01-20' }, now: NOW, failed });
const cells = (m: ReturnType<typeof model>) => m.weeks.flatMap((week) => week.days);

/**
 * A day card row's height in px, measured in real Chrome at 1920 by 1080 on the paged card at its last
 * step (32 px titles; the Mac face, the Pi's P052 within 4 px): in one of three columns, and drawn
 * across the card. Each is the rows box's scroll height for that row alone; the box is 621 px.
 */
type MeasuredRow = { column: number; wide: number };
const SHEET_ROOM = 621;
const SHORT: MeasuredRow = { column: 67, wide: 67 };
const TITLE_228: MeasuredRow = { column: 857, wide: 201 };
const TITLE_608: MeasuredRow = { column: 2188, wide: 409 };
const TITLE_1508: MeasuredRow = { column: 5349, wide: 908 };
/** 43 short events: 27 a page (nine to a column, 9 × 67 = 603 px), then the 16 left. Seen so in Chrome. */
const PAGED_43: SheetLayout = { step: DAY_CARD_STEPS.length - 1, pages: [{ from: 0, to: 27, wide: false, shift: 0 }, { from: 27, to: 43, wide: false, shift: 0 }], settled: true };

/** The card's measure stood in by those heights: three columns fill down first, each grid row as tall as its tallest. */
function sheetProbe(rows: readonly MeasuredRow[], holdsAllAt: readonly boolean[] = []): SheetProbe {
  const height = (from: number, to: number, wide: boolean) => {
    if (wide) return rows.slice(from, to).reduce((sum, row) => sum + row.wide, 0);
    const per = Math.ceil((to - from) / 3);
    let sum = 0;
    for (let r = 0; r < per; r += 1) sum += Math.max(...[0, 1, 2].map((c) => rows[from + c * per + r]?.column ?? 0));
    return sum;
  };
  return {
    holdsAll: (step) => holdsAllAt[step] ?? false,
    holdsPage: (from, to, wide) => height(from, to, wide) <= SHEET_ROOM + 1,
    windows: (at) => windowStarts(rows[at]!.wide, SHEET_ROOM),
  };
}

/** Every row is on a page, once and in order; every page lies whole, or is one of the windows that cover all of its row. */
function expectWhole(plan: SheetLayout, rows: readonly MeasuredRow[]) {
  const probe = sheetProbe(rows);
  const reached: number[] = [];
  for (const [i, page] of plan.pages.entries()) {
    const windowed = plan.pages.filter((other) => other.from === page.from && other.to === page.to);
    if (windowed.length > 1) {
      expect(windowed.map((w) => w.shift)).toEqual(windowStarts(rows[page.from]!.wide, SHEET_ROOM));
      if (page.shift > 0) continue;
    } else {
      expect(probe.holdsPage(page.from, page.to, page.wide), `page ${i + 1}`).toBe(true);
    }
    for (let row = page.from; row < page.to; row += 1) reached.push(row);
  }
  expect(reached).toEqual(rows.map((_, index) => index));
}

const PANEL_FOR_DAY = {
  today: '2026-11-21T20:34:00.000Z',
  season: { name: 'base' },
  blocks: {
    calendar: { date: '2026-11-21', events: [], pill: { kind: 'free', label: 'Dad', until: null, until_label: null, text: 'Dad is free' }, synced_at: FRESH, stale: false, feeds: feeds() },
  },
} as unknown as WallPanel;
const dayDoor = () => renderToStaticMarkup(createElement(WallViewHost, { view: 'day', panel: PANEL_FOR_DAY, reload: async () => {}, onHome: () => {}, focusPerson: null }));

describe('grid: a month of events in a Sunday-to-Saturday grid (ISC-102)', () => {
  test('grid: November 2026 is five whole weeks from Sun 1 Nov to Sat 5 Dec, every day of the month once', () => {
    const m = model(answer('2026-11', NOVEMBER));
    expect(m.title).toBe('November 2026');
    expect(m.weeks).toHaveLength(5);
    const days = cells(m);
    expect(days).toHaveLength(35);
    expect(days[0]!.day).toBe('2026-11-01');
    expect(days[34]!.day).toBe('2026-12-05');
    for (const week of m.weeks) expect(week.days.map((cell) => new Date(`${cell.day}T12:00:00Z`).getUTCDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(days.filter((cell) => cell.inMonth).map((cell) => cell.date)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  test('grid: each event sits on its own day, timed ones as lines and all-day ones as bars', () => {
    const m = model(answer('2026-11', NOVEMBER));
    const cell = (day: string) => cells(m).find((c) => c.day === day)!;
    expect(cell('2026-11-04').chips.map((chip) => [chip.time, chip.title])).toEqual([['1 PM', 'Sponsor call'], ['7 PM', 'Small group']]);
    expect(cell('2026-11-25').chips.map((chip) => chip.title)).toEqual(['Team standup', 'Grocery run']);
    expect(cell('2026-12-01').chips.map((chip) => chip.title)).toEqual(['Piano lessons']);
    expect(cell('2026-11-05').chips).toEqual([]);
    expect(m.weeks[3]!.bars.map((bar) => [bar.title, bar.from, bar.to])).toEqual([['Thanksgiving', 4, 4], ['Cousins sleepover', 5, 6]]);
    expect(cell('2026-11-26').count).toBe(1);
    // The rendered page carries one tile button per day, each naming its day.
    const html = renderToStaticMarkup(createElement(WallMonth, { model: m, data: answer('2026-11', NOVEMBER), kept: null, failed: false, now: NOW, visible: false }));
    expect((html.match(/<button type="button" class="wall-month-cell[^"]*" data-month-day="/g) ?? []).length).toBe(35);
  });

  test('grid: six-week months get six rows, and a month the read has not answered still draws every day', () => {
    const january = model(null, { year: 2027, month: 0 });
    expect(january.weeks).toHaveLength(6);
    expect(cells(january).filter((c) => c.inMonth)).toHaveLength(31);
    expect(january.status).toEqual({ warn: false, text: 'Reading January…' });
  });

  test('grid: the page\'s own day helpers give the phone calendar\'s weeks for every month of four years', () => {
    // month.ts writes the helpers out so the wall reaches no file of the member app (ISC-6); they must not drift.
    for (let year = 2025; year <= 2028; year += 1) {
      for (let index = 0; index < 12; index += 1) {
        const cursor = { year, month: index };
        expect(monthWeeks(cursor), `${year}-${index + 1}`).toEqual(monthGrid(cursor).weeks);
        expect(shiftMonth(cursor, 13)).toEqual(phoneShiftMonth(cursor, 13));
        expect(addDays(`${monthKey(cursor)}-01`, -40)).toEqual(phoneAddDays(`${monthKey(cursor)}-01`, -40));
      }
    }
    expect(monthOf('2026-03-08')).toEqual(phoneMonthOf('2026-03-08'));
    const source = readFileSync(join(ROOT, 'client/src/wall/views/month.ts'), 'utf8');
    expect(source).not.toMatch(/from '\.\.\/\.\.\/screens\//);
  });
});

describe('move: the month before and after, and months outside the mirror (ISC-104)', () => {
  test('move: one step each way, across a year, and the bar names the months either side', () => {
    expect(moveMonth(NOV, 1)).toEqual({ year: 2026, month: 11 });
    expect(moveMonth({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 });
    expect(moveMonth(NOV, -1)).toEqual({ year: 2026, month: 9 });
    const m = model(answer('2026-11', NOVEMBER));
    expect([m.prev, m.title, m.sub, m.next]).toEqual(['Oct', 'November 2026', 'this month', 'Dec']);
    expect(model(null, { year: 2026, month: 11 }).sub).toBe('tap for November');
    expect(thisMonthCursor(NOW)).toEqual(NOV);
  });

  test('move: a month wholly outside the mirror says so in words and lists nothing', () => {
    const september = model(answer('2026-09', []), { year: 2026, month: 8 });
    expect(september.gone).toEqual({
      title: 'September is further back than the wall keeps',
      body: 'The wall holds the calendar from 22 October to 20 January. Tap the month\'s name to come back to November.',
    });
    expect(cells(september).every((c) => c.chips.length === 0)).toBe(true);
    expect(model(null, { year: 2027, month: 1 }).gone?.title).toBe('February is further ahead than the wall keeps');
  });

  test('move: a month half outside the mirror marks the days it does not keep, and says where the cut is', () => {
    const october = model(answer('2026-10', [], { grid: { from: '2026-09-27', to: '2026-10-31' } }), { year: 2026, month: 9 });
    expect(cells(october).find((c) => c.day === '2026-10-21')!.kept).toBe('before');
    expect(cells(october).find((c) => c.day === '2026-10-22')!.kept).toBe('kept');
    expect(october.gone).toBeNull();
    expect(october.status).toEqual({ warn: true, text: 'Before 22 October is not kept on the wall' });
    const january = model(answer('2027-01', [], { grid: { from: '2026-12-27', to: '2027-02-06' } }), { year: 2027, month: 0 });
    expect(january.status).toEqual({ warn: true, text: 'After 20 January is not on the wall yet' });
    expect(cells(january).find((c) => c.day === '2027-01-21')!.kept).toBe('after');
  });

  test('move: the month controls in the bar are real buttons, a finger wide, with the months named', () => {
    const html = dayDoor();
    expect(html).toMatch(/<button type="button" class="wall-month-step" data-month-move="-1"[^>]*>.*?<span>[A-Z][a-z]{2}<\/span>/);
    expect(html).toContain('data-month-move="1"');
    expect(html).toContain('data-month-title=""');
    expect(CSS()).toMatch(/\.wall-month-step,\s*\.wall-month-title \{[^}]*min-width: 96px;[^}]*min-height: 96px;/);
  });
});

describe('day: a tap opens the day large and one tap closes it (ISC-105)', () => {
  test('day: the card lists every event of the day in order, marks Dad\'s work, the next one and what is over', () => {
    const card = dayCard('2026-11-21', answer('2026-11', [...NOVEMBER, ev('k', '2026-11-21', '10:00', 'Edit review', 'work')]), null, NOW, false);
    expect(card.title).toBe('Saturday 21 November');
    expect(card.today).toBe(true);
    expect(card.sub).toBe('4 things · 1 on Dad\'s work calendar');
    expect(card.rows.map((row) => [row.time, row.title, row.work, row.done, row.next])).toEqual([
      ['8:30 AM', 'Pancake breakfast', false, true, false],
      ['10 AM', 'Edit review', true, true, false],
      ['11 AM', 'Soccer games', false, true, false],
      ['4 PM', 'Gingerbread houses', false, false, true],
    ]);
    expect(dayCard('2026-11-28', answer('2026-11', NOVEMBER), null, NOW, false).rows.map((row) => [row.time, row.nth])).toEqual([['Fri–Sun', 'Day 2 of 3']]);
    expect(dayCard('2026-11-04', answer('2026-11', NOVEMBER), null, NOW, false).sub).toBe('2 things · 1 on Dad\'s work calendar · already past');
  });

  test('day: an empty day, a day outside the mirror and a day under a stale calendar say which they are', () => {
    expect(dayCard('2026-11-12', answer('2026-11', NOVEMBER), null, NOW, false).none).toBe('Nothing on the calendar this day.');
    expect(dayCard('2026-09-12', answer('2026-11', NOVEMBER), null, NOW, false).none).toBe('The wall keeps the calendar from 22 October to 20 January. This day is outside it.');
    expect(dayCard('2026-11-12', answer('2026-11', NOVEMBER, { feeds: feeds('connected', true), stale: true }), null, NOW, false).none)
      .toBe('Not sure what is on: family calendar last checked 8:40 AM · Dad · work calendar last checked 8:40 AM.');
  });

  test('day: the card is a dialog with one CLOSE button and a scrim, each closing it in one tap', () => {
    let closed = 0;
    const onClose = () => { closed += 1; };
    const card = dayCard('2026-11-25', answer('2026-11', NOVEMBER), null, NOW, false);
    const html = renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'DAD', onClose }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('Wednesday 25 November');
    expect(html.match(/<button[^>]*data-month-close=""/g) ?? []).toHaveLength(1);
    expect(html.match(/<button[^>]*data-month-scrim=""/g) ?? []).toHaveLength(1);
    expect(html).toContain('<span class="wall-month-tag">DAD</span>Team standup');
    // Both closers are wired to the one close, so a single tap on either is all it takes.
    const source = readFileSync(join(ROOT, 'client/src/wall/views/WallMonth.tsx'), 'utf8');
    expect(source.match(/onClick=\{onClose\}/g) ?? []).toHaveLength(2);
    expect(source).toMatch(/onClose=\{\(\) => setOpen\(null\)\}/);
    expect(closed).toBe(0);
  });

  test('day: dialog focus: while a day is open its card is all a key can reach, the door\'s bar included, and closing gives focus back to the day', async () => {
    // Opened, focus moves into the card; the scrim still closes it to a tap but is not a stop for Tab.
    const card = dayCard('2026-11-25', answer('2026-11', NOVEMBER), null, NOW, false);
    const html = renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'DAD', onClose: () => undefined }));
    expect(html).toMatch(/<button type="button" class="wall-month-close"[^>]*autofocus=""/);
    expect(html).toMatch(/<button type="button" class="wall-month-scrim"[^>]*tabindex="-1"/);

    // What the card covers is inert, up to the door's view: a stand-in of the stage as the wall draws it.
    type Box = { name: string; inert: boolean; parentElement: Box | null; children: Box[]; focused: number; focus: () => void };
    const box = (name: string, children: Box[] = []): Box => {
      const made: Box = { name, inert: false, parentElement: null, children, focused: 0, focus: () => { made.focused += 1; } };
      for (const child of children) child.parentElement = made;
      return made;
    };
    const opener = box('the day that opened it');
    const layer = box('layer', [box('scrim'), box('sheet')]);
    const month = box('month', [box('weekdays'), box('weeks', [opener, box('another day')]), box('key'), layer]);
    const view = box('day view', [box('door bar'), box('month body', [month]), box('today body')]);
    const stage = box('stage', [view, box('Pat'), box('timers')]);
    const every = (at: Box): Box[] => [at, ...at.children.flatMap(every)];
    const { coverBehind } = await import('../client/src/wall/views/WallMonth.tsx');
    const lift = coverBehind(layer as unknown as HTMLElement, view as unknown as HTMLElement, opener as unknown as HTMLElement);
    expect(every(stage).filter((at) => at.inert).map((at) => at.name)).toEqual(['door bar', 'weekdays', 'weeks', 'key', 'today body']);
    expect(opener.focused).toBe(0);
    lift();
    expect(every(stage).filter((at) => at.inert)).toEqual([]);
    expect(opener.focused).toBe(1);

    // The month covers from the layer round its card to the door's view, for as long as a day is open.
    const source = readFileSync(join(ROOT, 'client/src/wall/views/WallMonth.tsx'), 'utf8');
    expect(source).toContain('<div ref={layer} data-month-layer=""><WallDaySheet');
    expect(source).toContain("return coverBehind(layer.current!, host.closest<HTMLElement>('[data-wall-view-root]')!, host.querySelector<HTMLElement>(`[data-month-day=\"${open}\"]`)!);");
    expect(source).toMatch(/return coverBehind\([^\n]*\n\s*\}, \[open\]\);/);
    expect(dayDoor()).toMatch(/^<div class="wall-view wall-view-day" data-wall-view-root="day"/);
  });

  test('day: every step of the card keeps titles at 32 px or larger, and the stylesheet never shrinks them below', () => {
    for (const step of DAY_CARD_STEPS) expect(step.title).toBeGreaterThanOrEqual(32);
    expect(DAY_CARD_STEPS[0]).toEqual({ columns: 1, title: 42 });
    expect(CSS()).toMatch(/\.wall-month-row b \{[^}]*font-size: var\(--sheet-title\)/);
    expect(CSS()).toMatch(/\.wall-month-row\.is-done b \{[^}]*font-size: max\(32px,/);
  });

  test('day pages: a day too full for the last step of the card is paged, and paging through reaches every event of the day once', async () => {
    const last = DAY_CARD_STEPS.length - 1;
    const crowded = Array.from({ length: 43 }, (_, i) => ev(`p${i}`, '2026-11-25', `${String(6 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`, `Thing ${i + 1}`));
    const card = dayCard('2026-11-25', answer('2026-11', crowded), null, NOW, false);
    expect(card.rows).toHaveLength(43);
    // The sheet on a paged layout draws its first page only, and the wall's paging button in the wall's words, never a count of the rest.
    const html = renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'DAD', onClose: () => undefined, start: PAGED_43 }));
    expect((html.match(/data-month-row=""/g) ?? []).length).toBe(27);
    expect(html).toContain('>Thing 27</b>');
    expect(html).not.toContain('>Thing 28</b>');
    expect(html).toMatch(/<button type="button" class="wall-pane-more" data-month-page="">More · page 1 of 2<\/button>/);
    expect(html).not.toContain('too many');

    const { planSheet, sheetPage } = await import('../client/src/wall/views/day-sheet.ts');
    // Each step is tried in turn; a day that fits a step is one page with no button.
    expect(planSheet(12, sheetProbe(Array(12).fill(SHORT), [false, false, true, true, true]))).toEqual({ step: 2, pages: [], settled: true });
    // At the last step a day too full is split into pages of the rows that fit, and the button turns them in order.
    const paged = planSheet(43, sheetProbe(Array(43).fill(SHORT)));
    expect(paged).toEqual(PAGED_43);
    const reached: string[] = [];
    let page = 0;
    for (let turn = 0; turn < sheetPage(paged, 43, page).pages; turn += 1) {
      const shown = sheetPage(paged, 43, page);
      expect(shown.page).toBe(page);
      reached.push(...card.rows.slice(shown.from, shown.to).map((row) => row.title));
      page = (page + 1) % shown.pages;
    }
    expect(reached).toEqual(card.rows.map((row) => row.title));
    expect(new Set(reached).size).toBe(43);
  });

  test('day pages: an event whose title is taller than its column at the last step is never clipped: it is drawn across the card, or in windows', async () => {
    const { planSheet, sheetPage } = await import('../client/src/wall/views/day-sheet.ts');
    const last = DAY_CARD_STEPS.length - 1;
    // The measured case: a busy day of 24 short events and one with a 228-character title, 12th of 25.
    // At three columns its row is 857 px tall in a 621 px card; drawn wide it is 201 px.
    const busy = [...Array(12).fill(SHORT), TITLE_228, ...Array(12).fill(SHORT)];
    const plan = planSheet(25, sheetProbe(busy));
    expect(plan).toEqual({
      step: last,
      pages: [{ from: 0, to: 12, wide: false, shift: 0 }, { from: 12, to: 13, wide: true, shift: 0 }, { from: 13, to: 25, wide: false, shift: 0 }],
      settled: true,
    });
    // Every page lies whole in the card it is measured in, and every row is on one page, in order.
    expectWhole(plan, busy);
    // Drawn: the long event's page is one column across the card, at the last step's 32 px.
    const rows = Array.from({ length: 25 }, (_, i) => ev(`b${i}`, '2026-11-25', `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`, i === 12 ? 'L'.repeat(228) : `Thing ${i + 1}`));
    const card = dayCard('2026-11-25', answer('2026-11', rows), null, NOW, false);
    const second = renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'DAD', onClose: () => undefined, start: plan }));
    expect(second).toContain('class="wall-month-rows cols-3"');
    const wide = sheetPage(plan, 25, 1);
    expect(card.rows.slice(wide.from, wide.to).map((row) => row.title)).toEqual(['L'.repeat(228)]);

    // A title too tall even drawn wide (1,508 characters: 908 px in the 621 px card) is shown a window at a
    // time, each a page, overlapping, the last ending at its end: every line of it is on some page.
    const huge = [...Array(12).fill(SHORT), TITLE_1508, ...Array(12).fill(SHORT)];
    const windows = planSheet(25, sheetProbe(huge));
    expect(windows.pages.filter((p) => p.from === 12)).toEqual([{ from: 12, to: 13, wide: true, shift: 0 }, { from: 12, to: 13, wide: true, shift: 287 }]);
    expectWhole(windows, huge);
    // Several long events in a row share a wide page while they fit (three 201 px rows in 621 px).
    expect(planSheet(6, sheetProbe(Array(6).fill(TITLE_228))).pages).toEqual([{ from: 0, to: 3, wide: true, shift: 0 }, { from: 3, to: 6, wide: true, shift: 0 }]);
    // The card draws a window by moving that row up, inside a box that clips and never scrolls.
    const hugeCard = dayCard('2026-11-25', answer('2026-11', rows.map((row, i) => (i === 12 ? { ...row, title: 'L'.repeat(1508) } : row))), null, NOW, false);
    // (Page `n` of the plan drawn first: the static render cannot press the paging button.)
    const sheetAt = (n: number) => renderToStaticMarkup(createElement(WallDaySheet, {
      card: hugeCard, mark: 'DAD', onClose: () => undefined, start: { ...windows, pages: [windows.pages[n]!, ...windows.pages.filter((_, i) => i !== n)] },
    }));
    expect(sheetAt(1)).toContain('class="wall-month-rows cols-1"');
    expect(sheetAt(1)).not.toContain('translate');
    expect(sheetAt(2)).toContain('class="wall-month-rows cols-1"');
    expect(sheetAt(2)).toContain('style="translate:0px -287px"');
  });

  test('day pages: a day of 60 events, one to a page, is planned in one measured pass, so the card settles in two renders', async () => {
    const { planSheet, SHEET_START, sheetPage } = await import('../client/src/wall/views/day-sheet.ts');
    // The measured case: 608-character titles, 409 px each drawn wide in a 621 px card, so one to a page.
    const sixty = Array(60).fill(TITLE_608);
    let questions = 0;
    const probe = sheetProbe(sixty);
    const counted: typeof probe = {
      holdsAll: (step) => { questions += 1; return probe.holdsAll(step); },
      holdsPage: (from, to, wide) => { questions += 1; return probe.holdsPage(from, to, wide); },
      windows: (at) => { questions += 1; return probe.windows(at); },
    };
    // The card's renders: drawn once unsettled with every row, then once more with the plan, which is settled.
    let layout = SHEET_START;
    let renders = 1;
    while (!layout.settled) {
      layout = planSheet(60, counted);
      renders += 1;
      expect(renders).toBeLessThanOrEqual(2);
    }
    expect(renders).toBe(2);
    expect(layout.pages).toHaveLength(60);
    expect(layout.pages.every((p, i) => p.from === i && p.to === i + 1 && p.wide)).toBe(true);
    expectWhole(layout, sixty);
    // The plan asks the measure a bounded number of questions: the five steps, then at most four a row.
    expect(questions).toBeLessThanOrEqual(5 + 4 * 60);
    expect(sheetPage(layout, 60, 59)).toEqual({ from: 59, to: 60, wide: true, shift: 0, page: 59, pages: 60 });
    // Any day, any measure: one plan is always settled, so a card never sets state twice for one list of rows.
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let round = 0; round < 300; round += 1) {
      const total = Math.floor(random() * 70);
      const rows = Array.from({ length: total }, () => [SHORT, TITLE_228, TITLE_608, TITLE_1508][Math.floor(random() * 4)]!);
      const plan = planSheet(total, sheetProbe(rows));
      expect(plan.settled).toBe(true);
      expectWhole(plan, rows);
    }
    // In the card, the measure runs only while unsettled and sets state once, with the whole plan.
    const source = readFileSync(join(ROOT, 'client/src/wall/views/WallMonth.tsx'), 'utf8');
    expect(source).toContain('if (fit.settled || !at) return;');
    expect(source.match(/setHeld\(/g) ?? []).toHaveLength(1);
    expect(source).toContain('setHeld({ rows: rowsSig, layout: planSheet(card.rows.length, probe) });');
  });

  test('day pages: a paged card keeps one size on every page, so its paging button never moves under the finger', () => {
    const crowded = Array.from({ length: 43 }, (_, i) => ev(`s${i}`, '2026-11-25', `${String(6 + Math.floor(i / 4)).padStart(2, '0')}:00`, `Thing ${i + 1}`));
    const card = dayCard('2026-11-25', answer('2026-11', crowded), null, NOW, false);
    const sheet = (start: SheetLayout) =>
      renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'DAD', onClose: () => undefined, start })).match(/<section class="([^"]*)"/)![1];
    expect(sheet(PAGED_43)).toBe('wall-month-sheet is-paged');
    expect(sheet({ step: 0, pages: [], settled: true })).toBe('wall-month-sheet');
    // A paged card takes its whole height and its rows fill it, so the button sits at its foot whatever each page holds.
    const css = CSS().replace(/\/\*[\s\S]*?\*\//g, '');
    const most = css.match(/\.wall-month-sheet \{[^}]*max-height: (\d+px);/)![1];
    expect(css).toContain(`.wall-month-sheet.is-paged { height: ${most}; }`);
    expect(css).toContain('.wall-month-sheet.is-paged .wall-month-rows { flex-grow: 1; }');
  });

  test('day: an open day follows the calendar: when its rows change, the card is fitted afresh from the whole list', async () => {
    const { layoutFor, planSheet, SHEET_START, sheetPage } = await import('../client/src/wall/views/day-sheet.ts');
    const crowded = Array.from({ length: 43 }, (_, i) => ev(`f${i}`, '2026-11-25', `${String(6 + Math.floor(i / 4)).padStart(2, '0')}:00`, `Thing ${i + 1}`));
    const before = dayCard('2026-11-25', answer('2026-11', crowded), null, NOW, false);
    // Most of the day is cancelled from a phone; the next read brings the six that are left.
    const after = dayCard('2026-11-25', answer('2026-11', crowded.slice(0, 6)), null, NOW, false);
    const held = { rows: JSON.stringify(before.rows), layout: PAGED_43 };
    // The same rows keep the layout measured for them; new rows start again from the largest type, one page.
    expect(layoutFor(held, JSON.stringify(before.rows))).toBe(PAGED_43);
    const fresh = layoutFor(held, JSON.stringify(after.rows));
    expect(fresh).toBe(SHEET_START);
    // Unsettled, the card draws every row (the plan is measured from them).
    expect(sheetPage(fresh, after.rows.length, 1)).toEqual({ from: 0, to: 6, wide: false, shift: 0, page: 0, pages: 1 });
    const settled = planSheet(after.rows.length, sheetProbe(Array(6).fill(SHORT), [true]));
    expect(settled).toEqual({ step: 0, pages: [], settled: true });
    expect(sheetPage(settled, after.rows.length, 2)).toEqual({ from: 0, to: 6, wide: false, shift: 0, page: 0, pages: 1 });
    // The card holds its layout with the rows it was measured for, and draws the layout for the rows it has now.
    const source = readFileSync(join(ROOT, 'client/src/wall/views/WallMonth.tsx'), 'utf8');
    expect(source).toContain('const rowsSig = JSON.stringify(card.rows);');
    expect(source).toContain('const fit = layoutFor(held, rowsSig);');
    expect(source).toContain('setHeld({ rows: rowsSig, layout: planSheet(card.rows.length, probe) });');
  });

  test('day: no box of the month is a scroll container: each clips, as the wall\'s panes do, and says what it leaves out', () => {
    const css = CSS().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('overflow');
    expect(css).not.toMatch(/overflow(-[xy])?:\s*(hidden|auto|scroll)/);
    for (const selector of ['.wall-month-list', '.wall-month-sheet', '.wall-month-rows']) {
      const at = css.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      expect(css.slice(at, css.indexOf('}', at)), selector).toContain('overflow: clip;');
    }
  });
});

describe('next up: the day card marks the first event that has not started', () => {
  test('next up: at 10:30 a meeting running since 10 is not next; the 11:30 appointment is', () => {
    const at = Date.parse('2026-11-21T16:30:00Z');
    const data = answer('2026-11', [ev('m', '2026-11-21', '10:00', 'Meeting'), ev('n', '2026-11-21', '11:30', 'Appointment')]);
    expect(dayCard('2026-11-21', data, null, at, false).rows.map((row) => [row.title, row.done, row.next]))
      .toEqual([['Meeting', false, false], ['Appointment', false, true]]);
  });
});

describe('marks: today, the past, several days and the two calendars, never by colour alone (ISC-106)', () => {
  const m = model(answer('2026-11', NOVEMBER));
  const html = renderToStaticMarkup(createElement(WallMonth, { model: m, data: answer('2026-11', NOVEMBER), kept: null, failed: false, now: NOW, visible: false }));

  test('marks: today carries the word TODAY and a filled circle, its weekday is underlined, and its label says today', () => {
    expect(cells(m).find((c) => c.today)!.day).toBe('2026-11-21');
    expect(m.todayColumn).toBe(6);
    expect(html).toContain('<i class="wall-month-today-word">TODAY</i>');
    expect(html).toContain('aria-label="Saturday 21 November, today: 3 things"');
    expect(html).toContain('<span class="is-now">SAT</span>');
    expect(CSS()).toMatch(/\.wall-month-num\.is-today > b \{[^}]*border-radius: 50%/);
    expect(CSS()).toMatch(/\.wall-month-dow span\.is-now \{[^}]*text-decoration: underline/);
  });

  test('marks: today is the house day the wall\'s header names, whatever zone the read reports', () => {
    // 9 PM on Saturday 21 November in the house is already Sunday 22 in UTC.
    const late = Date.parse('2026-11-22T03:00:00Z');
    expect(houseDay(new Date(late))).toBe('2026-11-21');
    for (const zone of [ZONE, 'UTC', 'Asia/Tokyo']) {
      const m2 = buildMonth({ cursor: NOV, data: answer('2026-11', NOVEMBER, { tz: zone }), kept: null, now: late, failed: false });
      expect(cells(m2).filter((c) => c.today).map((c) => c.day), zone).toEqual(['2026-11-21']);
      expect(dayCard('2026-11-21', answer('2026-11', NOVEMBER, { tz: zone }), null, late, false).today, zone).toBe(true);
    }
    // 9 PM on 30 November in the house is 1 December in UTC: the month is still November.
    expect(thisMonthCursor(Date.parse('2026-12-01T03:00:00Z'))).toEqual(NOV);
  });

  test('marks: a month held from yesterday\'s read marks the new day today the moment the house day turns', async () => {
    // Read at 11:50 PM on Saturday; the house never answers again.
    const held = answer('2026-11', NOVEMBER, { today: '2026-11-21', now: '2026-11-22T05:50:00.000Z' });
    const turn = Date.parse('2026-11-22T06:00:00Z');
    expect(msToHouseDayTurn(Date.parse('2026-11-22T05:50:00Z'))).toBe(10 * 60_000);
    expect(msToHouseDayTurn(turn - 1)).toBe(1);
    expect(msToHouseDayTurn(turn)).toBe(24 * 3_600_000);
    // Spring forward (14 March 2027) and fall back (7 November 2027) are 23- and 25-hour house days.
    expect(msToHouseDayTurn(Date.parse('2027-03-14T06:00:00Z'))).toBe(23 * 3_600_000);
    expect(msToHouseDayTurn(Date.parse('2027-11-07T05:00:00Z'))).toBe(25 * 3_600_000);
    // The page's clock ticks at the turn itself, not up to a tick later.
    let now = Date.parse('2026-11-22T05:50:00Z');
    const timers: { at: number; run: () => void }[] = [];
    const ticks: number[] = [];
    const stop = startMonthClock({
      now: () => now,
      schedule: (run, ms) => { timers.push({ at: now + ms, run }); return timers.length; },
      cancel: () => undefined,
      tick: (at) => { ticks.push(at); },
    });
    const due = timers.filter((t) => t.at <= turn).sort((a, b) => b.at - a.at)[0]!;
    expect(due.at).toBe(turn);
    now = turn;
    due.run();
    stop();
    expect(ticks.at(-1)).toBe(turn);
    const after = buildMonth({ cursor: NOV, data: held, kept: null, now: ticks.at(-1)!, failed: false });
    expect(cells(after).filter((c) => c.today).map((c) => c.day)).toEqual(['2026-11-22']);
    expect(cells(after).find((c) => c.day === '2026-11-21')!.past).toBe(true);
  });

  test('marks: the past reads as past, and what is over today is struck and listed last', () => {
    expect(cells(m).find((c) => c.day === '2026-11-04')!.past).toBe(true);
    expect(html).toMatch(/class="wall-month-cell is-past" data-month-day="2026-11-04"/);
    expect(cells(m).find((c) => c.today)!.chips.map((chip) => [chip.title, chip.done])).toEqual([['Gingerbread houses', false], ['Pancake breakfast', true], ['Soccer games', true]]);
    expect(CSS()).toMatch(/\.wall-month-cell\.is-past \{[^}]*repeating-linear-gradient/);
    expect(CSS()).toMatch(/\.wall-month-chip\.is-done span \{[^}]*line-through/);
  });

  test('marks: a several-day event across a week break is two bars, the second with an arrow in and no range', () => {
    const december = model(answer('2026-12', [span('x', ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'], 'Cousins visit')],
      { grid: { from: '2026-11-29', to: '2027-01-02' } }), { year: 2026, month: 11 });
    expect(december.weeks.flatMap((w) => w.bars).map((b) => [b.from, b.to, b.startsHere, b.endsHere, b.range]))
      .toEqual([[5, 6, true, false, 'Fri–Mon'], [0, 1, false, true, null]]);
    const markup = renderToStaticMarkup(createElement(WallMonth, { model: december, data: null, kept: null, failed: false, now: NOW, visible: false }));
    expect(markup).toContain('wall-month-bar is-family runs-on');
    expect(markup).toContain('wall-month-bar is-family runs-in');
  });

  test('marks: an event a week or longer names both dates on its bar and in the day\'s list, never two weekdays (ISC-199)', () => {
    // Monday 2 November to Wednesday 11 November: ten days, so 'Mon–Wed' would read as one working week.
    const days = Array.from({ length: 10 }, (_, i) => addDays('2026-11-02', i));
    const data = answer('2026-11', [span('trip', days, 'Grandma trip')]);
    const bars = model(data).weeks.flatMap((w) => w.bars);
    expect(bars.map((bar) => [bar.startsHere, bar.range])).toEqual([[true, '2–11 Nov'], [false, '2–11 Nov']]);
    // When a 7+ day event overflows MONTH_BAR_LANES or is reduced by capLanes, its chip still carries its date range.
    const crowded = model(answer('2026-11', [
      span('a1', ['2026-11-01', '2026-11-02', '2026-11-03'], 'First'),
      span('a2', ['2026-11-01', '2026-11-02'], 'Second'),
      span('trip', days, 'Grandma trip'),
    ]));
    expect(crowded.weeks[0]!.days[1]!.chips.find((c) => c.title === 'Grandma trip')).toMatchObject({ time: 'All day', dates: '2–11 Nov' });
    const singleLong = model(answer('2026-11', [span('trip', days, 'Grandma trip')]));
    const capped = capLanes(singleLong.weeks[1]!, 0);
    expect(capped.days[0]!.chips.find((c) => c.title === 'Grandma trip')).toMatchObject({ time: 'All day', dates: '2–11 Nov' });
    // In the day's list the dates sit on the line above the title, with the day's place in the event; the time column says All day.
    expect(dayCard('2026-11-06', data, null, NOW, false).rows.map((row) => [row.time, row.nth, row.span])).toEqual([['All day', 'Day 5 of 10', '2–11 Nov']]);
    const sheet = renderToStaticMarkup(createElement(WallDaySheet, { card: dayCard('2026-11-06', data, null, NOW, false), mark: 'DAD', onClose: () => undefined }));
    expect(sheet).toContain('<small>Day 5 of 10 · 2–11 Nov</small>');
    // Across a month's end the month comes with each date; Monday to Monday is eight days, not 'Mon–Mon'.
    const over = Array.from({ length: 8 }, (_, i) => addDays('2026-11-30', i));
    const crossing = answer('2026-11', [span('c', over, 'Cabin')]);
    expect(dayCard('2026-12-02', crossing, null, NOW, false).rows.map((row) => row.span)).toEqual(['30 Nov–7 Dec']);
  });

  test('marks: a timed event over several days reads its start on the first day, all day between, and its end on the last', () => {
    // Monday 23 November at 6 PM until Wednesday 25 November at 9 AM.
    const retreat = { ...ev('r', '2026-11-23', '18:00', 'Retreat', 'family', 39), days: ['2026-11-23', '2026-11-24', '2026-11-25'] };
    expect(retreat.end_label).toBe('9:00 AM');
    const data = answer('2026-11', [retreat]);
    const chip = (day: string) => cells(model(data)).find((c) => c.day === day)!.chips.map((c) => c.time);
    const row = (day: string) => dayCard(day, data, null, NOW, false).rows.map((r) => r.time);
    expect([chip('2026-11-23'), chip('2026-11-24'), chip('2026-11-25')]).toEqual([['6 PM'], ['All day'], ['till 9 AM']]);
    expect([row('2026-11-23'), row('2026-11-24'), row('2026-11-25')]).toEqual([['6 PM'], ['All day'], ['till 9 AM']]);
  });

  test('marks: Dad\'s work carries a briefcase on its lines, the DAD mark on its bars, and the key says so in words', () => {
    expect(html).toMatch(/<div class="wall-month-chip is-work" data-month-chip=""><span><time>1 PM<\/time><svg class="wall-month-case"[^>]*role="img"[^>]*aria-label="Dad&#x27;s work"/);
    expect(html).toContain('Dad’s work</span>');
    expect(html).toContain('>Family</span>');
    expect(html).toContain('All day, or several days');
    const bars = model(answer('2026-11', [span('w', ['2026-11-23', '2026-11-24'], 'Studio closed', 'work')]));
    expect(renderToStaticMarkup(createElement(WallMonth, { model: bars, data: null, kept: null, failed: false, now: NOW, visible: false })))
      .toContain('<b class="wall-month-tag">DAD</b>');
  });

  test('marks: a third overlapping all-day event becomes a line in each day it covers, never a third lane', () => {
    const busy = model(answer('2026-11', [
      span('p', ['2026-11-23', '2026-11-24', '2026-11-25'], 'One'), span('q', ['2026-11-23', '2026-11-24'], 'Two'), span('r', ['2026-11-24'], 'Three'),
    ]));
    const week = busy.weeks[3]!;
    expect(week.lanes).toBe(2);
    expect(week.bars.map((b) => b.title)).toEqual(['One', 'Two']);
    expect(week.days[2]!.chips.map((c) => [c.time, c.title])).toEqual([['All day', 'Three']]);
  });
});

describe('fit: what a tile lists is measured, then "+N more" (ISC-103)', () => {
  test('fit: every line when all fit; otherwise the most that leave room for the more line', () => {
    expect(fitCount([26, 26, 26], 4, 90, 25)).toBe(3);
    expect(fitCount([26, 26, 26, 26], 4, 90, 25)).toBe(2);
    expect(fitCount([52, 26], 4, 40, 25)).toBe(0);
    expect(fitCount([], 4, 0, 25)).toBe(0);
  });

  test('fit: the more line counts what is folded, and says when only today\'s finished ones are folded', () => {
    expect(moreWords(6, 2, false)).toBe('+4 more');
    expect(moreWords(3, 1, true)).toBe('+2 done earlier');
    expect(moreWords(2, 0, false)).toBe('2 things');
    expect(moreWords(1, 0, false)).toBe('1 thing');
    expect(moreWords(3, 3, false)).toBe('');
  });

  test('fit: the page renders every line until it has measured, and carries one yardstick for the more line', () => {
    const html = renderToStaticMarkup(createElement(WallMonth, { model: model(answer('2026-11', NOVEMBER)), data: answer('2026-11', NOVEMBER), kept: null, failed: false, now: NOW, visible: true }));
    expect(html.match(/data-month-chip=""/g) ?? []).toHaveLength(8);
    expect(html.match(/data-month-probe=""/g) ?? []).toHaveLength(1);
  });

  test('fit: all-day bars keep to one line in their lane, so no week grows past its own, and every event of a day is drawn or counted', () => {
    // Six weeks, and one day with two long all-day events and a timed one.
    const long = 'Grandparents drive up from the coast for the long weekend and stay over';
    const january = model(answer('2027-01', [
      span('l1', ['2027-01-14'], long), span('l2', ['2027-01-14'], `${long} again`, 'work'),
      ev('l3', '2027-01-14', '17:00', 'Piano lessons'),
    ], { grid: { from: '2026-12-27', to: '2027-02-06' } }), { year: 2027, month: 0 });
    expect(january.weeks).toHaveLength(6);
    const week = january.weeks.find((w) => w.days.some((c) => c.day === '2027-01-14'))!;
    const cell = week.days.find((c) => c.day === '2027-01-14')!;
    expect(cell.count).toBe(3);
    // Every event of every day is a bar across it or a line of its list, which the page shows or counts in "+N more".
    for (const w of january.weeks) {
      for (const c of w.days) expect(w.bars.filter((b) => b.from <= c.column && b.to >= c.column).length + c.chips.length, c.day).toBe(c.count);
    }
    expect(week.bars.map((b) => b.title)).toEqual([long, `${long} again`]);
    // A bar's title never wraps to grow its lane: it is cut to the lane with an ellipsis, whole in the day's card.
    const rule = CSS().replace(/\/\*[\s\S]*?\*\//g, '').match(/\.wall-month-bar-title \{([^}]*)\}/)![1]!;
    expect(rule).toContain('white-space: nowrap;');
    expect(rule).toContain('overflow: clip;');
    expect(rule).toContain('text-overflow: ellipsis;');
    expect(rule).not.toContain('overflow-wrap');
    expect(dayCard('2027-01-14', answer('2027-01', [span('l1', ['2027-01-14'], long)], { grid: { from: '2026-12-27', to: '2027-02-06' } }), null, NOW, false).rows[0]!.title).toBe(long);
  });

  test('fit: a week whose all-day bars leave a day no room for its count gives up its lowest lane, and the bars it gives up become lines', () => {
    // The measure: a day with something to list but less room under its bars than one count line narrows its week by one lane.
    expect(narrowLanes({}, [
      { week: '2027-01-10', drawn: 2, lines: 1, room: 14 },
      { week: '2027-01-10', drawn: 2, lines: 0, room: 0 },
      { week: '2027-01-03', drawn: 2, lines: 3, room: 60 },
    ], 25)).toEqual({ '2027-01-10': 1 });
    // A narrowed week measured again: narrowed once more while still short, left alone once every day has room.
    expect(narrowLanes({ '2027-01-10': 1 }, [{ week: '2027-01-10', drawn: 1, lines: 2, room: 10 }], 25)).toEqual({ '2027-01-10': 0 });
    expect(narrowLanes({ '2027-01-10': 1 }, [{ week: '2027-01-10', drawn: 1, lines: 2, room: 40 }], 25)).toBeNull();
    // A day with nothing to list says nothing, so it never costs its week a bar.
    expect(narrowLanes({}, [{ week: '2027-01-10', drawn: 2, lines: 0, room: 4 }], 25)).toBeNull();

    const long = 'Grandparents drive up from the coast for the long weekend and stay over';
    const january = model(answer('2027-01', [
      span('l1', ['2027-01-14'], long), span('l2', ['2027-01-13', '2027-01-14', '2027-01-15'], `${long} again`, 'work'),
      ev('l3', '2027-01-14', '17:00', 'Piano lessons'),
    ], { grid: { from: '2026-12-27', to: '2027-02-06' } }), { year: 2027, month: 0 });
    const week = january.weeks.find((w) => w.days.some((c) => c.day === '2027-01-14'))!;
    expect(week.lanes).toBe(2);
    const drawnOrCounted = (w: typeof week) => {
      for (const c of w.days) expect(w.bars.filter((b) => b.from <= c.column && b.to >= c.column).length + c.chips.length, c.day).toBe(c.count);
    };
    // One lane: the bar in the second lane is an "All day" line at the head of each day it covered, and those days list under one bar.
    const one = capLanes(week, 1);
    expect(one.lanes).toBe(1);
    expect(one.bars.map((b) => [b.title, b.lane])).toEqual([[`${long} again`, 0]]);
    const day = (w: typeof week, d: string) => w.days.find((c) => c.day === d)!;
    expect(day(one, '2027-01-14').chips.map((c) => [c.time, c.title, c.work])).toEqual([['All day', long, false], ['5 PM', 'Piano lessons', false]]);
    expect(day(one, '2027-01-14').listRow).toBe(1);
    expect(day(one, '2027-01-13').chips).toEqual([]);
    drawnOrCounted(one);
    // No lane: every all-day event is a line, and every list starts under the date.
    const none = capLanes(week, 0);
    expect(none.bars).toEqual([]);
    expect(none.days.map((c) => c.listRow)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(day(none, '2027-01-13').chips.map((c) => [c.time, c.title, c.work])).toEqual([['All day', `${long} again`, true]]);
    drawnOrCounted(none);
    // A week already within the cap is drawn as built.
    expect(capLanes(week, 2)).toBe(week);
    // The page measures each week by its own key.
    const html = renderToStaticMarkup(createElement(WallMonth, { model: january, data: null, kept: null, failed: false, now: NOW, visible: false }));
    expect(html).toContain('data-month-week="2027-01-10"');
  });
});

describe('state: a calendar the wall cannot vouch for says so, never an empty month (ISC-90 on this page)', () => {
  test('state: not connected covers the grid in words; stale and fresh say so in the key', () => {
    const blind = model(answer('2026-11', [], { feeds: feeds('not_connected'), synced_at: null, stale: true }));
    expect(blind.blind?.title).toBe('The calendar is not connected yet');
    expect(blind.status).toEqual({ warn: true, text: 'The calendar is not connected yet' });
    expect(blind.quietWords).not.toContain('nothing on the calendar');
    const blindHtml = renderToStaticMarkup(createElement(WallMonth, { model: blind, data: null, kept: null, failed: false, now: NOW, visible: false }));
    expect(blindHtml).toContain('<b>The calendar is not connected yet</b>');
    expect(blindHtml).not.toContain('wall-month-quiet');
    const stale = model(answer('2026-11', NOVEMBER, { feeds: feeds('connected', true), stale: true }));
    expect(stale.status).toEqual({ warn: true, text: 'Family calendar last checked 8:40 AM · Dad · work calendar last checked 8:40 AM' });
    expect(stale.blind).toBeNull();
    const fresh = model(answer('2026-11', NOVEMBER));
    expect(fresh.status).toEqual({ warn: false, text: 'Both calendars up to date · 2:31 PM' });
    expect(fresh.weeks[1]!.quiet).toBe(true);
    expect(fresh.quietWords).toBe('A quiet week: nothing on the calendar');
    expect(calendarHealth(feeds('disconnected'), ZONE).notices).toEqual(['Family calendar is not connected', 'Dad · work calendar is not connected']);
  });

  test('state: an empty week or day under a failed read or a disconnected feed says the wall cannot tell, never that nothing is on', () => {
    // A fresh month with an empty week, then the next read fails: the week and its day still hold the last answer.
    const fresh = answer('2026-11', NOVEMBER);
    const lost = model(fresh, NOV, true);
    expect(lost.status.text).toStartWith('Lost the house');
    expect(lost.weeks[1]!.quiet).toBe(true);
    expect(lost.quietWords).toBe('Not sure about this week: the wall cannot tell what is on');
    const lostDay = dayCard('2026-11-12', fresh, null, NOW, true);
    expect([lostDay.sub, lostDay.none]).toEqual(['Not sure what is on · already past', 'Not sure what is on: the wall lost the house.']);
    // A disconnected feed, read just now.
    const cut = answer('2026-11', NOVEMBER, { feeds: feeds('disconnected') });
    expect(model(cut).quietWords).toBe('Not sure about this week: the wall cannot tell what is on');
    const cutDay = dayCard('2026-11-12', cut, null, NOW, false);
    expect([cutDay.sub, cutDay.none]).toEqual([
      'Not sure what is on · already past',
      'Not sure what is on: family calendar is not connected · Dad · work calendar is not connected.',
    ]);
    // The tile's own spoken label follows the same rule: an empty day under a failed read is not called empty.
    const tile = (m: ReturnType<typeof model>, failed: boolean) => renderToStaticMarkup(createElement(WallMonth, { model: m, data: fresh, kept: null, failed, now: NOW, visible: false }));
    expect(tile(lost, true)).toContain(': not sure what is on"');
    expect(tile(lost, true)).not.toContain(': nothing on"');
    expect(tile(model(fresh), false)).toContain(': nothing on"');
    // Only a successful read of connected, fresh feeds may say nothing is on.
    expect(model(fresh).quietWords).toBe('A quiet week: nothing on the calendar');
    expect([dayCard('2026-11-12', fresh, null, NOW, false).sub, dayCard('2026-11-12', fresh, null, NOW, false).none])
      .toEqual(['Nothing on · already past', 'Nothing on the calendar this day.']);
  });

  test('state: a month the wall has never read says over its grid that it cannot tell, and the key never says "Work’s work"', () => {
    // Every read failing from the first load: no week and no day may look known-empty.
    const never = model(null, NOV, true);
    expect(never.blind).toEqual({
      title: 'Not sure what is on in November',
      body: 'The wall could not read this month from the house, so an empty day here does not mean a free one. It keeps trying.',
    });
    expect(never.status).toEqual({ warn: true, text: 'Could not read November from the house · trying again' });
    const html = renderToStaticMarkup(createElement(WallMonth, { model: never, data: null, kept: null, failed: true, now: NOW, visible: false }));
    expect(html).toContain('<b>Not sure what is on in November</b>');
    expect(html).not.toContain(': nothing on"');
    // The first read still on its way is not a failure: the key says it is reading, with no words over the grid.
    expect(model(null, NOV, false).blind).toBeNull();
    // With no person to name (no answer yet, or the server's own last resort, the word "Work"), the key says "Work".
    expect(html).not.toContain('Work’s work');
    expect(html).toMatch(/<i class="wall-month-key-work" aria-hidden="true"><\/i><svg[^>]*>[\s\S]*?<\/svg>Work<\/span>/);
    const unnamed = answer('2026-11', [ev('u', '2026-11-25', '09:00', 'Standup', 'work')], { work_label: 'Work' });
    const plain = renderToStaticMarkup(createElement(WallMonth, { model: model(unnamed), data: unnamed, kept: null, failed: false, now: NOW, visible: false }));
    expect(plain).not.toMatch(/Work(’|&#x27;|')s work/);
    expect(plain).toContain('aria-label="Work"');
    expect(dayCard('2026-11-25', unnamed, null, NOW, false).sub).toBe('1 thing · 1 on the work calendar');
  });
});

describe('read: the page reads again on the wall\'s cadence and survives a failed read', () => {
  function clock() {
    let now = 0, seq = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    return {
      schedule: (run: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, run }); return id; },
      cancel: (id: number) => { timers.delete(id); },
      async advance(ms: number) {
        const end = now + ms;
        for (;;) {
          const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          timers.delete(due[0]); now = due[1].at; due[1].run();
          await flush();
        }
        now = end;
        await flush();
      },
    };
  }

  test('read: the shown month is read again every PANEL_POLL_MS, so a phone\'s new event appears untouched', async () => {
    const c = clock();
    const asked: string[] = [];
    let events: WallMonthEvent[] = [];
    const applied: WallCalendarMonth[] = [];
    const reader = createMonthReader({
      load: async (key) => { asked.push(key); return answer(key, events); },
      apply: (_key, data) => { applied.push(data); },
      keep: () => undefined,
      fail: () => { throw new Error('no failure expected'); },
    });
    let shown = '2026-11';
    const stop = reader.start(() => shown, c.schedule, c.cancel);
    await reader.read(shown);
    expect(applied.at(-1)!.events).toEqual([]);
    events = [ev('new', '2026-11-30', '18:00', 'Added on a phone')];
    await c.advance(PANEL_POLL_MS);
    expect(applied.at(-1)!.events.map((e) => e.title)).toEqual(['Added on a phone']);
    shown = '2026-12';
    await c.advance(PANEL_POLL_MS);
    expect(asked).toEqual(['2026-11', '2026-11', '2026-12']);
    stop();
    await c.advance(3 * PANEL_POLL_MS);
    expect(asked).toHaveLength(3);
  });

  test('read: a failed or malformed read is recorded and never replaces the month on screen', async () => {
    const failed: string[] = [];
    const applied: string[] = [];
    let mode: 'ok' | 'throw' | 'junk' | 'hang' = 'ok';
    const reader = createMonthReader({
      load: (key) => mode === 'ok' ? Promise.resolve(answer(key, NOVEMBER))
        : mode === 'throw' ? Promise.reject(new Error('down'))
        : mode === 'junk' ? Promise.resolve({ month: key, events: 'nope' })
        : new Promise(() => undefined),
      apply: (key) => { applied.push(key); },
      keep: () => undefined,
      fail: (key) => { failed.push(key); },
      timeoutMs: 20,
    });
    await reader.read('2026-11');
    for (const next of ['throw', 'junk', 'hang'] as const) { mode = next; await reader.read('2026-11'); }
    expect(applied).toEqual(['2026-11']);
    expect(failed).toEqual(['2026-11', '2026-11', '2026-11']);
    // A month on screen through a failure keeps its events and says so, with the time it was read.
    expect(model(answer('2026-11', NOVEMBER), NOV, true).status).toEqual({ warn: true, text: 'Lost the house · showing November as it was at 2:34 PM' });
    expect(cells(model(answer('2026-11', NOVEMBER), NOV, true)).some((c) => c.chips.length > 0)).toBe(true);
    expect(model(null, NOV, true).status).toEqual({ warn: true, text: 'Could not read November from the house · trying again' });
  });

  test('read: a day opened before the first read answers says the read failed once it has, and shows the events once a read succeeds', async () => {
    // The path a tap takes: the reader records into the store as useWallMonth does, the door hands
    // the cursor's answer and failure to WallMonth, and WallMonth draws dayCard(open, …, failed).
    const store = { answers: {} as Record<string, WallCalendarMonth>, failed: {} as Record<string, boolean> };
    let mode: 'pending' | 'throw' | 'hang' | 'ok' = 'pending';
    let release: () => void = () => undefined;
    const reader = createMonthReader({
      load: (key) => mode === 'ok' ? Promise.resolve(answer(key, NOVEMBER))
        : mode === 'throw' ? Promise.reject(new Error('down'))
        : new Promise((_resolve, reject) => { release = () => reject(new Error('down')); }),
      apply: (key, data) => { store.answers[key] = data; store.failed[key] = false; },
      keep: () => undefined,
      fail: (key) => { store.failed[key] = true; },
      timeoutMs: 20,
    });
    const sheet = () => {
      const card = dayCard('2026-11-25', store.answers['2026-11'] ?? null, null, NOW, store.failed['2026-11'] === true);
      return renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'DAD', onClose: () => undefined }));
    };
    // Opened while the first read is on its way: it is reading.
    const first = reader.read('2026-11');
    expect(sheet()).toContain('Reading the calendar…');
    // The read fails, and every retry fails, by refusal and by time: the card says so in the month's own words.
    release();
    await first;
    for (const next of ['throw', 'hang'] as const) {
      expect(sheet()).not.toContain('Reading the calendar');
      expect(sheet()).not.toContain('still reading');
      expect(sheet()).toContain('<p>Not sure what is on</p>');
      expect(sheet()).toContain('The wall could not read this month from the house, so it cannot tell what is on this day. It keeps trying.');
      mode = next;
      await reader.read('2026-11');
    }
    expect(sheet()).toContain('<p>Not sure what is on</p>');
    // The next good read: the same open card lists the day's events.
    mode = 'ok';
    await reader.read('2026-11');
    expect(sheet()).toContain('Team standup');
    expect(sheet()).toContain('<p>2 things · 1 on Dad&#x27;s work calendar</p>');
    // The words follow the month overlay's never-read line.
    expect(model(null, NOV, true).blind!.body.startsWith('The wall could not read this month from the house')).toBe(true);
    // Every caller passes the failure through: the door from useWallMonth, WallMonth into the card.
    const page = readFileSync(join(ROOT, 'client/src/wall/views/WallMonth.tsx'), 'utf8');
    expect(page).toContain("return { data: store.answers[key] ?? null, failed: store.failed[key] === true, kept: store.kept };");
    expect(page).toContain('const card = open ? dayCard(open, data, kept, now, failed) : null;');
    const door = readFileSync(join(ROOT, 'client/src/wall/views/WallDayDoor.tsx'), 'utf8');
    expect(door).toContain('<WallMonth model={model} data={month.data} kept={month.kept} failed={month.failed} now={now}');
  });

  test('read: the page\'s one call is the calendar\'s wall route, and reads of one month never overlap', async () => {
    const source = readFileSync(join(ROOT, 'client/src/wall/views/month.ts'), 'utf8');
    expect(source).toContain("export const WALL_MONTH_PATH = '/api/panel/m/calendar/month';");
    expect(source).toMatch(/call<WallCalendarMonth>\(`\$\{WALL_MONTH_PATH\}\?month=/);
    let calls = 0;
    let release: () => void = () => undefined;
    const reader = createMonthReader({
      load: (key) => { calls += 1; return new Promise((resolve) => { release = () => resolve(answer(key, [])); }); },
      apply: () => undefined,
      keep: () => undefined,
      fail: () => undefined,
    });
    const one = reader.read('2026-11');
    const two = reader.read('2026-11');
    release();
    await Promise.all([one, two]);
    expect(calls).toBe(1);
  });

  test('read: two quick month changes never put an older read\'s answer on screen, the mirror\'s window included', async () => {
    // Every month's answer carries the mirror's window, which the page keeps for months not yet read.
    // A read of November asked before midnight lands after December's, asked after it: December's window stays.
    const before = { from: '2026-10-22', to: '2027-01-20' };
    const after = { from: '2026-10-23', to: '2027-01-21' };
    const pending = new Map<string, (data: WallCalendarMonth) => void>();
    const kept: { from: string; to: string }[] = [];
    const applied: string[] = [];
    const reader = createMonthReader({
      load: (key) => new Promise((resolve) => { pending.set(key, resolve); }),
      apply: (key) => { applied.push(key); },
      keep: (window) => { kept.push(window); },
      fail: () => { throw new Error('no failure expected'); },
    });
    const november = reader.read('2026-11');
    const december = reader.read('2026-12');
    pending.get('2026-12')!(answer('2026-12', [], { kept: after }));
    await december;
    pending.get('2026-11')!(answer('2026-11', NOVEMBER, { kept: before }));
    await november;
    // Each month's own answer is still kept under its own month: the page shows only the cursor's.
    expect(applied).toEqual(['2026-12', '2026-11']);
    expect(kept).toEqual([after]);
    // A read asked later still moves the window on.
    const again = reader.read('2026-11');
    pending.get('2026-11')!(answer('2026-11', NOVEMBER, { kept: { from: '2026-10-24', to: '2027-01-22' } }));
    await again;
    expect(kept.at(-1)).toEqual({ from: '2026-10-24', to: '2027-01-22' });
  });

  test('read: the month on screen is the cursor\'s own answer, so a late answer for a month left behind never shows', () => {
    // useWallMonth keeps answers by month and draws answers[cursor]; buildMonth also refuses data for another month.
    const source = readFileSync(join(ROOT, 'client/src/wall/views/WallMonth.tsx'), 'utf8');
    expect(source).toMatch(/data: store\.answers\[key\] \?\? null/);
    const december = model(answer('2026-11', NOVEMBER), { year: 2026, month: 11 });
    expect(cells(december).every((cell) => cell.chips.length === 0)).toBe(true);
    expect(december.weeks.every((week) => week.bars.length === 0)).toBe(true);
  });
});

describe('door: THE DAY opens on Month with Today one tap away (Alex, 2026-11-21)', () => {
  test('door: Month shows first, Today is a page button saying "tap to show", and Today\'s panes are still on the door', () => {
    expect(WALL_DAY_PAGES.map((p) => p.id)).toEqual(['today', 'month']);
    const html = dayDoor();
    expect(html).toMatch(/aria-pressed="true"[^>]*data-wall-page="month"[^>]*><span>Month<\/span><small>showing<\/small>/);
    expect(html).toMatch(/aria-pressed="false"[^>]*data-wall-page="today"[^>]*><span>Today<\/span><small>tap to show<\/small>/);
    expect(html).toMatch(/<div class="wall-view-body wall-month-body"><div class="wall-month"/);
    expect(html).toMatch(/<div class="wall-view-body" hidden=""><div class="wall-day">/);
    expect(html.match(/data-wall-home=""/g) ?? []).toHaveLength(1);
    // The month lives inside the day view, so the shell's idle return and Zone Mode's hold govern it.
    expect(html).toMatch(/^<div class="wall-view wall-view-day" data-wall-view-root="day"/);
  });

  test('door: the month\'s styles use tokens only and transition no colour', () => {
    const rules = CSS().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rules.length).toBeGreaterThan(2000);
    expect(rules).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(rules).not.toMatch(/transition/);
  });
});

test('window: a month held from an earlier read never outranks the newest window the wall has been told', () => {
  // October was read while 22 October was still inside the mirror. A later read, of another month, moved the window on a day.
  const OCT = { year: 2026, month: 9 };
  const held = answer('2026-10', [ev('old', '2026-10-22', '10:00', 'Dentist')], {
    grid: { from: '2026-09-27', to: '2026-10-31' }, kept: { from: '2026-10-22', to: '2027-01-20' },
  });
  const newest = { from: '2026-10-23', to: '2027-01-21' };
  const cellOf = (kept: typeof newest | null) => buildMonth({ cursor: OCT, data: held, kept, now: NOW, failed: false })
    .weeks.flatMap((week) => week.days).find((cell) => cell.day === '2026-10-22')!;
  // Back on October with its own refresh slow or failed: the 22nd is outside what the wall keeps now, and lists nothing.
  expect(cellOf(newest).kept).toBe('before');
  expect(cellOf(newest).count).toBe(0);
  expect(dayCard('2026-10-22', held, newest, NOW, false).sub).toBe('Not kept on the wall');
  expect(dayCard('2026-10-22', held, newest, NOW, false).rows).toEqual([]);
  // With no window told yet, the held month's own is the only one there is.
  expect(cellOf(null).kept).toBe('kept');
  expect(cellOf(null).count).toBe(1);
});

test('window: a day inside the newest window but past what the held month\'s own read covered says nothing until that month\'s read answers', () => {
  // January was read on 22 November, when the mirror ran to 21 January. After midnight a November poll moved the
  // window on to 22 January. Back on January, its own refresh not yet answered: the 22nd is one the wall has not read.
  const JAN = { year: 2027, month: 0 };
  const afterMidnight = Date.parse('2026-11-23T08:00:00Z');
  const grid = { from: '2026-12-27', to: '2027-02-06' };
  const held = answer('2027-01', [ev('dr', '2027-01-21', '09:00', 'Dentist')], { today: '2026-11-22', grid, kept: { from: '2026-10-23', to: '2027-01-21' } });
  const newest = { from: '2026-10-24', to: '2027-01-22' };
  const build = (data: WallCalendarMonth, failed = false) => buildMonth({ cursor: JAN, data, kept: newest, now: afterMidnight, failed });
  const january = build(held);
  const cellOf = (m: ReturnType<typeof build>, day: string) => m.weeks.flatMap((week) => week.days).find((cell) => cell.day === day)!;
  expect(cellOf(january, '2027-01-22').kept).toBe('unread');
  expect([cellOf(january, '2027-01-22').count, cellOf(january, '2027-01-22').chips]).toEqual([0, []]);
  // What the held read did cover is still drawn, and what is past the newest window is still not kept.
  expect([cellOf(january, '2027-01-21').kept, cellOf(january, '2027-01-21').count]).toEqual(['kept', 1]);
  expect(cellOf(january, '2027-01-23').kept).toBe('after');
  // Nothing on the page calls the 22nd free: its week is not quiet, the key names the unread day, the tile says "not sure".
  expect(january.weeks.find((week) => week.days.some((cell) => cell.day === '2027-01-22'))!.quiet).toBe(false);
  expect(january.status).toEqual({ warn: true, text: '22 January not read yet · reading January again' });
  expect(january.gone).toBeNull();
  const tile = renderToStaticMarkup(createElement(WallMonth, { model: january, data: held, kept: newest, failed: false, now: afterMidnight, visible: false }));
  expect(tile).toContain('class="wall-month-cell is-unread" data-month-day="2027-01-22"');
  expect(tile).toContain('aria-label="Friday 22 January: not sure what is on"');
  expect(tile).toContain('<em>not sure</em>');
  // The day opened says the wall has not read it, never "Nothing on"; a failed refresh says it keeps trying.
  const card = dayCard('2027-01-22', held, newest, afterMidnight, false);
  expect([card.sub, card.rows, card.none]).toEqual(['Not sure what is on', [], 'The wall has not read this day yet. It is reading this month from the house again.']);
  expect(dayCard('2027-01-22', held, newest, afterMidnight, true).none).toBe('The wall could not read this day from the house yet, so it cannot tell what is on. It keeps trying.');
  expect(build(held, true).status.text).toStartWith('Lost the house');
  // A month whose only kept day is one the held read never covered is not "further ahead than the wall keeps".
  const february = buildMonth({ cursor: { year: 2027, month: 1 }, data: answer('2027-02', [], { kept: held.kept }), kept: { from: '2026-11-03', to: '2027-02-01' }, now: afterMidnight, failed: false });
  expect(february.gone).toBeNull();
  expect(february.status).toEqual({ warn: true, text: '1 February not read yet · reading February again' });
  // January's own read answers with the new window: the 22nd is read, and its appointment is drawn and listed.
  const fresh = answer('2027-01', [ev('dr', '2027-01-21', '09:00', 'Dentist'), ev('ap', '2027-01-22', '10:00', 'Appointment')], { today: '2026-11-23', grid, kept: newest });
  expect([cellOf(build(fresh), '2027-01-22').kept, cellOf(build(fresh), '2027-01-22').count]).toEqual(['kept', 1]);
  expect(dayCard('2027-01-22', fresh, newest, afterMidnight, false).rows.map((row) => row.title)).toEqual(['Appointment']);
});

test('range: an event a year or longer names both years, so it never reads as the same dates in one year (ISC-199)', () => {
  const run = (from: string, to: string) => {
    const days: string[] = [];
    for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
    return span('y', days, 'Long one');
  };
  expect(rangeWords(run('2026-11-20', '2027-11-25'))).toBe('20 Nov 2026–25 Nov 2027');
  expect(rangeWords(run('2026-11-25', '2027-11-20'))).toBe('25 Nov 2026–20 Nov 2027');
  expect(rangeWords(run('2026-12-28', '2028-01-04'))).toBe('28 Dec 2026–4 Jan 2028');
  // Under a year the dates alone are the only span they can mean: across New Year, a month's end, or within one month.
  expect(rangeWords(run('2026-12-28', '2027-01-04'))).toBe('28 Dec–4 Jan');
  expect(rangeWords(run('2026-11-30', '2026-12-07'))).toBe('30 Nov–7 Dec');
  expect(rangeWords(run('2026-11-02', '2026-11-11'))).toBe('2–11 Nov');
  expect(rangeWords(run('2026-11-27', '2026-11-29'))).toBe('Fri–Sun');
});

test('range: a timed event a week or longer names both its dates on its tile and in the open day, keeping its start and end times (ISC-199)', () => {
  // Wednesday 25 November at 6 PM until Thursday 3 December at 9 AM.
  const days = Array.from({ length: 9 }, (_, i) => addDays('2026-11-25', i));
  const camp = { ...ev('camp', '2026-11-25', '18:00', 'Camp', 'family', 207), days };
  expect(camp.end_label).toBe('9:00 AM');
  const data = answer('2026-11', [camp]);
  const chip = (day: string) => cells(model(data)).find((c) => c.day === day)!.chips.map((c) => [c.time, c.dates]);
  expect([chip('2026-11-25'), chip('2026-11-29'), chip('2026-12-03')]).toEqual([
    [['6 PM', '25 Nov–3 Dec']], [['25 Nov–3 Dec', null]], [['till 9 AM', '25 Nov–3 Dec']],
  ]);
  const row = (day: string) => dayCard(day, data, null, NOW, false).rows.map((r) => [r.time, r.nth, r.span]);
  expect([row('2026-11-25'), row('2026-11-29'), row('2026-12-03')]).toEqual([
    [['6 PM', 'Day 1 of 9', '25 Nov–3 Dec']], [['All day', 'Day 5 of 9', '25 Nov–3 Dec']], [['till 9 AM', 'Day 9 of 9', '25 Nov–3 Dec']],
  ]);
  // The tile and the card draw the dates beside the day's own time, and the card keeps them when the event is next up.
  const tile = renderToStaticMarkup(createElement(WallMonth, { model: model(data), data, kept: null, failed: false, now: NOW, visible: false }));
  expect(tile).toContain('<div class="wall-month-chip has-dates" data-month-chip=""><span><time>6 PM</time> <time class="wall-month-dates">25 Nov–3 Dec</time> Camp</span>');
  expect(tile).toContain('<time>25 Nov–3 Dec</time>Camp');
  const first = dayCard('2026-11-25', data, null, Date.parse('2026-11-25T18:00:00Z'), false);
  expect(first.rows[0]!.next).toBe(true);
  const sheet = renderToStaticMarkup(createElement(WallDaySheet, { card: first, mark: 'DAD', onClose: () => undefined }));
  expect(sheet).toContain('<small>Next up · 25 Nov–3 Dec</small>');
  // On a tile it is listed after the day's own events on every day it covers, so its wider line folds first and
  // never pushes one of them out; the day's own keep their start-time order. The open day lists it by its start.
  const busy = answer('2026-11', [camp, ev('m', '2026-12-03', '08:00', 'Piano lessons'), ev('n', '2026-11-29', '07:00', 'Grocery run'), ev('o', '2026-11-25', '19:00', 'Small group')]);
  const titles = (day: string) => cells(model(busy)).find((c) => c.day === day)!.chips.map((c) => c.title);
  expect([titles('2026-11-25'), titles('2026-11-29'), titles('2026-12-03')]).toEqual([['Small group', 'Camp'], ['Grocery run', 'Camp'], ['Piano lessons', 'Camp']]);
  expect(dayCard('2026-12-03', busy, null, NOW, false).rows.map((r) => r.title)).toEqual(['Camp', 'Piano lessons']);
  // Shorter than a week, a timed event reads exactly as before: no dates anywhere.
  const short = { ...ev('r', '2026-11-23', '18:00', 'Retreat', 'family', 39), days: ['2026-11-23', '2026-11-24', '2026-11-25'] };
  const shortData = answer('2026-11', [short]);
  expect(cells(model(shortData)).filter((c) => c.chips.length).map((c) => [c.chips[0]!.time, c.chips[0]!.dates])).toEqual([['6 PM', null], ['All day', null], ['till 9 AM', null]]);
  expect(dayCard('2026-11-24', shortData, null, NOW, false).rows.map((r) => [r.time, r.nth, r.span])).toEqual([['All day', 'Day 2 of 3', null]]);
});

test('contract: the client and server month shapes are the same in both directions', () => {
  expect(sameMonth).toBe(true);
  expect(sameEvent).toBe(true);
});
