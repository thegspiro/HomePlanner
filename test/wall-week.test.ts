/**
 * THE DAY's Week page on the kitchen wall (run ISA wall-kit F2,
 * ISC-20 to ISC-29, ISC-104; approved mockup beats-2-week.html). Every name,
 * place and title here is made up.
 *
 *   route   the calendar's login-free week read: LAN only, mirrored days only, places
 *           as the Today block carries them, and it writes nothing
 *   blocks  seven columns, each event a block from its real start to its real end
 *   overlap side by side, then "+N more": drawn plus counted is every event
 *   now     the line at the current time, on today's column
 *   today   the word TODAY on today's column
 *   all day one bar per event across its days, in the band above the hours
 *   outside an event outside the hours named on its day, never dropped
 *   moving  the week before, the week after, back to this week
 *   carries each block its faces; each day its weather and its dinner
 *   cannot  a failed or stale read says so in words
 *   sheet   an event opened large, closed in one tap
 *   short   every block at least 64 px tall with its time on it
 *
 * The page's layout in the face the wall draws is measured in real Chrome
 * (evidence/beats-week.ts), not here.
 */
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarEvent, CalendarFeed, WallPerson } from '../client/src/api.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import {
  addDays,
  MONTH_CLOCK_MS,
} from '../client/src/wall/views/month.ts';
import { createApp } from '../server/app.ts';
import { rid } from '../server/lib/ids.ts';
import { seedFeeds } from '../server/modules/calendar/feeds.ts';
import * as serverWeek from '../server/modules/calendar/week.ts';
import { seedUsers } from '../server/seed.ts';
import {
  BLOCK_GAP,
  BLOCK_MIN,
  buildWeek,
  clockWords,
  createWeekReader,
  DAY_FROM,
  DAY_TO,
  eventFacts,
  houseMinutes,
  layoutDay,
  moveWeek,
  rangeClock,
  shortClock,
  splitWeek,
  thisWeekFrom,
  WEEK_BAR_LANES,
  weekDayCard,
  weekOf,
  weekTitle,
  whoseWeek,
  type Placed,
  type WallCalendarWeek,
} from '../client/src/wall/views/week/week.ts';
import { createWeekStore, WEEK_START, weekStore } from '../client/src/wall/views/week/state.ts';
import { WallDaySheet } from '../client/src/wall/views/WallMonth.tsx';
import { lineTitle, openShown, READY as WEEK_READY, WallWeek, WallWeekNav, weekGeometry, WeekEventSheet } from '../client/src/wall/views/week/WallWeek.tsx';
import { PANEL_POLL_MS } from '../client/src/wall/home/reader.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const CSS = () => source('client/src/wall/views/week/wall-week.css');

/** Tuesday 24 November 2026, 2:34 PM in the house's zone (CST, UTC-6). */
const NOW = Date.parse('2026-11-24T20:34:00Z');
const ZONE = 'America/Chicago';

// ── client fixtures ──

const person = (id: string, name: string, face: string | null = null): WallPerson => ({ id, name, names: [name], face });
const PAPA = person('u-papa', 'Papa', '/api/panel/m/pensieve/face/u-papa?v=1');
const ALMA = person('u-alma', 'Alma');
const BEA = person('u-bea', 'Beatrix');
const CORA = person('u-cora', 'Cora');
const PEOPLE = [PAPA, ALMA, BEA, CORA];

const iso = (day: string, hm: string) => { const [h, m] = hm.split(':').map(Number); return new Date(Date.parse(`${day}T00:00:00Z`) + ((h! + 6) * 60 + (m ?? 0)) * 60_000).toISOString(); };
let seq = 0;
function timed(day: string, start: string, end: string, title: string, feed: 'family' | 'work' = 'family', location: string | null = null, endDay = day): CalendarEvent {
  seq += 1;
  const days: string[] = [];
  for (let d = day; d <= endDay; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) days.push(d);
  return { id: `${feed}:e${seq}`, feed, title, location, all_day: false, start: iso(day, start), end: iso(endDay, end), start_date: null, end_date: null, days, start_label: null, end_label: null };
}
function allDay(first: string, endExclusive: string, title: string): CalendarEvent {
  seq += 1;
  const days: string[] = [];
  for (let d = first; d < endExclusive; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) days.push(d);
  return { id: `family:a${seq}`, feed: 'family', title, location: 'Home', all_day: true, start: null, end: null, start_date: first, end_date: endExclusive, days, start_label: null, end_label: null };
}
const feed = (id: 'family' | 'work', extra: Partial<CalendarFeed> = {}): CalendarFeed => ({
  id, label: id === 'family' ? 'Family' : 'Papa · work', person: id === 'work' ? { id: 'u-papa', name: 'Papa' } : null,
  kind: id === 'work' ? 'work' : 'house', color: null, people: id === 'work' ? [{ id: 'u-papa', name: 'Papa' }] : [],
  state: 'connected', account_email: null, last_synced_at: new Date(NOW - 3 * 60_000).toISOString(), last_error: null, stale: false, ...extra,
});
function week(events: CalendarEvent[], extra: Partial<WallCalendarWeek> = {}): WallCalendarWeek {
  return {
    from: '2026-11-22', to: '2026-11-28', today: '2026-11-24', now: new Date(NOW).toISOString(), tz: ZONE,
    kept: { from: '2026-10-25', to: '2027-01-23' }, events, work_label: 'Papa', synced_at: new Date(NOW - 3 * 60_000).toISOString(),
    stale: false, feeds: [feed('family'), feed('work')], ...extra,
  };
}
const model = (events: CalendarEvent[], opts: { failed?: boolean; person?: string | null; data?: Partial<WallCalendarWeek> | null; now?: number } = {}) =>
  buildWeek({ from: '2026-11-22', data: opts.data === null ? null : week(events, opts.data ?? {}), now: opts.now ?? NOW, failed: opts.failed ?? false, person: opts.person ?? null, people: PEOPLE });
const withFaces = (node: ReactNode, people: WallPerson[] = PEOPLE) => renderToStaticMarkup(createElement(WallFacesProvider, { people, children: node }));

/** A geometry: 1 px per minute from 9 AM, so every number is a minute. */
const Y = (minutes: number) => minutes - DAY_FROM;
const words = (h = 40) => () => h;

function overlaps(blocks: Placed[], halfW = 100): string[] {
  const rect = (b: Placed) => ({ l: b.lanes === 2 && b.lane === 1 ? halfW : 0, r: b.lanes === 2 && b.lane === 0 ? halfW : 2 * halfW, t: b.top, b: b.top + b.height });
  const hits: string[] = [];
  for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
    const a = rect(blocks[i]!), c = rect(blocks[j]!);
    if (a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b) hits.push(`${i}x${j}`);
  }
  return hits;
}

// ── the server ──

const ENV = ['BURROW_CAL_CLIENT_ID', 'BURROW_CAL_CLIENT_SECRET', 'BURROW_CAL_FAMILY_REFRESH_TOKEN', 'BURROW_CAL_FAMILY_CALENDAR_ID', 'BURROW_CAL_WORK_REFRESH_TOKEN', 'BURROW_CAL_WORK_CALENDAR_ID', 'BURROW_CAL_WORK_PERSON', 'BURROW_CAL_WORK_LABEL'] as const;
let tmp: string;
const saved = new Map<string, string | undefined>();
type App = ReturnType<typeof createApp>;
function freshApp(): App {
  const app = createApp(join(tmp, `${rid('wall-week')}.sqlite`));
  seedUsers(app.db);
  seedFeeds(app.db, NOW);
  app.db.query(`UPDATE calendar_feeds SET state = 'connected', last_synced_at = ?`).run(new Date(NOW - 3 * 60_000).toISOString());
  return app;
}
function row(app: App, id: string, title: string, day: string, hour: number, location: string | null = null) {
  const start = Date.parse(`${day}T${String(hour + 6).padStart(2, '0')}:00:00Z`);
  app.db.query(`INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at) VALUES (?, 'family', ?, ?, 0, ?, ?, NULL, NULL, ?)`)
    .run(`family:${id}`, title, location, start, start + 3_600_000, new Date(NOW).toISOString());
}
const get = (app: App, query = '', headers: Record<string, string> = {}) => app.fetch(new Request(`http://burrow.local/api/panel/m/calendar/week${query}`, { headers }), '192.0.2.42');

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-week-'));
  for (const name of [...ENV, 'BURROW_TZ']) saved.set(name, process.env[name]);
  for (const name of ENV) delete process.env[name];
  process.env.BURROW_TZ = ZONE;
});
afterEach(() => { setSystemTime(); });
afterAll(() => {
  setSystemTime();
  for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  rmSync(tmp, { recursive: true, force: true });
});

describe('route: the wall reads a week, on the LAN only', () => {
  test('route: seven days from the first asked, each event with its place, as the Today block carries it', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    row(app, 'a', 'Piano at the music school', '2026-11-24', 16, 'Music school');
    row(app, 'b', 'Saturday swim', '2026-11-28', 9, 'The pool');
    row(app, 'c', 'Next Sunday thing', '2026-11-29', 9);
    const res = await get(app, '?from=2026-11-22');
    expect(res.status).toBe(200);
    const body = (await res.json()) as serverWeek.WallCalendarWeek;
    expect(serverWeek.READY).toBe(true);
    expect([body.from, body.to, body.today]).toEqual(['2026-11-22', '2026-11-28', '2026-11-24']);
    expect(body.events.map((e) => [e.title, e.location])).toEqual([['Piano at the music school', 'Music school'], ['Saturday swim', 'The pool']]);
    expect(Object.keys(body).sort()).toEqual(['events', 'feeds', 'from', 'kept', 'now', 'stale', 'synced_at', 'to', 'today', 'tz', 'work_label']);
    // The Today block carries the same event field for field, place included.
    const panel = (await (await app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json()) as { blocks: { calendar: { events: Record<string, unknown>[]; feeds: unknown } } };
    const today = panel.blocks.calendar.events.find((e) => e.title === 'Piano at the music school')!;
    expect(today).toBeDefined();
    const twin = body.events.find((e) => e.title === 'Piano at the music school') as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(twin)) expect(value).toEqual(today[key]);
    expect(body.feeds).toEqual(panel.blocks.calendar.feeds as serverWeek.WallCalendarWeek['feeds']);
    app.db.close();
  });

  test('route: a request that came through the public door is refused with 404', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    row(app, 'a', 'Piano at the music school', '2026-11-24', 16, 'Music school');
    const res = await get(app, '?from=2026-11-22', { 'cf-connecting-ip': '203.0.113.9' });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Piano');
    app.db.close();
  });

  test('route: no first day is this Sunday; a malformed or too-late one is a 400; other methods are 404', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    expect(((await (await get(app)).json()) as serverWeek.WallCalendarWeek).from).toBe('2026-11-22');
    expect((await get(app, '?from=2026-02-30')).status).toBe(400);
    expect((await get(app, '?from=next-week')).status).toBe(400);
    expect((await get(app, '?from=9999-12-26')).status).toBe(400);
    expect((await get(app, '?from=9999-12-25')).status).toBe(200);
    expect((await app.fetch(new Request('http://burrow.local/api/panel/m/calendar/week', { method: 'POST' }), '192.0.2.42')).status).toBe(404);
    expect(serverWeek.sundayOf('2026-11-24')).toBe('2026-11-22');
    app.db.close();
  });

  test('route: only mirrored days are asked of the database, and reading writes nothing, even with no feed rows', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    row(app, 'old', 'Long ago', '2026-09-10', 9);
    const before = (await (await get(app, '?from=2026-09-06')).json()) as serverWeek.WallCalendarWeek;
    expect(before.events).toEqual([]);
    expect(before.kept).toEqual({ from: '2026-10-25', to: '2027-01-23' });
    app.db.close();
    const bare = createApp(join(tmp, `${rid('wall-week-bare')}.sqlite`));
    seedUsers(bare.db);
    const changes = () => bare.db.query<{ n: number }, []>('SELECT total_changes() AS n').get()!.n;
    const at = changes();
    const body = (await (await get(bare, '?from=2026-11-22')).json()) as serverWeek.WallCalendarWeek;
    expect(body.feeds.map((f) => f.state)).toEqual(['not_connected', 'not_connected']);
    expect(changes()).toBe(at);
    expect(bare.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_feeds').get()!.n).toBe(0);
    bare.db.close();
  });

  test('contract: the client and server week shapes are the same in both directions', () => {
    const a: serverWeek.WallCalendarWeek = week([]);
    const b: WallCalendarWeek = a;
    expect(b.from).toBe('2026-11-22');
  });
});

describe('blocks: seven days as columns, each event from its start to its end (ISC-20)', () => {
  test('blocks: the week is Sunday to Saturday, and a block\'s top and height come from its real start and end', () => {
    const m = model([timed('2026-11-24', '10:00', '12:00', 'Hang the lights'), timed('2026-11-25', '13:30', '15:00', 'Bake the pies')]);
    expect(m.days.map((d) => `${d.name} ${d.date}`)).toEqual(['SUN 22', 'MON 23', 'TUE 24', 'WED 25', 'THU 26', 'FRI 27', 'SAT 28']);
    expect(m.timed.map((list) => list.length)).toEqual([0, 0, 1, 1, 0, 0, 0]);
    expect([m.hours.from, m.hours.to]).toEqual([DAY_FROM, DAY_TO]);
    const [block] = layoutDay({ items: [{ id: 'x', start: 600, end: 720 }], y: Y, bottom: 9999, wordsHeight: words(), moreHeight: words(64) });
    expect(block).toMatchObject({ kind: 'event', top: 60, realTop: 60, realHeight: 120, height: 120 - BLOCK_GAP, lanes: 1 });
    // The page's geometry: every hour the same height, and minutes map to px in order.
    const geo = weekGeometry(m, 1832, 910);
    expect(geo.y(DAY_FROM)).toBe(geo.gridTop);
    expect(Math.round(geo.y(DAY_TO))).toBe(Math.round(geo.gridBottom));
    expect(geo.y(660) - geo.y(600)).toBeCloseTo(geo.y(720) - geo.y(660), 6);
    expect(geo.colX(6) + geo.colW).toBeCloseTo(1832, 6);
  });
});

describe('overlap: side by side, then "+N more" (ISC-21)', () => {
  test('overlap: two at once sit side by side; a third joins "+N more"; drawn plus counted is every event and nothing overlaps', () => {
    const items = [
      { id: 'a', start: 780, end: 840 }, { id: 'b', start: 780, end: 810 }, { id: 'c', start: 795, end: 825 },
      { id: 'd', start: 800, end: 830 }, { id: 'e', start: 900, end: 960 },
    ];
    const out = layoutDay({ items, y: Y, bottom: 9999, wordsHeight: words(), moreHeight: words(64) });
    const drawn = out.filter((b) => b.kind === 'event').map((b) => (b as { id: string }).id);
    const counted = out.flatMap((b) => (b.kind === 'more' ? b.ids : []));
    expect([...drawn, ...counted].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(out.filter((b) => b.kind === 'event' && b.lanes === 2).length).toBeGreaterThanOrEqual(2);
    expect(counted.length).toBeGreaterThan(0);
    expect(out.find((b) => b.kind === 'more')).toMatchObject({ start: 795 });
    expect(overlaps(out)).toEqual([]);
  });

  test('overlap: a thirteen-event day never overlaps, and every event is drawn or counted', () => {
    const starts = [540, 540, 645, 660, 765, 780, 795, 870, 900, 1005, 1035, 1140];
    const items = starts.map((start, i) => ({ id: `e${i}`, start, end: start + (i % 3 === 0 ? 15 : 60) }));
    const out = layoutDay({ items, y: Y, bottom: 9999, wordsHeight: words(56), moreHeight: words(70) });
    const all = out.flatMap((b) => (b.kind === 'more' ? b.ids : [b.id]));
    expect(all.sort()).toEqual(items.map((i) => i.id).sort());
    expect(overlaps(out)).toEqual([]);
  });
});

describe('now: a line at the current time on today\'s column (ISC-22)', () => {
  test('now line: it sits at the minute now on today\'s column, and the door\'s clock refreshes it within 60 s', () => {
    const m = model([]);
    expect(m.now).toEqual({ column: 2, minutes: 14 * 60 + 34 });
    // To the second: the line stands where now is, not at the last whole minute.
    expect(model([], { now: NOW + 45_000 }).now!.minutes).toBe(14 * 60 + 34.75);
    expect(model([], { now: NOW + 60_000 }).now!.minutes).toBe(14 * 60 + 35);
    // WallDayDoor ticks its `now` every MONTH_CLOCK_MS (startMonthClock), which the page draws the line from.
    expect(MONTH_CLOCK_MS).toBeLessThanOrEqual(60_000);
    expect(source('client/src/wall/views/WallDayDoor.tsx')).toContain('<WallWeek panel={panel} now={now} visible={page === \'week\'} />');
    // The hours reach to cover now when the week needs them (7 AM to 10 PM), and there is no line outside them.
    const evening = model([], { now: Date.parse('2026-11-25T03:10:00Z') });
    expect(evening.now).toEqual({ column: 2, minutes: 21 * 60 + 10 });
    expect(evening.hours.to).toBeGreaterThanOrEqual(22 * 60);
    expect(model([], { now: Date.parse('2026-11-25T05:30:00Z') }).now).toBeNull();
    // Another week holds no line.
    expect(buildWeek({ from: '2026-11-29', data: null, now: NOW, failed: false, person: null, people: PEOPLE }).now).toBeNull();
  });
});

describe('today: today\'s column says TODAY (ISC-23)', () => {
  test('today: the word TODAY, not its ring alone', () => {
    const html = withFaces(createElement(WallWeek, { panel: { today: '', blocks: {} } as unknown as WallPanel, now: NOW, visible: true }));
    expect(html.match(/>TODAY</g)).toHaveLength(1);
    expect(html).toMatch(/data-week-head="2026-11-24"[^>]*aria-label="TUE 24, today/);
    expect(model([]).days.filter((d) => d.today).map((d) => d.day)).toEqual(['2026-11-24']);
  });
});

describe('all day: one bar per event across its days (ISC-24)', () => {
  test('all day: an all-day event and a several-day one each lie once across the days they cover, in lanes', () => {
    const m = model([allDay('2026-11-26', '2026-11-27', 'Thanksgiving'), allDay('2026-11-27', '2026-11-30', 'Cousins sleepover'), allDay('2026-11-26', '2026-11-28', 'Grandparents visit')]);
    const bars = m.bars.map((b) => [b.title, b.from, b.to, b.lane, b.endsHere]);
    expect(bars).toEqual([['Grandparents visit', 4, 5, 0, true], ['Thanksgiving', 4, 4, 1, true], ['Cousins sleepover', 5, 6, 1, false]]);
    expect(m.lanes).toBe(2);
    expect(m.bars.find((b) => b.title === 'Cousins sleepover')!.range).toBe('Fri–Sun');
    // A timed event over three days or more is a bar too, never a block per day.
    const long = model([timed('2026-11-23', '18:00', '10:00', 'Camp', 'family', null, '2026-11-26')]);
    expect(long.bars.map((b) => [b.title, b.from, b.to])).toEqual([['Camp', 1, 4]]);
    expect(long.timed.flat()).toEqual([]);
  });
});

describe('outside: an event outside the hours is named on its day (ISC-25)', () => {
  test('outside hours: before 7 AM in an earlier line, after 10 PM in a later line, none dropped', () => {
    const events = [
      timed('2026-11-26', '6:30', '7:00', 'Turkey in: Papa'), timed('2026-11-26', '6:00', '6:15', 'Feed the dog'),
      timed('2026-11-24', '21:30', '23:00', 'Movie'), timed('2026-11-24', '10:00', '11:00', 'Library'),
      timed('2026-11-27', '23:30', '0:30', 'Late drive', 'family', null, '2026-11-28'),
    ];
    const m = model(events);
    expect(m.earlier[4]).toMatchObject({ more: 1 });
    expect(m.earlier[4]!.first.event.title).toBe('Feed the dog');
    expect(m.later[2]!.first.event.title).toBe('Movie');
    expect(m.later[5]!.first.event.title).toBe('Late drive');
    expect(m.earlier[6]!.first.event.title).toBe('Late drive');
    const named = [...m.timed.flat().map((p) => p.id), ...m.earlier.flatMap((l) => l?.ids ?? []), ...m.later.flatMap((l) => l?.ids ?? [])];
    for (const event of events) expect(named).toContain(event.id);
    expect(lineTitle('Turkey in: Papa')).toBe('Turkey in');
    expect(lineTitle('Movie')).toBe('Movie');
  });
});

describe('moving: the week before, the week after, back to this week (ISC-26)', () => {
  test('moving: one step a week either way, and the title says the week in words', () => {
    expect(weekOf('2026-11-24')).toBe('2026-11-22');
    expect(thisWeekFrom(NOW)).toBe('2026-11-22');
    expect(moveWeek('2026-11-22', -1)).toBe('2026-11-15');
    expect(moveWeek('2026-11-22', 1)).toBe('2026-11-29');
    expect(weekTitle('2026-11-22')).toBe('Nov 22 – 28');
    expect(weekTitle('2026-11-29')).toBe('Nov 29 – Dec 5');
    const m = model([]);
    expect([m.prev, m.next, m.thisWeek]).toEqual(['Nov 15', 'Nov 29', true]);
    const store = createWeekStore();
    store.set({ offset: 2, person: 'u-alma' });
    expect(store.get()).toEqual({ offset: 2, person: 'u-alma' });
    store.set({ offset: 0 });
    expect(store.get().offset).toBe(0);
    // The bar's controls: before, this week (the title), after.
    setSystemTime(new Date(NOW));
    try {
      const nav = withFaces(createElement(WallWeekNav));
      expect(nav).toMatch(/data-week-move="-1" aria-label="The week before: Nov 15"/);
      expect(nav).toMatch(/data-week-move="1" aria-label="The week after: Nov 29"/);
      expect(nav).toContain('data-week-title=""');
    } finally {
      setSystemTime();
    }
  });
});

describe('carries: each block its faces, each day its weather and its dinner (ISC-27)', () => {
  const panel = (withDays: boolean) => ({
    today: '',
    blocks: {
      map: withDays ? { weather: { now: null, forecast: [{ day: '2026-11-25', condition: 'rainy', high: 54, low: 45 }], forecast_at: new Date(NOW - 20 * 60_000).toISOString() } } : undefined,
      grocery: withDays ? { needs: 0, dinner: [{ day: '2026-11-25', dish: 'Pancakes' }] } : undefined,
    },
  }) as unknown as WallPanel;

  test('day carries: a day with a forecast and a dinner draws both; a day with neither draws neither', () => {
    const html = withFaces(createElement(WallWeek, { panel: panel(true), now: NOW, visible: true }));
    const wed = html.slice(html.indexOf('data-week-head="2026-11-25"'), html.indexOf('data-week-head="2026-11-26"'));
    expect(wed).toContain('class="wall-dwx" data-size="week" data-on="card"');
    expect(wed).toContain('data-dinner="2026-11-25"');
    expect(wed).toContain('Pancakes');
    const thu = html.slice(html.indexOf('data-week-head="2026-11-26"'), html.indexOf('data-week-head="2026-11-27"'));
    expect(thu).not.toContain('wall-dwx');
    expect(thu).not.toContain('data-dinner');
    // A day gone by says so in words instead of a forecast.
    const sun = html.slice(html.indexOf('data-week-head="2026-11-22"'), html.indexOf('data-week-head="2026-11-23"'));
    expect(sun).toContain('<em>gone by</em>');
    const none = withFaces(createElement(WallWeek, { panel: panel(false), now: NOW, visible: true }));
    expect(none).not.toContain('wall-dwx');
    expect(none).not.toContain('data-dinner');
  });

  test('day carries: each block wears its event\'s faces, a work event its person\'s first', () => {
    const m = model([timed('2026-11-24', '16:30', '17:30', 'Piano: Beatrix, Cora'), timed('2026-11-24', '11:00', '11:30', 'Sponsor call', 'work'), timed('2026-11-24', '13:00', '14:00', 'Bake the pies')]);
    const faces = Object.fromEntries(m.timed[2]!.map((p) => [p.event.title, p.faces]));
    expect(faces['Piano: Beatrix, Cora']).toEqual({ kind: 'people', ids: ['u-bea', 'u-cora'] });
    expect(faces['Sponsor call']).toEqual({ kind: 'people', ids: ['u-papa'] });
    expect(faces['Bake the pies']).toEqual({ kind: 'family' });
    expect(source('client/src/wall/views/week/WallWeek.tsx')).toContain('<EventRings faces={part.faces} size="tiny" />');
  });
});

describe('cannot tell: a failed or stale read says so in words (ISC-28)', () => {
  test('cannot tell: no answer and a failed read is said over the week, never an empty week', () => {
    const m = model([], { data: null, failed: true });
    expect(m.cover?.title).toBe('The family calendar could not be read');
    expect(m.cover?.body).toContain('An empty week here does not mean a free one');
    expect(m.corner).toEqual({ warn: true, lines: ['not read', 'yet'] });
  });

  test('cannot tell: a held week whose newest read failed says since when; empty, it is covered in words', () => {
    const held = model([timed('2026-11-24', '10:00', '11:00', 'Library')], { failed: true });
    expect(held.cover).toBeNull();
    expect(held.corner.warn).toBe(true);
    expect(held.corner.lines[0]).toBe('not read');
    expect(held.corner.lines[1]).toMatch(/^since 2:31$/);
    const empty = model([], { failed: true });
    expect(empty.cover?.title).toBe('The family calendar could not be read');
    expect(empty.cover?.since).toBe('2:31 PM');
  });

  test('cannot tell: a stale feed says when it was last read; nothing connected says so; fresh says up to date', () => {
    const stale = model([], { data: { feeds: [feed('family', { stale: true, last_synced_at: new Date(NOW - 3 * 3_600_000).toISOString() })], synced_at: new Date(NOW - 3 * 3_600_000).toISOString() } });
    expect(stale.corner).toEqual({ warn: true, lines: ['last read', '11:34 AM'] });
    expect(stale.cover?.title).toBe('The family calendar could not be read');
    const none = model([], { data: { feeds: [feed('family', { state: 'not_connected' }), feed('work', { state: 'not_connected' })] } });
    expect(none.cover?.title).toBe('The calendar is not connected yet');
    const fresh = model([]);
    expect(fresh.corner).toEqual({ warn: false, lines: ['2:31', 'calendar', 'up to date'] });
    expect(fresh.cover).toBeNull();
  });

  test('cannot tell: the reader keeps what it held through a failed read, and reads again on the wall\'s cadence', async () => {
    const applied: string[] = [], failed: string[] = [];
    let answer: unknown = week([]);
    const reader = createWeekReader({ load: async () => answer, apply: (from) => applied.push(from), fail: (from) => failed.push(from), timeoutMs: 50 });
    await reader.read('2026-11-22');
    answer = { from: '2026-11-29' };
    await reader.read('2026-11-22');
    expect([applied, failed]).toEqual([['2026-11-22'], ['2026-11-22']]);
    const timers: [() => void, number][] = [];
    const stop = reader.start(() => '2026-11-22', (run, ms) => { timers.push([run, ms]); return timers.length; }, () => undefined);
    expect(timers[0]![1]).toBe(PANEL_POLL_MS);
    stop();
  });
});

describe('sheet: an event opened large, closed in one tap (ISC-29)', () => {
  test('event sheet: its title, when, where and people, at 32 px or larger, and one CLOSE', () => {
    const event = timed('2026-11-25', '15:30', '16:30', "Fern's checkup with Papa", 'family', "Dr. Lane's office, Elm Street");
    const m = model([event]);
    const html = withFaces(createElement(WeekEventSheet, { model: m, data: week([event]), id: event.id, day: '2026-11-25', now: NOW, people: PEOPLE, weather: undefined, dinner: [{ day: '2026-11-25', dish: 'Pancakes' }], onClose: () => {} }));
    expect(html).toContain(`<h2>Fern&#x27;s checkup with Papa</h2>`);
    expect(html).toContain('Tomorrow, 3:30 PM to 4:30 PM');
    expect(html).toContain('1 hour');
    expect(html).toContain('Dr. Lane&#x27;s office, Elm Street');
    expect(html).toContain('<span>Papa</span>');
    expect(html.match(/data-week-close=""/g)).toHaveLength(1);
    expect(html).toContain('data-dinner="2026-11-25"');
    expect(eventFacts(event, '2026-11-25', '2026-11-24', ZONE, 'Papa')).toMatchObject({ calendar: 'Family calendar', where: "Dr. Lane's office, Elm Street" });
    const rules = CSS().replace(/\/\*[\s\S]*?\*\//g, '');
    const size = (selector: string) => Number(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{[^}]*font-size: (\\d+)px`).exec(rules)?.[1]);
    expect(size('.wall-week-shead h2')).toBe(66);
    expect(size('.wall-week-shead h2.is-longer')).toBeGreaterThanOrEqual(32);
    expect(size('.wall-week-facts > div')).toBe(40);
    expect(size('.wall-week-whoone > span:last-child')).toBe(36);
    expect(size('.wall-week-sfoot .wall-day-dinner')).toBeGreaterThanOrEqual(32);
    // Closing is one tap: the CLOSE button, or anywhere beside the card.
    const page = source('client/src/wall/views/week/WallWeek.tsx');
    expect(page).toContain('data-week-scrim="" data-no-press="" aria-label="Close this event" tabIndex={-1} onClick={onClose}');
    expect(page).toContain('data-week-close="" aria-label="Close this event" autoFocus onClick={onClose}');
  });

  test('a long place stops at two lines, so the people and the foot under it stay on the card (#21)', () => {
    const where = 'The Fellowship Hall behind the old red brick church, 1400 North Main Street, past the second traffic light, Springfield';
    const event = timed('2026-11-25', '15:30', '16:30', 'Choir practice', 'family', where);
    const html = withFaces(createElement(WeekEventSheet, { model: model([event]), data: week([event]), id: event.id, day: '2026-11-25', now: NOW, people: PEOPLE, weather: undefined, dinner: [{ day: '2026-11-25', dish: 'Pancakes' }], onClose: () => {} }));
    expect(html).toContain(`<span class="wall-week-where">${where}</span>`);
    const rules = CSS().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rules).toMatch(/\.wall-week-where \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden;/);
  });

  test('an opened event that leaves the refreshed week closes, so nothing is left covering the page (#20)', () => {
    const stays = timed('2026-11-25', '15:30', '16:30', 'Bake the pies');
    const gone = timed('2026-11-26', '10:00', '11:00', 'Moved in Google');
    const open = { kind: 'event' as const, id: gone.id, day: '2026-11-26' };
    expect(openShown(open, model([stays, gone]), week([stays, gone]))).toBe(open);
    expect(openShown(open, model([stays]), week([stays]))).toBeNull();
    expect(openShown(open, model([], { data: null }), null)).toBeNull();
    const day = { kind: 'day' as const, day: '2026-11-26' };
    expect(openShown(day, model([stays]), week([stays]))).toBe(day);
    expect(openShown(null, model([stays]), week([stays]))).toBeNull();
    // The page draws and covers only what is shown, and clears what it can no longer show.
    const page = source('client/src/wall/views/week/WallWeek.tsx');
    expect(page).toContain('const sheet = openShown(open, model, read.data);');
    expect(page).toContain('useEffect(() => { if (open && !sheet) setOpen(null); }, [open, sheet]);');
    expect(page).toContain('{sheet ? (');
    expect(page).toContain('}, [sheet]);');
  });

  test('event sheet: the day list is the Month page\'s card, with the person filter in words', () => {
    const events = [timed('2026-11-25', '13:30', '15:30', 'Bake the pies'), timed('2026-11-25', '9:00', '9:15', 'Team standup', 'work'), timed('2026-11-25', '16:00', '17:00', "Alma's choir")];
    const m = model(events, { person: 'u-bea' });
    const card = weekDayCard('2026-11-25', m, week(events), NOW, 'u-bea', PEOPLE);
    expect(card.rows.map((r) => [r.time, r.title])).toEqual([['1:30 PM', 'Bake the pies']]);
    expect(card.sub).toBe('1 thing · Beatrix and the whole family');
    // Everyone's day lists the work event, wearing its person's face (found in the pixels: it wore the family's).
    const all = weekDayCard('2026-11-25', model(events), week(events), NOW, null, PEOPLE);
    expect(all.rows.map((r) => r.title)).toEqual(['Team standup', 'Bake the pies', "Alma's choir"]);
    expect(all.workPerson).toBe('u-papa');
    const sheet = withFaces(createElement(WallDaySheet, { card: all, mark: 'PAPA', onClose: () => {} }));
    expect(sheet).toMatch(/Team standup<\/b><span class="wall-month-row-faces"><span class="wall-faces" data-event-faces="u-papa"/);
  });
});

describe('short: every block at least 64 px tall with its time on it (ISC-104)', () => {
  test('short events: 5, 15 and 30 minute events are 64 px or more, and each block\'s words carry its time', () => {
    for (const minutes of [5, 15, 30]) {
      const [block] = layoutDay({ items: [{ id: 'x', start: 600, end: 600 + minutes }], y: Y, bottom: 9999, wordsHeight: words(20), moreHeight: words(20) });
      expect(block!.height).toBeGreaterThanOrEqual(BLOCK_MIN);
      expect(block!.kind === 'event' ? block!.realHeight : NaN).toBe(minutes);
    }
    expect(BLOCK_MIN).toBe(64);
    expect(rangeClock(600, 615)).toBe('10–10:15 AM');
    expect(rangeClock(660, 720)).toBe('11 AM–12 PM');
    expect(shortClock(540)).toBe('9:00');
    expect(clockWords(1290)).toBe('9:30 PM');
    const page = source('client/src/wall/views/week/WallWeek.tsx');
    expect(page).toContain('<time>{shortClock(part.start)}</time>');
    expect(page).toContain('<time>{rangeClock(part.start, part.end)}</time>');
    // A late block is moved up to stay on the paper, never shortened.
    const [late] = layoutDay({ items: [{ id: 'z', start: 1195, end: 1200 }], y: Y, bottom: 660, wordsHeight: words(20), moreHeight: words(20) });
    expect(late!.height).toBe(BLOCK_MIN);
    expect(late!.top + late!.height).toBeLessThanOrEqual(660);
  });

  test('late blocks moved up to stay on the paper stack above each other, never over one (#18)', () => {
    // Two full-width events close to the grid's last hour: the second is moved up, and the first above it.
    const two = layoutDay({ items: [{ id: 'a', start: 1100, end: 1105 }, { id: 'b', start: 1170, end: 1175 }], y: Y, bottom: 660, wordsHeight: words(20), moreHeight: words(20) });
    expect(two.map((b) => b.lanes)).toEqual([1, 1]);
    expect(overlaps(two)).toEqual([]);
    for (const b of two) expect(b.top + b.height).toBeLessThanOrEqual(660);
    expect(two[0]!.top + two[0]!.height + BLOCK_GAP).toBeLessThanOrEqual(two[1]!.top);
    // Side by side, then one full-width after: each lane keeps its order.
    const mixed = layoutDay({ items: [{ id: 'c', start: 1100, end: 1160 }, { id: 'd', start: 1110, end: 1120 }, { id: 'e', start: 1190, end: 1195 }], y: Y, bottom: 660, wordsHeight: words(20), moreHeight: words(20) });
    expect(overlaps(mixed)).toEqual([]);
    for (const b of mixed) expect(b.top + b.height).toBeLessThanOrEqual(660);
    // A day nowhere near the bottom is laid out exactly as before.
    const early = layoutDay({ items: [{ id: 'f', start: 600, end: 660 }, { id: 'g', start: 670, end: 680 }, { id: 'h', start: 690, end: 760 }], y: Y, bottom: 9999, wordsHeight: words(20), moreHeight: words(20) });
    expect(early.map((b) => [b.top, b.height])).toEqual([[60, 64], [130, 64], [150, 67]]);
  });
});

describe('the lane is on, and its page is the wall\'s own', () => {
  test('both READY flags are on, and the page keeps the wall\'s rules: tokens only, no colour moves, nothing under 20 px', () => {
    expect([WEEK_READY, serverWeek.READY]).toEqual([true, true]);
    const rules = CSS().replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rules.length).toBeGreaterThan(4000);
    expect(rules).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(rules).not.toMatch(/transition/);
    const sizes = [...rules.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(20);
    expect(sizes.filter((px) => px < 20)).toEqual([]);
    expect(rules).not.toMatch(/cycle|period|pms/i);
  });

  test('the store starts empty, and the page empties it when it is drawn and when it goes', () => {
    expect(weekStore.get()).toEqual(WEEK_START);
    const page = source('client/src/wall/views/week/WallWeek.tsx');
    expect(page).toContain('weekStore.reset();\n    return () => weekStore.reset();');
  });

  test('splitWeek and houseMinutes read clocks in the week\'s zone, across a day\'s turn', () => {
    expect(houseMinutes('2026-11-24T20:34:00Z', ZONE)).toEqual({ day: '2026-11-24', minutes: 874 });
    const late = timed('2026-11-27', '23:30', '0:30', 'Late drive', 'family', null, '2026-11-28');
    expect(splitWeek([late], '2026-11-22', ZONE).parts.map((p) => [p.day, p.start, p.end])).toEqual([['2026-11-27', 1410, 1440], ['2026-11-28', 0, 30]]);
    expect(whoseWeek(null, PEOPLE)).toBe("everyone's week");
    expect(whoseWeek('u-alma', PEOPLE)).toBe('Alma + family');
  });

  test('fall DST rollback timed events stay visible in splitWeek, count and day facts', () => {
    // Sunday 1 November 2026: 1:45 AM CDT (06:45Z) to 1:15 AM CST (07:15Z) is 30 real minutes across rollback.
    const dstEvent: CalendarEvent = {
      id: 'family:dst-1', feed: 'family', title: 'Early flight', location: null, all_day: false,
      start: '2026-11-01T06:45:00Z', end: '2026-11-01T07:15:00Z',
      start_date: null, end_date: null, days: ['2026-11-01'], start_label: '1:45 AM', end_label: '1:15 AM',
    };
    const m = buildWeek({
      from: '2026-11-01',
      data: week([dstEvent], { from: '2026-11-01', to: '2026-11-07', today: '2026-11-01' }),
      now: Date.parse('2026-11-01T18:00:00Z'),
      failed: false,
      person: null,
      people: PEOPLE,
    });
    expect(m.days[0]!.count).toBe(1);
    expect(m.earlier[0]?.first.event.id).toBe('family:dst-1');
    expect(m.earlier[0]!.first.end).toBeGreaterThan(m.earlier[0]!.first.start);
    expect(eventFacts(dstEvent, '2026-11-01', '2026-11-01', ZONE, 'Papa')).toMatchObject({
      when: 'Today, 1:45 AM to 1:15 AM',
      length: '30 minutes',
    });
  });

  test('all-day band height caps at WEEK_BAR_LANES, folds excess into "+N more" and preserves timed grid height', () => {
    expect(WEEK_BAR_LANES).toBe(3);
    const ten = Array.from({ length: 10 }, (_, i) => allDay('2026-11-24', '2026-11-26', `All day ${i + 1}`));
    const m = model(ten);
    expect(m.lanes).toBe(WEEK_BAR_LANES);
    expect(m.bars).toHaveLength(WEEK_BAR_LANES);
    expect(m.bandMore[2]).toMatchObject({ count: 7 });
    expect(m.bandMore[3]).toMatchObject({ count: 7 });
    expect(m.bandMore[1]).toBeNull();
    expect(m.days[2]!.count).toBe(10);
    const geo = weekGeometry(m, 1832, 910);
    expect(geo.gridBottom - geo.gridTop).toBeGreaterThan(450);
    const card = weekDayCard('2026-11-24', m, week(ten), NOW, null, PEOPLE);
    expect(card.rows).toHaveLength(10);
  });

  test('ISC-199 multi-week continuation bars, retention cutoff day labels, and moved open event sheet updates', async () => {
    // Ten-day all-day event spanning across two weeks: continuation bar in week 2 still shows its range.
    const days = Array.from({ length: 10 }, (_, i) => addDays('2026-11-18', i));
    const longEvent = allDay('2026-11-18', '2026-11-28', 'Grandma visit');
    longEvent.days = days;
    // Six-day event spanning across weeks into kept: continuation bar keeps range hidden.
    const shortMulti = allDay('2026-11-20', '2026-11-26', 'Short trip');

    // Retention straddle: Sun-Tue before kept.from ('2026-11-25'), Wed-Sat kept.
    const straddle = week([longEvent, shortMulti], { kept: { from: '2026-11-25', to: '2027-01-23' } });
    const m = buildWeek({ from: '2026-11-22', data: straddle, now: NOW, failed: false, person: null, people: PEOPLE });
    const unkeptCard = weekDayCard('2026-11-23', m, straddle, NOW, null, PEOPLE);
    expect(unkeptCard.sub).toBe('Not kept on the wall');
    expect(unkeptCard.none).toContain('25 November to 23 January');

    // Moved open event inside refreshed week updates header, weather and dinner to its new day.
    const beforeEv: CalendarEvent = { ...timed('2026-11-24', '14:00', '15:00', 'Piano moved'), id: 'family:move-1' };
    const afterEv: CalendarEvent = { ...timed('2026-11-26', '14:00', '15:00', 'Piano moved'), id: 'family:move-1' };
    const mAfter = model([afterEv]);
    const opened = { kind: 'event' as const, id: 'family:move-1', day: '2026-11-24' };
    const updatedOpen = openShown(opened, mAfter, week([afterEv]));
    expect(updatedOpen).toEqual({ kind: 'event', id: 'family:move-1', day: '2026-11-26' });
    const sheetHtml = withFaces(createElement(WeekEventSheet, {
      model: mAfter, data: week([afterEv]), id: 'family:move-1', day: '2026-11-24', now: NOW, people: PEOPLE,
      weather: { now: null, forecast: [{ day: '2026-11-26', condition: 'sunny', high: 65, low: 48 }], forecast_at: new Date(NOW).toISOString() },
      dinner: [{ day: '2026-11-24', dish: 'Tuesday stew' }, { day: '2026-11-26', dish: 'Thursday roast' }],
      onClose: () => {},
    }));
    expect(sheetHtml).toContain('Thursday 26 November');
    expect(sheetHtml).toContain('Thursday roast');
    expect(sheetHtml).not.toContain('Tuesday stew');
    expect(sheetHtml).toContain('high 65°');

    // Mount WallWeek with straddle week data to verify continuation range badge and unkept aria-label + bandMore chip.
    const dom = installTinyDom();
    const realFetch = globalThis.fetch;
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const ten = Array.from({ length: 3 }, (_, i) => allDay('2026-11-25', '2026-11-27', `Extra ${i + 1}`));
      const weekData = week([longEvent, shortMulti, ...ten], { kept: { from: '2026-11-25', to: '2027-01-23' } });
      globalThis.fetch = (async () => new Response(JSON.stringify(weekData), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
      const root = createRoot(dom.container as unknown as HTMLElement);
      await act(async () => {
        root.render(withFacesElement(createElement(WallWeek, { panel: { today: '', blocks: {} } as unknown as WallPanel, now: NOW, visible: false })));
      });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const longBar = dom.container.querySelector(`[data-week-bar-event="${longEvent.id}"]`)!;
      expect(longBar.textContent).toContain('18–27 Nov');
      const shortBar = dom.container.querySelector(`[data-week-bar-event="${shortMulti.id}"]`)!;
      expect(shortBar.textContent).not.toContain('Fri–Tue');
      expect(dom.container.querySelector('[data-week-band-more="2026-11-25"]')?.textContent).toBe('+2 more');
      expect(dom.container.querySelector('[data-week-head="2026-11-22"]')?.getAttribute('aria-label')).toContain('not kept on the wall');
      await act(async () => { root.unmount(); });
    } finally {
      globalThis.fetch = realFetch;
      dom.restore();
    }
  });
});

function withFacesElement(node: ReactNode) {
  return createElement(WallFacesProvider, { people: PEOPLE, children: node });
}
