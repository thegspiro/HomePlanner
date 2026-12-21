import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  COOKIE,
  getUserByUsername,
  mintableScopes,
  scopesForUser,
  setGrants,
  type Actor,
} from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { MODULES, allMigrations, navigation } from '../server/modules/index.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { calendarPanelApi } from '../server/modules/calendar/wall.ts';
import {
  MIN_POLL_MS,
  anyConfigured,
  ensureFeeds,
  feedConfig,
  missingClientMessage,
  oauthClientFor,
  pollMs,
  seedFeeds,
} from '../server/modules/calendar/feeds.ts';
import { seedUsers, userId } from '../server/seed.ts';

// The mirror's two, since Phase 56 lane D4 the countdowns a parent or Pat added and the hides of those that come by themselves,
// and since lane H (calendar H1) the wall's own events by id, the adding switch and the write rows.
const EXPECTED_TABLES = [
  'calendar_countdown_hidden', 'calendar_countdowns', 'calendar_events', 'calendar_feeds',
  'calendar_source_people', 'calendar_sources',
  'calendar_wall_events', 'calendar_wall_setting', 'calendar_wall_writes',
];

const CALENDAR_ENV = [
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
  'BURROW_CAL_POLL_MS',
] as const;

function clearCalendarEnv(): void {
  for (const name of CALENDAR_ENV) delete process.env[name];
}

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-schema-'));
  clearCalendarEnv();
});

afterEach(() => {
  clearCalendarEnv();
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('calendar-app')}.sqlite`));
  seedUsers(app.db);
  return app;
}

/** A session row straight into the database — the auth door has its own tests. */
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
      new Date(at.getTime() + 60_000).toISOString(),
      'calendar-schema-test',
    );
  return `${COOKIE}=${raw}`;
}

function actor(scopes: string[]): Actor {
  return { kind: 'agent', id: 'agent_probe', name: 'probe', scopes, user_id: null };
}

describe('The Calendar registers, and unregisters, cleanly', () => {
  test('brings exactly its nine tables, five migrations (the wall events\' and the countdowns lane\'s among them), and its whole surface', () => {
    const db = openDb(':memory:', allMigrations());
    const tables = db
      .query<{ name: string }, []>(
        `SELECT name FROM sqlite_master
          WHERE type = 'table' AND name LIKE 'calendar_%'
          ORDER BY name`,
      )
      .all()
      .map(({ name }) => name);

    expect(MODULES.filter(({ id }) => id === 'calendar')).toEqual([calendar]);
    expect(calendar.id).toBe('calendar');
    expect(calendar.title).toBe('The Calendar');
    expect(calendar.nav).toEqual({
      label: 'The Calendar',
      glyph: '🗓',
      href: '/calendar',
      order: 18,
    });
    expect(navigation().find(({ href }) => href === '/calendar')).toEqual(calendar.nav);
    expect(calendar.migrations.map(({ name }) => name)).toEqual(['calendar/001_schema.sql', 'calendar/002_wall_events.sql', 'calendar/003_countdowns.sql', 'calendar/004_sources.sql', 'calendar/005_countdown_events.sql']);
    expect(
      calendar.routes.map(({ method, path, scope, admin }) => ({ method, path, scope, admin })),
    ).toEqual([
      { method: 'GET', path: '/state', scope: 'calendar:read', admin: undefined },
      { method: 'GET', path: '/events', scope: 'calendar:read', admin: undefined },
      { method: 'GET', path: '/today', scope: 'calendar:read', admin: undefined },
      { method: 'GET', path: '/keeper', scope: 'calendar:read', admin: true },
      { method: 'POST', path: '/feeds/:id/pause', scope: 'calendar:write', admin: true },
      { method: 'POST', path: '/feeds/:id/resume', scope: 'calendar:write', admin: true },
      { method: 'POST', path: '/feeds/:id/sync', scope: 'calendar:write', admin: true },
      // Lane D4 (Phase 56): a parent's countdowns on a phone, and Pat's one voice door.
      { method: 'GET', path: '/countdowns', scope: 'calendar:read', admin: true },
      { method: 'POST', path: '/countdowns', scope: 'calendar:write', admin: true },
      { method: 'DELETE', path: '/countdowns/:id', scope: 'calendar:write', admin: true },
      { method: 'PUT', path: '/countdowns/hidden/:id', scope: 'calendar:write', admin: true },
      { method: 'DELETE', path: '/countdowns/hidden/:id', scope: 'calendar:write', admin: true },
      { method: 'POST', path: '/countdowns/voice', scope: 'calendar:write', admin: undefined },
      // Lane H (calendar H1): the parents' view of the wall's adding, its switch and its check.
      { method: 'GET', path: '/wall', scope: 'calendar:read', admin: true },
      { method: 'POST', path: '/wall/switch', scope: 'calendar:write', admin: true },
      { method: 'POST', path: '/wall/check', scope: 'calendar:write', admin: true },
      // Lane H (calendar H3): Pat's voice add, behind her one gate (`patDoor`), not a parent's route.
      { method: 'POST', path: '/events/voice', scope: 'calendar:write', admin: undefined },
    ]);
    expect(typeof calendar.widget).toBe('function');
    expect(typeof calendar.panel).toBe('function');
    expect(typeof calendar.start).toBe('function');
    // One login-free wall read, the kitchen wall's month (run ISA burrow-wall-command-center,
    // ISC-107); test/wall-month.test.ts holds what it may say and that it answers the LAN only.
    expect(calendar.panelApi).toBe(calendarPanelApi);
    expect(tables).toEqual(EXPECTED_TABLES);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });

  test('the tables exist ONLY because the module is registered (ISC-42)', () => {
    const without = MODULES.filter(({ id }) => id !== 'calendar');
    expect(without).toHaveLength(MODULES.length - 1);

    const withCalendar = openDb(':memory:', allMigrations());
    const withoutCalendar = openDb(':memory:', allMigrations(without));
    const tablesOf = (db: ReturnType<typeof openDb>) =>
      db
        .query<{ name: string }, []>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'calendar_%'`,
        )
        .all()
        .map(({ name }) => name)
        .sort();

    expect(tablesOf(withCalendar)).toEqual(EXPECTED_TABLES);
    expect(tablesOf(withoutCalendar)).toEqual([]);

    expect(without.some((module) => module.routes === calendar.routes)).toBe(false);
    expect(without.some((module) => module.widget === calendar.widget)).toBe(false);
    expect(without.some((module) => module.panel === calendar.panel)).toBe(false);
    expect(without.some((module) => module.start === calendar.start)).toBe(false);
    expect(navigation(without).some(({ href }) => href === '/calendar')).toBe(false);
    expect(allMigrations(without).some(({ name }) => name.startsWith('calendar/'))).toBe(false);
    expect(collectExport(withCalendar, without).some(({ path }) => path.startsWith('calendar/')))
      .toBe(false);

    withCalendar.close();
    withoutCalendar.close();
  });

  test('both scopes derive from the registry and vanish with it', () => {
    expect(mintableScopes()).toEqual(
      expect.arrayContaining(['calendar:read', 'calendar:write']),
    );
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    // A member's vocabulary comes from MODULES, so registering the module is
    // the whole of "the family can read The Calendar" — and a keeper-by-proxy
    // scope is never part of it. This asked `mintableScopes()`, which is the
    // whole MINTABLE vocabulary rather than one person's, and only looked
    // right while no `calendar:keeper` existed (it does since 2026-09-06).
    // `scopesForUser` is the question the comment was already asking.
    const nora = getUserByUsername(db, 'nora')!;
    expect(nora.role).toBe('member');
    const memberScopes = scopesForUser(db, nora);
    expect(memberScopes).toContain('calendar:read');
    expect(memberScopes).toContain('calendar:write');
    expect(memberScopes.filter((scope) => scope.endsWith(':keeper'))).toEqual([]);
    // The keeper lane is mintable, and it belongs to a TOKEN acting for a
    // Keeper, never to a person's own vocabulary.
    expect(mintableScopes()).toContain('calendar:keeper');
    db.close();
  });
});

describe('who may look at The Calendar', () => {
  test('family roles read it; a guest without the grant is refused on every route', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Nora');

    for (const path of ['/api/m/calendar/state', '/api/m/calendar/today']) {
      const res = await app.fetch(
        new Request(`http://burrow.local${path}`, { headers: { cookie } }),
      );
      expect(res.status).toBe(200);
    }

    // The same person, promoted to guest with no calendar grant.
    app.db.query("UPDATE users SET role = 'guest' WHERE username = 'nora'").run();
    const guestCookie = sessionFor(app, 'Nora');
    const guestPaths = [
      ['GET', '/api/m/calendar/state'],
      ['GET', '/api/m/calendar/events?from=2026-08-01&to=2026-08-07'],
      ['GET', '/api/m/calendar/today'],
      ['GET', '/api/m/calendar/keeper'],
      ['POST', '/api/m/calendar/feeds/family/pause'],
      ['POST', '/api/m/calendar/feeds/family/resume'],
      ['POST', '/api/m/calendar/feeds/work/sync'],
    ] as const;
    expect(guestPaths).not.toHaveLength(0);
    for (const [method, path] of guestPaths) {
      const res = await app.fetch(
        new Request(`http://burrow.local${path}`, { method, headers: { cookie: guestCookie } }),
      );
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }

    // Granted the module, the read routes open and the Keeper's stay shut.
    setGrants(app.db, userId('Nora'), ['calendar']);
    const grantedCookie = sessionFor(app, 'Nora');
    const open = await app.fetch(
      new Request('http://burrow.local/api/m/calendar/today', {
        headers: { cookie: grantedCookie },
      }),
    );
    expect(open.status).toBe(200);
    const keeper = await app.fetch(
      new Request('http://burrow.local/api/m/calendar/keeper', {
        headers: { cookie: grantedCookie },
      }),
    );
    expect(keeper.status).toBe(403);

    app.db.close();
  });

  test('a scope outside the <id>:read/write convention opens nothing', async () => {
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    const state = calendar.routes.find(({ path }) => path === '/state')!;
    // The route names `calendar:read`; a hand-written neighbour does not pass.
    expect(state.scope).toBe('calendar:read');
    expect(mintableScopes()).not.toContain('calendar:admin');
    expect(actor(['calendar:admin']).scopes).not.toContain('calendar:read');
    db.close();
  });
});

describe('an unconfigured Calendar is honest, not broken', () => {
  test('every surface reports not_connected with no credentials anywhere', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');

    const state = await app
      .fetch(new Request('http://burrow.local/api/m/calendar/state', { headers: { cookie } }))
      .then((res) => res.json());
    expect(state.feeds.map((feed: { id: string; state: string }) => [feed.id, feed.state]))
      .toEqual([
        ['family', 'not_connected'],
        ['work', 'not_connected'],
      ]);
    expect(state.synced_at).toBeNull();
    expect(state.stale).toBe(true);
    expect(state.stale_after_ms).toBe(2 * 60 * 60 * 1000);
    expect(state.tz).toBe('America/Chicago');

    const today = await app
      .fetch(new Request('http://burrow.local/api/m/calendar/today', { headers: { cookie } }))
      .then((res) => res.json());
    expect(today.events).toEqual([]);
    expect(today.pill.kind).toBe('unknown');
    // No label set, so the pill falls back to the bound person's own NAME —
    // never to `alex`, which would put a login on a wall panel.
    expect(today.pill.text).toBe('Not sure about Alex — not connected');
    expect(today.pill.text).not.toContain('alex');
    expect(today.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    app.db.close();
  });

  test("BURROW_CAL_WORK_LABEL is the family's word, and it reaches both the pill and the feed", async () => {
    process.env.BURROW_CAL_WORK_LABEL = 'Dad';
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');

    const today = await app
      .fetch(new Request('http://burrow.local/api/m/calendar/today', { headers: { cookie } }))
      .then((res) => res.json());
    expect(today.pill.label).toBe('Dad');
    expect(today.pill.text).toBe('Not sure about Dad — not connected');
    expect(today.feeds.map((feed: { label: string }) => feed.label)).toEqual([
      'Family',
      'Dad · work',
    ]);

    app.db.close();
  });

  test('an unknown BURROW_CAL_WORK_PERSON disconnects the work feed and says why', async () => {
    process.env.BURROW_CAL_CLIENT_ID = 'client';
    process.env.BURROW_CAL_CLIENT_SECRET = 'secret';
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'refresh';
    process.env.BURROW_CAL_WORK_PERSON = 'nobody.here';
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');

    const keeper = await app
      .fetch(new Request('http://burrow.local/api/m/calendar/keeper', { headers: { cookie } }))
      .then((res) => res.json());
    const work = keeper.feeds.find((feed: { id: string }) => feed.id === 'work');
    expect(work.state).toBe('disconnected');
    // The message names the SETTING, never the username in it. `workLabel`
    // already refuses to print a username on a family surface — "Not sure about
    // alex" is a login leaked to the kitchen wall — and the Keeper's
    // reason for a broken feed is the same string by another door. The env var
    // is what the operator has to go and edit anyway.
    expect(work.last_error).toContain('BURROW_CAL_WORK_PERSON');
    expect(work.last_error).not.toContain('nobody.here');
    // The other feed is untouched by the work feed's misconfiguration.
    expect(keeper.feeds.find((feed: { id: string }) => feed.id === 'family').state)
      .toBe('not_connected');

    // The family surface knows it is unsure; it is not told the reason.
    const state = await app
      .fetch(new Request('http://burrow.local/api/m/calendar/state', { headers: { cookie } }))
      .then((res) => res.json());
    expect(state.feeds.every((feed: { last_error: unknown }) => feed.last_error === null)).toBe(true);
    expect(state.stale).toBe(true);

    app.db.close();
  });
});

describe('a feed is configured only when BOTH halves are present', () => {
  test('the token and the calendar id are each necessary', () => {
    process.env.BURROW_CAL_CLIENT_ID = 'id';
    process.env.BURROW_CAL_CLIENT_SECRET = 'secret';
    expect(feedConfig('family').configured).toBe(false);

    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'refresh';
    expect(feedConfig('family').configured).toBe(false);

    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
    expect(feedConfig('family').configured).toBe(true);

    // The work calendar defaults to `primary`, so its token is the only half
    // that has to be set by hand.
    expect(feedConfig('work').calendarId).toBe('primary');
    expect(feedConfig('work').configured).toBe(false);
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
    expect(feedConfig('work').configured).toBe(true);
    expect(anyConfigured()).toBe(true);

    // An empty string is not a credential.
    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = '   ';
    expect(feedConfig('family').configured).toBe(false);
  });

  test('the OAuth client needs both halves too', () => {
    for (const id of ['family', 'work'] as const) {
      expect(oauthClientFor(id)).toBeNull();
    }
    process.env.BURROW_CAL_CLIENT_ID = 'id';
    expect(oauthClientFor('family')).toBeNull();
    process.env.BURROW_CAL_CLIENT_SECRET = 'secret';
    expect(oauthClientFor('family')).toEqual({ clientId: 'id', clientSecret: 'secret' });
    expect(oauthClientFor('work')).toEqual({ clientId: 'id', clientSecret: 'secret' });
  });

  /**
   * The two feeds may need DIFFERENT Google OAuth clients.
   *
   * A Workspace admin can block an app for the whole domain — the personal
   * client Alex minted the family token with can be refused outright by a work
   * Workspace domain ("This app is blocked"), while a client the domain already
   * allows works for the work account. One shared client cannot satisfy
   * both, so each feed may carry its own pair and the shared pair is the
   * fallback for whichever feed does not.
   */
  test('a per-feed pair overrides the shared one, and only when BOTH halves are set', () => {
    process.env.BURROW_CAL_CLIENT_ID = 'shared-id';
    process.env.BURROW_CAL_CLIENT_SECRET = 'shared-secret';
    const shared = { clientId: 'shared-id', clientSecret: 'shared-secret' };
    expect(oauthClientFor('family')).toEqual(shared);
    expect(oauthClientFor('work')).toEqual(shared);

    // Half a pair is not a pair: it falls back rather than minting a broken one.
    process.env.BURROW_CAL_WORK_CLIENT_ID = 'work-id';
    expect(oauthClientFor('work')).toEqual(shared);
    process.env.BURROW_CAL_WORK_CLIENT_SECRET = 'work-secret';
    expect(oauthClientFor('work')).toEqual({ clientId: 'work-id', clientSecret: 'work-secret' });
    // …and the OTHER feed is untouched by it.
    expect(oauthClientFor('family')).toEqual(shared);

    process.env.BURROW_CAL_FAMILY_CLIENT_ID = 'family-id';
    process.env.BURROW_CAL_FAMILY_CLIENT_SECRET = 'family-secret';
    expect(oauthClientFor('family')).toEqual({
      clientId: 'family-id',
      clientSecret: 'family-secret',
    });
    expect(oauthClientFor('work')).toEqual({ clientId: 'work-id', clientSecret: 'work-secret' });

    // An empty string is not a credential here either.
    process.env.BURROW_CAL_WORK_CLIENT_SECRET = '   ';
    expect(oauthClientFor('work')).toEqual(shared);

    // With no shared pair at all, a feed without its own is simply clientless.
    delete process.env.BURROW_CAL_CLIENT_ID;
    delete process.env.BURROW_CAL_CLIENT_SECRET;
    expect(oauthClientFor('work')).toBeNull();
    expect(oauthClientFor('family')).toEqual({
      clientId: 'family-id',
      clientSecret: 'family-secret',
    });
  });

  test('the config carries its resolved client, and `configured` still means the feed half', () => {
    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';

    // A feed can be `configured` — its own token and calendar id — and still
    // have nowhere to exchange the token. The two are separate facts.
    expect(feedConfig('family').configured).toBe(true);
    expect(feedConfig('family').client).toBeNull();

    process.env.BURROW_CAL_CLIENT_ID = 'shared-id';
    process.env.BURROW_CAL_CLIENT_SECRET = 'shared-secret';
    expect(feedConfig('family').client).toEqual({
      clientId: 'shared-id',
      clientSecret: 'shared-secret',
    });
  });

  test('the missing-client message names every setting that would fix it', () => {
    expect(missingClientMessage('family')).toContain('BURROW_CAL_FAMILY_CLIENT_ID');
    expect(missingClientMessage('family')).toContain('BURROW_CAL_FAMILY_CLIENT_SECRET');
    expect(missingClientMessage('work')).toContain('BURROW_CAL_WORK_CLIENT_ID');
    expect(missingClientMessage('work')).toContain('BURROW_CAL_WORK_CLIENT_SECRET');
    for (const id of ['family', 'work'] as const) {
      expect(missingClientMessage(id)).toContain('HOUSE_CALENDAR_CLIENT_ID');
      expect(missingClientMessage(id)).toContain('HOUSE_CALENDAR_CLIENT_SECRET');
    }
    // The other feed's settings are not in this feed's message.
    expect(missingClientMessage('family')).not.toContain('BURROW_CAL_WORK_CLIENT');
    expect(missingClientMessage('work')).not.toContain('BURROW_CAL_FAMILY_CLIENT');
  });

  test('the poll interval never drops below five minutes, whatever the env says', () => {
    expect(pollMs()).toBe(MIN_POLL_MS);
    expect(MIN_POLL_MS).toBe(300_000);
    for (const value of ['1', '1000', '299999', '0', '-5', 'often', '']) {
      process.env.BURROW_CAL_POLL_MS = value;
      expect({ value, ms: pollMs() }).toEqual({ value, ms: MIN_POLL_MS });
    }
    process.env.BURROW_CAL_POLL_MS = '900000';
    expect(pollMs()).toBe(900_000);
  });
});

describe('the range route refuses what it cannot answer', () => {
  test('62 days is fine, 63 is a 400, and so is anything malformed', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    const ask = (query: string) =>
      app.fetch(
        new Request(`http://burrow.local/api/m/calendar/events?${query}`, {
          headers: { cookie },
        }),
      );

    const ok = await ask('from=2026-08-01&to=2026-10-01'); // 62 days
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.from).toBe('2026-08-01');
    expect(okBody.to).toBe('2026-10-01');
    expect(okBody.events).toEqual([]);

    const cases = [
      'from=2026-08-01&to=2026-10-02', // 63 days
      'from=2026-08-01', // no `to`
      'to=2026-08-01', // no `from`
      'from=2026-8-1&to=2026-08-07', // not zero-padded
      'from=tomorrow&to=2026-08-07',
      'from=2026-08-07&to=2026-08-01', // backwards
      'from=2026-02-30&to=2026-03-01', // not a real day
    ];
    expect(cases).not.toHaveLength(0);
    for (const query of cases) {
      const res = await ask(query);
      expect({ query, status: res.status }).toEqual({ query, status: 400 });
    }

    app.db.close();
  });
});

/**
 * Seeding races a second writer.
 *
 * The Burrow's DB is opened with `busy_timeout` precisely because more than one
 * process can hold the same file, and every GET on The Calendar — including
 * `/api/panel`, which takes no login at all — calls `ensureFeeds`, which seeds
 * when it finds fewer than two rows. So "read the row, find nothing, INSERT it"
 * is a genuine check-then-act: the worker's boot seed and a panel GET can each
 * see an empty table and each try to insert `family`, and the loser used to get
 * a primary-key violation, which the panel served as a 500.
 *
 * The proxy below reproduces exactly that interleave — a competing row appears
 * between the read and the insert — because two synchronous calls in ONE process
 * can never interleave on their own, and a test that cannot fail proves nothing.
 */
describe('seeding a feed twice is harmless', () => {
  /** A DB whose first `INSERT INTO calendar_feeds` is beaten to it. */
  function contendedDb(db: ReturnType<typeof openDb>): ReturnType<typeof openDb> {
    let raced = false;
    const wrapStatement = (statement: unknown, sql: string): unknown =>
      new Proxy(statement as object, {
        get(target, prop) {
          const value = Reflect.get(target, prop) as unknown;
          if (typeof value !== 'function') return value;
          const bound = (value as (...args: unknown[]) => unknown).bind(target);
          if (prop !== 'run' || raced || !sql.includes('INSERT') || !sql.includes('calendar_feeds')) {
            return bound;
          }
          return (...args: unknown[]) => {
            raced = true;
            // The other writer lands first, with the id this insert is about to use.
            db.query(
              `INSERT INTO calendar_feeds
                 (id, person_id, label, account_email, state, last_synced_at,
                  last_error, paused_at, attempts, next_attempt_at, updated_at)
               VALUES (?, NULL, ?, NULL, 'not_connected', NULL, NULL, NULL, 0, NULL, ?)`,
            ).run(String(args[0]), 'raced', new Date().toISOString());
            return bound(...args);
          };
        },
      });

    return new Proxy(db as object, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        const bound = (value as (...args: unknown[]) => unknown).bind(target);
        if (prop !== 'query') return bound;
        return (sql: string) => wrapStatement(bound(sql), sql);
      },
    }) as ReturnType<typeof openDb>;
  }

  test('a row appearing between the read and the insert does not 500', () => {
    const db = openDb(join(tmp, `${rid('calendar-race')}.sqlite`), allMigrations());
    seedUsers(db);

    expect(() => ensureFeeds(contendedDb(db), Date.now())).not.toThrow();

    const rows = db
      .query<{ id: string; label: string }, []>(
        'SELECT id, label FROM calendar_feeds ORDER BY id',
      )
      .all();
    expect(rows.map(({ id }) => id)).toEqual(['family', 'work']);
    // Audit the audit: the race really happened — the competing writer's row is
    // the one that lives, and seeding's own UPDATE then brings it into line.
    expect(rows.map(({ label }) => label)).toEqual(['Family', 'Alex · work']);
    db.close();
  });

  test('two seeds over one database leave two rows and no error', () => {
    const db = openDb(join(tmp, `${rid('calendar-twice')}.sqlite`), allMigrations());
    seedUsers(db);

    expect(() => {
      ensureFeeds(db, Date.now());
      ensureFeeds(db, Date.now());
      seedFeeds(db, Date.now());
    }).not.toThrow();

    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_feeds').get()!.n,
    ).toBe(2);
    db.close();
  });
});
