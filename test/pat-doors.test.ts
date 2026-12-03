/**
 * Pat's voice doors share one gate (wall beats Skylight, run ISA F13 ISC-123;
 * the lead's call of 2026-11-22 15:24): `patDoor` in server/lib/pat.ts.
 *
 * Every door is walked through the same cases: Pat's named token passes; another
 * guest's token, a parent's keeper token and a girl's token are refused; the
 * public door is refused; an address outside the wall's own networks is refused;
 * each unset setting closes the door; a token with one scope too many (or too
 * few) is refused. Pat's Zone Mode token is a different token bound to a parent,
 * and the Zone Mode routes answer it as before.
 *
 * Every name, dish, trip and network here is made up.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, mintToken, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { PAT_HOUSE_SCOPES, patDoor, refusePatHouseToken } from '../server/lib/pat.ts';
import { ensureFeeds } from '../server/modules/calendar/feeds.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { cleanupZone, zoneHouse } from './fixtures/zone.ts';

const SETTINGS = ['BURROW_PAT_TOKEN_ID', 'BURROW_PAT_USERNAME', 'BURROW_WALL_NETS', 'BURROW_TZ'] as const;
const saved = Object.fromEntries(SETTINGS.map((key) => [key, process.env[key]]));
afterEach(() => {
  setSystemTime();
  for (const key of SETTINGS) {
    if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
});

/** Noon at the made-up house, a Sunday. */
const NOON = Date.parse('2026-11-22T18:00:00Z');
const HOUSE_NETS = '192.0.2.0/24';
const HOUSE_IP = '192.0.2.20';
const STUDIO_IP = '198.51.100.204';
const PAT_USERNAME = 'pat.house.fixture';

/**
 * Pat's third door, the calendar's voice add (H3): the same gate, walked with a fake Google through the same
 * cases (her named token, another guest's, the public door, outside the networks) in
 * test/calendar-wall-voice.test.ts, because an add needs the wall's Google account set up to write a row.
 */
const DOORS_WITH_GOOGLE = ['/api/m/calendar/events/voice'] as const;

/** Pat's voice doors that answer from the database alone, each walked through every case below. */
const DOORS = [
  { path: '/api/m/calendar/countdowns/voice', body: { name: 'Fixture trip', day: '2026-12-12' }, rows: 'SELECT COUNT(*) AS n FROM calendar_countdowns' },
  { path: '/api/m/grocery/dinner/voice', body: { dish: 'Fixture soup' }, rows: 'SELECT COUNT(*) AS n FROM grocery_dinners' },
] as const;

function house() {
  setSystemTime(new Date(NOON));
  for (const key of SETTINGS) delete process.env[key];
  process.env.BURROW_TZ = 'America/Chicago';
  const app = createApp(':memory:');
  seedUsers(app.db);
  ensureFeeds(app.db, NOON);
  const guest = (name: string, username: string) => {
    const user = createUser(app.db, { name, username, role: 'guest', auth_kind: 'password', glyph: 'G' });
    setGrants(app.db, user.id, ['calendar', 'grocery', 'owlery']);
    return user.id;
  };
  const pat = guest('Pat House __fixture__', PAT_USERNAME);
  const visitor = guest('Visitor __fixture__', 'visitor.fixture');
  const patToken = mintToken(app.db, 'Pat house', [...PAT_HOUSE_SCOPES], pat);
  Object.assign(process.env, { BURROW_PAT_TOKEN_ID: patToken.id, BURROW_PAT_USERNAME: PAT_USERNAME, BURROW_WALL_NETS: HOUSE_NETS });
  const cookie = (user: string) => {
    const raw = rid('session');
    app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
      .run(sha256(raw), user, new Date(NOON).toISOString(), '2100-01-01T00:00:00Z');
    return `${COOKIE}=${raw}`;
  };
  async function knock(path: string, body: unknown, auth: { bearer?: string; cookie?: string }, ip = HOUSE_IP, headers: Record<string, string> = {}) {
    const res = await app.fetch(new Request(`http://burrow.local${path}`, {
      method: 'POST',
      headers: {
        host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json',
        ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}),
        ...(auth.cookie ? { cookie: auth.cookie } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    }), ip);
    return res.status;
  }
  const count = (sql: string) => (app.db.query<{ n: number }, []>(sql).get()!).n;
  return { app, pat, visitor, patToken, cookie, knock, count };
}

describe("PAT_HOUSE_SCOPES: exactly the write scopes of Pat's three doors", () => {
  test('the constant is the calendar and the grocery list, write only, and nothing else', () => {
    expect([...PAT_HOUSE_SCOPES]).toEqual(['calendar:write', 'grocery:write']);
    // Her doors only write, so she holds no read scope: nothing of hers can read the calendar or the list.
    expect(PAT_HOUSE_SCOPES.some((scope) => scope.endsWith(':read'))).toBe(false);
    expect(Object.isFrozen(PAT_HOUSE_SCOPES)).toBe(true);
    // No keeper lane and no family-only room: a guest can hold every one of them.
    expect(PAT_HOUSE_SCOPES.some((scope) => scope.endsWith(':keeper'))).toBe(false);
  });

  test("every voice door in the registry calls the one gate before it reads a body or the database", () => {
    const voice = MODULES.flatMap((module) => module.routes
      .filter((route) => route.path.endsWith('/voice'))
      .map((route) => ({ name: `${route.method} /api/m/${module.id}${route.path}`, source: route.handler.toString() })));
    expect(voice.map(({ name }) => name).sort()).toEqual([...DOORS.map(({ path }) => path), ...DOORS_WITH_GOOGLE].map((path) => `POST ${path}`).sort());
    for (const { name, source } of voice) {
      const gate = source.indexOf('patDoor(ctx)');
      expect(gate, name).toBeGreaterThan(-1);
      for (const later of ['ctx.body', 'ctx.db']) {
        const at = source.indexOf(later);
        if (at !== -1) expect(gate, `${name}: patDoor before ${later}`).toBeLessThan(at);
      }
    }
    expect(typeof patDoor).toBe('function');
    expect(typeof refusePatHouseToken).toBe('function');
  });

  test('every non-admin write route in calendar and grocery either is a patDoor route or calls refusePatHouseToken', () => {
    const check = MODULES.filter((m) => m.id === 'grocery' || m.id === 'calendar').flatMap((m) =>
      m.routes
        .filter((r) => !r.admin && (r.scope === 'grocery:write' || r.scope === 'calendar:write'))
        .map((r) => ({ name: `${r.method} /api/m/${m.id}${r.path}`, path: r.path, source: r.handler.toString() })),
    );
    expect(check.length).toBeGreaterThanOrEqual(5);
    for (const route of check) {
      if (route.path.endsWith('/voice')) expect(route.source, route.name).toContain('patDoor(ctx)');
      else expect(route.source, route.name).toContain('refusePatHouseToken(ctx)');
    }
  });
});

describe("Pat's house token is refused outside her three voice doors", () => {
  test('walking every route in calendar and grocery: 403 everywhere except the three voice doors', async () => {
    const h = house();
    const seededItemId = rid('gri');
    h.app.db.query(
      "INSERT INTO grocery_items(id,name,norm_name,qty_note,state,added_by,created_at,resolved_at) VALUES(?,?,?,NULL,'active',?,?,NULL)",
    ).run(seededItemId, 'Fixture Milk', 'fixture milk', h.pat, new Date(NOON).toISOString());

    const voicePaths = new Set([
      'POST /api/m/grocery/dinner/voice',
      'POST /api/m/calendar/countdowns/voice',
      'POST /api/m/calendar/events/voice',
    ]);
    const substitute = (path: string) =>
      path
        .replace(':id', seededItemId)
        .replace(':day', '2026-11-22');
    const bodyFor = (method: string, path: string): unknown => {
      if (method === 'GET') return undefined;
      if (path === '/api/m/grocery/items') return { name: 'Pat should not add this' };
      if (path === '/api/m/grocery/dinner/voice') return { dish: 'Fixture tacos' };
      if (path === '/api/m/calendar/countdowns/voice') return { name: 'Fixture trip', day: '2026-12-12' };
      if (path === '/api/m/calendar/events/voice') return { key: 'walk-idempotency', title: 'Fixture voice', day: '2026-12-12', start: '09:00' };
      return {};
    };

    const routes = MODULES.filter((m) => m.id === 'grocery' || m.id === 'calendar').flatMap((m) =>
      m.routes.map((r) => ({ method: r.method, path: `/api/m/${m.id}${r.path}` })),
    );
    expect(routes.length).toBeGreaterThanOrEqual(20);

    for (const ip of [STUDIO_IP, HOUSE_IP]) {
      for (const route of routes) {
        const key = `${route.method} ${route.path}`;
        const body = bodyFor(route.method, route.path);
        const res = await h.app.fetch(new Request(`http://burrow.local${substitute(route.path)}`, {
          method: route.method,
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            authorization: `Bearer ${h.patToken.token}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }), ip);

        if (voicePaths.has(key)) {
          if (ip === STUDIO_IP) expect(res.status, `${key} @ ${ip}`).toBe(403);
          else if (route.path === '/api/m/calendar/events/voice') expect(res.status, `${key} @ ${ip}`).toBe(409); // patDoor passed; wall Google key is unset
          else expect(res.status, `${key} @ ${ip}`).toBe(200);
        } else {
          expect(res.status, `${key} @ ${ip}`).toBe(403);
        }
      }
    }

    // Ordinary grocery items were untouched by Pat's house token.
    const items = h.app.db.query<{ id: string; state: string }, []>('SELECT id, state FROM grocery_items').all();
    expect(items).toEqual([{ id: seededItemId, state: 'active' }]);

    // Another guest (not Pat) with grocery:write can still use the ordinary grocery routes.
    const visitorToken = mintToken(h.app.db, 'Visitor grocery', ['grocery:read', 'grocery:write'], h.visitor).token;
    const added = await h.knock('/api/m/grocery/items', { name: 'Visitor apples' }, { bearer: visitorToken }, STUDIO_IP);
    expect(added).toBe(200);
    const done = await h.knock(`/api/m/grocery/items/${seededItemId}/done`, {}, { bearer: visitorToken }, STUDIO_IP);
    expect(done).toBe(200);
  });
});

for (const door of DOORS) {
  describe(`${door.path} opens only to Pat`, () => {
    test("Pat's named token, from the house network, passes", async () => {
      const h = house();
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token })).toBe(200);
      expect(h.count(door.rows)).toBe(1);
    });

    test("another guest's token, a parent's keeper token, a parent signed in and a girl's token are refused", async () => {
      const h = house();
      const visitor = mintToken(h.app.db, 'Visitor helper', [...PAT_HOUSE_SCOPES], h.visitor).token;
      const keeper = mintToken(h.app.db, 'Alex keeper', ['calendar:read', 'calendar:write', 'calendar:keeper', 'grocery:read', 'grocery:write', 'grocery:keeper'], userId('Alex')).token;
      const girl = mintToken(h.app.db, 'Nora helper', [...PAT_HOUSE_SCOPES], userId('Nora')).token;
      for (const [who, auth] of [
        ['another guest', { bearer: visitor }],
        ["a parent's keeper token", { bearer: keeper }],
        ['a parent signed in', { cookie: h.cookie(userId('Sam')) }],
        ["a girl's token", { bearer: girl }],
      ] as const) {
        expect(await h.knock(door.path, door.body, auth), who).toBe(403);
      }
      expect(h.count(door.rows)).toBe(0);
    });

    test('the public door is a 404, and an address outside the wall\'s networks is refused', async () => {
      const h = house();
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token }, HOUSE_IP, { 'cf-connecting-ip': '203.0.113.9' })).toBe(404);
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token }, STUDIO_IP)).toBe(403);
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token }, '127.0.0.1')).toBe(403);
      expect(h.count(door.rows)).toBe(0);
    });

    test('each unset setting closes the door', async () => {
      for (const unset of ['BURROW_PAT_TOKEN_ID', 'BURROW_PAT_USERNAME', 'BURROW_WALL_NETS'] as const) {
        const h = house();
        delete process.env[unset];
        expect(await h.knock(door.path, door.body, { bearer: h.patToken.token }), unset).toBe(403);
        process.env[unset] = '   ';
        expect(await h.knock(door.path, door.body, { bearer: h.patToken.token }), `${unset} blank`).toBe(403);
        expect(h.count(door.rows)).toBe(0);
      }
    });

    test('the named token on another account, a disabled house account, or a renamed one is refused', async () => {
      let h = house();
      process.env.BURROW_PAT_USERNAME = 'visitor.fixture';
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token })).toBe(403);
      h = house();
      h.app.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), h.pat);
      // A disabled account's token is no token at all: refused before any door.
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token })).toBe(401);
      h = house();
      h.app.db.query("UPDATE users SET username = 'pat.renamed.fixture' WHERE id = ?").run(h.pat);
      expect(await h.knock(door.path, door.body, { bearer: h.patToken.token })).toBe(403);
      h = house();
      const parentBound = mintToken(h.app.db, 'Sam helper', [...PAT_HOUSE_SCOPES], userId('Sam'));
      process.env.BURROW_PAT_TOKEN_ID = parentBound.id;
      process.env.BURROW_PAT_USERNAME = 'sam';
      expect(await h.knock(door.path, door.body, { bearer: parentBound.token })).toBe(403);
      expect(h.count(door.rows)).toBe(0);
    });

    test('a token with one scope too many, or one too few, is refused', async () => {
      // Too many: another room's scope, or the read scopes her doors never ask for. Too few: one room's write alone.
      for (const scopes of [[...PAT_HOUSE_SCOPES, 'owlery:read'], [...PAT_HOUSE_SCOPES, 'calendar:read', 'grocery:read'], PAT_HOUSE_SCOPES.filter((scope) => scope !== 'calendar:write')]) {
        const h = house();
        const wider = mintToken(h.app.db, 'Pat house, other scopes', [...scopes], h.pat);
        process.env.BURROW_PAT_TOKEN_ID = wider.id;
        expect(await h.knock(door.path, door.body, { bearer: wider.token }), scopes.join(' ')).toBe(403);
        expect(h.count(door.rows)).toBe(0);
      }
    });
  });
}

describe("Pat's Zone Mode token is untouched by the gate", () => {
  afterEach(cleanupZone);

  test('with the gate switched on, the parent-bound Zone Mode token works Zone Mode as before and opens no voice door', async () => {
    const h = zoneHouse();
    const house = createUser(h.app.db, { name: 'Pat House __fixture__', username: PAT_USERNAME, role: 'guest', auth_kind: 'password', glyph: 'P' });
    setGrants(h.app.db, house.id, ['calendar', 'grocery']);
    const patHouse = mintToken(h.app.db, 'Pat house', [...PAT_HOUSE_SCOPES], house.id);
    Object.assign(process.env, { BURROW_PAT_TOKEN_ID: patHouse.id, BURROW_PAT_USERNAME: PAT_USERNAME, BURROW_WALL_NETS: '127.0.0.1' });
    const zone = h.token('Pat', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
    for (const action of ['start', 'extend', 'restart', 'stop'] as const) {
      const res = await h.bearer(zone, `/api/m/tasks/zone-mode/${action}`, 'POST');
      expect(res.status, action).toBe(200);
      expect((await res.json() as { ok: boolean }).ok, action).toBe(true);
    }
    expect((await (await h.bearer(zone, '/api/m/tasks/zone-mode')).json() as { can_control: boolean }).can_control).toBe(true);
    // The Zone Mode token is not Pat's house token, so no voice door opens to it.
    for (const door of DOORS) expect((await h.bearer(zone, door.path, 'POST', door.body)).status, door.path).toBe(403);
    // And Pat's house token reaches no Zone Mode control: Tasks is family-only.
    expect((await h.bearer(patHouse.token, '/api/m/tasks/zone-mode/start', 'POST')).status).toBe(403);
  });
});
