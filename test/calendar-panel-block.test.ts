import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import type { BurrowModule } from '../server/module.ts';
import { MODULES } from '../server/modules/index.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { seedFeeds } from '../server/modules/calendar/feeds.ts';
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

let tmp: string;
type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('calendar-panel')}.sqlite`));
  seedUsers(app.db);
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
      'calendar-panel-test',
    );
  return `${COOKIE}=${raw}`;
}

const withoutCalendar = (): BurrowModule[] => MODULES.filter(({ id }) => id !== 'calendar');

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-panel-'));
  for (const name of ENV) delete process.env[name];
});

afterEach(() => {
  setSystemTime();
  for (const name of ENV) delete process.env[name];
});

afterAll(() => {
  setSystemTime();
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * The panel and home payloads are built by ONE loop each in `server/app.ts`:
 *
 *   for (const m of MODULES) if (m.panel) blocks[m.id] = m.panel({ db, userId: '', today });
 *
 * so "what did this look like before The Calendar?" is answered by running the
 * same loop over the registry with the module filtered out, against the same
 * database at the same instant. The clock is frozen for exactly that reason —
 * two `new Date()` calls a millisecond apart would move the Daily Bread and the
 * Chore Chart on their own, and a diff nobody can trust proves nothing.
 */
describe('the wall panel and the home screen gain a block, and nothing else moves', () => {
  test('/api/panel carries blocks.calendar and every other block is byte-identical', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();

    const served = (await app
      .fetch(new Request('http://burrow.local/api/panel'))
      .then((res) => res.json())) as { today: string; blocks: Record<string, unknown> };

    const expected = Object.fromEntries(
      withoutCalendar()
        .filter(({ panel }) => panel)
        .map((module) => [
          module.id,
          module.panel!({ db: app.db, userId: '', today: new Date(NOW) }),
        ]),
    );

    // Audit the audit: the comparison must be over a real, populated payload.
    expect(Object.keys(expected).length).toBeGreaterThan(3);
    expect(Object.keys(expected)).not.toContain('calendar');
    expect(Object.keys(served.blocks)).toContain('calendar');
    expect(Object.keys(served.blocks).sort()).toEqual(
      [...Object.keys(expected), 'calendar'].sort(),
    );

    for (const key of Object.keys(expected)) {
      expect({ key, block: JSON.stringify(served.blocks[key]) }).toEqual({
        key,
        block: JSON.stringify(expected[key]),
      });
    }

    const block = served.blocks.calendar as {
      date: string;
      events: unknown[];
      pill: { kind: string };
    };
    expect(block.date).toBe('2026-08-29');
    expect(block.events).toEqual([]);
    expect(block.pill.kind).toBe('unknown');

    app.db.close();
  });

  test('/api/home carries widgets.calendar and every other widget is byte-identical', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');

    const served = (await app
      .fetch(new Request('http://burrow.local/api/home', { headers: { cookie } }))
      .then((res) => res.json())) as { widgets: Record<string, unknown>; nav: unknown[] };

    const alex = userId('Alex');
    const expected = Object.fromEntries(
      withoutCalendar().map((module) => [
        module.id,
        module.widget({ db: app.db, userId: alex, today: new Date(NOW) }),
      ]),
    );

    expect(Object.keys(expected).length).toBeGreaterThan(5);
    expect(Object.keys(served.widgets)).toContain('calendar');
    for (const key of Object.keys(expected)) {
      expect({ key, widget: JSON.stringify(served.widgets[key]) }).toEqual({
        key,
        widget: JSON.stringify(expected[key]),
      });
    }

    // The nav gains exactly one entry, and it is the module's own.
    expect(served.nav).toContainEqual(calendar.nav);
    expect(served.nav.filter((entry) => JSON.stringify(entry).includes('/calendar')))
      .toHaveLength(1);

    app.db.close();
  });

  test('the widget, the panel and /today are the same builder, to the byte', async () => {
    setSystemTime(new Date(NOW));
    const app = freshApp();
    seedFeeds(app.db, NOW);
    const cookie = sessionFor(app, 'Alex');
    const today = new Date(NOW);

    const widget = JSON.stringify(calendar.widget({ db: app.db, userId: userId('Alex'), today }));
    // The wall's panel is the same day plus the fields only the wall reads (Phase 56 lane D4's countdowns).
    const wall = calendar.panel!({ db: app.db, userId: '', today }) as Record<string, unknown>;
    const { countdowns: _countdowns, ...day } = wall;
    expect(Object.keys(wall).filter((key) => !(key in JSON.parse(widget)))).toEqual(['countdowns']);
    const panel = JSON.stringify(day);
    expect(widget).toBe(panel);
    expect(widget).toContain('"pill"');

    const route = await app
      .fetch(new Request('http://burrow.local/api/m/calendar/today', { headers: { cookie } }))
      .then((res) => res.text());
    expect(route).toBe(widget);

    app.db.close();
  });

  test('the panel is login-free, and carries no reason-for-failure', async () => {
    const app = freshApp();
    const res = await app.fetch(new Request('http://burrow.local/api/panel'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.blocks.calendar).toBeTruthy();
    const feeds = body.blocks.calendar.feeds as Array<{ last_error: unknown; id: string }>;
    expect(feeds.map(({ id }) => id)).toEqual(['family', 'work']);
    for (const feed of feeds) expect(feed.last_error).toBeNull();
    app.db.close();
  });

  /**
   * A POPULATED feed is the only version of this question worth asking.
   *
   * With no credentials in the environment `account_email` is null and
   * `person_id` is the only identifier on the row, so a surface that leaked both
   * would still read clean. Every assertion below therefore runs against a row
   * that genuinely carries a Google address and a bound person, and asserts THAT
   * first — a fixture that quietly failed to populate would otherwise prove the
   * leak is closed by proving there was nothing to leak.
   */
  describe('the family surfaces carry no Google address and no user id', () => {
    type Feed = {
      id: string;
      label: string;
      person: { id: string; name: string } | null;
      account_email: string | null;
      last_error: string | null;
    };

    /** Both feeds connected, with an address on each and a person on work. */
    function populate(app: App): { alex: string } {
      seedFeeds(app.db, NOW);
      app.db
        .query(
          `UPDATE calendar_feeds
              SET state = 'connected', account_email = ?, last_synced_at = ?
            WHERE id = ?`,
        )
        .run('family@example.com', new Date(NOW - 60_000).toISOString(), 'family');
      app.db
        .query(
          `UPDATE calendar_feeds
              SET state = 'connected', account_email = ?, last_synced_at = ?
            WHERE id = ?`,
        )
        .run('alex@example.com', new Date(NOW - 60_000).toISOString(), 'work');

      const rows = app.db
        .query<{ id: string; account_email: string | null; person_id: string | null }, []>(
          'SELECT id, account_email, person_id FROM calendar_feeds ORDER BY id',
        )
        .all();
      expect(rows.map(({ account_email }) => account_email)).toEqual([
        'family@example.com',
        'alex@example.com',
      ]);
      const work = rows.find(({ id }) => id === 'work')!;
      expect(work.person_id).toBe(userId('Alex'));
      return { alex: userId('Alex') };
    }

    function assertFamilyShape(feeds: Feed[], alex: string, name: string): void {
      expect(feeds.map(({ id }) => id)).toEqual(['family', 'work']);
      const serialised = JSON.stringify(feeds);
      expect(serialised).not.toContain('@');
      expect(serialised).not.toContain(alex);
      for (const feed of feeds) {
        expect(feed.account_email).toBeNull();
        expect(feed.last_error).toBeNull();
        if (feed.person) expect(feed.person.id).toBe('');
      }
      // …and the name the family actually needs survives the scrub, in the
      // viewer's words: the bare wall reads Alex, Nora reads Daddy
      // (Phase 48 run ISA ISC-29/ISC-30, through the one name seam).
      expect(feeds.find(({ id }) => id === 'work')!.person).toEqual({ id: '', name });
    }

    test('/api/panel — the no-login wall panel', async () => {
      setSystemTime(new Date(NOW));
      const app = freshApp();
      const { alex } = populate(app);

      const body = await app
        .fetch(new Request('http://burrow.local/api/panel'))
        .then((res) => res.json());
      assertFamilyShape(body.blocks.calendar.feeds as Feed[], alex, 'Alex');

      app.db.close();
    });

    test('/api/home — the signed-in home widget', async () => {
      setSystemTime(new Date(NOW));
      const app = freshApp();
      const { alex } = populate(app);
      const cookie = sessionFor(app, 'Nora');

      const body = await app
        .fetch(new Request('http://burrow.local/api/home', { headers: { cookie } }))
        .then((res) => res.json());
      assertFamilyShape(body.widgets.calendar.feeds as Feed[], alex, 'Daddy');

      app.db.close();
    });

    test('/state and /events are family surfaces too', async () => {
      setSystemTime(new Date(NOW));
      const app = freshApp();
      const { alex } = populate(app);
      const cookie = sessionFor(app, 'Nora');

      for (const path of [
        '/api/m/calendar/state',
        '/api/m/calendar/today',
        '/api/m/calendar/events?from=2026-08-29&to=2026-08-30',
      ]) {
        const body = await app
          .fetch(new Request(`http://burrow.local${path}`, { headers: { cookie } }))
          .then((res) => res.json());
        expect({ path, feeds: (body.feeds as Feed[]).length }).toEqual({ path, feeds: 2 });
        assertFamilyShape(body.feeds as Feed[], alex, 'Daddy');
      }

      app.db.close();
    });

    test('/keeper still carries the address and the bound person', async () => {
      setSystemTime(new Date(NOW));
      const app = freshApp();
      const { alex } = populate(app);
      const cookie = sessionFor(app, 'Alex');

      const body = await app
        .fetch(new Request('http://burrow.local/api/m/calendar/keeper', { headers: { cookie } }))
        .then((res) => res.json());
      const feeds = body.feeds as Feed[];
      expect(feeds.map(({ account_email }) => account_email)).toEqual([
        'family@example.com',
        'alex@example.com',
      ]);
      expect(feeds.find(({ id }) => id === 'work')!.person).toEqual({ id: alex, name: 'Alex' });

      app.db.close();
    });
  });
});
