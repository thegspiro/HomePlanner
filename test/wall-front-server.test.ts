/**
 * The Daily Burrow on the server (run ISA wall-kit F5, lane F,
 * release Fa): server/modules/pensieve/front.ts. A parent sets the night hours
 * on a signed-in phone (9 PM to 6 AM until one does, ISC-49); the wall's panel
 * carries them in the Pensieve block's `front`, with no moving photograph while
 * the motion read is off (ISC-41's drift, ISC-113 waits); the front page's only
 * route, the panel, answers 404 through the public door and serves no photo
 * but today's slides (ISC-51); the one row round-trips through
 * pensieve/front.json and the restore drill compares it column by column.
 *
 * The fixture's invented library and the seed's made-up house only.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { contentDifferences, restore as drillRestore } from '../server/restore-drill.ts';
import { COOKIE, createUser, familyGrants, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import * as front from '../server/modules/pensieve/front.ts';
import * as motion from '../server/modules/pensieve/motion.ts';
import { pensieve } from '../server/modules/pensieve/index.ts';
import { RESERVED_MIGRATIONS } from '../server/modules/reserved-migrations.ts';
import { syncPensieve } from '../server/modules/pensieve/sync.ts';
import { seedContent, seedUsers } from '../server/seed.ts';
import { fakeImmich, library, localToday, ZONE } from './fixtures/pensieve-immich.ts';

const KEY = 'SENTINEL';
const HOUSE = '192.0.2.150';
const NETS = '192.0.2.0/24';
const P = '/api/m/pensieve';
const WALL = '/api/panel/m/pensieve';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function isolateEnv(vars: Record<string, string>): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

/** The seed's people by role, never by name: two parents and a child. */
function seededPeople(db: { query: (sql: string) => { all: () => unknown[] } }) {
  const rows = db.query("SELECT id, username, role FROM users WHERE disabled_at IS NULL ORDER BY id").all() as { id: string; username: string | null; role: string }[];
  const parents = rows.filter((row) => row.role === 'admin');
  const child = rows.find((row) => row.role === 'member')!;
  return { parent: parents[0]!.id, other: parents[1]!.id, child: child.id, childUsername: child.username! };
}

async function house() {
  const lib = library(localToday());
  const fake = fakeImmich({ key: KEY, assets: lib.assets });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'front-cache-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  isolateEnv({ BURROW_PENSIEVE_CACHE: cache, BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY, BURROW_WALL_NETS: NETS });
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  seedUsers(app.db);
  expect((await syncPensieve(app.db)).result).toBe('synced');
  const guest = createUser(app.db, { name: 'Front Guest', username: 'front.guest', role: 'guest', auth_kind: 'password', glyph: 'g' });
  setGrants(app.db, guest.id, familyGrants(MODULES.map((m) => m.id)));
  const seeded = seededPeople(app.db);
  const ids: Record<string, string> = { parent: seeded.parent, other: seeded.other, child: seeded.child, guest: guest.id };
  const cookies = new Map<string, string>();
  const cookie = (who: string) => {
    if (!cookies.has(who)) {
      const raw = rid('session');
      app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
        .run(sha256(raw), ids[who]!, new Date().toISOString(), '2100-01-01T00:00:00Z');
      cookies.set(who, `${COOKIE}=${raw}`);
    }
    return cookies.get(who)!;
  };
  async function call(path: string, who: string | null, init: { method?: string; body?: unknown } = {}) {
    const res = await app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', ...(who ? { cookie: cookie(who) } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }));
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body };
  }
  const wall = (path: string, ip: string, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local', ...headers } }), ip);
  const panel = async () => (await (await wall('/api/panel', HOUSE)).json()).blocks.pensieve;
  return { app, db: app.db, ids, call, wall, panel, lib };
}

describe('the lane is on, through the seams the foundation cut', () => {
  test('its migration takes the name held for it; the table is one row of two times, who set them and when', async () => {
    expect(front.READY).toBe(true);
    expect(front.MIGRATIONS.map((m) => m.name)).toEqual(['pensieve/003_front.sql']);
    expect(Object.keys(RESERVED_MIGRATIONS)).toContain('pensieve/003_front.sql');
    expect(pensieve.migrations.map((m) => m.name)).toContain('pensieve/003_front.sql');
    expect(front.ROUTES.map(({ method, path, admin }) => `${method} ${path} ${admin}`)).toEqual(['GET /front true', 'PUT /front true']);
    expect(front.FILES).toEqual(['pensieve/front.json']);
    // The moving half of a Live Photo is on (release Fb); test/wall-motion-server.test.ts holds it whole. Here no ffmpeg is named, so it is dormant.
    expect(motion.READY).toBe(true);
    const h = await house();
    const columns = h.db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('pensieve_front')").all().map((c) => c.name);
    expect(columns).toEqual(['id', 'rest_from', 'wake_at', 'set_by', 'set_at']);
    for (const [from, to] of [['21:10', '06:00'], ['24:00', '06:00'], ['21:00', '21:00']]) {
      expect(() => h.db.query("INSERT INTO pensieve_front (id, rest_from, wake_at, set_by, set_at) VALUES (1, ?, ?, ?, '2026-11-22T00:00:00.000Z')").run(from!, to!, h.ids.parent!), `${from}-${to}`).toThrow();
    }
    expect(() => h.db.query("INSERT INTO pensieve_front (id, rest_from, wake_at, set_by, set_at) VALUES (2, '21:00', '06:00', ?, '2026-11-22T00:00:00.000Z')").run(h.ids.parent!)).toThrow();
  });
});

describe('ISC-49: the night hours, 9 PM to 6 AM until a parent sets them, on a signed-in phone', () => {
  test('the panel carries them with no moving photograph; a parent sets them, the panel follows, and the audit row holds only the times', async () => {
    const h = await house();
    expect((await h.panel()).front).toEqual({ rest: { from: '21:00', to: '06:00' }, live: [] });
    expect((await h.call(`${P}/front`, 'parent')).body).toEqual({ rest: { from: '21:00', to: '06:00' }, set: false });
    const set = await h.call(`${P}/front`, 'parent', { method: 'PUT', body: { from: '20:30', to: '06:45' } });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ rest: { from: '20:30', to: '06:45' }, set: true });
    expect((await h.panel()).front).toEqual({ rest: { from: '20:30', to: '06:45' }, live: [] });
    const rows = h.db.query<{ action: string; target: string; meta: string }, []>("SELECT action, target, meta FROM audit_log WHERE action LIKE 'pensieve.front.%'").all();
    expect(rows).toEqual([{ action: 'pensieve.front.rest', target: 'night', meta: JSON.stringify({ from: '20:30', to: '06:45' }) }]);
  });

  test('a tap sends only the end it moved, so two parents moving different ends never undo each other (fix round, digest #14)', async () => {
    const h = await house();
    expect((await h.call(`${P}/front`, 'other', { method: 'PUT', body: { to: '07:00' } })).body).toEqual({ rest: { from: '21:00', to: '07:00' }, set: true });
    // The first parent's phone still shows 06:00 for the wake; its tap on the rest sends only the rest.
    expect((await h.call(`${P}/front`, 'parent', { method: 'PUT', body: { from: '21:15' } })).body).toEqual({ rest: { from: '21:15', to: '07:00' }, set: true });
    expect(h.db.query('SELECT rest_from, wake_at FROM pensieve_front').get()).toEqual({ rest_from: '21:15', wake_at: '07:00' });
    // Both ends together still set both.
    expect((await h.call(`${P}/front`, 'parent', { method: 'PUT', body: { from: '20:00', to: '06:30' } })).body.rest).toEqual({ from: '20:00', to: '06:30' });
  });

  test('only a parent sets them; a time off the quarter hour, the same two times or any other key is refused in words', async () => {
    const h = await house();
    expect((await h.call(`${P}/front`, 'child')).status).toBe(403);
    expect((await h.call(`${P}/front`, 'child', { method: 'PUT', body: { from: '20:00', to: '07:00' } })).status).toBe(403);
    expect((await h.call(`${P}/front`, 'guest', { method: 'PUT', body: { from: '20:00', to: '07:00' } })).status).toBe(403);
    expect((await h.call(`${P}/front`, null, { method: 'PUT', body: { from: '20:00', to: '07:00' } })).status).toBe(401);
    for (const body of [{ from: '20:10', to: '06:00' }, { from: '9 PM', to: '06:00' }, { from: '24:00', to: '06:00' }, { from: '21:00', to: '21:00' }, { from: '21:00', to: '06:00', by: 'x' }, { from: '21:00', by: 'x' }, {}, { from: '06:00' }, ['21:00', '06:00']]) {
      const answer = await h.call(`${P}/front`, 'other', { method: 'PUT', body });
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect(typeof answer.body?.error === 'string' || typeof answer.body?.message === 'string', JSON.stringify(answer.body)).toBe(true);
    }
    expect(h.db.query('SELECT count(*) AS n FROM pensieve_front').get()).toEqual({ n: 0 });
  });
});

describe('ISC-51: the front page reads only the panel, which answers 404 through the public door and carries only today\'s slides', () => {
  test('the panel and every wall photo door are refused with cf-connecting-ip; the front page has no route of its own', async () => {
    const h = await house();
    const block = await h.panel();
    expect(block.slides.length, 'the fixture has photos today').toBeGreaterThan(0);
    expect((await h.wall('/api/panel', HOUSE, { 'cf-connecting-ip': '203.0.113.9' })).status).toBe(404);
    expect((await h.wall(block.slides[0].src, HOUSE, { 'cf-connecting-ip': '203.0.113.9' })).status).toBe(404);
    // No moving photograph is served on the wall while the motion read is dormant (no ffmpeg named here): every video door is 404.
    for (const item of h.lib.assets.slice(0, 6)) {
      expect((await h.wall(`${WALL}/asset/${item.id}/video`, HOUSE)).status).toBe(404);
      expect((await h.wall(`${WALL}/motion/${item.id}`, HOUSE)).status).toBe(404);
    }
    // The routes the lane adds are the parents' two, both signed-in and admin; none is a wall route.
    const added = pensieve.routes.filter((route) => route.path === '/front');
    expect(added.map((route) => `${route.method} ${route.admin}`)).toEqual(['GET true', 'PUT true']);
  });
});

describe('the night hours round-trip through pensieve/front.json, and the drill reads them column by column', () => {
  test('no file until a parent sets them; the file names the setter by username; a restore refuses what a parent could not have set', async () => {
    const h = await house();
    expect(front.exportFront(h.db)).toEqual([]);
    await h.call(`${P}/front`, 'parent', { method: 'PUT', body: { from: '21:30', to: '06:15' } });
    const files = front.exportFront(h.db);
    expect(files.map((file) => file.path)).toEqual(['pensieve/front.json']);
    const rows = JSON.parse(files[0]!.content as string);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['from', 'set_at', 'set_by', 'to']);
    expect([rows[0].from, rows[0].to]).toEqual(['21:30', '06:15']);
    expect(rows[0].set_by).toMatch(/^[a-z.]+$/);

    const fresh = createApp(':memory:');
    cleanups.push(() => fresh.db.close());
    seedUsers(fresh.db);
    fresh.db.transaction(() => front.restoreFront(fresh.db, files, peopleInDb(fresh.db), new TextNormalization()))();
    expect(fresh.db.query('SELECT rest_from, wake_at, set_by FROM pensieve_front').get()).toEqual({ rest_from: '21:30', wake_at: '06:15', set_by: seededPeople(fresh.db).parent });

    const bad = (row: Record<string, unknown>) => () => {
      const db = createApp(':memory:').db;
      try {
        seedUsers(db);
        front.restoreFront(db, [{ path: 'pensieve/front.json', content: JSON.stringify([row]) }], peopleInDb(db), new TextNormalization());
      } finally { db.close(); }
    };
    expect(bad({ ...rows[0], from: '21:10' })).toThrow(/could not have set/);
    expect(bad({ ...rows[0], to: rows[0].from })).toThrow(/could not have set/);
    expect(bad({ ...rows[0], set_by: 'nobody.at.all' })).toThrow(/names no parent/);
    // A setter whose role a parent changed later restores as written (fix round, digest #15): this was refused before.
    expect(bad({ ...rows[0], set_by: seededPeople(h.db).childUsername })).not.toThrow();
    expect(bad({ ...rows[0], extra: 1 })).toThrow(/malformed/);
  });

  test('a restored copy matches; a changed time or a lost row is named', () => {
    const dir = mkdtempSync(join(tmpdir(), 'front-drill-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const live = openDb(join(dir, 'live.sqlite'), allMigrations());
    cleanups.push(() => live.close());
    seedUsers(live);
    seedContent(live);
    live.query("INSERT INTO pensieve_front (id, rest_from, wake_at, set_by, set_at) VALUES (1, '22:00', '05:45', ?, '2026-11-22T03:00:00.000Z')").run(seededPeople(live).parent);
    const out = join(dir, 'export');
    writeExport(live, out);
    const target = join(dir, 'restored.sqlite');
    drillRestore(out, target);
    const restored = openDb(target, allMigrations());
    cleanups.push(() => restored.close());
    expect(contentDifferences(live, restored)).toEqual([]);
    restored.query("UPDATE pensieve_front SET wake_at = '06:00'").run();
    expect(contentDifferences(live, restored).filter((line) => line.startsWith('pensieve_front'))).toHaveLength(1);
    restored.query('DELETE FROM pensieve_front').run();
    expect(contentDifferences(live, restored).filter((line) => line.startsWith('pensieve_front')).length).toBeGreaterThanOrEqual(1);
  });
});
