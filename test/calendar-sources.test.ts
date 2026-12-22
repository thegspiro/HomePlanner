/** Calendars chosen on the Connections page: any number of feeds, read through one sealed sign-in (design 2026-12-21, sections 3, 4 and 6). */
import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { openDb } from '../server/db.ts';
import { isCalendarDemo } from '../server/demo/index.ts';
import { feedIds, forFamily, liveFeeds, seedFeeds, viewFeeds } from '../server/modules/calendar/feeds.ts';
import { READONLY_SCOPE, resetCalendarFetch, setCalendarFetch } from '../server/modules/calendar/google.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { READ_KEY } from '../server/modules/calendar/sources.ts';
import { startCalendar, tick } from '../server/modules/calendar/sync.ts';
import { dayView } from '../server/modules/calendar/view.ts';
import { isStandaloneCalendar } from '../server/modules/calendar/write/add.ts';
import { allMigrations } from '../server/modules/index.ts';
import { sealSecret } from '../server/secrets.ts';
import { seedUsers, userId } from '../server/seed.ts';

type DB = ReturnType<typeof openDb>;
const NOW = Date.parse('2026-12-21T18:00:00Z');
const AT = new Date(NOW).toISOString();
const JOINT = 'c0a1b2c3d';
const OTHER = 'c4d5e6f7a';
const TOKEN = 'sealed-refresh-token';

const isSetting = (name: string) => /^(HOUSE_CALENDAR|WORK_CALENDAR|BURROW_CAL)_|^BURROW_(SECRET_KEY|DEMO_MODE)$/.test(name);
let saved: [string, string | undefined][] = [];

beforeEach(() => {
  saved = Object.entries(process.env).filter(([name]) => isSetting(name));
  for (const [name] of saved) delete process.env[name];
  Object.assign(process.env, {
    BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: 'ab'.repeat(32),
    HOUSE_CALENDAR_CLIENT_ID: 'client', HOUSE_CALENDAR_CLIENT_SECRET: 'client-secret',
  });
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (isSetting(name)) delete process.env[name];
  for (const [name, value] of saved) process.env[name] = value;
  resetCalendarFetch();
});

function choose(db: DB, id: string, googleId: string, name: string, position: number, people: string[] = []): void {
  db.query('INSERT INTO calendar_sources (id, google_id, name, color, position, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, googleId, name, id === 'family' ? 'green' : 'plum', position, userId('Alex'), AT);
  for (const person of people) db.query('INSERT INTO calendar_source_people VALUES (?, ?)').run(id, userId(person));
}

async function house(): Promise<DB> {
  const db = openDb(':memory:', allMigrations());
  seedUsers(db);
  await sealSecret(db, READ_KEY, 'calendar', TOKEN, userId('Alex'), AT);
  choose(db, OTHER, 'other@example.com', 'Club', 2);
  choose(db, JOINT, 'joint@example.com', 'Alex & Sam', 1, ['Sam', 'Alex']);
  choose(db, 'family', 'house@example.com', 'House', 0);
  return db;
}

/** Google, answering one event per calendar; `fail` names calendars it cannot find. */
function google(fail: string[] = [], during?: () => void): string[] {
  const tokens: string[] = [];
  setCalendarFetch(async (input, init) => {
    const url = String(input);
    if (url.includes('/token')) {
      tokens.push(new URLSearchParams(String(init?.body)).get('refresh_token')!);
      return Response.json({ access_token: 'access', scope: READONLY_SCOPE });
    }
    if (url.endsWith('/calendars/primary')) return Response.json({ id: 'house@example.com' });
    const id = decodeURIComponent(/calendars\/([^/]+)\/events/.exec(url)![1]!);
    during?.();
    if (fail.includes(id)) return Response.json({ error: { message: 'Not Found' } }, { status: 404 });
    return Response.json({ items: [{ id: `ev-${id.split('@')[0]}`, status: 'confirmed', summary: `At ${id}`, updated: AT, start: { date: '2026-12-21' }, end: { date: '2026-12-22' } }] });
  });
  return tokens;
}
const titles = (db: DB) => db.query<{ id: string }, []>('SELECT id FROM calendar_events ORDER BY id').all().map(({ id }) => id);

describe('calendars chosen on the page', () => {
  test('are the feeds, the house one first, with their own name, color and people', async () => {
    const db = await house();
    expect(feedIds(db)).toEqual(['family', JOINT, OTHER]);
    expect(viewFeeds(db, NOW).map(({ id, label, kind, color, people }) => ({ id, label, kind, color, people: people.map((p) => p.name).sort() }))).toEqual([
      { id: 'family', label: 'House', kind: 'house', color: 'green', people: [] },
      { id: JOINT, label: 'Alex & Sam', kind: 'people', color: 'plum', people: ['Alex', 'Sam'] },
      { id: OTHER, label: 'Club', kind: 'people', color: 'plum', people: [] },
    ]);
    expect(isCalendarDemo(db)).toBe(false);
    expect(isStandaloneCalendar(db)).toBe(false);
  });

  test('each sync with the sealed sign-in, which no view ever carries', async () => {
    const db = await house();
    seedFeeds(db, NOW);
    const tokens = google();
    expect((await tick(db, NOW)).map(({ feed, result }) => [feed, result])).toEqual([['family', 'synced'], [JOINT, 'synced'], [OTHER, 'synced']]);
    expect(new Set(tokens)).toEqual(new Set([TOKEN]));
    expect(titles(db)).toEqual([`${JOINT}:ev-joint`, `${OTHER}:ev-other`, 'family:ev-house']);
    const day = dayView(db, '2026-12-21', NOW);
    expect(day.stale).toBe(false);
    expect(day.events.map(({ feed }) => feed).sort()).toEqual([JOINT, OTHER, 'family'].sort());
    expect(JSON.stringify(day)).not.toContain(TOKEN);
    // The wall takes no login: no account address, Google id or person id reaches it.
    const family = JSON.stringify(forFamily(db, viewFeeds(db, NOW)));
    expect(family).not.toContain('house@example.com');
    expect(family).not.toContain('joint@example.com');
    expect(family).not.toContain(userId('Sam'));
  });

  test('one that Google cannot find leaves the rest working', async () => {
    const db = await house();
    seedFeeds(db, NOW);
    google(['joint@example.com']);
    const outcomes = await tick(db, NOW);
    expect(outcomes.find(({ feed }) => feed === JOINT)!.result).not.toBe('synced');
    expect(titles(db)).toEqual([`${OTHER}:ev-other`, 'family:ev-house']);
  });

  test('one dropped takes only its own events, even while Google is answering', async () => {
    const db = await house();
    seedFeeds(db, NOW);
    google();
    await tick(db, NOW);
    db.query('DELETE FROM calendar_sources WHERE id = ?').run(OTHER);
    seedFeeds(db, NOW);
    expect(titles(db)).toEqual([`${JOINT}:ev-joint`, 'family:ev-house']);

    google([], () => {
      db.query('DELETE FROM calendar_sources WHERE id = ?').run(JOINT);
      seedFeeds(db, NOW);
    });
    await tick(db, NOW);
    expect(titles(db)).toEqual(['family:ev-house']);
  });

  test('a changed master key says to sign in again and never asks Google', async () => {
    const db = await house();
    process.env.BURROW_SECRET_KEY = 'cd'.repeat(32);
    const tokens = google();
    startCalendar(db);
    await Bun.sleep(5);
    expect(tokens).toEqual([]);
    expect(viewFeeds(db, NOW).every((feed) => feed.state === 'disconnected' && feed.last_error!.includes('sign in again'))).toBe(true);
  });

  test('stand aside while .env sets the house calendar, and share with a work feed that .env sets', async () => {
    const db = await house();
    process.env.WORK_CALENDAR_READ_TOKEN = 'work';
    expect(feedIds(db)).toEqual(['family', JOINT, OTHER, 'work']);
    process.env.HOUSE_CALENDAR_ID = 'env@example.com';
    process.env.HOUSE_CALENDAR_READ_TOKEN = 'env';
    expect(feedIds(db)).toEqual(['family', 'work']);
    expect(liveFeeds(db).map(({ refreshToken }) => refreshToken)).toEqual(['env', 'work']);
  });

  test('a guest whose calendar is shown is not named to anyone else', async () => {
    const db = await house();
    db.query("UPDATE users SET role = 'guest' WHERE id = ?").run(userId('Sam'));
    const joint = forFamily(db, viewFeeds(db, NOW)).find(({ id }) => id === JOINT)!;
    expect(joint.people).toEqual([{ id: '', name: 'Alex' }]);
  });
});

describe('the upgrade', () => {
  test('keeps both feeds, their events, and an event kept in The Burrow', () => {
    const all = allMigrations();
    const path = `/tmp/burrow-sources-${crypto.randomUUID()}.sqlite`;
    const old = openDb(path, all.filter(({ name }) => name !== 'calendar/004_sources.sql'));
    seedUsers(old);
    old.query(`INSERT INTO calendar_feeds (id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at)
      VALUES ('family', NULL, 'Family', 'f@example.com', 'connected', ?1, NULL, NULL, 0, NULL, ?1), ('work', ?2, 'Alex · work', NULL, 'paused', NULL, 'x', ?1, 3, 9, ?1)`).run(AT, userId('Alex'));
    old.query(`INSERT INTO calendar_events (id, feed_id, title, all_day, start_date, end_date, updated_at)
      VALUES ('family:b0', 'family', 'Kept here', 1, '2026-12-21', '2026-12-22', '2026-12-21T00:00:00.000+00:00')`).run();
    const before = old.query('SELECT * FROM calendar_feeds ORDER BY id').all();
    old.close();

    const db = openDb(path, all);
    expect(db.query('SELECT * FROM calendar_feeds ORDER BY id').all()).toEqual(before);
    expect(db.query<{ title: string }, []>('SELECT title FROM calendar_events').all()).toEqual([{ title: 'Kept here' }]);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() => db.query("INSERT INTO calendar_events (id, feed_id, title, all_day, start_date, end_date, updated_at) VALUES ('x', 'cffffffff', 't', 1, 'a', 'b', 'c')").run()).toThrow(/FOREIGN KEY/);
    expect(() => db.query("INSERT INTO calendar_feeds (id, label, state, updated_at) VALUES ('other', 'x', 'paused', 'x')").run()).toThrow(/CHECK/);
    db.close();
    new Database(path).close();
  });

  test('a rebuild is recorded in its own transaction, so a stop straight after it does not block the next start', () => {
    const path = `/tmp/burrow-rebuild-${crypto.randomUUID()}.sqlite`;
    const all = allMigrations();
    const rebuild = { name: "test/rebuild's.sql", sql: '-- @no-transaction\nBEGIN IMMEDIATE;\nCREATE TABLE rebuilt (id TEXT);\nCOMMIT;\n' };
    // Whatever comes after the commit fails, as if the server had stopped there.
    expect(() => openDb(path, [...all, { ...rebuild, sql: `${rebuild.sql}SELECT * FROM no_such_table;` }])).toThrow(/no_such_table/);
    const db = openDb(path, [...all, rebuild]);
    expect(db.query('SELECT count(*) AS n FROM _migrations WHERE name = ?').get(rebuild.name)).toEqual({ n: 1 });
    db.close();
  });

  test('is registered after the migrations already shipped', () => {
    expect(calendar.migrations.map(({ name }) => name).slice(-2)).toEqual(['calendar/004_sources.sql', 'calendar/005_countdown_events.sql']);
  });
});
