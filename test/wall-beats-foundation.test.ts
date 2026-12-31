/**
 * The wall beats Skylight, foundation A-R1: the server seams (run ISA
 * `wall-kit`, build plan section 2).
 *
 * The foundation adds places, never behaviour. These tests hold that: a module
 * route sees the request's address as a wall route does; the seams route a
 * lane's parts only while its lane is on; and with every lane off, each module
 * the lanes will grow answers, exports and restores as it did before.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { firstPanelAnswer, laneFiles, laneList, unclaimedFiles, withLaneFields } from '../server/lib/lane-seams.ts';
import { TextNormalization } from '../server/lib/text.ts';
import type { PanelApiCtx, Route } from '../server/module.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import * as countdowns from '../server/modules/calendar/countdowns.ts';
import { seedFeeds } from '../server/modules/calendar/feeds.ts';
import * as wallEvents from '../server/modules/calendar/wall-events.ts';
import * as week from '../server/modules/calendar/week.ts';
import * as wallWrite from '../server/modules/calendar/write/index.ts';
import { map } from '../server/modules/map/index.ts';
import * as timerStart from '../server/modules/map/timer-start.ts';
import * as weather from '../server/modules/map/weather.ts';
import { pensieve } from '../server/modules/pensieve/index.ts';
import * as faces from '../server/modules/pensieve/faces.ts';
import * as front from '../server/modules/pensieve/front.ts';
import * as motion from '../server/modules/pensieve/motion.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { countOf } from '../server/restore-drill.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { RESERVED_MIGRATIONS } from '../server/modules/reserved-migrations.ts';
import { seedUsers, userId } from '../server/seed.ts';
import type {
  CalendarCountdown, CalendarVoiceAdd, CalendarWallAdds, MapWeather, PensieveFront, WallPerson,
} from '../client/src/api.ts';
import type {
  CalendarCountdown as ServerCountdown, CalendarVoiceAdd as ServerVoiceAdd, CalendarWallAdds as ServerWallAdds,
} from '../server/modules/calendar/types.ts';

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-beats-'));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function freshApp() {
  const app = createApp(join(tmp, `${rid('beats')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function sessionFor(app: ReturnType<typeof createApp>, name: string): string {
  const raw = `${rid('beatsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId(name), at.toISOString(), new Date(at.getTime() + 3_600_000).toISOString(), 'wall-beats-test');
  return `${COOKIE}=${raw}`;
}

describe('a module route sees the address the request came from', () => {
  test('the listener\'s address reaches ctx.ip, as it reaches a wall route', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    const seen: string[] = [];
    const probe: Route = {
      method: 'GET',
      path: '/address-probe',
      scope: 'calendar:read',
      handler: (ctx) => {
        seen.push(ctx.ip);
        return { ok: true };
      },
    };
    calendar.routes.push(probe);
    try {
      const ask = (ip?: string) =>
        app.fetch(new Request('http://burrow.local/api/m/calendar/address-probe', { headers: { cookie } }), ip);
      expect((await ask('192.0.2.42')).status).toBe(200);
      expect((await ask('198.51.100.204')).status).toBe(200);
      expect((await ask()).status).toBe(200);
    } finally {
      calendar.routes.splice(calendar.routes.indexOf(probe), 1);
    }
    expect(seen).toEqual(['192.0.2.42', '198.51.100.204', '127.0.0.1']);
    expect(calendar.routes.some(({ path }) => path === '/address-probe')).toBe(false);
    app.db.close();
  });
});

const ON = { READY: true } as const;
const OFF = { READY: false } as const;
const panelCtx = (subPath: string, method = 'GET'): PanelApiCtx =>
  ({ db: null as never, req: new Request(`http://burrow.local/api/panel/m/x${subPath}`, { method }), ip: '192.0.2.42', method, subPath, body: async () => ({}) as never });

describe('the seams take a lane\'s parts only while it is on', () => {
  test('lists and panel fields: an off lane is never asked, and undefined adds no key', () => {
    expect(laneList(ON, [1, 2])).toEqual([1, 2]);
    expect(laneList(OFF, [1, 2])).toEqual([]);
    const asked: string[] = [];
    const base = { date: '2026-11-22' };
    const out = withLaneFields(base, [
      ['off', OFF, () => { asked.push('off'); return 1; }],
      ['silent', ON, () => { asked.push('silent'); return undefined; }],
      ['said', ON, () => { asked.push('said'); return null; }],
    ]);
    expect(asked).toEqual(['silent', 'said']);
    expect(out as Record<string, unknown>).toStrictEqual({ date: '2026-11-22', said: null });
    expect(base).toStrictEqual({ date: '2026-11-22' });
    // Every lane off or silent: the very same object comes back.
    expect(withLaneFields(base, [['off', OFF, () => 1], ['silent', ON, () => undefined]])).toBe(base);
  });

  test('wall routes: the module answers first, then lanes that are on, in order', async () => {
    const asked: string[] = [];
    const answer = (name: string, hit: boolean) => () => { asked.push(name); return hit ? new Response(name) : null; };
    const hit = await firstPanelAnswer(panelCtx('/week'), answer('own', false), [
      [OFF, answer('off', true)],
      [ON, answer('first', false)],
      [ON, answer('second', true)],
      [ON, answer('third', true)],
    ]);
    expect(await hit!.text()).toBe('second');
    expect(asked).toEqual(['own', 'first', 'second']);
    asked.length = 0;
    expect(await firstPanelAnswer(panelCtx('/x'), answer('own', false), [[OFF, answer('off', true)]])).toBeNull();
    expect(asked).toEqual(['own']);
  });

  test('restore: a lane gets exactly the files it names, none while off, and the rest are left over', () => {
    const files = [{ path: 'calendar/a.json', content: '[]' }, { path: 'calendar/b.json', content: '[]' }, { path: 'calendar/c.md', content: '' }];
    const a = laneFiles(files, ON, ['calendar/a.json']);
    const b = laneFiles(files, OFF, ['calendar/b.json']);
    expect(a.map(({ path }) => path)).toEqual(['calendar/a.json']);
    expect(b).toEqual([]);
    expect(unclaimedFiles(files, [a, b]).map(({ path }) => path)).toEqual(['calendar/b.json', 'calendar/c.md']);
  });
});

describe('the calendar seams, while their lanes are off', () => {
  const LANES = { countdowns, week, wallEvents, wallWrite };

  test('each calendar lane stub not yet joined is off and answers nothing', async () => {
    // Lane D4 is on (beats/countdowns, joined), lane H is on (beats/calendar, joined) and lane C2's Week is on
    // (beats/week; test/wall-week.test.ts holds its route whole); each answers only its own paths.
    expect(Object.values(LANES).map(({ READY }) => READY)).toEqual([true, true, true, true]);
    expect(await week.weekPanelApi(panelCtx('/month'))).toBeNull();
  });

  test('lane H is on (beats/calendar, joined): its migration, its one file, the parents\' three routes and Pat\'s voice door, and dormant with no wall key', () => {
    // test/calendar-wall-*.test.ts and test/wall-write-nets.test.ts hold the lane whole; this holds what it adds to the seams.
    expect(wallEvents.MIGRATIONS.map(({ name }) => name)).toEqual(['calendar/002_wall_events.sql']);
    expect(wallEvents.FILES).toEqual(['calendar/wall-events.json']);
    expect(wallWrite.ROUTES.map(({ method, path, admin }) => `${method} ${path} ${admin === true}`)).toEqual([
      'GET /wall true', 'POST /wall/switch true', 'POST /wall/check true',
      // H3 (beats/voice): Pat's voice add, behind her one gate rather than a parent's.
      'POST /events/voice false',
    ]);
    const app = freshApp();
    // No wall key: the panel carries no `adds` and no `voice_add`, and the house exports no wall-events file.
    const view = { db: app.db, userId: '', today: new Date('2026-11-22T18:00:00Z') };
    expect([wallWrite.panelAdds(view), wallWrite.panelVoiceAdd(view)]).toEqual([undefined, undefined]);
    const events: never[] = [];
    expect(wallEvents.withAddedBy(app.db, events, '')).toEqual([]);
    expect(wallEvents.exportWallEvents(app.db)).toEqual([]);
    app.db.close();
  });

  test('lane D4 is on (beats/countdowns, joined): its two tables\' migration, its six routes, its one file, and countdowns on the panel', () => {
    // test/countdowns.test.ts holds the lane whole; this holds what it adds to the seams.
    expect(countdowns.READY).toBe(true);
    expect(countdowns.MIGRATIONS.map(({ name }) => name)).toEqual(['calendar/003_countdowns.sql']);
    expect(countdowns.ROUTES.map(({ method, path, admin }) => `${method} ${path} ${admin === true}`)).toEqual([
      'GET /countdowns true', 'POST /countdowns true', 'DELETE /countdowns/:id true',
      'PUT /countdowns/hidden/:id true', 'DELETE /countdowns/hidden/:id true', 'POST /countdowns/voice false',
    ]);
    expect(countdowns.FILES).toEqual(['calendar/countdowns.json']);
    const app = freshApp();
    // Christmas Day comes by itself within 60 days of a late-November house day.
    const list = countdowns.panelCountdowns({ db: app.db, userId: '', today: new Date('2026-11-22T18:00:00Z') });
    expect(list?.map(({ id }) => id)).toContain('christmas:2026-12-25');
    // A house where no parent or Pat has added or hidden one exports no countdowns file.
    expect(countdowns.exportCountdowns(app.db)).toEqual([]);
    app.db.close();
  });

  test('the wall panel carries no field of a lane that is off, and the wall answers no route of one', async () => {
    const app = freshApp();
    seedFeeds(app.db, Date.now());
    const blocks = (await (await app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json()).blocks;
    const allowed = new Set([
      'date', 'events', 'pill', 'synced_at', 'stale', 'feeds',
      ...(countdowns.READY ? ['countdowns'] : []),
      ...(wallWrite.READY ? ['adds', 'voice_add'] : []),
    ]);
    expect(Object.keys(blocks.calendar).length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(blocks.calendar).filter((key) => !allowed.has(key))).toEqual([]);
    const wall = (path: string, method = 'GET') =>
      app.fetch(new Request(`http://burrow.local/api/panel/m/calendar${path}`, { method }), '192.0.2.42').then((res) => res.status);
    expect(await wall('/month')).toBe(200);
    if (!week.READY) expect(await wall('/week?from=2026-11-22')).toBe(404);
    if (!wallWrite.READY) expect(await wall('/events', 'POST')).toBe(404);
    app.db.close();
  });

  test('the export holds only the lanes\' two files, never a title, place, account or clock time', () => {
    const app = freshApp();
    const at = Date.parse('2026-11-22T17:00:00Z');
    seedFeeds(app.db, at);
    app.db.query("UPDATE calendar_feeds SET state = 'connected', account_email = 'family@example.test', last_synced_at = ?").run(new Date(at).toISOString());
    app.db.query(
      `INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES ('family:evt_probe', 'family', 'Piano at the church', 'Oak Valley', 0, ?, ?, NULL, NULL, ?)`,
    ).run(at, at + 3_600_000, new Date(at).toISOString());
    expect(app.db.query('SELECT COUNT(*) AS n FROM calendar_events').get()).toEqual({ n: 1 });
    const files = calendar.exportContent(app.db, new TextNormalization());
    expect(files.map(({ path }) => path).filter((path) => !['calendar/countdowns.json', 'calendar/wall-events.json'].includes(path))).toEqual([]);
    const text = files.map(({ content }) => content ?? '').join('\n');
    for (const leak of ['Piano at the church', 'Oak Valley', 'family@example.test']) expect(text).not.toContain(leak);
    expect(text).not.toMatch(/T\d{2}:\d{2}/);
    // A house with only the mirror writes no calendar file at all.
    if (!countdowns.READY && !wallEvents.READY) expect(files).toEqual([]);
    app.db.close();
  });

  test('a restore with no calendar files writes no row, and a calendar file no reader names is refused', () => {
    const app = freshApp();
    const before = countOf(app.db);
    calendar.restore!(app.db, [], peopleInDb(app.db), new TextNormalization());
    expect(countOf(app.db)).toEqual(before);
    expect(() => calendar.restore!(app.db, [{ path: 'calendar/stray.json', content: '[]' }], peopleInDb(app.db), new TextNormalization()))
      .toThrow(/calendar export holds files no reader knows: calendar\/stray\.json/);
    app.db.close();
  });
});

describe('the Pensieve and Map seams, while their lanes are off', () => {
  test('each stub is off and answers nothing', async () => {
    // Lane F's motion read is on (release Fb, test/wall-motion-server.test.ts holds it whole) and lane I's timer start/cancel is on (test/wall-touch-timer.test.tsx holds it whole); neither adds a table or answers another route.
    expect([motion.READY, timerStart.READY]).toEqual([true, true]);
    // Lane D3 is on (beats/weather, joined); with no house client its field is still nothing (test/map-weather.test.ts holds it whole).
    expect(weather.READY).toBe(true);
    expect([motion.MIGRATIONS]).toEqual([[]]);
    expect(weather.panelWeather(openDb(':memory:', allMigrations()), undefined, new Date())).toBeUndefined();
    for (const api of [motion.motionPanelApi, timerStart.timerStartPanelApi]) expect(await api(panelCtx('/x'))).toBeNull();
  });

  test('lane F (release Fa) is on: the night hours\' table, the parents\' two routes, its one file, and the panel\'s front with no moving photograph', () => {
    // test/wall-front-server.test.ts holds the lane whole; this holds what it adds to the seams.
    expect(front.READY).toBe(true);
    expect(front.MIGRATIONS.map(({ name }) => name)).toEqual(['pensieve/003_front.sql']);
    expect(front.ROUTES.map(({ method, path, admin }) => `${method} ${path} ${admin}`)).toEqual(['GET /front true', 'PUT /front true']);
    expect(front.FILES).toEqual(['pensieve/front.json']);
    const app = freshApp();
    expect(front.panelFront({ db: app.db, userId: '', today: new Date() })).toEqual({ rest: { from: '21:00', to: '06:00' }, live: [] });
    // A house where no parent has set the night hours exports no front file.
    expect(front.exportFront(app.db)).toEqual([]);
    app.db.close();
  });

  test('lane C1 is on (beats/faces, joined): its table, its parents\' routes, its one file, and a face read only inside the wall\'s networks', async () => {
    // test/wall-faces-server.test.ts holds the lane whole; this holds what it adds to the seams.
    expect(faces.READY).toBe(true);
    expect(faces.MIGRATIONS.map(({ name }) => name)).toEqual(['pensieve/002_faces.sql']);
    // People linking Task 2 added the link PUT and unlink DELETE, parents only like the rest.
    expect(faces.ROUTES.map(({ method, path, admin }) => `${method} ${path} ${admin}`)).toEqual(['GET /faces true', 'PUT /faces/:id/photo true', 'PUT /faces/:id/links true', 'DELETE /faces/:id/links/:server/:personId true', 'PUT /faces/:id/names true']);
    expect(faces.FILES).toEqual(['pensieve/faces.json']);
    // Any route but its own face read is passed on; its own is passed on too while BURROW_WALL_NETS is unset.
    const nets = process.env.BURROW_WALL_NETS;
    delete process.env.BURROW_WALL_NETS;
    try {
      for (const path of ['/x', '/face/u-nobody']) expect(await faces.facesPanelApi(panelCtx(path))).toBeNull();
    } finally {
      if (nets !== undefined) process.env.BURROW_WALL_NETS = nets;
    }
    // A house where no parent has set anything exports no faces file.
    const app = freshApp();
    expect(faces.exportFaces(app.db)).toEqual([]);
    app.db.close();
  });

  test('the wall panel carries no field of a lane that is off, and the wall answers no route of one', async () => {
    const app = freshApp();
    const blocks = (await (await app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json()).blocks;
    expect(Object.keys(blocks.pensieve).sort()).toEqual(['asOf', 'slides', 'status', ...(faces.READY ? ['people'] : []), ...(front.READY ? ['front'] : [])].sort());
    expect(Object.keys(blocks.map).length).toBeGreaterThan(3);
    // Lane D3 is on, and dormant here: no house client and no BURROW_WEATHER_ENTITY, so the Map block still carries no weather key.
    expect(weather.READY).toBe(true);
    expect(Object.keys(blocks.map)).not.toContain('weather');
    const wall = (path: string, method = 'GET') =>
      app.fetch(new Request(`http://burrow.local/api/panel/m${path}`, { method }), '192.0.2.42').then((res) => res.status);
    if (!timerStart.READY) expect(await wall('/map/timer-start', 'POST')).toBe(404);
    if (!faces.READY) expect(await wall(`/pensieve/face/${userId('Nora')}`)).toBe(404);
    // On or off, a motion id that is no slide of today's answers 404.
    expect(await wall('/pensieve/motion/00000000-0000-4000-8000-000000000000')).toBe(404);
    app.db.close();
  });

  test('Pensieve\'s restore still reads the people list alone and refuses a file nobody names', () => {
    const app = freshApp();
    const before = countOf(app.db);
    pensieve.restore!(app.db, [], peopleInDb(app.db), new TextNormalization());
    expect(countOf(app.db)).toEqual(before);
    expect(pensieve.exportContent(app.db, new TextNormalization())).toEqual([]);
    if (!faces.READY) expect(() => pensieve.restore!(app.db, [{ path: 'pensieve/faces.json', content: '[]' }], peopleInDb(app.db), new TextNormalization()))
      .toThrow(/pensieve export is incomplete/);
    expect(map.exportContent(app.db, new TextNormalization()).every(({ path }) => path.startsWith('map/'))).toBe(true);
    app.db.close();
  });
});

/**
 * The lanes' new shapes are typed once in `client/src/api.ts`; a stub restates
 * the one it answers (no server file imports the client). These hold the two
 * the same in both directions, as `test/calendar-contract.test.ts` does for the
 * calendar: a drift on either side is a `tsc` failure.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const SAME = {
  countdown: true satisfies Exact<CalendarCountdown, ServerCountdown>,
  wallAdds: true satisfies Exact<CalendarWallAdds, ServerWallAdds>,
  voiceAdd: true satisfies Exact<CalendarVoiceAdd, ServerVoiceAdd>,
  person: true satisfies Exact<WallPerson, faces.WallPersonView>,
  front: true satisfies Exact<PensieveFront, front.FrontView>,
  weather: true satisfies Exact<MapWeather, weather.WeatherView>,
};

describe('the lanes\' shapes, typed once', () => {
  test('each stub answers in the shape client/src/api.ts names', () => {
    expect(Object.values(SAME)).toEqual([true, true, true, true, true, true]);
  });
});

describe('migration names held for the lanes', () => {
  const held = Object.keys(RESERVED_MIGRATIONS);
  const slot = (name: string) => /^([a-z]+\/\d{3})_/.exec(name)?.[1];

  test('each held name is one module and number, and no two share a number', () => {
    expect(held.length).toBeGreaterThanOrEqual(9);
    for (const name of held) expect(name, name).toMatch(/^[a-z]+\/\d{3}_[a-z_]+\.sql$/);
    expect(new Set(held.map(slot)).size).toBe(held.length);
    expect(held).toEqual(expect.arrayContaining(['tasks/004_pin_wait.sql', 'tasks/005_koin.sql']));
  });

  test('no registered migration takes a held number under another name', () => {
    const registered = allMigrations().map(({ name }) => name);
    expect(registered.length).toBeGreaterThan(20);
    const taken = registered.filter((name) => held.some((h) => slot(h) === slot(name) && h !== name));
    expect(taken).toEqual([]);
  });
});
