// Smooth pass round 3 (ISA Decisions 2026-11-12 19:40 S1 and 19:50 A1/A2): every answer under /api/
// names who it was produced for. Invented people and data only; no network (fetch is refused for the whole file).
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, getUser, getUserByUsername, mintToken, setDisabled, setGrants, setSecret, stampOf, updateUser } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import type { BurrowModule } from '../server/module.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { ADMIN_ROUTES, CORE_ROUTES, moduleRoutes, type RouteProbe } from '../tools/agent-reach.ts';
import {
  ANSWERED_AS_HEADER, ANSWERED_AS_NOBODY, ANSWERED_AS_STAMP, ANSWERED_AS_UNRESOLVED,
} from '../shared/answered-as.ts';

const HOST = 'burrow.local';
const realFetch = globalThis.fetch;
const savedEnv = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
const dirs: string[] = [];

beforeAll(() => {
  for (const [key] of savedEnv) delete process.env[key];
  process.env.BURROW_TZ = 'America/Chicago';
  globalThis.fetch = ((input: unknown) => Promise.reject(new Error(`no network in this test: ${String(input)}`))) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
  for (const [key, value] of savedEnv) process.env[key] = value;
});
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

type House = ReturnType<typeof house>;

function house(path = ':memory:') {
  const app = createApp(path);
  if (path === ':memory:' || !getUser(app.db, userId('Alex'))) seedUsers(app.db);
  const guest = getUserByUsername(app.db, 'synthetic.guest') ?? createUser(app.db, {
    name: 'Synthetic Guest', username: 'synthetic.guest', role: 'guest', auth_kind: 'password', glyph: 'x',
  });
  function session(person: string, actingAs: string | null = null): { raw: string; headers: Record<string, string> } {
    const raw = rid('session') + 'synthetic';
    app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES(?,?,?,?,?)')
      .run(sha256(raw), person, new Date().toISOString(), '2100-01-01T00:00:00Z', actingAs);
    return { raw, headers: { cookie: `${COOKIE}=${raw}` } };
  }
  function call(path: string, headers: Record<string, string> = {}, method = 'GET', body?: string): Promise<Response> {
    const write = method !== 'GET' && method !== 'HEAD';
    return app.fetch(new Request(`http://${HOST}${path}`, {
      method,
      headers: { host: HOST, ...(write ? { origin: `http://${HOST}`, 'content-type': 'application/json' } : {}), ...headers },
      body: write ? (body ?? '{}') : undefined,
    }));
  }
  return { app, guest, session, call };
}

const stamp = (response: Response): string | null => response.headers.get(ANSWERED_AS_HEADER);

async function stampFor(h: House, headers: Record<string, string>): Promise<string> {
  const value = stamp(await h.call('/api/session', headers));
  expect(value).not.toBeNull();
  return value!;
}

/** Every `:name` segment becomes a placeholder that names nothing real. */
function fill(route: RouteProbe): string {
  return route.path.split('/').map((segment) => (segment.startsWith(':') ? 'placeholder' : segment)).join('/');
}

type Outcome = 'success' | 'refusal' | 'not-found' | 'thrown' | 'other';
function outcome(status: number): Outcome {
  if (status >= 200 && status < 300) return 'success';
  if (status === 401 || status === 403) return 'refusal';
  if (status === 404) return 'not-found';
  if (status >= 500) return 'thrown';
  return 'other';
}

describe('the stamp on every answer (A1)', () => {
  test('every registered route, for each kind of caller and each kind of answer, carries exactly that caller\'s stamp', async () => {
    const h = house();
    setGrants(h.app.db, h.guest.id, ['grocery', 'calendar']);
    const viewing = h.session(userId('Alex'), userId('Nora'));
    const minted = mintToken(h.app.db, 'Synthetic agent', ['core:read', 'grocery:read'], userId('Sam'));
    const callers: Record<string, Record<string, string>> = {
      nobody: {},
      child: h.session(userId('Nora')).headers,
      parent: h.session(userId('Alex')).headers,
      guest: h.session(h.guest.id).headers,
      'parent viewing as a child': viewing.headers,
      'agent token': { authorization: `Bearer ${minted.token}` },
    };
    // A handler that throws something the router does not know: the answer is a 500 and still names its caller.
    const grocery = MODULES.find((m) => m.id === 'grocery')!;
    const thrower = { method: 'GET' as const, path: '/synthetic-thrower', scope: 'core:read', handler: () => { throw new Error('synthetic crash'); } };
    grocery.routes.push(thrower as unknown as BurrowModule['routes'][number]);
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);   // the router logs the synthetic crash
    try {
      const routes = [...CORE_ROUTES, ...ADMIN_ROUTES, ...moduleRoutes()];
      expect(routes.length).toBeGreaterThan(150);                          // the corpus is not empty (CLAUDE.md: audit the audit)
      const seen: Record<string, Set<string>> = {};
      const kinds: Record<string, Set<Outcome>> = {};
      for (const [who, headers] of Object.entries(callers)) {
        const expected = await stampFor(h, headers);
        seen[who] = new Set();
        kinds[who] = new Set();
        for (const route of routes) {
          // The viewing session is put back before every request, so a route that ends view-as cannot move the caller.
          h.app.db.query('UPDATE sessions SET acting_as = ? WHERE id = ?').run(userId('Nora'), sha256(viewing.raw));
          const response = await h.call(fill(route), headers, route.method);
          const value = stamp(response);
          expect(value, `${who} ${route.method} ${route.path} (${response.status})`).toBe(expected);
          seen[who]!.add(value!);
          kinds[who]!.add(outcome(response.status));
        }
      }
      // Each kind of answer was really met: success, refusal, not-found and a thrown handler, by every caller who
      // can reach them (nobody is refused before any handler; a parent is refused nothing).
      for (const who of Object.keys(callers)) {
        const want: Outcome[] = who === 'nobody' ? ['success', 'refusal']
          : who === 'parent' ? ['success', 'not-found', 'thrown'] : ['success', 'refusal', 'not-found', 'thrown'];
        expect([...kinds[who]!], who).toEqual(expect.arrayContaining(want));
      }
      const values = Object.values(seen).map((set) => [...set][0]!);
      expect(new Set(values).size).toBe(Object.keys(callers).length);       // six callers, six values
      expect([...seen.nobody!]).toEqual([ANSWERED_AS_NOBODY]);
      for (const who of Object.keys(callers).filter((w) => w !== 'nobody')) expect([...seen[who]!][0], who).toMatch(ANSWERED_AS_STAMP);
    } finally {
      quiet.mockRestore();
      grocery.routes.splice(grocery.routes.indexOf(thrower as unknown as BurrowModule['routes'][number]), 1);
    }
  }, 120_000);

  test('answers made before any actor exists carry the neutral value', async () => {
    const h = house();
    const parent = h.session(userId('Alex')).headers;
    // the cross-origin refusal (fetch metadata), before the router resolves anyone
    const crossSite = await h.call('/api/home', { ...parent, 'sec-fetch-site': 'cross-site' });
    expect(crossSite.status).toBe(403);
    expect(stamp(crossSite)).toBe(ANSWERED_AS_UNRESOLVED);
    // the Origin check on a write
    const badOrigin = await h.app.fetch(new Request(`http://${HOST}/api/m/grocery/items`, {
      method: 'POST', headers: { host: HOST, ...parent, origin: 'http://elsewhere.invalid', 'content-type': 'application/json' }, body: '{}',
    }));
    expect(badOrigin.status).toBe(403);
    expect(stamp(badOrigin)).toBe(ANSWERED_AS_UNRESOLVED);
    // the wall behind Cloudflare
    const wall = await h.call('/api/panel', { 'cf-connecting-ip': '203.0.113.9' });
    expect(wall.status).toBe(404);
    expect(stamp(wall)).toBe(ANSWERED_AS_UNRESOLVED);
    // a token the house does not know
    const unknownToken = await h.call('/api/home', { authorization: 'Bearer bt_synthetic_unknown' });
    expect(unknownToken.status).toBe(401);
    expect(stamp(unknownToken)).toBe(ANSWERED_AS_UNRESOLVED);
    // the sign-in answer, wrong and right
    await setSecret(h.app.db, userId('Sam'), 'synthetic-password');
    const wrong = await h.call('/api/session', {}, 'POST', JSON.stringify({ username: 'sam', secret: 'not-it-at-all' }));
    expect(wrong.status).toBe(401);
    expect(stamp(wrong)).toBe(ANSWERED_AS_UNRESOLVED);
    const right = await h.call('/api/session', {}, 'POST', JSON.stringify({ username: getUser(h.app.db, userId('Sam'))!.username, secret: 'synthetic-password' }));
    expect(right.status).toBe(200);
    expect(stamp(right)).toBe(ANSWERED_AS_UNRESOLVED);
    // a host the house is not allowed to answer for
    process.env.BURROW_ALLOWED_HOSTS = 'burrow.example';
    try {
      const misdirected = await h.call('/api/home', parent);
      expect(misdirected.status).toBe(421);
      expect(stamp(misdirected)).toBe(ANSWERED_AS_UNRESOLVED);
    } finally {
      delete process.env.BURROW_ALLOWED_HOSTS;
    }
  });

  test('sign-out and both view-as writes are stamped with the actor they were answered as', async () => {
    const h = house();
    const parent = h.session(userId('Alex'));
    const parentStamp = await stampFor(h, parent.headers);
    const start = await h.call(`/api/admin/impersonate/${userId('Nora')}`, parent.headers, 'POST');
    expect(start.status).toBe(200);
    expect(stamp(start)).toBe(parentStamp);                                 // answered as the parent who started it
    const viewingStamp = await stampFor(h, parent.headers);
    expect(viewingStamp).not.toBe(parentStamp);
    const end = await h.call('/api/admin/impersonate', parent.headers, 'DELETE');
    expect(end.status).toBe(200);
    expect(stamp(end)).toBe(viewingStamp);                                  // answered as the child being viewed
    expect(await stampFor(h, parent.headers)).toBe(parentStamp);
    const out = await h.call('/api/session', parent.headers, 'DELETE');
    expect(out.status).toBe(200);
    expect(stamp(out)).toBe(parentStamp);                                   // the person who was signed in
    expect(await stampFor(h, parent.headers)).toBe(ANSWERED_AS_NOBODY);
  });

  test('nothing outside /api/ is stamped', async () => {
    const h = house();
    const page = await h.call('/', h.session(userId('Alex')).headers);
    expect(page.headers.has(ANSWERED_AS_HEADER)).toBe(false);
  });
});

describe('what the stamp holds (A2)', () => {
  test('one actor, one stamp: on every route and across a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'burrow-answered-as-'));
    dirs.push(dir);
    const path = join(dir, 'restart.sqlite');
    const first = house(path);
    const child = first.session(userId('Leo'));
    const before = await stampFor(first, child.headers);
    expect(stamp(await first.call('/api/home', child.headers))).toBe(before);
    first.app.db.close();
    const second = house(path);
    expect(await stampFor(second, child.headers)).toBe(before);
    second.app.db.close();
  });

  test('a role change, a view-as change, a different real parent behind the same view-as, and a guest\'s grant change each change it', async () => {
    const h = house();
    const leo = h.session(userId('Leo')).headers;
    const asMember = await stampFor(h, leo);
    updateUser(h.app.db, userId('Leo'), { role: 'guest' });
    const asGuest = await stampFor(h, leo);
    expect(asGuest).not.toBe(asMember);

    const alex = h.session(userId('Alex'), userId('Nora')).headers;
    const sam = h.session(userId('Sam'), userId('Nora')).headers;
    const alexAsNora = await stampFor(h, alex);
    const samAsNora = await stampFor(h, sam);
    expect(alexAsNora).not.toBe(samAsNora);
    const nora = await stampFor(h, h.session(userId('Nora')).headers);
    expect(alexAsNora).not.toBe(nora);
    h.app.db.query('UPDATE sessions SET acting_as = ? WHERE id = ?').run(userId('Eli'), sha256(alex.cookie.split('=')[1]!));
    expect(await stampFor(h, alex)).not.toBe(alexAsNora);

    const guest = h.session(h.guest.id).headers;
    setGrants(h.app.db, h.guest.id, ['grocery']);
    const oneGrant = await stampFor(h, guest);
    setGrants(h.app.db, h.guest.id, ['grocery', 'calendar']);
    const twoGrants = await stampFor(h, guest);
    expect(twoGrants).not.toBe(oneGrant);
    setGrants(h.app.db, h.guest.id, ['calendar', 'grocery']);
    expect(await stampFor(h, guest)).toBe(twoGrants);                      // the set, not the order it was given in
  });

  test('a viewed person disabled mid-session: the very next answer is stamped as the real parent', async () => {
    const h = house();
    const parent = h.session(userId('Alex'), userId('Nora')).headers;
    const viewing = await stampFor(h, parent);
    setDisabled(h.app.db, userId('Nora'), true);
    const next = stamp(await h.call('/api/home', parent));
    expect(next).not.toBe(viewing);
    expect(next).toBe(await stampFor(h, h.session(userId('Alex')).headers));
  });

  test('adding a module to the registry does not change a member\'s or a parent\'s stamp', async () => {
    const h = house();
    const member = h.session(userId('Maya')).headers;
    const parent = h.session(userId('Sam')).headers;
    const guest = h.session(h.guest.id).headers;
    setGrants(h.app.db, h.guest.id, ['grocery']);
    const before = [await stampFor(h, member), await stampFor(h, parent), await stampFor(h, guest)];
    const extra = { ...MODULES.find((m) => m.id === 'grocery')!, id: 'synthetic-new-room', routes: [], migrations: [] } as BurrowModule;
    MODULES.push(extra);
    try {
      expect([await stampFor(h, member), await stampFor(h, parent), await stampFor(h, guest)]).toEqual(before);
    } finally {
      MODULES.splice(MODULES.indexOf(extra), 1);
    }
  });

  test('it holds no session id, token, cookie, name or other secret, and a pure function of the actor computes it', async () => {
    const h = house();
    const child = h.session(userId('Eli'));
    const minted = mintToken(h.app.db, 'Synthetic agent', ['core:read'], userId('Alex'));
    const values = [await stampFor(h, child.headers), await stampFor(h, { authorization: `Bearer ${minted.token}` })];
    const eli = getUser(h.app.db, userId('Eli'))!;
    const forbidden = [child.raw, sha256(child.raw), child.raw.slice(0, 12), minted.token, sha256(minted.token), minted.token.slice(0, 12),
      eli.name, eli.username!, eli.slug, 'Synthetic agent', COOKIE];
    for (const value of values) {
      expect(value).toMatch(ANSWERED_AS_STAMP);
      for (const secret of forbidden) expect(value.includes(secret), secret).toBe(false);
    }
    // the same actor, built by hand, gives the same value: no salt, no clock, no process state
    expect(stampOf({ kind: 'user', user: eli, scopes: ['anything'] })).toBe(values[0]!);
    expect(stampOf({ kind: 'anon', scopes: [] })).toBe(ANSWERED_AS_NOBODY);
  });
});
