import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import {
  READONLY_SCOPE,
  TOKEN_URL,
  resetCalendarFetch,
  setCalendarFetch,
} from '../server/modules/calendar/google.ts';
import { feedRow, seedFeeds } from '../server/modules/calendar/feeds.ts';
import { seedUsers, userId } from '../server/seed.ts';

const NOW = Date.parse('2026-08-29T19:00:00Z');

const ENV = [
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_CLIENT_ID',
  'BURROW_CAL_FAMILY_CLIENT_SECRET',
  'BURROW_CAL_WORK_CLIENT_ID',
  'BURROW_CAL_WORK_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WORK_CALENDAR_ID',
  'BURROW_CAL_WORK_PERSON',
  'BURROW_CAL_WORK_LABEL',
] as const;

function clearEnv(): void {
  for (const name of ENV) delete process.env[name];
}

function configureBoth(): void {
  process.env.BURROW_CAL_CLIENT_ID = 'client-id';
  process.env.BURROW_CAL_CLIENT_SECRET = 'client-secret';
  process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
  process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
  process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
  process.env.BURROW_CAL_WORK_LABEL = 'Dad';
}

const meeting = {
  id: 'evt_meeting',
  status: 'confirmed',
  summary: 'Sponsor call',
  updated: '2026-08-28T09:00:00.000Z',
  start: { dateTime: '2026-08-29T13:30:00-05:00', timeZone: 'America/Chicago' },
  end: { dateTime: '2026-08-29T14:30:00-05:00', timeZone: 'America/Chicago' },
};

/** A Google that always answers, so a route can be driven end to end. */
function fixtureGoogle(items: unknown[] = [meeting]) {
  setCalendarFetch(async (input) => {
    const url = String(input);
    if (url === TOKEN_URL) {
      return Response.json({ access_token: 'at', scope: READONLY_SCOPE, expires_in: 3599 });
    }
    if (url.endsWith('/calendars/primary')) return Response.json({ id: 'alex@example.com' });
    return Response.json({ kind: 'calendar#events', timeZone: 'America/Chicago', items });
  });
}

let tmp: string;
type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('calendar-keeper')}.sqlite`));
  seedUsers(app.db);
  seedFeeds(app.db, NOW);
  return app;
}

function sessionFor(app: App, name: string): string {
  const raw = `${rid('calsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      userId(name),
      at.toISOString(),
      new Date(at.getTime() + 3_600_000).toISOString(),
      'calendar-keeper-test',
    );
  return `${COOKIE}=${raw}`;
}

/** `host` is load-bearing: the same-origin gate compares it to `origin`. */
function post(app: App, path: string, cookie: string): Promise<Response> {
  return app.fetch(
    new Request(`http://burrow.local${path}`, {
      method: 'POST',
      headers: { cookie, origin: 'http://burrow.local', host: 'burrow.local' },
    }),
  );
}

function get(app: App, path: string, cookie: string): Promise<Response> {
  return app.fetch(new Request(`http://burrow.local${path}`, { headers: { cookie } }));
}

function auditRows(app: App): Array<{ actor: string; action: string; target: string | null }> {
  return app.db
    .query<{ actor: string; action: string; target: string | null }, []>(
      "SELECT actor, action, target FROM audit_log WHERE action LIKE 'calendar.%' ORDER BY id",
    )
    .all();
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-keeper-'));
});

beforeEach(() => {
  clearEnv();
  configureBoth();
});

afterEach(() => {
  resetCalendarFetch();
  clearEnv();
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("the Keeper's three switches", () => {
  test('sync runs one tick now, and leaves an audit row naming the Keeper', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    fixtureGoogle();

    const res = await post(app, '/api/m/calendar/feeds/work/sync', cookie);
    expect(res.status).toBe(200);
    const feed = await res.json();
    expect(feed).toMatchObject({
      id: 'work',
      label: 'Dad · work',
      state: 'connected',
      account_email: 'alex@example.com',
      last_error: null,
      stale: false,
    });
    expect(feed.person).toMatchObject({ name: 'Alex' });
    expect(feed.last_synced_at).toMatch(/^\d{4}-/);

    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(1);
    expect(auditRows(app)).toEqual([
      { actor: `user:${userId('Alex')}`, action: 'calendar.feed.sync', target: 'work' },
    ]);
    app.db.close();
  });

  test('pause clears the events and stops the feed being synced', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    fixtureGoogle();
    await post(app, '/api/m/calendar/feeds/work/sync', cookie);
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(1);

    const paused = await post(app, '/api/m/calendar/feeds/work/pause', cookie).then((r) => r.json());
    expect(paused).toMatchObject({ id: 'work', state: 'paused', stale: true });
    expect(paused.last_synced_at).toBeNull();
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(0);
    expect(feedRow(app.db, 'work')!.paused_at).toMatch(/^\d{4}-/);

    // A sync does not override the Keeper's word.
    const synced = await post(app, '/api/m/calendar/feeds/work/sync', cookie).then((r) => r.json());
    expect(synced.state).toBe('paused');
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(0);

    // …and the day view says so honestly rather than showing an empty day.
    const today = await get(app, '/api/m/calendar/today', cookie).then((r) => r.json());
    expect(today.pill.kind).toBe('unknown');
    expect(today.stale).toBe(true);

    app.db.close();
  });

  test('resume syncs at once, and only that feed', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    fixtureGoogle();
    await post(app, '/api/m/calendar/feeds/work/pause', cookie);
    expect(feedRow(app.db, 'work')!.state).toBe('paused');
    expect(feedRow(app.db, 'family')!.state).toBe('not_connected');

    const resumed = await post(app, '/api/m/calendar/feeds/work/resume', cookie).then((r) =>
      r.json(),
    );
    expect(resumed).toMatchObject({ id: 'work', state: 'connected', stale: false });
    expect(feedRow(app.db, 'work')!.paused_at).toBeNull();
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        )
        .get('work')!.n,
    ).toBe(1);
    // The family feed was never touched by any of it.
    expect(feedRow(app.db, 'family')!.state).toBe('not_connected');
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        )
        .get('family')!.n,
    ).toBe(0);

    expect(auditRows(app).map(({ action, target }) => `${action}:${target}`)).toEqual([
      'calendar.feed.pause:work',
      'calendar.feed.resume:work',
    ]);
    app.db.close();
  });

  test('an unknown feed is a 404, not a new feed', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    for (const path of [
      '/api/m/calendar/feeds/school/sync',
      '/api/m/calendar/feeds/FAMILY/pause',
      '/api/m/calendar/feeds/../pause',
    ]) {
      const res = await post(app, path, cookie);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_feeds').get()!.n,
    ).toBe(2);
    expect(auditRows(app)).toEqual([]);
    app.db.close();
  });

  test('a member cannot pause, resume, sync, or read the Keeper view', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Nora');
    const attempts = [
      ['POST', '/api/m/calendar/feeds/work/pause'],
      ['POST', '/api/m/calendar/feeds/work/resume'],
      ['POST', '/api/m/calendar/feeds/work/sync'],
      ['GET', '/api/m/calendar/keeper'],
    ] as const;
    expect(attempts).not.toHaveLength(0);
    for (const [method, path] of attempts) {
      const res =
        method === 'POST' ? await post(app, path, cookie) : await get(app, path, cookie);
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
    // …and she can still read the day, which is the whole point of the split.
    expect((await get(app, '/api/m/calendar/today', cookie)).status).toBe(200);
    expect(auditRows(app)).toEqual([]);
    app.db.close();
  });

  test('only the Keeper is told WHY a feed broke', async () => {
    const app = freshApp();
    const keeper = sessionFor(app, 'Alex');
    const member = sessionFor(app, 'Nora');
    setCalendarFetch(async (input) =>
      String(input) === TOKEN_URL
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : Response.json({ items: [] }),
    );

    await post(app, '/api/m/calendar/feeds/work/sync', keeper);

    const keeperView = await get(app, '/api/m/calendar/keeper', keeper).then((r) => r.json());
    const work = keeperView.feeds.find((feed: { id: string }) => feed.id === 'work');
    expect(work.state).toBe('disconnected');
    expect(work.last_error).toContain('invalid_grant');

    for (const cookie of [keeper, member]) {
      for (const path of ['/api/m/calendar/state', '/api/m/calendar/today']) {
        const body = await get(app, path, cookie).then((r) => r.json());
        const feeds = body.feeds as Array<{ last_error: unknown; state: string }>;
        expect(feeds.map(({ last_error }) => last_error)).toEqual([null, null]);
        // The STATE is not hidden — only the reason is.
        expect(feeds.find((feed) => feed.state === 'disconnected')).toBeTruthy();
      }
    }
    app.db.close();
  });
});
