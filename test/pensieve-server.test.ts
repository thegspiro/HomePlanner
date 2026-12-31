import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, familyGrants, mintToken, setGrants } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { inNets } from '../server/lib/nets.ts';
import { requestTimeoutSeconds } from '../server/lib/request-timeout.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { allMigrations, MODULES, navigation } from '../server/modules/index.ts';
import { shiftDay, startOfDay } from '../server/modules/calendar/time.ts';
import { forgetVerdicts, VERDICT_MS, WALL_VERDICT_GRACE_MS } from '../server/modules/pensieve/bytes.ts';
import { wallFirstName } from '../server/modules/pensieve/view.ts';
import { cacheDir, cacheKey, sweepOrphans } from '../server/modules/pensieve/cache.ts';
import { clipDir, drainMotionForTests, setMotionDepsForTests } from '../server/modules/pensieve/motion.ts';
import { pensieve } from '../server/modules/pensieve/index.ts';
import { forgetWallDays, WALL_DAY_MS, WALL_DAY_RETRY_MS, wallDayView } from '../server/modules/pensieve/view.ts';
import { agoWords, rankYear, storedItem } from '../server/modules/pensieve/items.ts';
import { pollMs, serverSyncState, startPensieve, stopPensieve, storedPeople, storedPeoples, storedToday, storedTodays, syncPensieve, dayWindow, yearWindow } from '../server/modules/pensieve/sync.ts';
import { addServer, immichServers, PRIMARY_SERVER, registeredIds, removeServer, serverById } from '../server/modules/pensieve/servers.ts';
import { saveWallSettings, wallFingerprint, wallSettings } from '../server/modules/pensieve/wall-sources.ts';
import { MAX_SEARCH_PAGES, searchMetadataAll } from '../server/modules/pensieve/immich.ts';
import { photosAndVideos, pensieveHomeRow } from '../client/src/pensieve.ts';
import { allPhotos, daySet, slidesSet } from '../client/src/wall/memories/model.ts';
import { countOf, NOT_IN_THE_EXPORT } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { crowdedDay, fakeImmich, JPEG, library, libraryRest, localToday, PEOPLE, uid, VIDEO, WEBP, YEARS, ZONE, at as atLocal, type FakeAsset } from './fixtures/pensieve-immich.ts';

const KEY = 'SENTINEL';
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/** In-process tests never inherit a real integration login. */
function isolateEnv(vars: Record<string, string>): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

type House = ReturnType<typeof house>;

function house(opts: { connected?: boolean; fail?: (path: string) => Response | null; env?: Record<string, string>; noPeople?: boolean; extra?: FakeAsset[] } = {}) {
  const today = localToday();
  const lib = library(today);
  if (opts.noPeople) for (const asset of lib.assets) delete asset.people;
  // Extension 2026-10-31 (C42-C44): more of the library, appended after the base set.
  if (opts.extra) lib.assets.push(...opts.extra);
  const fake = fakeImmich({
    key: KEY,
    assets: lib.assets,
    smart: { crocodile: [lib.archived.id, lib.crocodile.id, lib.y12.id], 'nora reed': [], nora: [] },
    fail: opts.fail,
  });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'pensieve-cache-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  isolateEnv({
    BURROW_PENSIEVE_CACHE: cache,
    ...(opts.connected === false ? {} : { BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY }),
    ...opts.env,
  });
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  seedUsers(app.db);
  const guest = createUser(app.db, { name: 'Pensieve Guest', username: 'pensieve.guest', role: 'guest', auth_kind: 'password', glyph: 'g' });
  setGrants(app.db, guest.id, familyGrants(MODULES.map((m) => m.id)));
  const ids: Record<string, string> = {
    Alex: userId('Alex'), Sam: userId('Sam'), Nora: userId('Nora'), Maya: userId('Maya'), guest: guest.id,
  };
  const cookies = new Map<string, string>();
  function cookie(who: string, actingAs: string | null = null): string {
    const tag = `${who}:${actingAs}`;
    if (!cookies.has(tag)) {
      const raw = rid('session');
      app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES(?,?,?,?,?)')
        .run(sha256(raw), ids[who]!, new Date().toISOString(), '2100-01-01T00:00:00Z', actingAs);
      cookies.set(tag, `${COOKIE}=${raw}`);
    }
    return cookies.get(tag)!;
  }
  async function call(path: string, who: string | Record<string, string> | null = 'Nora', init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const auth = who === null ? {} : typeof who === 'string' ? { cookie: cookie(who) } : who;
    return app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', ...auth, ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }));
  }
  async function json(path: string, who: Parameters<typeof call>[1] = 'Nora', init: Parameters<typeof call>[2] = {}) {
    const response = await call(path, who, init);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  }
  return { today, lib, fake, cache, app, db: app.db, ids, cookie, call, json };
}

const P = '/api/m/pensieve';

async function synced(opts: Parameters<typeof house>[0] = {}): Promise<House> {
  const h = house(opts);
  const outcome = await syncPensieve(h.db);
  expect(outcome.result).toBe('synced');
  return h;
}

function thisYear(today: string): number {
  return Number(today.slice(0, 4));
}

describe('F0 · registry and family-only (C1, C2, C3)', () => {
  test('C1: pensieve is one registry entry at index 5, between music and tasks', () => {
    expect(MODULES.filter((m) => m.id === 'pensieve')).toEqual([pensieve]);
    expect(MODULES[4]!.id).toBe('music');
    expect(MODULES[5]).toBe(pensieve);
    expect(MODULES[6]!.id).toBe('tasks');
    expect(MODULES[7]!.id).toBe('map');
  });

  test('ISC-42 shape: removing the registry line removes nav, schema, routes, widget, panel and export', () => {
    isolateEnv({});
    const without = MODULES.filter((m) => m.id !== 'pensieve');
    expect(without.length).toBe(MODULES.length - 1);
    expect(navigation(MODULES).some((n) => n.href === '/pensieve')).toBe(true);
    expect(navigation(without).some((n) => n.href === '/pensieve')).toBe(false);
    const db = openDb(':memory:', allMigrations(without));
    cleanups.push(() => db.close());
    expect(db.query("SELECT name FROM sqlite_master WHERE name LIKE 'pensieve_%'").all()).toEqual([]);
    const full = openDb(':memory:', allMigrations());
    cleanups.push(() => full.close());
    seedUsers(full);
    full.query('INSERT INTO pensieve_people (person_id, user_id, immich_name) VALUES (?,?,?)').run(uid(), userId('Nora'), 'Nora Reed');
    expect(collectExport(full).some((f) => f.path.startsWith('pensieve/'))).toBe(true);
    expect(collectExport(full, without).some((f) => f.path.startsWith('pensieve/'))).toBe(false);
  });

  test('C2: family sessions carry the Pensieve nav entry and widget; a guest has neither and every route refuses her', async () => {
    const h = await synced();
    for (const who of ['Alex', 'Nora']) {
      const session = await h.json('/api/session', who);
      expect(session.body.nav).toContainEqual({ label: 'Pensieve', glyph: '🌀', href: '/pensieve', order: 77 });
      const home = await h.json('/api/home', who);
      expect(home.body.widgets.pensieve.status).toBe('ok');
    }
    const session = await h.json('/api/session', 'guest');
    expect(session.body.nav.some((n: { href: string }) => n.href === '/pensieve')).toBe(false);
    const home = await h.json('/api/home', 'guest');
    expect('pensieve' in home.body.widgets).toBe(false);
    const routes = pensieve.routes;
    expect(routes.length).toBe(29); // People linking Task 2: PUT /faces/:id/links and DELETE /faces/:id/links/:server/:personId; Wall photo sources: GET and PUT /wall-sources; C42-C43: /years, /year/:year and /today/:year joined the ten; Phase 56 C1: GET /faces and its two PUTs; lane F: GET and PUT /front; Task 5: /asset/:server/:id/thumb|preview|video, /person/:server/:id and its face; Task 7: /member/:userId and PUT /mapping/:server/:personId
    for (const route of routes) {
      const path = P + route.path.replace(':server', 'primary').replace(':id', h.lib.y24[0]!.id).replace(':personId', PEOPLE.nora.id);
      const r = await h.json(path, 'guest', route.method === 'GET' ? {} : { method: route.method, body: { userId: null } });
      expect(r.status, `${route.method} ${path}`).toBe(403);
    }
    // A forced grant row cannot open it either.
    expect(() => setGrants(h.db, h.ids.guest!, ['pensieve'])).toThrow();
  });

  test('C3: pensieve:keeper is mintable to a Keeper-bound agent, with its own desk label', async () => {
    const h = house();
    const scopes = await h.json('/api/admin/scopes', 'Alex');
    expect(scopes.status).toBe(200);
    const option = scopes.body.find((o: { scope: string }) => o.scope === 'pensieve:keeper');
    expect(option).toEqual({ scope: 'pensieve:keeper', label: 'Pensieve · who is who in the photos (acts for a Keeper)', family_only: true });
    expect(mintToken(h.db, 'Pensieve keeper agent', ['pensieve:read', 'pensieve:write', 'pensieve:keeper'], h.ids.Alex).token).toBeString();
  });
});

describe('F1 · the Immich door (C9, C10, C11)', () => {
  const dir = resolve(import.meta.dir, '../server/modules/pensieve');
  const sources = () => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => ({ f, src: readFileSync(join(dir, f), 'utf8') }));

  test('C9: immich.ts is the only file in the module that calls fetch, and it reads the two env names', () => {
    const files = sources();
    expect(files.length).toBeGreaterThanOrEqual(6); // audit the audit: the corpus is the real module
    const callers = files.filter(({ src }) => /\bfetch\s*\(/.test(src)).map(({ f }) => f);
    expect(callers).toEqual(['immich.ts']);
    const immich = readFileSync(join(dir, 'immich.ts'), 'utf8');
    expect(immich.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(immich).toContain('process.env.BURROW_IMMICH_URL');
    expect(immich).toContain('process.env.BURROW_IMMICH_KEY');
    // The key is used in exactly one place: the x-api-key header.
    expect(immich.match(/cfg\.key/g)).toHaveLength(1);
    expect(immich).toMatch(/'x-api-key': cfg\.key/);
    for (const { f, src } of files) if (f !== 'immich.ts') expect(/process\.env\.BURROW_IMMICH/.test(src), f).toBe(false);
  });

  test('C10: immich.ts names only GET, plus POST to the two search paths, and only the verified paths', () => {
    const immich = readFileSync(join(dir, 'immich.ts'), 'utf8');
    const methods = [...immich.matchAll(/method: '([A-Z]+)'/g)].map((m) => m[1]);
    expect(methods.length).toBeGreaterThan(5);
    expect([...new Set(methods)].sort()).toEqual(['GET', 'POST']);
    expect(immich).toContain("type SearchPath = '/search/metadata' | '/search/smart';");
    expect(immich).toMatch(/\| \{ method: 'POST'; path: SearchPath; body: unknown \}/);
    for (const m of immich.matchAll(/method: 'POST', path: '([^']+)'/g)) expect(['/search/metadata', '/search/smart']).toContain(m[1]!);
    const paths = [...immich.matchAll(/path: [`']([^`']+)[`']/g), ...immich.matchAll(/readImage\(cfg, `([^`]+)`/g)].map((m) => m[1]!);
    expect(paths.length).toBeGreaterThanOrEqual(8);
    const allowed = [
      /^\/timeline\/buckets\?size=MONTH$/, /^\/search\/metadata$/, /^\/search\/smart$/, /^\/albums(\?shared=true)?$/, /^\/tags$/, /^\/server\/version$/, /^\/people\?withHidden=false&size=\d+$/,
      /^\/people\/\$\{id\}\/thumbnail$/, /^\/assets\/\$\{id\}$/, /^\/assets\/\$\{id\}\/thumbnail\?size=\$\{size\}$/, /^\/assets\/\$\{id\}\/video\/playback$/,
    ];
    for (const path of paths) expect(allowed.some((re) => re.test(path)), path).toBe(true);
    for (const verb of ['PUT', 'PATCH', 'DELETE']) expect(immich.includes(`'${verb}'`), verb).toBe(false);
  });

  test('C10 at run time: every request Immich saw was a GET or one of the two searches, keyed only in the header', async () => {
    const h = await synced();
    await h.json(`${P}/search?q=crocodile`);
    await h.json(`${P}/person/${PEOPLE.nora.id}`);
    await h.call(`${P}/asset/${h.lib.y24[0]!.id}/thumb`);
    await h.call(`${P}/asset/${h.lib.crocodile.id}/video`, 'Nora', { headers: { range: 'bytes=0-9' } });
    await h.call(`${P}/person/${PEOPLE.nora.id}/face`);
    expect(h.fake.seen.length).toBeGreaterThan(8);
    for (const s of h.fake.seen) {
      expect(s.method === 'GET' || (s.method === 'POST' && ['/api/search/metadata', '/api/search/smart'].includes(s.path)), `${s.method} ${s.path}`).toBe(true);
      expect(s.key).toBe(KEY);
      expect(s.url.includes(KEY)).toBe(false);
    }
  });

  test('C11: with either variable unset the module is dormant: one line, no timer, no request, not_connected everywhere', async () => {
    const halves: Record<string, string>[] = [{}, { BURROW_IMMICH_URL: 'http://127.0.0.1:9' }, { BURROW_IMMICH_KEY: KEY }];
    for (const env of halves) {
      const h = house({ connected: false, env });
      const realFetch = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => { requests++; return realFetch(...args); }) as typeof fetch;
      cleanups.push(() => { globalThis.fetch = realFetch; });
      const log = spyOn(console, 'log');
      const interval = spyOn(globalThis, 'setInterval');
      try {
        startPensieve(h.db);
        expect(log.mock.calls.filter((c) => String(c[0]).startsWith('Pensieve'))).toEqual([[
          'Pensieve is dormant: BURROW_IMMICH_URL and BURROW_IMMICH_KEY are not both set',
        ]]);
        expect(interval).not.toHaveBeenCalled();
        expect((await syncPensieve(h.db)).result).toBe('dormant');
      } finally {
        log.mockRestore();
        interval.mockRestore();
      }
      const today = await h.json(`${P}/today`);
      expect(today.body).toEqual({ status: 'not_connected', asOf: null, date: h.today, total: 0, years: [] });
      expect((await h.json(`${P}/search?q=crocodile`)).body).toEqual({ query: 'crocodile', status: 'not_connected', items: [] });
      expect((await h.json(`${P}/people`)).body).toEqual({ status: 'not_connected', people: [], family: [], unlinked: [] });
      expect((await h.json('/api/home')).body.widgets.pensieve).toEqual({ status: 'not_connected', asOf: null, total: 0, dayYears: [], years: [] });
      expect((await h.json('/api/panel', null)).body.blocks.pensieve).toEqual({ status: 'not_connected', asOf: null, slides: [], people: expect.any(Array), front: { rest: { from: '21:00', to: '06:00' }, live: [] } });
      for (const path of [`/person/${PEOPLE.nora.id}`, `/person/${PEOPLE.nora.id}/face`, `/asset/${h.lib.y12.id}/thumb`, `/asset/${h.lib.y12.id}/preview`, `/asset/${h.lib.crocodile.id}/video`]) {
        expect((await h.call(P + path)).status, path).toBe(404);
      }
      expect((await h.json(`${P}/mapping`, 'Alex')).body.people).toEqual([]);
      expect(requests).toBe(0);
      expect(h.fake.seen).toEqual([]);
    }
  });
});

describe('F1 · on this day (C12, C13, C14, C15)', () => {
  test('C12: every earlier year with assets on today\'s local date, each asked with that local day\'s UTC window; hidden rows excluded', async () => {
    const h = await synced();
    const md = h.today.slice(4);
    const metadata = h.fake.seen.filter((s) => s.path === '/api/search/metadata');
    expect(h.fake.seen.filter((s) => s.path === '/api/timeline/buckets')).toHaveLength(1);
    expect(metadata.map((s) => (s.body as { takenAfter: string }).takenAfter).sort()).toEqual(YEARS.map((y) => new Date(startOfDay(`${y}${md}`, ZONE)).toISOString()).sort());
    for (const s of metadata) {
      const body = s.body as Record<string, unknown>;
      const key = `${(body.takenAfter as string) && YEARS.find((y) => new Date(startOfDay(`${y}${md}`, ZONE)).toISOString() === body.takenAfter)}${md}`;
      expect(body).toEqual({
        takenAfter: new Date(startOfDay(key, ZONE)).toISOString(),
        takenBefore: new Date(startOfDay(shiftDay(key, 1), ZONE) - 1).toISOString(),
        size: 1000, withExif: true, withPeople: true, order: 'asc',
      });
    }
    const today = (await h.json(`${P}/today`)).body;
    expect(today.status).toBe('ok');
    expect(today.date).toBe(h.today);
    expect(Date.now() - Date.parse(today.asOf)).toBeLessThan(60_000);
    expect(today.years.map((y: { year: number }) => y.year)).toEqual(YEARS);
    expect(today.years.map((y: { count: number }) => y.count)).toEqual([5, 1, 1, 2]);
    expect(today.total).toBe(9);
    const shown = today.years.flatMap((y: { items: { id: string }[] }) => y.items.map((i) => i.id));
    for (const hidden of [h.lib.archived, h.lib.trashed, h.lib.locked, h.lib.before, h.lib.after, h.lib.thisYear]) expect(shown).not.toContain(hidden.id);
    expect(today.years.map((y: { ago: string }) => y.ago)).toEqual(YEARS.map((y) => agoWords(thisYear(h.today) - y)));
  });

  test('C15: items carry people (mapped name over Immich name), place, year, kind, duration and size, people-first', async () => {
    const h = await synced();
    const { lib } = h;
    const years = (await h.json(`${P}/today`)).body.years as { year: number; items: Record<string, unknown>[] }[];
    const y24 = years[0]!.items;
    expect(y24.map((i) => i.id)).toEqual([lib.y24[1]!.id, lib.y24[2]!.id, lib.y24[0]!.id, lib.y24[3]!.id, lib.y24[4]!.id]);
    expect(y24[0]).toEqual({
      id: lib.y24[1]!.id, server: 'primary', kind: 'image', year: 2024, takenAt: lib.y24[1]!.localDateTime, people: ['Nora Reed'], place: 'Oak Valley',
      durationSec: null, w: 4000, h: 3000,
      thumb: `${P}/asset/primary/${lib.y24[1]!.id}/thumb`, preview: `${P}/asset/primary/${lib.y24[1]!.id}/preview`, video: null,
    });
    expect(y24[1]!.people).toEqual(['Maya Reed']); // hidden and unnamed faces are omitted
    expect(y24[2]!.place).toBe('Pine Ridge'); // city only, never ", state"
    expect([y24[3]!.w, y24[3]!.h]).toEqual([3000, 4000]); // EXIF orientation 6 is a quarter turn
    expect([y24[4]!.w, y24[4]!.h]).toEqual([0, 0]);
    expect(years[2]!.items).toEqual([expect.objectContaining({ id: lib.video16.id, kind: 'video', durationSec: 43, video: `${P}/asset/primary/${lib.video16.id}/video` })]);
    expect(years[3]!.items.map((i) => [i.id, i.kind, i.durationSec, i.people, i.place])).toEqual([
      [lib.y12.id, 'image', null, [], 'Tyler'],
      [lib.crocodile.id, 'video', 12, ['Maya Reed'], 'Tyler'],
    ]);
    expect((await h.json(`${P}/mapping/${PEOPLE.nora.id}`, 'Alex', { method: 'PUT', body: { userId: h.ids.Nora } })).status).toBe(200);
    const after = (await h.json(`${P}/today`)).body.years as { items: { people: string[] }[] }[];
    expect(after[0]!.items[0]!.people).toEqual(['Nora']);
    expect(after[1]!.items[0]!.people).toEqual(['Nora', 'Maya Reed']);
  });

  test('reads that wait on Immich outlast Bun\'s ten quiet seconds; writes and other modules keep the default', () => {
    for (const path of [`${P}/search`, `${P}/asset/x/thumb`, `${P}/asset/x/video`, `${P}/person/x`, '/api/panel/m/pensieve/asset/x/preview']) {
      expect(requestTimeoutSeconds('GET', path), path).toBe(30);
    }
    expect(requestTimeoutSeconds('PUT', `${P}/mapping/x`)).toBeNull();
    expect(requestTimeoutSeconds('GET', '/api/m/pensieves/search')).toBeNull();
  });

  test('rankYear keeps at most twelve, one video, the shortest of three seconds or more', () => {
    const at = { localDateTime: '2012-10-31T10:00:00.000Z', fileCreatedAt: '2012-10-31T15:00:00.000Z' };
    const images = Array.from({ length: 15 }, () => storedItem({ id: uid(), type: 'IMAGE', ...at })!);
    const videos = ['0:00:01.0', '0:00:09.0', '0:00:04.0'].map((duration) => storedItem({ id: uid(), type: 'VIDEO', duration, ...at })!);
    const ranked = rankYear([...images, ...videos]);
    expect(ranked).toHaveLength(12);
    expect(ranked.filter((i) => i.kind === 'video').map((i) => i.durationSec)).toEqual([4]);
    expect(rankYear(images)).toHaveLength(12);
    expect(agoWords(1)).toBe('last year');
    expect(agoWords(7)).toBe('seven years ago');
    expect(agoWords(21)).toBe('21 years ago');
  });

  test('C13: the poll interval defaults to 15 minutes, never under 5, and only the start hook syncs', async () => {
    isolateEnv({});
    expect(pollMs()).toBe(900_000);
    for (const [value, want] of [['1000', 300_000], ['600000', 600_000], ['nonsense', 900_000], ['-5', 900_000]] as const) {
      process.env.BURROW_PENSIEVE_POLL_MS = value;
      expect(pollMs(), value).toBe(want);
    }
    const h = house();
    const interval = spyOn(globalThis, 'setInterval');
    const log = spyOn(console, 'log');
    try {
      startPensieve(h.db);
      cleanups.push(() => stopPensieve(h.db));
      expect(interval).toHaveBeenCalledTimes(1);
      expect(interval.mock.calls[0]![1]).toBe(900_000);
      const deadline = Date.now() + 5000;
      while (!(await h.json(`${P}/today`)).body.asOf && Date.now() < deadline) await Bun.sleep(20);
    } finally {
      interval.mockRestore();
      log.mockRestore();
    }
    expect((await h.json(`${P}/today`)).body.status).toBe('ok');
    // Reads never reach Immich for the on-this-day set or the people.
    const before = h.fake.seen.length;
    for (const path of [`${P}/today`, `${P}/people`, '/api/home', '/api/session']) await h.json(path);
    await h.json('/api/panel', null);
    expect(h.fake.seen.length).toBe(before);
  });

  test('C13: a poll after local midnight rolls the set to the new date', async () => {
    const h = await synced();
    const tomorrow = shiftDay(h.today, 1);
    const outcome = await syncPensieve(h.db, startOfDay(tomorrow, ZONE) + 1000);
    expect(outcome).toMatchObject({ result: 'synced', day: tomorrow });
    expect((await h.json(`${P}/today`)).body.date).toBe(tomorrow);
  });

  test('C14: Immich unreachable keeps the last good set with its asOf, stale past 45 minutes, and no surface errors', async () => {
    const h = await synced();
    const good = (await h.json(`${P}/today`)).body;
    await h.call(`${P}/asset/${h.lib.y24[1]!.id}/preview`); // remembered while Immich was up
    process.env.BURROW_IMMICH_URL = 'http://127.0.0.1:9';
    const log = spyOn(console, 'log');
    let outcome;
    try {
      outcome = await syncPensieve(h.db);
    } finally {
      log.mockRestore();
    }
    expect(outcome.result).toBe('failed');
    const kept = (await h.json(`${P}/today`)).body;
    expect(kept).toEqual(good);
    expect(kept.status).toBe('ok');
    h.db.query('UPDATE pensieve_sync SET as_of = ?').run(new Date(Date.now() - 46 * 60_000).toISOString());
    const stale = (await h.json(`${P}/today`)).body;
    expect(stale.status).toBe('stale');
    expect(stale.years).toEqual(good.years);
    expect((await h.json('/api/home')).body.widgets.pensieve.status).toBe('stale');
    expect((await h.json('/api/panel', null)).body.blocks.pensieve.status).toBe('stale');
    expect((await h.json(`${P}/people`)).body.status).toBe('stale');
    expect((await h.json(`${P}/search?q=crocodile`)).body).toEqual({ query: 'crocodile', status: 'offline', items: [] });
    for (const route of pensieve.routes.filter((r) => r.method === 'GET')) {
      const path = P + route.path.replace(':id', h.lib.y24[1]!.id);
      expect((await h.call(path, 'Alex')).status, path).toBeLessThan(500);
    }
    // The picture the wall already showed keeps showing; the stale set is not a blank one.
    expect((await h.call(`/api/panel/m/pensieve/asset/${h.lib.y24[1]!.id}/preview`, null)).status).toBe(200);
  });

  test('C14: configured but never synced reads offline, not an error', async () => {
    const h = house();
    expect((await h.json(`${P}/today`)).body).toEqual({ status: 'offline', asOf: null, date: h.today, total: 0, years: [] });
    expect((await h.json(`${P}/people`)).body).toEqual({ status: 'offline', people: [], family: [], unlinked: [] });
  });
});

describe('F2 · find a photo (C16, C19)', () => {
  test('C16: smart search finds the crocodile video, archived excluded, videos included', async () => {
    const h = await synced();
    const r = (await h.json(`${P}/search?q=crocodile`)).body;
    expect(r.status).toBe('ok');
    expect(r.query).toBe('crocodile');
    expect(r.items.map((i: { id: string }) => i.id)).toEqual([h.lib.crocodile.id, h.lib.y12.id]);
    expect(r.items[0]).toMatchObject({ kind: 'video', year: 2012, video: `${P}/asset/primary/${h.lib.crocodile.id}/video` });
    const smart = h.fake.seen.filter((s) => s.path === '/api/search/smart').at(-1)!;
    expect(smart.body).toEqual({ query: 'crocodile', size: 48, withExif: true });
    expect((await h.json(`${P}/search?q=`)).body).toEqual({ query: '', status: 'ok', items: [] });
  });

  test('C16: a query that is a person\'s Immich or Burrow name, any case, brings that person\'s photos first', async () => {
    const h = await synced();
    const nora = [h.lib.y24[1]!.id, h.lib.y20[0]!.id]; // newest first; the archived 2016 one never
    expect((await h.json(`${P}/search?q=NORA%20reed`)).body.items.map((i: { id: string }) => i.id)).toEqual(nora);
    expect((await h.json(`${P}/search?q=nora`)).body.items).toEqual([]);
    await h.json(`${P}/mapping/${PEOPLE.nora.id}`, 'Alex', { method: 'PUT', body: { userId: h.ids.Nora } });
    const byBurrowName = (await h.json(`${P}/search?q=Nora`)).body;
    expect(byBurrowName.items.map((i: { id: string }) => i.id)).toEqual(nora);
    expect(byBurrowName.items[0].people).toEqual(['Nora']);
  });

  test('C19: /people lists named, unhidden people with faces; /person/:id is newest first', async () => {
    const h = await synced();
    const people = [PEOPLE.nora, PEOPLE.maya].map((p) => ({
      id: p.id, server: 'primary', serverName: 'Immich', name: p.name, immichName: p.name, userId: null, face: `${P}/person/primary/${p.id}/face`,
    }));
    // Nobody is linked yet: no family rows, and every person is the one server's unlinked.
    expect((await h.json(`${P}/people`)).body).toEqual({
      status: 'ok', people, family: [], unlinked: [{ server: 'primary', serverName: 'Immich', people }],
    });
    const person = (await h.json(`${P}/person/${PEOPLE.maya.id}`)).body;
    expect(person.person.name).toBe('Maya Reed');
    expect(person.status).toBe('ok');
    expect(person.items.map((i: { id: string }) => i.id)).toEqual([h.lib.y24[2]!.id, h.lib.y20[0]!.id, h.lib.crocodile.id]);
    for (const id of [PEOPLE.hidden.id, PEOPLE.unnamed.id, uid(), 'not-a-uuid']) expect((await h.call(`${P}/person/${id}`)).status, id).toBe(404);
  });
});

describe('F3 · nothing leaves the house (C20-C24)', () => {
  test('C21: byte routes take only a UUID and stream only visible assets', async () => {
    const h = await synced();
    const thumb = await h.call(`${P}/asset/${h.lib.y24[0]!.id}/thumb`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('content-type')).toBe('image/jpeg');
    expect(thumb.headers.get('cache-control')).toStartWith('private');
    expect(new Uint8Array(await thumb.arrayBuffer())).toEqual(JPEG);
    const preview = await h.call(`${P}/asset/${h.lib.y24[0]!.id}/preview`);
    expect(preview.headers.get('content-type')).toBe('image/webp');
    expect(new Uint8Array(await preview.arrayBuffer())).toEqual(WEBP);
    for (const hidden of [h.lib.archived, h.lib.trashed, h.lib.locked]) {
      for (const kind of ['thumb', 'preview', 'video']) expect((await h.call(`${P}/asset/${hidden.id}/${kind}`)).status, `${kind} ${hidden.id}`).toBe(404);
    }
    const before = h.fake.seen.length;
    for (const bad of ['fixture-missing', '..%2F..%2Fpeople', `${h.lib.y12.id}x`, h.lib.y12.id.toUpperCase().replace(/-/g, '')]) {
      expect((await h.call(`${P}/asset/${bad}/thumb`)).status, bad).toBe(404);
      expect((await h.call(`${P}/person/${bad}/face`)).status, bad).toBe(404);
    }
    expect(h.fake.seen.length).toBe(before); // refused before Immich was asked
    expect((await h.call(`${P}/asset/${uid()}/thumb`)).status).toBe(404);
    const face = await h.call(`${P}/person/${PEOPLE.nora.id}/face`);
    expect(face.status).toBe(200);
    expect(face.headers.get('cache-control')).toStartWith('private');
    expect((await h.call(`${P}/person/${PEOPLE.hidden.id}/face`)).status).toBe(404);
  });

  test('C21: a photo archived after it was cached disappears, cached files and all', async () => {
    const h = await synced();
    expect((await h.call(`${P}/asset/${h.lib.y12.id}/thumb`)).status).toBe(200);
    expect(existsSync(join(h.cache, `thumb-${h.lib.y12.id}`))).toBe(true);
    h.lib.y12.isArchived = true;
    forgetVerdicts(h.db);
    expect((await h.call(`${P}/asset/${h.lib.y12.id}/thumb`)).status).toBe(404);
    expect(existsSync(join(h.cache, `thumb-${h.lib.y12.id}`))).toBe(false);
  });

  test('C22: the wall serves preview bytes only for photos in today\'s slide set', async () => {
    const h = await synced();
    const block = (await h.json('/api/panel', null)).body.blocks.pensieve;
    const ids = [h.lib.y24[1]!.id, h.lib.y20[0]!.id, h.lib.y24[2]!.id]; // C41: only photos with a named person
    expect(block.status).toBe('ok');
    expect(block.slides.map((s: { src: string }) => s.src)).toEqual(ids.map((id) => `/api/panel/m/pensieve/asset/primary/${id}/preview`));
    expect(block.slides[0]).toEqual({ year: 2024, ago: agoWords(thisYear(h.today) - 2024), people: ['Nora'], place: 'Oak Valley', src: `/api/panel/m/pensieve/asset/primary/${ids[0]}/preview` });
    const ok = await h.call(block.slides[0].src, null);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/webp');
    for (const id of [h.lib.y24[3]!.id, h.lib.y24[0]!.id, h.lib.y12.id, h.lib.crocodile.id, h.lib.archived.id, uid(), 'fixture-missing']) {
      expect((await h.call(`/api/panel/m/pensieve/asset/${id}/preview`, null)).status, id).toBe(404);
    }
    expect((await h.call(`/api/panel/m/pensieve/asset/${ids[0]}/thumb`, null)).status).toBe(404);
    expect((await h.call(`/api/panel/m/pensieve/asset/${ids[0]}/preview`, null, { method: 'POST', body: {} })).status).toBe(404);
  });

  test('C41: the wall shows only photos with a named person, and a day with none falls back to its other photos', async () => {
    const h = await synced();
    const slides = (await h.json('/api/panel', null)).body.blocks.pensieve.slides as { people: string[]; year: number }[];
    expect(slides.length).toBe(3);
    for (const slide of slides) expect(slide.people.length).toBeGreaterThan(0);
    const bare = await synced({ noPeople: true });
    const fallback = (await bare.json('/api/panel', null)).body.blocks.pensieve.slides as { people: string[]; year: number }[];
    expect(fallback.length).toBeGreaterThan(0);
    for (const slide of fallback) expect(slide.people).toEqual([]);
    expect(fallback.map((slide) => slide.year)).toContain(2012);
  });

  test('C23: the video route forwards Range and returns Immich\'s 206 with Content-Range and Accept-Ranges', async () => {
    const h = await synced();
    const r = await h.call(`${P}/asset/${h.lib.crocodile.id}/video`, 'Nora', { headers: { range: 'bytes=100-199' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe(`bytes 100-199/${VIDEO.length}`);
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect(r.headers.get('content-type')).toBe('video/mp4');
    expect(r.headers.get('cache-control')).toStartWith('private');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(VIDEO.slice(100, 200));
    expect(h.fake.seen.filter((s) => s.path.endsWith('/video/playback')).at(-1)!.range).toBe('bytes=100-199');
    const whole = await h.call(`${P}/asset/${h.lib.crocodile.id}/video`);
    expect(whole.status).toBe(200);
    expect((await whole.arrayBuffer()).byteLength).toBe(VIDEO.length);
    expect((await h.call(`${P}/asset/${h.lib.y12.id}/video`)).status).toBe(404); // a photo is not a video
  });

  test('C24: images are disk-cached under BURROW_PENSIEVE_CACHE, capped, oldest out first', async () => {
    isolateEnv({});
    expect(cacheDir()).toBe(resolve(import.meta.dir, '../var/pensieve-cache'));
    const h = await synced();
    expect(cacheDir()).toBe(resolve(h.cache));
    const asks = () => h.fake.seen.filter((s) => s.path.endsWith('/thumbnail')).length;
    const first = await h.call(`${P}/asset/${h.lib.y24[0]!.id}/thumb`);
    const again = await h.call(`${P}/asset/${h.lib.y24[0]!.id}/thumb`);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(new Uint8Array(await first.arrayBuffer()));
    expect(asks()).toBe(1);
    expect(again.headers.get('cache-control')).toStartWith('private');
    // Room for two thumbnails: the third write evicts the least recently used.
    process.env.BURROW_PENSIEVE_CACHE_MB = String((JPEG.length * 2 + 1) / (1024 * 1024));
    await h.call(`${P}/asset/${h.lib.y24[1]!.id}/thumb`);
    await h.call(`${P}/asset/${h.lib.y24[0]!.id}/thumb`); // touch: now the newest
    await h.call(`${P}/asset/${h.lib.y24[2]!.id}/thumb`);
    const files = readdirSync(h.cache).sort();
    expect(files).toEqual([`thumb-${h.lib.y24[0]!.id}`, `thumb-${h.lib.y24[2]!.id}`].sort());
    expect(h.db.query<{ n: number }, []>('SELECT SUM(bytes) AS n FROM pensieve_cache').get()!.n).toBeLessThanOrEqual(JPEG.length * 2);
  });

  test('C20: a sentinel key reaches no response, header, audit row, export file or log line', async () => {
    const lines: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    }));
    cleanups.push(() => spies.forEach((s) => s.mockRestore()));
    // Immich echoes the key back in its error bodies; nothing may pass it on.
    let echo = false;
    const h = house({ fail: (path) => (echo && (path === '/api/people' || path === '/api/search/smart') ? new Response(`bad key ${KEY}`, { status: 500 }) : null) });
    startPensieve(h.db);
    cleanups.push(() => stopPensieve(h.db));
    const deadline = Date.now() + 5000;
    while (!lines.some((l) => l.startsWith('Pensieve ·')) && Date.now() < deadline) await Bun.sleep(20);
    expect(lines.some((l) => l.startsWith('Pensieve ·'))).toBe(true);
    const corpus: string[] = [];
    const take = async (r: Response) => {
      corpus.push(`${r.status}`, ...[...r.headers].map(([k, v]) => `${k}: ${v}`), Buffer.from(await r.arrayBuffer()).toString('latin1'));
    };
    const routes = pensieve.routes;
    for (const who of ['Alex', 'Nora', 'guest', null] as const) {
      for (const route of routes) {
        for (const id of [h.lib.y24[1]!.id, h.lib.crocodile.id, PEOPLE.nora.id, 'fixture-missing']) {
          const path = P + route.path.replace(':id', id).replace(':personId', id);
          await take(await h.call(path, who, route.method === 'GET' ? { headers: { range: 'bytes=0-9' } } : { method: route.method, body: { userId: h.ids.Nora } }));
        }
      }
      for (const path of ['/api/home', '/api/session', '/api/panel', `${P}/search?q=crocodile`, `${P}/search?q=${encodeURIComponent(KEY)}`]) await take(await h.call(path, who));
    }
    await take(await h.call(`/api/panel/m/pensieve/asset/${h.lib.y24[1]!.id}/preview`, null));
    await take(await h.call('/api/audit?limit=500', 'Alex'));
    await take(await h.call('/api/admin/audit', 'Alex'));
    // The failure paths: Immich echoing the key in a 500, then Immich gone.
    // Both run through the start hook, which is the lane that logs.
    const failures = async (want: number) => {
      startPensieve(h.db);
      const until = Date.now() + 5000;
      while (lines.filter((l) => l.includes('sync failed')).length < want && Date.now() < until) await Bun.sleep(20);
      stopPensieve(h.db);
    };
    stopPensieve(h.db);
    echo = true;
    await failures(1);
    await take(await h.call(`${P}/search?q=crocodile`));
    process.env.BURROW_IMMICH_URL = 'http://127.0.0.1:9';
    await failures(2);
    await take(await h.call(`${P}/search?q=crocodile`));
    expect(lines.filter((l) => l.includes('sync failed'))).toHaveLength(2);
    const audit = h.db.query('SELECT * FROM audit_log').all();
    const exported = collectExport(h.db).map((f) => `${f.path}\n${f.content ?? Buffer.from(f.bytes ?? []).toString('latin1')}`);
    const tables = h.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'pensieve_%'").all()
      .flatMap(({ name }) => h.db.query(`SELECT * FROM ${name}`).all());
    // Audit the audit: every corpus is non-empty, and the sentinel was really live.
    expect(corpus.length).toBeGreaterThan(400);
    expect(audit.some((row) => (row as { action: string }).action === 'pensieve.mapping.set')).toBe(true);
    expect(exported.some((f) => f.startsWith('pensieve/people.md'))).toBe(true);
    expect(lines.filter((l) => l.startsWith('Pensieve')).length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => l.includes('sync failed'))).toBe(true);
    expect(h.fake.seen.some((s) => s.key === KEY)).toBe(true);
    const leaks = [
      // A search FOR the sentinel echoes the words typed; that echo is the only allowed appearance.
      ...corpus.filter((c) => c.replaceAll(`"query":"${KEY}"`, '').includes(KEY)).map((c) => `response: ${c.slice(0, 200)}`),
      ...audit.filter((row) => JSON.stringify(row).includes(KEY)).map((row) => `audit: ${JSON.stringify(row)}`),
      ...exported.filter((f) => f.includes(KEY)).map((f) => `export: ${f.slice(0, 80)}`),
      ...tables.filter((row) => JSON.stringify(row).includes(KEY)).map((row) => `table: ${JSON.stringify(row)}`),
      ...lines.filter((l) => l.includes(KEY)).map((l) => `log: ${l}`),
      ...h.fake.seen.filter((s) => s.url.includes(KEY)).map((s) => `url: ${s.url}`),
    ];
    expect(leaks).toEqual([]);
  }, 30_000);
});

describe('F4 · Immich stays the record (C26, C27, C28)', () => {
  test('C26: the mapping is the one durable table, exported as pensieve/people.md and read back by restore', async () => {
    const h = await synced();
    expect(collectExport(h.db).some((f) => f.path.startsWith('pensieve/'))).toBe(false); // nothing mapped: nothing exported
    await h.json(`${P}/mapping/${PEOPLE.nora.id}`, 'Alex', { method: 'PUT', body: { userId: h.ids.Nora } });
    await h.json(`${P}/mapping/${PEOPLE.maya.id}`, 'Alex', { method: 'PUT', body: { userId: h.ids.Maya } });
    h.db.query('UPDATE pensieve_people SET immich_name = ? WHERE person_id = ?').run('Maya | the \\ first', PEOPLE.maya.id);
    const files = collectExport(h.db).filter((f) => f.path.startsWith('pensieve/'));
    expect(files.map((f) => f.path)).toEqual(['pensieve/people.md']);
    const text = files[0]!.content!;
    expect(text).toContain(`| ${PEOPLE.nora.id} | Nora Reed | nora |`);
    expect(text).toContain(`| ${PEOPLE.maya.id} | Maya \\| the \\\\ first | maya |`);
    const fresh = openDb(':memory:', allMigrations());
    cleanups.push(() => fresh.close());
    seedUsers(fresh);
    pensieve.restore!(fresh, files, peopleInDb(fresh), new TextNormalization());
    expect(fresh.query('SELECT * FROM pensieve_people ORDER BY person_id').all())
      .toEqual(h.db.query('SELECT * FROM pensieve_people ORDER BY person_id').all());
    expect(collectExport(fresh).filter((f) => f.path.startsWith('pensieve/'))).toEqual(files);
    // A malformed file is refused by name, and leaves no rows.
    for (const bad of [
      text.replace('nora', 'nobody.at.all'),
      text.replace(PEOPLE.nora.id, 'not-a-uuid'),
      text.replace('| Name in Immich |', '| Name |'),
      text + text.split('\n').at(-2) + '\n',
      text.slice(0, -1),
    ]) {
      const db = openDb(':memory:', allMigrations());
      cleanups.push(() => db.close());
      seedUsers(db);
      expect(() => pensieve.restore!(db, [{ path: 'pensieve/people.md', content: bad }], peopleInDb(db), new TextNormalization())).toThrow(/pensieve\/people\.md/);
      expect(db.query('SELECT COUNT(*) AS n FROM pensieve_people').get()).toEqual({ n: 0 });
    }
    const db = openDb(':memory:', allMigrations());
    cleanups.push(() => db.close());
    seedUsers(db);
    expect(() => pensieve.restore!(db, [...files, { path: 'pensieve/extra.md', content: 'x' }], peopleInDb(db), new TextNormalization())).toThrow(/pensieve export is incomplete/);
  });

  test('C27: every other pensieve table is transient and named with a reason; the mapping is counted', async () => {
    const h = await synced();
    const tables = h.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'pensieve_%' ORDER BY name").all().map((r) => r.name);
    expect(tables).toEqual(['pensieve_cache', 'pensieve_faces', 'pensieve_front', 'pensieve_people', 'pensieve_server_seq', 'pensieve_servers', 'pensieve_sync', 'pensieve_wall_mode', 'pensieve_wall_sources']);
    for (const t of ['pensieve_cache', 'pensieve_sync']) {
      expect(NOT_IN_THE_EXPORT[t]!.length, t).toBeGreaterThan(30);
      expect(t in countOf(h.db), t).toBe(false);
    }
    expect('pensieve_people' in NOT_IN_THE_EXPORT).toBe(false);
    expect('pensieve_people' in countOf(h.db)).toBe(true);
  });

  test('C28: a parent sets and clears a mapping, audited; everyone else is refused', async () => {
    const h = await synced();
    const put = (who: Parameters<House['json']>[1], personId: string, body: unknown) =>
      h.json(`${P}/mapping/${personId}`, who, { method: 'PUT', body });
    const view = await h.json(`${P}/mapping`, 'Alex');
    expect(view.status).toBe(200);
    expect(view.body.people.map((p: { id: string }) => p.id)).toEqual([PEOPLE.nora.id, PEOPLE.maya.id]);
    expect(view.body.users.map((u: { name: string }) => u.name)).toEqual(['Alex', 'Sam', 'Maya', 'Leo', 'Nora', 'Eli']);
    expect(await put('Alex', PEOPLE.nora.id, { userId: h.ids.Nora })).toMatchObject({ status: 200, body: { ok: true } });
    expect(h.db.query('SELECT * FROM pensieve_people').all()).toEqual([{ server: 'primary', person_id: PEOPLE.nora.id, user_id: h.ids.Nora, immich_name: 'Nora Reed' }]);
    const row = h.db.query<{ actor: string; action: string; target: string; meta: string }, []>("SELECT * FROM audit_log WHERE action = 'pensieve.mapping.set'").get()!;
    expect(row).toMatchObject({ actor: `user:${h.ids.Alex}`, target: PEOPLE.nora.id });
    expect(JSON.parse(row.meta)).toEqual({ server: 'primary', userId: h.ids.Nora });
    expect((await h.json(`${P}/people`)).body.people[0]).toMatchObject({ name: 'Nora', immichName: 'Nora Reed', userId: h.ids.Nora });
    // Refused: a child, a guest, a parent impersonating a child, and a parent demoted a moment ago.
    expect((await put('Nora', PEOPLE.maya.id, { userId: h.ids.Maya })).status).toBe(403);
    expect((await h.json(`${P}/mapping`, 'Nora')).status).toBe(403);
    expect((await put('guest', PEOPLE.maya.id, { userId: h.ids.Maya })).status).toBe(403);
    expect((await put({ cookie: h.cookie('Alex', h.ids.Nora) }, PEOPLE.maya.id, { userId: h.ids.Maya })).status).toBe(403);
    const sam = { cookie: h.cookie('Sam') };
    h.db.query("UPDATE users SET role = 'member' WHERE id = ?").run(h.ids.Sam);
    expect((await put(sam, PEOPLE.maya.id, { userId: h.ids.Maya })).status).toBe(403);
    h.db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(h.ids.Sam);
    // Agents: a Keeper's agent with the keeper lane may; a child's may not; a Keeper's without the lane may not.
    const keeper = mintToken(h.db, 'Alex agent', ['pensieve:read', 'pensieve:write', 'pensieve:keeper'], h.ids.Alex).token;
    const plain = mintToken(h.db, 'Alex plain agent', ['pensieve:read', 'pensieve:write'], h.ids.Alex).token;
    const child = mintToken(h.db, 'Nora agent', ['pensieve:read', 'pensieve:write'], h.ids.Nora).token;
    expect((await put({ authorization: `Bearer ${keeper}` }, PEOPLE.maya.id, { userId: h.ids.Maya })).status).toBe(200);
    expect((await put({ authorization: `Bearer ${plain}` }, PEOPLE.maya.id, { userId: null })).status).toBe(403);
    expect((await put({ authorization: `Bearer ${child}` }, PEOPLE.maya.id, { userId: null })).status).toBe(403);
    expect(h.db.query<{ actor: string }, []>("SELECT actor FROM audit_log WHERE action = 'pensieve.mapping.set' ORDER BY id DESC").get()!.actor).toStartWith('agent:');
    // Bad requests change nothing.
    const rows = () => h.db.query('SELECT * FROM pensieve_people ORDER BY person_id').all();
    const before = rows();
    expect((await put('Alex', PEOPLE.maya.id, { userId: h.ids.guest })).status).toBe(400);
    expect((await put('Alex', PEOPLE.maya.id, { userId: 'nobody' })).status).toBe(400);
    expect((await put('Alex', PEOPLE.maya.id, { userId: h.ids.Maya, extra: 1 })).status).toBe(400);
    expect((await put('Alex', PEOPLE.maya.id, [])).status).toBe(400);
    expect((await put('Alex', PEOPLE.hidden.id, { userId: h.ids.Maya })).status).toBe(404);
    expect((await put('Alex', 'not-a-uuid', { userId: h.ids.Maya })).status).toBe(404);
    expect(rows()).toEqual(before);
    // Clearing, even with Immich gone, is allowed for an existing mapping.
    process.env.BURROW_IMMICH_URL = 'http://127.0.0.1:9';
    h.db.query("DELETE FROM pensieve_sync WHERE kind = 'people'").run();
    expect((await put('Alex', PEOPLE.nora.id, { userId: null })).status).toBe(200);
    expect(rows()).toEqual([{ server: 'primary', person_id: PEOPLE.maya.id, user_id: h.ids.Maya, immich_name: 'Maya Reed' }]);
    expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'pensieve.mapping.set'").get()!.n).toBe(3);
  });
});

type Item = { id: string; kind: string; year: number; takenAt: string; people: string[] };

describe('C42 · the year rail spans the library; a year opens its photos', () => {
  test('C42: /years lists every library year newest first with its first and last, stored by the sync, read without asking Immich', async () => {
    const h = await synced({ extra: libraryRest(localToday()).assets });
    const before = h.fake.seen.length;
    const lib = (await h.json(`${P}/years`)).body;
    expect(h.fake.seen.length).toBe(before);
    const y = thisYear(h.today);
    expect(lib.status).toBe('ok');
    expect(lib.asOf).toBe((await h.json(`${P}/today`)).body.asOf);
    expect(lib.first).toBe(1999);
    expect(lib.last).toBe(y);
    // The library's photos from the day before and the day after today's date in 2020 fall in 2019 on 1 January and in 2021 on 31 December.
    const beside = [-1, 1].map((n) => thisYear(shiftDay(`2020${h.today.slice(4)}`, n)));
    const years = [...new Set([y, 2024, 2020, 2016, 2012, 2009, 2008, 1999, ...beside])].sort((one, two) => two - one);
    expect(lib.years.map((e: { year: number }) => e.year)).toEqual(years);
    expect(lib.years.find((e: { year: number }) => e.year === 2009).count).toBe(131); // Immich's own bucket count
    // The bucket read the sync already makes is the only one: once per sync.
    expect(h.fake.seen.filter((s) => s.path === '/api/timeline/buckets')).toHaveLength(1);
  });

  test('C42: a year page is newest first, 96 at a time with nextPage, videos in, archived out, asked with that local year', async () => {
    const rest = libraryRest(localToday());
    const h = await synced({ extra: rest.assets });
    const first = (await h.json(`${P}/year/2009`)).body;
    expect(first.status).toBe('ok');
    expect(first.year).toBe(2009);
    expect(first.page).toBe(1);
    expect(first.items).toHaveLength(96);
    expect(first.nextPage).toBe(2);
    expect(typeof first.nextCursor).toBe('string');
    expect(first.items[0]).toMatchObject({ id: rest.video09.id, kind: 'video', durationSec: 7, video: `${P}/asset/primary/${rest.video09.id}/video` });
    const asked = h.fake.seen.filter((s) => s.path === '/api/search/metadata').at(-1)!;
    expect(asked.body).toEqual({ ...yearWindow(2009, ZONE), page: 1, size: 96, withExif: true, withPeople: true, order: 'desc' });
    const second = (await h.json(`${P}/year/2009?page=2`)).body;
    expect(second.items).toHaveLength(35);
    expect(second.nextPage).toBeNull();
    expect(second.nextCursor).toBeNull();
    // The cursor walks the same pages as the numbers in a house of the one server.
    expect((await h.json(`${P}/year/2009?cursor=${first.nextCursor}`)).body).toEqual(second);
    const all = [...first.items, ...second.items] as Item[];
    expect(new Set(all.map((i) => i.id)).size).toBe(131);
    for (let i = 1; i < all.length; i++) expect(all[i - 1]!.takenAt >= all[i]!.takenAt, `${i}`).toBe(true);
    for (const item of all) expect(item.year).toBe(2009);
    const y08 = (await h.json(`${P}/year/2008`)).body;
    expect(y08.items.map((i: Item) => i.id).sort()).toEqual(rest.y08.map((a) => a.id).sort());
    expect(y08.items.map((i: Item) => i.id)).not.toContain(rest.archived08.id);
    expect(y08.nextPage).toBeNull();
    // A year inside the range that holds nothing answers empty, not 404.
    expect((await h.json(`${P}/year/2001`)).body).toEqual({ status: 'ok', year: 2001, page: 1, items: [], nextPage: null, nextCursor: null });
    // Every byte URL keeps the C21 shape and loads.
    expect((await h.call(first.items[5].thumb)).status).toBe(200);
  });

  test('C42: a year outside the library, not four digits, or a bad page is 404 before Immich is asked', async () => {
    const h = await synced({ extra: libraryRest(localToday()).assets });
    const before = h.fake.seen.length;
    const y = thisYear(h.today);
    for (const path of ['/year/1998', `/year/${y + 1}`, '/year/20x9', '/year/02009', '/year/209', '/year/2009.0',
      '/year/2009?page=0', '/year/2009?page=abc', '/year/2009?page=1001', '/year/2009?page=-1', '/year/2009?page=1.5',
      '/today/1998', `/today/${y}`, `/today/${y + 1}`, '/today/x', '/today/02012']) {
      expect((await h.call(P + path)).status, path).toBe(404);
    }
    expect(h.fake.seen.length).toBe(before);
  });

  test('C42/C33: the new views say not_connected when dormant, offline when never synced or Immich is down, stale with its as-of', async () => {
    const dormant = house({ connected: false });
    expect((await dormant.json(`${P}/years`)).body).toEqual({ status: 'not_connected', asOf: null, first: null, last: null, years: [] });
    expect((await dormant.json(`${P}/year/2009`)).body).toEqual({ status: 'not_connected', year: 2009, page: 1, items: [], nextPage: null, nextCursor: null });
    expect((await dormant.json(`${P}/today/2012`)).body).toMatchObject({ status: 'not_connected', year: 2012, items: [] });
    expect(dormant.fake.seen).toEqual([]);

    const never = house();
    expect((await never.json(`${P}/years`)).body).toEqual({ status: 'offline', asOf: null, first: null, last: null, years: [] });
    expect((await never.json(`${P}/year/2009`)).body).toEqual({ status: 'offline', year: 2009, page: 1, items: [], nextPage: null, nextCursor: null });
    expect((await never.json(`${P}/today/2012`)).body).toMatchObject({ status: 'offline', year: 2012, items: [] });
    expect(never.fake.seen).toEqual([]);

    const h = await synced();
    process.env.BURROW_IMMICH_URL = 'http://127.0.0.1:9';
    expect((await h.json(`${P}/year/2012`)).body).toEqual({ status: 'offline', year: 2012, page: 1, items: [], nextPage: null, nextCursor: null });
    expect((await h.json(`${P}/today/2012`)).body).toMatchObject({ status: 'offline', year: 2012, items: [] });
    // Review 87527a5: a person's photos while Immich is down say offline, never an empty "no photos" answer.
    expect((await h.json(`${P}/person/${PEOPLE.maya.id}`)).body).toMatchObject({ status: 'offline', items: [] });
    expect((await h.json(`${P}/years`)).body.status).toBe('ok');
    h.db.query('UPDATE pensieve_sync SET as_of = ?').run(new Date(Date.now() - 46 * 60_000).toISOString());
    const stale = (await h.json(`${P}/years`)).body;
    expect(stale.status).toBe('stale');
    expect(stale.years.length).toBeGreaterThan(0);
  });

  test('C42/C43: the new routes are GET only, family only, and get the slow-Immich allowance', async () => {
    const h = await synced();
    const added = pensieve.routes.filter((r) => ['/years', '/year/:year', '/today/:year'].includes(r.path));
    expect(added.map((r) => `${r.method} ${r.path} ${r.scope}`)).toEqual([
      'GET /today/:year pensieve:read', 'GET /years pensieve:read', 'GET /year/:year pensieve:read',
    ]);
    for (const path of ['/years', '/year/2012', '/today/2012']) {
      expect((await h.json(P + path, 'guest')).status, path).toBe(403);
      expect((await h.json(P + path, 'Nora')).status, path).toBe(200);
      expect(requestTimeoutSeconds('GET', P + path), path).toBe(30);
    }
  });
});

describe('C43 · "+N more" opens the whole day of that year', () => {
  test('C43: /today/:year returns every photo and video of that year on the day, not only the twelve the chapter holds', async () => {
    const key = `2024${localToday().slice(4)}`;
    const more: FakeAsset[] = Array.from({ length: 70 }, (_, i) => ({ id: uid(), type: 'IMAGE', ...atLocal(key, 14 + Math.floor(i / 60), i % 60) }));
    const h = await synced({ extra: more });
    const chapter = (await h.json(`${P}/today`)).body.years.find((y: { year: number }) => y.year === 2024);
    expect(chapter.count).toBe(75);
    expect(chapter.items).toHaveLength(12);
    const day = (await h.json(`${P}/today/2024`)).body;
    expect(day.status).toBe('ok');
    expect(day.date).toBe(h.today);
    expect(day.year).toBe(2024);
    expect(day.ago).toBe(agoWords(thisYear(h.today) - 2024));
    expect(day.items).toHaveLength(75);
    expect(new Set(day.items.map((i: Item) => i.id))).toEqual(new Set([...h.lib.y24, ...more].map((a) => a.id)));
    for (const id of chapter.items.map((i: Item) => i.id)) expect(day.items.map((i: Item) => i.id)).toContain(id);
    // The same local-day window the sync uses.
    expect(h.fake.seen.filter((s) => s.path === '/api/search/metadata').at(-1)!.body)
      .toEqual({ ...dayWindow(key, ZONE), size: 1000, withExif: true, withPeople: true, order: 'asc' });
    // A year that holds only a video opens to that video; the hidden rows of that day stay hidden.
    const y16 = (await h.json(`${P}/today/2016`)).body;
    expect(y16.items.map((i: Item) => [i.id, i.kind])).toEqual([[h.lib.video16.id, 'video']]);
  });
});

describe('C44 · the surfaces agree in words', () => {
  test('C44: the widget gives the true count of today\'s years (dayYears), a video-only year included, and the page agrees', async () => {
    const h = await synced();
    const widget = (await h.json('/api/home')).body.widgets.pensieve;
    const today = (await h.json(`${P}/today`)).body;
    expect(widget.dayYears).toEqual(YEARS);
    expect(widget.years.map((y: { year: number }) => y.year)).toEqual([2024, 2020, 2012]); // 2016 holds only a video
    expect(widget.dayYears).toHaveLength(today.years.length);
    const row = pensieveHomeRow(widget);
    expect(row.kind === 'photos' && row.meta).toMatch(/^4 (Halloweens|years of this day), 2012 to 2024$/);
  });

  test('C44: each year counts its videos apart, so the page names photos and videos separately', async () => {
    const h = await synced();
    const today = (await h.json(`${P}/today`)).body as { total: number; years: { year: number; count: number; videos: number }[] };
    expect(today.years.map((y) => [y.year, y.count, y.videos])).toEqual([[2024, 5, 0], [2020, 1, 0], [2016, 1, 1], [2012, 2, 1]]);
    const videos = today.years.reduce((sum, y) => sum + y.videos, 0);
    expect(photosAndVideos(today.total, videos)).toBe('7 photos, 2 videos');
  });

  test('C44: with more than eight years, the home keeps the years whose photo has a named person', async () => {
    const md = localToday().slice(4);
    const bare: FakeAsset[] = Array.from({ length: 11 }, (_, i) => ({ id: uid(), type: 'IMAGE', ...atLocal(`${2000 + i}${md}`) }));
    const old: FakeAsset = { id: uid(), type: 'IMAGE', ...atLocal(`1990${md}`), people: [PEOPLE.maya] };
    const h = await synced({ extra: [...bare, old] });
    const widget = (await h.json('/api/home')).body.widgets.pensieve;
    const today = (await h.json(`${P}/today`)).body;
    expect(today.years).toHaveLength(16);
    expect(widget.dayYears).toHaveLength(16);
    const years = widget.years.map((y: { year: number }) => y.year) as number[];
    expect(years).toHaveLength(8);
    expect(years).toContain(1990);
    expect(years).toEqual([...years].sort((a, b) => b - a));
    const row = pensieveHomeRow(widget);
    if (row.kind !== 'photos') throw new Error('expected photos');
    expect(row.strip.map((p) => p.year)).toEqual([2024, 2020, 1990]);
    expect(row.meta).toMatch(/^16 (Halloweens|years of this day), 1990 to 2024$/);
  });
});

describe('review fix: pagination', () => {
  test('review fix: pagination: a day of more than one page counts every asset, and an asset from page 2 can lead the ranking', async () => {
    const crowd = crowdedDay(localToday());
    const h = await synced({ extra: crowd.assets });
    const key = `2004${h.today.slice(4)}`;
    const today = (await h.json(`${P}/today`)).body;
    const y04 = today.years.find((y: { year: number }) => y.year === 2004);
    expect(y04.count).toBe(1001);
    expect(y04.items[0].id).toBe(crowd.last.id);
    expect(y04.items[0].people).toEqual(['Nora Reed']);
    expect(today.total).toBe(1001 + 9);
    const asks = h.fake.seen.filter((s) => s.path === '/api/search/metadata' && (s.body as { takenAfter: string }).takenAfter === dayWindow(key, ZONE).takenAfter);
    expect(asks.map((s) => (s.body as { page?: number }).page ?? 1)).toEqual([1, 2]);
    expect(asks[1]!.body).toEqual({ ...dayWindow(key, ZONE), size: 1000, withExif: true, withPeople: true, order: 'asc', page: 2 });
    // The home's photo for 2004 is the named one from page 2; "+N more" opens all 1001.
    const widget = (await h.json('/api/home')).body.widgets.pensieve;
    expect(widget.years.find((y: { year: number }) => y.year === 2004).item.id).toBe(crowd.last.id);
    expect((await h.json(`${P}/today/2004`)).body.items).toHaveLength(1001);
  });

  test('C45: every page of one metadata search shares one overall deadline, so a slow paged answer fails inside the request allowance', async () => {
    let asked = 0;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        asked++;
        const page = ((await req.json()) as { page?: number }).page ?? 1;
        await Bun.sleep(120); // each page alone is well inside the per-page deadline
        return Response.json({ assets: { items: [{ id: uid(), page }], nextPage: String(page + 1) } });
      },
    });
    cleanups.push(() => server.stop(true));
    const cfg = { base: `http://127.0.0.1:${server.port}/api`, key: KEY };
    const started = performance.now();
    await expect(searchMetadataAll(cfg, { size: 1 }, undefined, 300)).rejects.toThrow();
    const took = performance.now() - started;
    expect(took).toBeLessThan(700); // one deadline for all pages, not 300 ms per page
    expect(asked).toBeGreaterThan(1);
    expect(asked).toBeLessThan(MAX_SEARCH_PAGES);
  });

  test('review fix: pagination: a server that never stops saying "more" is asked at most MAX_SEARCH_PAGES times, and a page that does not move forward stops it', async () => {
    let asked = 0;
    let mode: 'forever' | 'stuck' = 'forever';
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        asked++;
        const body = (await req.json()) as { page?: number };
        const page = body.page ?? 1;
        return Response.json({ assets: { items: [{ id: uid(), page }], nextPage: mode === 'forever' ? String(page + 1) : '1' } });
      },
    });
    cleanups.push(() => server.stop(true));
    const cfg = { base: `http://127.0.0.1:${server.port}/api`, key: KEY };
    expect(MAX_SEARCH_PAGES).toBe(20);
    expect(await searchMetadataAll(cfg, { size: 1 })).toHaveLength(20);
    expect(asked).toBe(20);
    asked = 0;
    mode = 'stuck';
    expect(await searchMetadataAll(cfg, { size: 1 })).toHaveLength(1);
    expect(asked).toBe(1);
  });
});

/**
 * The wall's memories viewer (run ISA burrow-wall-memories, F4): one login-free
 * read of the stored set's photos, and the bytes of any of them, for the
 * wall's own networks only.
 */
// Alex, 2026-11-22 ("Every photo of the day"; locked to the house by "Photos only"): on the wall's own networks
// the viewer reads every image of today's stored set, the ones the slides leave out (C41's unnamed photos)
// included. Off those networks, and with the list unset, C22 and C41 hold as before ("source address" below).
describe('wall memories · the login-free read (ISC-20 to ISC-24, ISC-30, ISC-37)', () => {
  const WALL = '/api/panel/m/pensieve';
  const HOUSE = '192.0.2.150';
  const STUDIO = '198.51.100.204';
  const NETS = { BURROW_WALL_NETS: '192.0.2.0/24' };

  /** A wall request with no login, from one source address. */
  function from(h: House, ip: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    return h.app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', ...init.headers },
    }), ip);
  }
  async function memories(h: House, ip = HOUSE) {
    const response = await from(h, ip, `${WALL}/memories`);
    const text = await response.text();
    return { status: response.status, text, body: response.status === 200 ? JSON.parse(text) : null };
  }
  const photo = (id: string, people: string[], place: string | null) => ({
    id, server: 'primary', people, place, src: `${WALL}/asset/primary/${id}/preview`, thumb: `${WALL}/asset/primary/${id}/thumb`,
  });

  test('memories read: the stored set\'s photos by year, newest first, images only, on the wall\'s own routes', async () => {
    const h = await synced({ env: NETS });
    const { status, body } = await memories(h);
    expect(status).toBe(200);
    const ago = (year: number) => agoWords(thisYear(h.today) - year);
    expect(body).toEqual({
      status: 'ok',
      asOf: expect.any(String),
      date: h.today,
      years: [
        { year: 2024, ago: ago(2024), photos: 5, items: [
          photo(h.lib.y24[1]!.id, ['Nora'], 'Oak Valley'),
          photo(h.lib.y24[2]!.id, ['Maya'], null),
          photo(h.lib.y24[0]!.id, [], 'Pine Ridge'),
          photo(h.lib.y24[3]!.id, [], null),
          photo(h.lib.y24[4]!.id, [], null),
        ] },
        { year: 2020, ago: ago(2020), photos: 1, items: [photo(h.lib.y20[0]!.id, ['Nora', 'Maya'], null)] },
        // 2016 holds only a video and hidden rows, so it is not a year on the wall; 2012's video is left out.
        { year: 2012, ago: ago(2012), photos: 1, items: [photo(h.lib.y12.id, [], 'Tyler')] },
      ],
    });
  });

  test('every stored photo: the viewer\'s set is the Pensieve page\'s photos for today, and holds every slide the wall turns', async () => {
    const h = await synced({ env: NETS });
    const wall = (await memories(h)).body.years.flatMap((year: { items: { id: string }[] }) => year.items.map((item) => item.id));
    const page = (await h.json(`${P}/today`)).body.years.flatMap((year: { items: { id: string; kind: string }[] }) => year.items.filter((item) => item.kind === 'image').map((item) => item.id));
    expect(wall.length).toBeGreaterThan(0);
    expect(wall).toEqual(page);
    const slides = (await h.json('/api/panel', null)).body.blocks.pensieve.slides.map((slide: { src: string }) => slide.src);
    expect(slides.length).toBeGreaterThan(0);
    for (const src of slides) expect(wall.map((id: string) => `${WALL}/asset/primary/${id}/preview`)).toContain(src);
  });

  test('byte door: a preview and a thumbnail for any stored photo, and nothing for a video, an archived photo or any other id', async () => {
    const h = await synced({ env: NETS });
    const beyondSlides = h.lib.y24[0]!.id; // no named person: never a slide while the day has named photos
    for (const size of ['preview', 'thumb']) {
      const ok = await from(h, HOUSE, `${WALL}/asset/${beyondSlides}/${size}`);
      expect(ok.status, size).toBe(200);
      expect(ok.headers.get('content-type'), size).toStartWith('image/');
      for (const id of [h.lib.crocodile.id, h.lib.video16.id, h.lib.archived.id, h.lib.trashed.id, h.lib.locked.id, h.lib.thisYear.id, h.lib.before.id, uid(), 'not-a-uuid']) {
        expect((await from(h, HOUSE, `${WALL}/asset/${id}/${size}`)).status, `${size} ${id}`).toBe(404);
      }
    }
    // Archived since the last poll: hidden at once, although the stored set still lists it.
    h.lib.y24[0]!.isArchived = true;
    forgetVerdicts(h.db);
    expect((await from(h, HOUSE, `${WALL}/asset/${beyondSlides}/preview`)).status).toBe(404);
    // Immich now calls a stored photo a video: its poster is never served as a photo.
    h.lib.y24[3]!.type = 'VIDEO';
    forgetVerdicts(h.db);
    expect((await from(h, HOUSE, `${WALL}/asset/${h.lib.y24[3]!.id}/thumb`)).status).toBe(404);
    expect((await from(h, HOUSE, `${WALL}/asset/${h.lib.y24[4]!.id}/thumb`)).status).toBe(200);
  });

  test('source address: the wider reads answer only the networks named in BURROW_WALL_NETS; the slides\' own bytes answer as before', async () => {
    const h = await synced({ env: NETS });
    const slide = h.lib.y24[1]!.id;
    const beyondSlides = h.lib.y24[0]!.id;
    expect((await memories(h, STUDIO)).status).toBe(404);
    expect((await from(h, STUDIO, `${WALL}/asset/${beyondSlides}/preview`)).status).toBe(404);
    expect((await from(h, STUDIO, `${WALL}/asset/${slide}/thumb`)).status).toBe(404);
    expect((await from(h, STUDIO, `${WALL}/asset/${slide}/preview`)).status).toBe(200);
    expect((await memories(h, HOUSE)).status).toBe(200);
    expect((await memories(h, `::ffff:${HOUSE}`)).status).toBe(200);
    expect((await from(h, HOUSE, `${WALL}/asset/${slide}/thumb`)).status).toBe(200);
    // Unset: nobody gets the wider reads, the house included, and the slides still turn.
    const closed = await synced();
    expect(process.env.BURROW_WALL_NETS).toBeUndefined();
    expect((await memories(closed, HOUSE)).status).toBe(404);
    expect((await memories(closed, '127.0.0.1')).status).toBe(404);
    expect((await from(closed, HOUSE, `${WALL}/asset/${closed.lib.y24[0]!.id}/preview`)).status).toBe(404);
    expect((await from(closed, HOUSE, `${WALL}/asset/${closed.lib.y24[1]!.id}/preview`)).status).toBe(200);
  });

  test('source address: the list reads addresses and blocks, and anything else is not in it', () => {
    const list = ' 192.0.2.0/24, 198.51.100.226 ,bogus, 300.1.1.1, 203.0.113.0/33, 203.0.113.0/16/1';
    for (const ip of ['192.0.2.0', '192.0.2.150', '192.0.2.255', '198.51.100.226', '::ffff:192.0.2.9']) expect(inNets(ip, list), ip).toBe(true);
    for (const ip of ['203.0.113.1', '198.51.100.227', '198.51.100.204', '203.0.113.2', '203.0.113.3', '127.0.0.1', '::1', 'fe80::1', '', 'bogus', '192.0.2', '192.0.2.150.1']) expect(inNets(ip, list), ip).toBe(false);
    for (const unset of [undefined, '', ' , ']) expect(inNets('192.0.2.150', unset)).toBe(false);
    expect(inNets('203.0.113.9', '0.0.0.0/0')).toBe(true);
    expect(inNets('198.51.100.200', '198.51.100.128/25')).toBe(true);
    expect(inNets('198.51.100.127', '198.51.100.128/25')).toBe(false);
  });

  test('refuses: the public door and every method but GET, on each wall Pensieve route', async () => {
    const h = await synced({ env: NETS });
    const routes = [`${WALL}/memories`, `${WALL}/asset/${h.lib.y24[0]!.id}/preview`, `${WALL}/asset/${h.lib.y24[0]!.id}/thumb`];
    for (const path of routes) {
      expect((await from(h, HOUSE, path)).status, path).toBe(200);
      expect((await from(h, HOUSE, path, { headers: { 'cf-connecting-ip': HOUSE } })).status, `${path} through the tunnel`).toBe(404);
      for (const method of ['POST', 'PUT', 'DELETE']) expect((await from(h, HOUSE, path, { method })).status, `${method} ${path}`).toBe(404);
    }
  });

  test('carries nothing else: no file name, no coordinates, no time of day, nothing about a video, no trace of the key', async () => {
    const today = localToday();
    const planted = {
      id: uid(), type: 'IMAGE' as const, ...atLocal(`2020${today.slice(4)}`, 14, 37),
      originalFileName: 'WALLMEM-file-name-91c.heic', originalPath: '/library/WALLMEM-path-91c',
      exifInfo: { city: 'Oak Valley', latitude: 32.123456, longitude: -96.654321, make: 'WALLMEM-camera-91c', description: 'WALLMEM-caption-91c' },
    };
    const h = await synced({ env: NETS, extra: [planted as unknown as FakeAsset] });
    const needles = ['WALLMEM-file-name-91c', 'WALLMEM-path-91c', 'WALLMEM-camera-91c', 'WALLMEM-caption-91c', '32.123456', '96.654321', 'T14:37', KEY, h.lib.crocodile.id, h.lib.video16.id];
    // The audit of the audit: Immich's own answer for these assets does hold the planted words.
    const raw = JSON.stringify(h.lib.assets);
    for (const needle of needles.filter((n) => n !== KEY)) expect(raw, needle).toContain(needle);
    const { status, text, body } = await memories(h);
    expect(status).toBe(200);
    expect(text).toContain(planted.id);
    for (const needle of needles) expect(text, needle).not.toContain(needle);
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { keys.add(key); walk(inner); }
    };
    walk(body);
    expect([...keys].sort()).toEqual(['ago', 'asOf', 'date', 'id', 'items', 'people', 'photos', 'place', 'server', 'src', 'status', 'thumb', 'year', 'years']);
  });

  test('asks Immich nothing: the memories read is built from the stored set alone', async () => {
    const h = await synced({ env: NETS });
    const before = h.fake.seen.length;
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) expect((await memories(h)).status).toBe(200);
    expect(h.fake.seen.length).toBe(before);
    // Dormant, with no photo server set at all: an honest empty answer, still with no call.
    const dormant = house({ connected: false, env: NETS });
    expect((await memories(dormant)).body).toEqual({ status: 'not_connected', asOf: null, date: dormant.today, years: [] });
    expect(dormant.fake.seen.length).toBe(0);
  });

  test('first names: which photos the wall turns is decided by whom Immich names, never by what the wall may print of a name (C41)', async () => {
    // The day's only named photo names someone whose label holds no given name the wall may print. It is still
    // the day's named photo: it is the one slide, it prints nobody, and the unnamed photos stay withheld from
    // every caller off the wall's networks, exactly as C41 had them before names were shortened.
    const today = localToday();
    const titled = { id: uid(), name: 'Mrs. Outsider-Surname' };
    const portrait: FakeAsset = { id: uid(), type: 'IMAGE', ...atLocal(`2020${today.slice(4)}`, 12), people: [titled] };
    const h = await synced({ noPeople: true, extra: [portrait] });
    const block = (await h.json('/api/panel', null)).body.blocks.pensieve as { slides: { src: string; people: string[] }[] };
    expect(block.slides.map((slide) => slide.src)).toEqual([`${WALL}/asset/primary/${portrait.id}/preview`]);
    expect(block.slides[0]!.people).toEqual([]);
    expect(JSON.stringify(block)).not.toContain('Outsider-Surname');
    const unnamed = ((await h.json(`${P}/today`)).body.years as { items: { id: string; kind: string }[] }[])
      .flatMap((year) => year.items).filter((item) => item.kind === 'image' && item.id !== portrait.id).map((item) => item.id);
    expect(unnamed.length).toBeGreaterThan(0);
    for (const id of unnamed) {
      for (const ip of [STUDIO, HOUSE]) expect((await from(h, ip, `${WALL}/asset/${id}/preview`)).status, `${id} from ${ip}, the list unset`).toBe(404);
    }
    expect((await from(h, STUDIO, `${WALL}/asset/${portrait.id}/preview`)).status).toBe(200);
  });

  test('first names: a matched family member reads as the family names them, anyone else by first name only, on the viewer and the slides', async () => {
    const today = localToday();
    const friend = { id: uid(), name: 'Rachel Outsider-Surname' };
    const together = { id: uid(), type: 'IMAGE' as const, ...atLocal(`2020${today.slice(4)}`, 12), people: [friend, PEOPLE.nora] };
    const h = await synced({ env: NETS, extra: [together] });
    expect((await h.json(`${P}/mapping/${PEOPLE.nora.id}`, 'Alex', { method: 'PUT', body: { userId: h.ids.Nora } })).status).toBe(200);
    const { text, body } = await memories(h);
    const mine = body.years.find((year: { year: number }) => year.year === 2020).items.find((item: { id: string }) => item.id === together.id);
    expect(mine.people).toEqual(['Rachel', 'Nora']);
    const block = (await h.json('/api/panel', null)).body.blocks.pensieve;
    const slide = block.slides.find((one: { src: string }) => one.src.includes(together.id));
    expect(slide.people).toEqual(['Rachel', 'Nora']);
    // The member page still reads Immich's own name: the rule is the wall's.
    expect(JSON.stringify((await h.json(`${P}/today`)).body)).toContain('Rachel Outsider-Surname');
    for (const answer of [text, JSON.stringify(block)]) {
      expect(answer).not.toContain('Outsider-Surname');
      expect(answer).not.toContain('Reed');
    }
  });

  test('first names: a label written surname first, or with a title, still gives the given name, and a label with none names nobody', async () => {
    expect(wallFirstName('Ada Lovelace')).toBe('Ada');
    expect(wallFirstName('Lovelace, Ada')).toBe('Ada');
    expect(wallFirstName('Lovelace,Ada Augusta')).toBe('Ada');
    expect(wallFirstName('Lovelace, Dr. Ada')).toBe('Ada');
    expect(wallFirstName('Lovelace, Ada Jr.')).toBe('Ada');
    expect(wallFirstName('Cruz, Maria de la')).toBe('Maria');
    expect(wallFirstName('Ada Lovelace Jr.')).toBe('Ada');
    expect(wallFirstName('Ada-Marie Lovelace')).toBe('Ada-Marie');
    expect(wallFirstName('Mawmaw')).toBe('Mawmaw');
    // A person is named only from a label whose shape shows a given name first: one plain word, plain words
    // with the given name leading, or the words after a comma. Anything else names nobody, so a surname never
    // stands in: a title in front ("Mrs Lovelace", "Mrs. Van Buren", and "Dr. Ada Lovelace" too, since the shape
    // cannot tell them apart), a suffix beside one word ("Lovelace Jr."), the opening word of a surname ("Van Buren").
    for (const none of [
      'Mrs Lovelace', 'Dr. Lovelace', 'mr lovelace', 'Mrs. Van Buren', '  Dr. Ada Lovelace ', 'Lovelace Jr.', 'Lovelace III',
      'Van Buren', 'de la Cruz', 'von Neumann', 'Lovelace,', 'Lovelace, ', 'Lovelace, Jr.', '', '   ', 'Dr.', 'Jr.',
    ]) expect(wallFirstName(none), JSON.stringify(none)).toBe('');
    const today = localToday();
    const surnameFirst = { id: uid(), name: 'Outsider-Surname, Rachel' };
    const surnameOnly = { id: uid(), name: 'Outsider-Surname,' };
    const titled = { id: uid(), name: 'Mrs. Van Outsider-Surname' };
    const junior = { id: uid(), name: 'Outsider-Surname Jr.' };
    const together = { id: uid(), type: 'IMAGE' as const, ...atLocal(`2020${today.slice(4)}`, 12), people: [surnameFirst, surnameOnly, titled, junior, PEOPLE.maya] };
    const h = await synced({ env: NETS, extra: [together] });
    const { text, body } = await memories(h);
    const mine = body.years.find((year: { year: number }) => year.year === 2020).items.find((item: { id: string }) => item.id === together.id);
    expect(mine.people).toEqual(['Rachel', 'Maya']);
    const block = JSON.stringify((await h.json('/api/panel', null)).body.blocks.pensieve);
    for (const answer of [text, block]) {
      expect(answer).not.toContain('Outsider-Surname');
      expect(answer).not.toContain('"Van"');
    }
  });

  test('byte door: a browser may keep a wall photo only for what is left of the answer it came with, five minutes at most', async () => {
    let down = false;
    const h = await synced({ env: NETS, fail: (path) => (down && /^\/api\/assets\/[0-9a-f-]+$/.test(path) ? new Response('down', { status: 500 }) : null) });
    const id = h.lib.y24[0]!.id;
    expect(VERDICT_MS).toBe(300_000);
    const clock = spyOn(Date, 'now');
    cleanups.push(() => clock.mockRestore());
    const start = Date.now();
    const kept = async (size: string) => {
      const answer = await from(h, HOUSE, `${WALL}/asset/${id}/${size}`);
      expect(answer.status, size).toBe(200);
      return answer.headers.get('cache-control');
    };
    // A fresh answer from Immich: five minutes, from Immich and from the Burrow's own cache, both sizes.
    clock.mockImplementation(() => start);
    expect(await kept('preview')).toBe('private, max-age=300');
    expect(await kept('preview')).toBe('private, max-age=300');
    expect(await kept('thumb')).toBe('private, max-age=300');
    // Later inside the same answer a browser gets only what is left of it, so its copy lapses when the answer does.
    clock.mockImplementation(() => start + 240_000);
    expect(await kept('preview')).toBe('private, max-age=60');
    clock.mockImplementation(() => start + VERDICT_MS - 1_500);
    expect(await kept('thumb')).toBe('private, max-age=1');
    // A new answer starts a new five minutes.
    const again = start + VERDICT_MS + 10_000;
    clock.mockImplementation(() => again);
    expect(await kept('preview')).toBe('private, max-age=300');
    // While Immich cannot be asked the old answer stands its hour: five minutes at a time, and at the end what is left.
    down = true;
    clock.mockImplementation(() => again + 30 * 60_000);
    expect(await kept('preview')).toBe('private, max-age=300');
    clock.mockImplementation(() => again + WALL_VERDICT_GRACE_MS - 45_000);
    expect(await kept('thumb')).toBe('private, max-age=45');
    // The signed-in family page keeps its own longer rule.
    down = false;
    const page = await h.call(`${P}/asset/${id}/thumb`, 'Nora');
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('private, max-age=86400');
  });

  test('byte door: when Immich cannot be asked, the last answer stands for an hour on the wall and no longer', async () => {
    let down = false;
    const h = await synced({ env: NETS, fail: (path) => (down && /^\/api\/assets\/[0-9a-f-]+$/.test(path) ? new Response('down', { status: 500 }) : null) });
    const id = h.lib.y24[0]!.id;
    expect(WALL_VERDICT_GRACE_MS).toBe(60 * 60 * 1000);
    const clock = spyOn(Date, 'now');
    cleanups.push(() => clock.mockRestore());
    const start = Date.now();
    clock.mockImplementation(() => start);
    for (const size of ['preview', 'thumb']) expect((await from(h, HOUSE, `${WALL}/asset/${id}/${size}`)).status, size).toBe(200);
    expect((await h.call(`${P}/asset/${id}/thumb`, 'Nora')).status).toBe(200);
    // Immich stops answering about the photo. Past the five minutes the last answer still stands...
    down = true;
    clock.mockImplementation(() => start + VERDICT_MS + 1_000);
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/preview`)).status, 'just past the remembered answer').toBe(200);
    clock.mockImplementation(() => start + WALL_VERDICT_GRACE_MS - 1_000);
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/thumb`)).status, 'inside the hour').toBe(200);
    // ...and an hour after Immich gave it, no longer: the wall's login-free photo is withheld until Immich answers.
    clock.mockImplementation(() => start + WALL_VERDICT_GRACE_MS + 1_000);
    for (const size of ['preview', 'thumb']) expect((await from(h, HOUSE, `${WALL}/asset/${id}/${size}`)).status, `${size} past the hour`).toBe(404);
    // The signed-in family page keeps a stale set's pictures, as it always has.
    expect((await h.call(`${P}/asset/${id}/thumb`, 'Nora')).status, 'the family page past the hour').toBe(200);
    // Immich answers again: the wall has the photo back.
    down = false;
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/preview`)).status, 'Immich back').toBe(200);
  });

  test('byte door: a photo archived in Immich stays hidden from the moment the remembered answer lapses, five minutes at most', async () => {
    // The byte routes remember Immich's answer for one photo for VERDICT_MS (bytes.ts), on the wall as everywhere.
    // So an archived photo may still be served until that lapses; this is the bound, said out loud.
    expect(VERDICT_MS).toBe(5 * 60 * 1000);
    const h = await synced({ env: NETS });
    const id = h.lib.y24[0]!.id;
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/preview`)).status).toBe(200);
    h.lib.y24[0]!.isArchived = true;
    const clock = spyOn(Date, 'now');
    cleanups.push(() => clock.mockRestore());
    const real = clock.getMockImplementation();
    const start = Date.now();
    clock.mockImplementation(() => start + VERDICT_MS - 1_000);
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/preview`)).status, 'inside the remembered answer').toBe(200);
    clock.mockImplementation(() => start + VERDICT_MS + 1_000);
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/preview`)).status, 'once it lapses').toBe(404);
    expect((await from(h, HOUSE, `${WALL}/asset/${id}/thumb`)).status).toBe(404);
    void real;
  });

  test('source address: the address a wall route sees is the socket\'s, and a request that names another through the tunnel\'s header never reaches a wall route', () => {
    // The tests above hand the address to the app as the listener does. These are the two places that decide it.
    const listener = readFileSync(resolve(import.meta.dir, '../server/index.ts'), 'utf8');
    expect(listener).toContain("const socketIp = srv.requestIP(req)?.address ?? '127.0.0.1';");
    expect(listener).toContain("const cf = req.headers.get('cf-connecting-ip');");
    expect(listener).toContain('const ip = TRUST && cf ? cf : socketIp;');
    expect(listener).toContain('return fetch(req, ip, secure);');
    // No other header names an address anywhere in the listener or the app's wall dispatch.
    const app = readFileSync(resolve(import.meta.dir, '../server/app.ts'), 'utf8');
    for (const text of [listener, app]) expect(text).not.toMatch(/x-forwarded-for|x-real-ip|forwarded-for|true-client-ip/i);
    const gate = app.indexOf("req.headers.has('cf-connecting-ip')");
    const dispatch = app.indexOf('mod.panelApi({ db, req, ip, method: req.method, subPath');
    expect(gate).toBeGreaterThan(0);
    expect(dispatch, 'the tunnel\'s header is refused before any wall route is dispatched').toBeGreaterThan(gate);
    expect(app.slice(gate - 120, gate + 80)).toMatch(/path === '\/api\/panel' \|\| path\.startsWith\('\/api\/panel\/'\)\) &&\s*req\.headers\.has\('cf-connecting-ip'\)\s*\) \{\s*throw notFound\(\);/);
  });
});

/**
 * "+N more" on the wall (run ISA wall-memories, piece 2): one year's
 * whole day, for the wall's own networks, with Immich asked once per year and
 * day however often the wall asks.
 */
describe('wall memories · the whole day of one year (ISC-31, ISC-36)', () => {
  const WALL = '/api/panel/m/pensieve';
  const HOUSE = '192.0.2.150';
  const STUDIO = '198.51.100.204';
  const NETS = { BURROW_WALL_NETS: '192.0.2.0/24' };
  const SEARCH = '/api/search/metadata';

  function from(h: House, ip: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    return h.app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', ...init.headers },
    }), ip);
  }
  async function read(h: House, path: string, ip = HOUSE) {
    const response = await from(h, ip, `${WALL}${path}`);
    const text = await response.text();
    return { status: response.status, text, body: response.status === 200 ? JSON.parse(text) : null };
  }
  const searches = (h: House) => h.fake.seen.filter((seen) => seen.path === SEARCH).length;
  /** Twenty more photos and one more video on today's date in 2020, two of them with a named friend. */
  function fullYear(today: string) {
    const friend = { id: uid(), name: 'Rachel Outsider-Surname' };
    const photos: FakeAsset[] = Array.from({ length: 20 }, (_, i) => ({
      id: uid(), type: 'IMAGE' as const, ...atLocal(`2020${today.slice(4)}`, 6 + Math.floor(i / 60), i % 60),
      ...(i === 15 || i === 19 ? { people: [friend] } : {}),
    }));
    const video: FakeAsset = { id: uid(), type: 'VIDEO', ...atLocal(`2020${today.slice(4)}`, 21), duration: '0:00:09.00000' };
    return { photos, video, assets: [...photos, video] };
  }
  async function open(opts: Parameters<typeof house>[0] = {}) {
    const extra = fullYear(localToday());
    const h = await synced({ env: NETS, extra: extra.assets, ...opts });
    return { h, extra };
  }
  const ids = (items: { id: string }[]) => items.map((item) => item.id);

  test('whole day: every photo of the year, photos only, the stored photos first and the rest after them', async () => {
    const { h, extra } = await open();
    const stored = (await read(h, '/memories')).body.years.find((year: { year: number }) => year.year === 2020);
    // 2020 holds twenty-one photos and a video; the stored set keeps eleven photos beside the video.
    expect(stored.photos).toBe(21);
    expect(stored.items).toHaveLength(11);
    const day = await read(h, '/memories/2020');
    expect(day.status).toBe(200);
    expect(day.body).toMatchObject({ status: 'ok', date: h.today, year: 2020, ago: agoWords(thisYear(h.today) - 2020) });
    expect(day.body.items).toHaveLength(21);
    expect(ids(day.body.items).slice(0, 11)).toEqual(ids(stored.items));
    expect(new Set(ids(day.body.items))).toEqual(new Set([h.lib.y20[0]!.id, ...ids(extra.photos)]));
    expect(day.text).not.toContain(extra.video.id);
    for (const item of day.body.items) {
      expect(item).toEqual({ id: item.id, server: 'primary', people: expect.any(Array), place: null, src: `${WALL}/asset/primary/${item.id}/preview`, thumb: `${WALL}/asset/primary/${item.id}/thumb` });
    }
    // People first, as in the stored set; a friend by first name only.
    expect(day.body.items[0]).toMatchObject({ id: h.lib.y20[0]!.id, people: ['Nora', 'Maya'] });
    expect(day.body.items.filter((item: { people: string[] }) => item.people.includes('Rachel'))).toHaveLength(2);
    expect(day.text).not.toContain('Outsider-Surname');
    expect(day.text).not.toContain(KEY);
  });

  test('whole day: the stored photos keep their places when a photo past them would now outrank them', async () => {
    const { h, extra } = await open();
    const stored = (await read(h, '/memories')).body.years.find((year: { year: number }) => year.year === 2020);
    const kept = new Set(ids(stored.items));
    // Since the sync, two of the family were named in a photo the stored set does not hold: ranked afresh, it would come first.
    const beyond = extra.photos.find((photo) => !kept.has(photo.id))!;
    beyond.people = h.lib.y20[0]!.people;
    const day = await read(h, '/memories/2020');
    expect(day.body.items).toHaveLength(21);
    expect(ids(day.body.items).slice(0, 11), 'the photos already on the wall keep their order').toEqual(ids(stored.items));
    expect(ids(day.body.items).indexOf(beyond.id), 'and it leads the rest').toBe(11);
    expect(day.body.items[11]).toMatchObject({ id: beyond.id, people: ['Nora', 'Maya'] });
  });

  test('whole day: Immich is asked once per year and day in ten minutes, however often and however many at once the wall asks', async () => {
    const { h } = await open();
    const before = searches(h);
    expect((await read(h, '/memories/2020')).status).toBe(200);
    expect(searches(h) - before).toBe(1);
    for (let i = 0; i < 5; i++) expect((await read(h, '/memories/2020')).body.items).toHaveLength(21);
    expect(searches(h) - before).toBe(1);
    // Another year is its own ask, once.
    expect((await read(h, '/memories/2024')).body.items).toHaveLength(5);
    expect((await read(h, '/memories/2024')).body.items).toHaveLength(5);
    expect(searches(h) - before).toBe(2);
    // Five askers at once, with nothing kept: one ask, shared.
    forgetWallDays(h.db);
    const together = await Promise.all(Array.from({ length: 5 }, () => read(h, '/memories/2020')));
    expect(together.map((answer) => answer.body.items.length)).toEqual([21, 21, 21, 21, 21]);
    expect(searches(h) - before).toBe(3);
    // Ten minutes on, it is asked again, once.
    expect(WALL_DAY_MS).toBe(600_000);
    expect((await wallDayView(h.db, '2020', Date.now() + WALL_DAY_MS - 5_000)).items).toHaveLength(21);
    expect(searches(h) - before).toBe(3);
    expect((await wallDayView(h.db, '2020', Date.now() + WALL_DAY_MS + 5_000)).items).toHaveLength(21);
    expect(searches(h) - before).toBe(4);
  });

  test('whole day: a photo past the stored set gives its bytes only once its year was asked, only to the wall\'s networks, and not after the day turns', async () => {
    const { h, extra } = await open();
    const stored = new Set(ids((await read(h, '/memories')).body.years.flatMap((year: { items: { id: string }[] }) => year.items)));
    const beyond = extra.photos.find((photo) => !stored.has(photo.id))!.id;
    expect(beyond).toBeDefined();
    for (const size of ['preview', 'thumb']) expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/${size}`)).status, `${size} before the year was asked`).toBe(404);
    expect((await read(h, '/memories/2020')).status).toBe(200);
    for (const size of ['preview', 'thumb']) {
      expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/${size}`)).status, size).toBe(200);
      expect((await from(h, STUDIO, `${WALL}/asset/${beyond}/${size}`)).status, `${size} from another network`).toBe(404);
      expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/${size}`, { headers: { 'cf-connecting-ip': HOUSE } })).status, `${size} through the tunnel`).toBe(404);
    }
    // The year's video never: not in the list, and no bytes.
    expect((await from(h, HOUSE, `${WALL}/asset/${extra.video.id}/thumb`)).status).toBe(404);
    // Archived since: hidden at once.
    extra.photos.find((photo) => photo.id === beyond)!.isArchived = true;
    forgetVerdicts(h.db);
    expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/preview`)).status).toBe(404);
    // The stored set turns to another day: what was asked for the day before opens nothing.
    const other = extra.photos.find((photo) => !stored.has(photo.id) && photo.id !== beyond)!.id;
    expect((await from(h, HOUSE, `${WALL}/asset/${other}/thumb`)).status).toBe(200);
    expect(h.db.query("UPDATE pensieve_sync SET day = ? WHERE kind = 'today'").run(shiftDay(h.today, -1)).changes).toBe(1);
    expect((await from(h, HOUSE, `${WALL}/asset/${other}/thumb`)).status).toBe(404);
  });

  test('whole day: a read that comes back after the stored set turned to another day, or dropped the year, is not handed out or kept', async () => {
    let during: (() => void) | null = null;
    const { h, extra } = await open({ fail: (path) => { if (path === SEARCH && during) { const run = during; during = null; run(); } return null; } });
    const stored = new Set(ids((await read(h, '/memories')).body.years.flatMap((year: { items: { id: string }[] }) => year.items)));
    const beyond = extra.photos.find((photo) => !stored.has(photo.id))!.id;
    const setDay = (day: string) => h.db.query("UPDATE pensieve_sync SET day = ? WHERE kind = 'today'").run(day).changes;
    // The stored set turns to another day while Immich is answering about the old one.
    during = () => { expect(setDay(shiftDay(h.today, -1))).toBe(1); };
    expect((await read(h, '/memories/2020')).status, 'the day turned during the read').toBe(404);
    expect(during, 'the read reached Immich').toBeNull();
    expect(setDay(h.today)).toBe(1);
    expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/preview`)).status, 'nothing was kept from that read').toBe(404);
    // The year leaves the stored set, on the same day, while Immich is answering.
    const row = h.db.query<{ payload: string }, []>("SELECT payload FROM pensieve_sync WHERE kind = 'today'").get()!;
    const payload = JSON.parse(row.payload) as { years: { year: number }[] };
    forgetWallDays(h.db);
    during = () => { h.db.query("UPDATE pensieve_sync SET payload = ? WHERE kind = 'today'").run(JSON.stringify({ ...payload, years: payload.years.filter((year) => year.year !== 2020) })); };
    expect((await read(h, '/memories/2020')).status, 'the year was dropped during the read').toBe(404);
    expect(during).toBeNull();
    expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/thumb`)).status).toBe(404);
  });

  test('whole day: when Immich fails and the year has left the stored set meanwhile, the old list is not handed out', async () => {
    let during: (() => Response | null) | null = null;
    const { h } = await open({ fail: (path) => { if (path === SEARCH && during) { const run = during; during = null; return run(); } return null; } });
    expect((await read(h, '/memories/2020')).body.items).toHaveLength(21);
    const row = h.db.query<{ payload: string }, []>("SELECT payload FROM pensieve_sync WHERE kind = 'today'").get()!;
    const payload = JSON.parse(row.payload) as { years: { year: number }[] };
    const clock = spyOn(Date, 'now');
    cleanups.push(() => clock.mockRestore());
    const start = Date.now();
    // Ten minutes on the year is asked for again; Immich fails, and while it was failing a sync dropped the year.
    clock.mockImplementation(() => start + WALL_DAY_MS + 5_000);
    during = () => {
      h.db.query("UPDATE pensieve_sync SET payload = ? WHERE kind = 'today'").run(JSON.stringify({ ...payload, years: payload.years.filter((year) => year.year !== 2020) }));
      return new Response('down', { status: 500 });
    };
    expect((await read(h, '/memories/2020')).status, 'the kept list is not handed out for a year the wall no longer shows').toBe(404);
    expect(during, 'the read reached Immich').toBeNull();
    // The same failure with the year still in the stored set gives the kept list, said to be old.
    h.db.query("UPDATE pensieve_sync SET payload = ? WHERE kind = 'today'").run(row.payload);
    clock.mockImplementation(() => start + WALL_DAY_MS + 5_000 + WALL_DAY_RETRY_MS + 1_000);
    during = () => new Response('down', { status: 500 });
    expect((await read(h, '/memories/2020')).body).toMatchObject({ status: 'stale', year: 2020 });
  });

  test('whole day: a year\'s handed-out addresses answer while its answer is fresh, and after ten minutes only through a fresh one', async () => {
    const { h, extra } = await open();
    const stored = new Set(ids((await read(h, '/memories')).body.years.flatMap((year: { items: { id: string }[] }) => year.items)));
    const [moved, stays] = extra.photos.filter((photo) => !stored.has(photo.id));
    expect((await read(h, '/memories/2020')).status).toBe(200);
    const before = searches(h);
    const bytes = async (photo: FakeAsset) => (await from(h, HOUSE, `${WALL}/asset/${photo.id}/thumb`)).status;
    expect(await bytes(moved!)).toBe(200);
    // The photo's date is corrected in Immich: it is no longer a photo of this day.
    Object.assign(moved!, atLocal(`2020${shiftDay(h.today, -3).slice(4)}`, 12));
    expect(await bytes(moved!), 'inside the ten minutes the answer the wall was given stands').toBe(200);
    expect(searches(h) - before, 'and Immich is not asked').toBe(0);
    // Ten minutes on, the year is asked for once more before any of its addresses answers.
    const clock = spyOn(Date, 'now');
    cleanups.push(() => clock.mockRestore());
    const later = Date.now() + WALL_DAY_MS + 5_000;
    clock.mockImplementation(() => later);
    expect(await bytes(moved!), 'no longer of this day').toBe(404);
    expect(searches(h) - before, 'asked once').toBe(1);
    expect(await bytes(stays!), 'a photo still of the day').toBe(200);
    expect(await bytes(moved!)).toBe(404);
    expect(searches(h) - before, 'and not again for either').toBe(1);
  });

  test('whole day: once the stored set no longer holds a year, on the same day, what was asked for that year opens nothing', async () => {
    const { h, extra } = await open();
    const stored = new Set(ids((await read(h, '/memories')).body.years.flatMap((year: { items: { id: string }[] }) => year.items)));
    const beyond = extra.photos.find((photo) => !stored.has(photo.id))!.id;
    expect((await read(h, '/memories/2020')).status).toBe(200);
    expect((await read(h, '/memories/2024')).status).toBe(200);
    expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/preview`)).status).toBe(200);
    // A sync on the same day brings a stored set without 2020 (its photos were archived since): the year can no
    // longer be asked for, and the addresses the wall was handed for it stop answering with it.
    const row = h.db.query<{ payload: string }, []>("SELECT payload FROM pensieve_sync WHERE kind = 'today'").get()!;
    const payload = JSON.parse(row.payload) as { years: { year: number }[] };
    const without = { ...payload, years: payload.years.filter((year) => year.year !== 2020) };
    expect(without.years.length).toBe(payload.years.length - 1);
    expect(h.db.query("UPDATE pensieve_sync SET payload = ? WHERE kind = 'today'").run(JSON.stringify(without)).changes).toBe(1);
    expect((await read(h, '/memories/2020')).status).toBe(404);
    for (const size of ['preview', 'thumb']) expect((await from(h, HOUSE, `${WALL}/asset/${beyond}/${size}`)).status, size).toBe(404);
    // A year the stored set still holds keeps what was asked for it.
    const kept = (await read(h, '/memories/2024')).body.items.map((item: { id: string }) => item.id);
    expect(kept.length).toBeGreaterThan(0);
    expect((await from(h, HOUSE, `${WALL}/asset/${kept.at(-1)}/thumb`)).status).toBe(200);
  });

  test('whole day: refuses a year with no stored photo, any other shape, another network, the public door and every method but GET, and asks Immich for none of them', async () => {
    const { h } = await open();
    const before = searches(h);
    // 2016 holds only a video and hidden rows; 1999 and next year are not years of this day; this year is not a memory.
    for (const year of ['2016', '1999', String(thisYear(h.today)), String(thisYear(h.today) + 1), '20', '20200', 'abcd', '2020x', '%32%30%32%30']) {
      expect((await read(h, `/memories/${year}`)).status, year).toBe(404);
    }
    expect((await read(h, '/memories/2020/')).status).toBe(404);
    expect((await read(h, '/memories/2020', STUDIO)).status).toBe(404);
    expect((await from(h, HOUSE, `${WALL}/memories/2020`, { headers: { 'cf-connecting-ip': HOUSE } })).status).toBe(404);
    for (const method of ['POST', 'PUT', 'DELETE']) expect((await from(h, HOUSE, `${WALL}/memories/2020`, { method })).status, method).toBe(404);
    expect(searches(h) - before).toBe(0);
    const closed = await synced({ extra: fullYear(localToday()).assets });
    expect((await read(closed, '/memories/2020')).status, 'the list unset').toBe(404);
  });

  test('whole day: when Immich does not answer the wall is told so, nothing is kept, and Immich is not asked again for a minute; an older answer is said to be old', async () => {
    let down = false;
    const { h } = await open({ fail: (path) => (down && path === SEARCH ? new Response('down', { status: 500 }) : null) });
    down = true;
    const before = searches(h);
    expect((await read(h, '/memories/2020')).body).toMatchObject({ status: 'offline', year: 2020, items: [] });
    const asked = searches(h) - before;
    expect(asked).toBeGreaterThan(0);
    // Asked again and again inside the minute, one after another: the same answer, and Immich is left alone.
    for (let i = 0; i < 5; i++) expect((await read(h, '/memories/2020')).body).toMatchObject({ status: 'offline', items: [] });
    expect(WALL_DAY_RETRY_MS).toBe(60_000);
    expect((await wallDayView(h.db, '2020', Date.now() + WALL_DAY_RETRY_MS - 5_000)).status).toBe('offline');
    expect(searches(h) - before).toBe(asked);
    // Another year is not held back by this one.
    down = false;
    expect((await read(h, '/memories/2024')).body.items).toHaveLength(5);
    // A minute on, Immich is asked again, and answers.
    const back = await wallDayView(h.db, '2020', Date.now() + WALL_DAY_RETRY_MS + 5_000);
    expect(back.status).toBe('ok');
    expect(back.items).toHaveLength(21);
    // Down again once the kept answer has aged: the old answer, said to be old, and again no second ask inside the minute.
    down = true;
    const aged = Date.now() + 2 * WALL_DAY_MS;
    const mark = searches(h);
    const later = await wallDayView(h.db, '2020', aged);
    expect(later.status).toBe('stale');
    expect(later.items).toHaveLength(21);
    const once = searches(h) - mark;
    expect(once).toBeGreaterThan(0);
    expect((await wallDayView(h.db, '2020', aged + 30_000)).status).toBe('stale');
    expect(searches(h) - mark).toBe(once);
  });
});

describe('Task 4 · the sync, per server', () => {
  const KEY2 = 'SECOND-SENTINEL';
  const MASTER = Buffer.alloc(32, 7).toString('base64');

  /** The `.env` house plus a page server `s2` on a second fake Immich with its own library. */
  async function twoServers(opts: { albums?: boolean } = {}) {
    const h = house({ env: { BURROW_SECRET_KEY: MASTER } });
    const lib2 = library(h.today);
    const album = { id: uid(), albumName: 'Wall two', assetIds: [lib2.y24[0]!.id] };
    let down = false;
    const fake2 = fakeImmich({
      key: KEY2, assets: lib2.assets, ...(opts.albums ? { albums: [album] } : {}),
      fail: () => (down ? new Response('gateway timeout', { status: 504 }) : null),
    });
    cleanups.push(fake2.stop);
    const s2 = await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, h.ids.Alex!);
    expect(s2).toBe('s2');
    return { ...h, lib2, fake2, album, setDown: (v: boolean) => { down = v; } };
  }
  const ids = (payload: { years: { items: { id: string }[] }[] }) => payload.years.flatMap((y) => y.items.map((i) => i.id));

  test("two servers: each server's set is stored under its own row", async () => {
    const h = await twoServers();
    const outcome = await syncPensieve(h.db);
    expect(outcome.result).toBe('synced');
    expect(outcome.servers).toEqual([{ id: 'primary', result: 'synced' }, { id: 's2', result: 'synced' }]);
    const rows = h.db.query<{ server: string; kind: string }, []>('SELECT server, kind FROM pensieve_sync ORDER BY server, kind').all();
    expect(rows).toEqual([
      { server: 'primary', kind: 'people' }, { server: 'primary', kind: 'today' },
      { server: 's2', kind: 'people' }, { server: 's2', kind: 'today' },
    ]);
    const one = new Set(h.lib.assets.map((a) => a.id));
    const two = new Set(h.lib2.assets.map((a) => a.id));
    const primary = storedToday(h.db, PRIMARY_SERVER)!;
    const second = storedToday(h.db, 's2')!;
    expect(ids(primary.payload).length).toBeGreaterThan(0);
    expect(ids(primary.payload).every((id) => one.has(id))).toBe(true);
    expect(ids(second.payload).length).toBeGreaterThan(0);
    expect(ids(second.payload).every((id) => two.has(id))).toBe(true);
    expect(storedTodays(h.db).map((t) => t.server)).toEqual(['primary', 's2']);
    expect(storedPeoples(h.db).map((p) => p.server)).toEqual(['primary', 's2']);
    expect(storedPeople(h.db, 's2')!.people.length).toBeGreaterThan(0);
    expect(serverSyncState(h.db)).toEqual([
      { server: 'primary', asOf: primary.asOf, error: null },
      { server: 's2', asOf: second.asOf, error: null },
    ]);
    // Each fake was asked with its own key only.
    expect(h.fake.seen.every((s) => s.key === KEY)).toBe(true);
    expect(h.fake2.seen.every((s) => s.key === KEY2)).toBe(true);
    // The views merge both servers' sets (Task 6).
    const today = (await h.json(`${P}/today`)).body;
    expect(today.total).toBe(primary.payload.total + second.payload.total);
  });

  test('server s2 times out: primary updates, s2 keeps its last set and its error', async () => {
    const h = await twoServers();
    const t0 = Date.now();
    expect((await syncPensieve(h.db, t0)).result).toBe('synced');
    const good = storedToday(h.db, 's2')!;
    const goodPeople = storedPeople(h.db, 's2')!;
    h.setDown(true);
    const log = spyOn(console, 'log');
    let outcome;
    try {
      outcome = await syncPensieve(h.db, t0 + 60_000);
    } finally {
      log.mockRestore();
    }
    expect(outcome.result).toBe('synced');
    expect(outcome.servers).toEqual([
      { id: 'primary', result: 'synced' },
      { id: 's2', result: 'failed', error: expect.stringContaining('504') },
    ]);
    expect(storedToday(h.db, PRIMARY_SERVER)!.asOf).toBe(new Date(t0 + 60_000).toISOString());
    expect(storedToday(h.db, 's2')).toEqual(good);
    expect(storedPeople(h.db, 's2')).toEqual(goodPeople);
    const state = serverSyncState(h.db);
    expect(state[0]).toEqual({ server: 'primary', asOf: new Date(t0 + 60_000).toISOString(), error: null });
    expect(state[1]!.server).toBe('s2');
    expect(state[1]!.asOf).toBe(good.asOf);
    expect(state[1]!.error).toContain('504');
    expect(JSON.stringify(state)).not.toContain(KEY2);
  });

  test("s2's wall picks change only s2's wallFingerprint", async () => {
    const h = await twoServers({ albums: true });
    const settings = { mode: 'matching' as const, picks: [{ server: 's2', kind: 'album' as const, role: 'include' as const, id: h.album.id, name: 'Wall two' }] };
    h.db.transaction(() => saveWallSettings(h.db, 's2', settings, h.ids.Alex!, new Date().toISOString())).immediate();
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const primary = storedToday(h.db, PRIMARY_SERVER)!.payload;
    const second = storedToday(h.db, 's2')!.payload;
    expect(primary).not.toHaveProperty('wallFingerprint');
    for (const y of primary.years) expect(y).not.toHaveProperty('wallIds');
    expect(second.wallFingerprint).toBe(wallFingerprint(wallSettings(h.db, 's2')));
    expect(second.years.find((y) => y.year === 2024)!.wallIds).toEqual([h.lib2.y24[0]!.id]);
    // The version gate and the album list are asked of s2 alone.
    expect(h.fake.seen.some((s) => s.path === '/api/server/version' || s.path === '/api/albums')).toBe(false);
    expect(h.fake2.seen.some((s) => s.path === '/api/server/version')).toBe(true);
  });

  test("s2's Immich older than 1.135 fails s2's lane only", async () => {
    const h = house({ env: { BURROW_SECRET_KEY: MASTER } });
    const lib2 = library(h.today);
    const album = { id: uid(), albumName: 'Wall two', assetIds: [lib2.y24[0]!.id] };
    const fake2 = fakeImmich({ key: KEY2, assets: lib2.assets, albums: [album], version: { major: 1, minor: 134, patch: 0 } });
    cleanups.push(fake2.stop);
    await addServer(h.db, { name: 'Old', url: fake2.url, key: KEY2 }, h.ids.Alex!);
    h.db.transaction(() => saveWallSettings(h.db, 's2', { mode: 'matching', picks: [{ server: 's2', kind: 'album', role: 'include', id: album.id, name: 'Wall two' }] }, h.ids.Alex!, new Date().toISOString())).immediate();
    const log = spyOn(console, 'log');
    let outcome;
    try {
      outcome = await syncPensieve(h.db);
    } finally {
      log.mockRestore();
    }
    expect(outcome.result).toBe('synced');
    expect(outcome.servers![1]).toEqual({ id: 's2', result: 'failed', error: expect.stringContaining('1.135') });
    expect(storedToday(h.db, PRIMARY_SERVER)).not.toBeNull();
    expect(storedToday(h.db, 's2')).toBeNull();
    expect(serverSyncState(h.db)[1]!.error).toContain('1.135');
  });

  test('a single-server house migrates its sync rows to primary and keeps serving', async () => {
    isolateEnv({});
    const dir = mkdtempSync(join(tmpdir(), 'pensieve-sync-migrate-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'burrow.sqlite');
    const before = openDb(file, allMigrations().filter((m) => m.name !== 'pensieve/008_sync_per_server.sql'));
    expect(before.query<{ name: string }, []>("SELECT name FROM pragma_table_info('pensieve_sync')").all().map((c) => c.name)).not.toContain('server');
    const payload = { total: 1, years: [{ year: 2020, count: 1, videos: 0, items: [] }] };
    before.query("INSERT INTO pensieve_sync (kind, day, as_of, attempted_at, error, payload) VALUES ('today', '2026-12-20', '2026-12-20T10:00:00.000Z', '2026-12-20T10:05:00.000Z', 'it was down', ?)").run(JSON.stringify(payload));
    before.query("INSERT INTO pensieve_sync (kind, day, as_of, attempted_at, error, payload) VALUES ('people', NULL, '2026-12-20T10:00:00.000Z', '2026-12-20T10:00:00.000Z', NULL, '[]')").run();
    before.close();
    const after = openDb(file, allMigrations());
    cleanups.push(() => after.close());
    const rows = () => after.query('SELECT server, kind, day, as_of, attempted_at, error, payload FROM pensieve_sync ORDER BY kind').all();
    expect(rows()).toEqual([
      { server: 'primary', kind: 'people', day: null, as_of: '2026-12-20T10:00:00.000Z', attempted_at: '2026-12-20T10:00:00.000Z', error: null, payload: '[]' },
      { server: 'primary', kind: 'today', day: '2026-12-20', as_of: '2026-12-20T10:00:00.000Z', attempted_at: '2026-12-20T10:05:00.000Z', error: 'it was down', payload: JSON.stringify(payload) },
    ]);
    expect(storedToday(after, PRIMARY_SERVER)).toEqual({ day: '2026-12-20', asOf: '2026-12-20T10:00:00.000Z', payload });
    expect(storedPeople(after, PRIMARY_SERVER)).toEqual({ asOf: '2026-12-20T10:00:00.000Z', people: [] });
    // Running the migration again changes nothing.
    const migration = allMigrations().find((m) => m.name === 'pensieve/008_sync_per_server.sql')!;
    migration.run!(after);
    expect(rows()).toHaveLength(2);
    // Keeps serving: a sync with the house's one server writes the primary rows in place.
    const h = await synced();
    expect(h.db.query('SELECT server FROM pensieve_sync').all()).toEqual([{ server: 'primary' }, { server: 'primary' }]);
  });

  test('a server added while the lane runs is synced without waiting for the poll', async () => {
    const h = house({ env: { BURROW_SECRET_KEY: MASTER } });
    const lib2 = library(h.today);
    const fake2 = fakeImmich({ key: KEY2, assets: lib2.assets });
    cleanups.push(fake2.stop);
    const interval = spyOn(globalThis, 'setInterval');
    const log = spyOn(console, 'log');
    try {
      startPensieve(h.db);
      cleanups.push(() => stopPensieve(h.db));
      await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, h.ids.Alex!);
      const deadline = Date.now() + 5000;
      while (!storedToday(h.db, 's2') && Date.now() < deadline) await Bun.sleep(20);
      await Bun.sleep(50);
      expect(interval).toHaveBeenCalledTimes(1);
    } finally {
      interval.mockRestore();
      log.mockRestore();
    }
    expect(storedToday(h.db, 's2')).not.toBeNull();
    // Removing it takes its rows with it, and the readers skip it at once.
    removeServer(h.db, 's2');
    expect(h.db.query("SELECT COUNT(*) AS n FROM pensieve_sync WHERE server = 's2'").get()).toEqual({ n: 0 });
    expect(storedTodays(h.db).map((t) => t.server)).toEqual(['primary']);
  });

  test('a house with no .env server starts its lane once a page server is added', async () => {
    const h = house({ connected: false, env: { BURROW_SECRET_KEY: MASTER } });
    const lib2 = library(h.today);
    const fake2 = fakeImmich({ key: KEY2, assets: lib2.assets });
    cleanups.push(fake2.stop);
    const interval = spyOn(globalThis, 'setInterval');
    const log = spyOn(console, 'log');
    try {
      startPensieve(h.db);
      cleanups.push(() => stopPensieve(h.db));
      expect(interval).not.toHaveBeenCalled();
      await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, h.ids.Alex!);
      expect(interval).toHaveBeenCalledTimes(1);
      const deadline = Date.now() + 5000;
      while (!storedToday(h.db, 's2') && Date.now() < deadline) await Bun.sleep(20);
      await Bun.sleep(50);
    } finally {
      interval.mockRestore();
      log.mockRestore();
    }
    expect(storedToday(h.db, 's2')).not.toBeNull();
    expect(h.fake.seen).toEqual([]);
  });
});

describe('Task 5 · photos carry their server', () => {
  const KEY2 = 'SECOND-SENTINEL';
  const MASTER = Buffer.alloc(32, 7).toString('base64');
  const WALL = '/api/panel/m/pensieve';
  const HOUSE = '192.0.2.150';

  /** The `.env` house plus page server `s2` on a second fake Immich, both synced, the wall's networks open to HOUSE. */
  async function twoServers(opts: { env?: Record<string, string>; live?: boolean } = {}) {
    const h = house({ env: { BURROW_SECRET_KEY: MASTER, BURROW_WALL_NETS: '192.0.2.0/24', ...opts.env } });
    const lib2 = library(h.today);
    let half: FakeAsset | null = null;
    if (opts.live) {
      half = { id: uid(), type: 'VIDEO', ...atLocal(shiftDay(`2019${h.today.slice(4)}`, 40)), visibility: 'hidden', duration: '0:00:02.00000' };
      Object.assign(lib2.y24[1]!, { livePhotoVideoId: half.id });
      lib2.assets.push(half);
    }
    const fake2 = fakeImmich({ key: KEY2, assets: lib2.assets });
    cleanups.push(fake2.stop);
    expect(await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, h.ids.Alex!)).toBe('s2');
    expect((await syncPensieve(h.db)).servers).toEqual([{ id: 'primary', result: 'synced' }, { id: 's2', result: 'synced' }]);
    const wall = (path: string, ip = HOUSE) => h.app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), ip);
    return { ...h, lib2, fake2, half, wall };
  }

  test("server B's URL with server A's photo id is 404: on the wall neither server is called; on the portal A is never asked and no bytes are fetched", async () => {
    const h = await twoServers();
    const mine = h.lib2.y24[0]!.id; // s2's, in s2's stored set
    const theirs = h.lib.y24[0]!.id; // primary's, in primary's stored set
    const seen = () => [h.fake.seen.length, h.fake2.seen.length];
    // The wall: the stored-set check names the server, so neither Immich is asked.
    let before = seen();
    for (const path of [`${WALL}/asset/s2/${theirs}/preview`, `${WALL}/asset/s2/${theirs}/thumb`, `${WALL}/asset/primary/${mine}/preview`, `${WALL}/asset/${mine}/preview`]) {
      expect((await h.wall(path)).status, path).toBe(404);
    }
    expect(seen()).toEqual(before);
    // Unknown or malformed server segments are refused before any Immich call, on the wall and the portal.
    for (const server of ['s9', 's3', 'bogus', 'S2', 's', 'primary2', '..']) {
      expect((await h.wall(`${WALL}/asset/${server}/${mine}/preview`)).status, server).toBe(404);
      for (const part of ['thumb', 'preview', 'video']) expect((await h.call(`${P}/asset/${server}/${mine}/${part}`)).status, `${server} ${part}`).toBe(404);
      expect((await h.call(`${P}/person/${server}/${PEOPLE.nora.id}/face`)).status, server).toBe(404);
      expect((await h.call(`${P}/person/${server}/${PEOPLE.nora.id}`)).status, server).toBe(404);
    }
    expect(seen()).toEqual(before);
    // The portal: primary is never asked about s2's URL; s2 is asked only its own asset info (the verdict path), never for bytes.
    before = seen();
    for (const part of ['thumb', 'preview', 'video']) expect((await h.call(`${P}/asset/s2/${theirs}/${part}`)).status, part).toBe(404);
    expect(h.fake.seen.length).toBe(before[0]);
    expect(h.fake2.seen.slice(before[1]).filter((s) => s.path !== `/api/assets/${theirs}`)).toEqual([]);
    // The right server's URL serves, fetched from that server alone.
    before = seen();
    const ok = await h.wall(`${WALL}/asset/s2/${mine}/preview`);
    expect(ok.status).toBe(200);
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(WEBP);
    expect((await h.call(`${P}/asset/s2/${mine}/thumb`)).status).toBe(200);
    expect(h.fake.seen.length).toBe(before[0]);
    expect(h.fake2.seen.slice(before[1]).some((s) => s.path === `/api/assets/${mine}/thumbnail`)).toBe(true);
  });

  test('the wall memories viewer keeps every photo the server sends, keyed by server and id', async () => {
    const h = await twoServers();
    const memories = await (await h.wall(`${WALL}/memories`)).json();
    const set = daySet(memories);
    // The merge sends both servers' photos; the viewer keys primary's by id and every other server's by server and id.
    const sent = memories.years.flatMap((y: { items: { id: string; server: string }[] }) => y.items.map((i) => (i.server === 'primary' ? i.id : `${i.server}:${i.id}`)));
    expect(sent.length).toBeGreaterThan(0);
    expect(allPhotos(set).map((p) => p.id)).toEqual(sent);
    expect([...new Set(allPhotos(set).map((p) => p.server))].sort()).toEqual(['primary', 's2']);
    expect(sent.some((key: string) => key.startsWith('s2:'))).toBe(true);
    const block = (await (await h.wall('/api/panel')).json()).blocks.pensieve;
    expect(allPhotos(slidesSet(block.slides)).length).toBe(block.slides.length);
  });

  test('the old /asset/:id/preview URL still serves primary\'s photo', async () => {
    const h = await twoServers();
    const id = h.lib.y24[1]!.id; // a slide: Nora is in it
    const block = (await h.json('/api/panel', null)).body.blocks.pensieve;
    expect(block.slides[0].src).toBe(`${WALL}/asset/primary/${id}/preview`);
    for (const path of [`${WALL}/asset/${id}/preview`, `${WALL}/asset/primary/${id}/preview`]) {
      const r = await h.app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), '203.0.113.9');
      expect(r.status, path).toBe(200);
    }
    for (const part of ['thumb', 'preview']) {
      expect((await h.call(`${P}/asset/${id}/${part}`)).status, part).toBe(200);
      expect((await h.call(`${P}/asset/primary/${id}/${part}`)).status, part).toBe(200);
    }
    expect((await h.call(`${P}/asset/${h.lib.crocodile.id}/video`)).status).toBe(200);
    expect((await h.call(`${P}/person/${PEOPLE.nora.id}/face`)).status).toBe(200);
    expect((await h.call(`${P}/person/primary/${PEOPLE.nora.id}/face`)).status).toBe(200);
    expect((await h.json(`${P}/person/${PEOPLE.nora.id}`)).status).toBe(200);
    expect((await h.json(`${P}/person/primary/${PEOPLE.nora.id}`)).status).toBe(200);
    // Nothing of it reached s2.
    expect(h.fake2.seen.filter((s) => s.path.includes(id))).toEqual([]);
    // Every URL the views emit is the new form, primary included.
    const today = (await h.json(`${P}/today`)).body;
    const item = today.years[0].items[0];
    expect(item.server).toBe('primary');
    expect(item.thumb).toBe(`${P}/asset/primary/${item.id}/thumb`);
    expect(item.preview).toBe(`${P}/asset/primary/${item.id}/preview`);
    const people = (await h.json(`${P}/people`)).body.people;
    expect(people.find((p: { id: string }) => p.id === PEOPLE.nora.id).face).toBe(`${P}/person/primary/${PEOPLE.nora.id}/face`);
  });

  test('removing s2 makes its photo URLs 404 at once', async () => {
    const h = await twoServers();
    const id = h.lib2.y24[0]!.id;
    expect((await h.call(`${P}/asset/s2/${id}/thumb`)).status).toBe(200);
    expect((await h.wall(`${WALL}/asset/s2/${id}/preview`)).status).toBe(200);
    expect((await h.wall(`${WALL}/asset/s2/${id}/thumb`)).status).toBe(200);
    removeServer(h.db, 's2');
    const before = h.fake2.seen.length;
    // Cached bytes and a remembered answer do not outlive the server.
    expect((await h.call(`${P}/asset/s2/${id}/thumb`)).status).toBe(404);
    expect((await h.call(`${P}/asset/s2/${id}/preview`)).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/s2/${id}/preview`)).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/s2/${id}/thumb`)).status).toBe(404);
    expect(h.fake2.seen.length).toBe(before);
    // primary is untouched.
    expect((await h.call(`${P}/asset/primary/${h.lib.y24[0]!.id}/thumb`)).status).toBe(200);
  });

  test("s2's thumb is cached under its own key", async () => {
    const h = await twoServers();
    const id = h.lib2.y24[0]!.id;
    const primaryId = h.lib.y24[0]!.id;
    expect(cacheKey('thumb', PRIMARY_SERVER, primaryId)).toBe(`thumb-${primaryId}`);
    expect(cacheKey('thumb', 's2', id)).toBe(`thumb-s2-${id}`);
    const thumbs = () => h.fake2.seen.filter((s) => s.path === `/api/assets/${id}/thumbnail`).length;
    expect((await h.call(`${P}/asset/s2/${id}/thumb`)).status).toBe(200);
    expect((await h.call(`${P}/asset/s2/${id}/thumb`)).status).toBe(200);
    expect(thumbs()).toBe(1);
    expect((await h.call(`${P}/asset/${primaryId}/thumb`)).status).toBe(200);
    expect(readdirSync(h.cache).sort()).toEqual([`thumb-${primaryId}`, `thumb-s2-${id}`].sort());
    // The start-up sweep keeps both kinds of indexed file and removes unindexed ones of both kinds.
    const stray = uid();
    writeFileSync(join(h.cache, `thumb-${stray}`), JPEG);
    writeFileSync(join(h.cache, `preview-s2-${stray}`), JPEG);
    writeFileSync(join(h.cache, `.thumb-s3-${stray}.123.tmp`), JPEG);
    writeFileSync(join(h.cache, 'notes.txt'), 'keep me');
    sweepOrphans(h.db);
    expect(readdirSync(h.cache).sort()).toEqual([`thumb-${primaryId}`, `thumb-s2-${id}`, 'notes.txt'].sort());
    // Hidden on s2: s2's cached files go, primary's stay.
    h.lib2.y24[0]!.isArchived = true;
    forgetVerdicts(h.db);
    expect((await h.call(`${P}/asset/s2/${id}/thumb`)).status).toBe(404);
    expect(readdirSync(h.cache).sort()).toEqual([`thumb-${primaryId}`, 'notes.txt'].sort());
  });

  test("a non-primary Live Photo's clip is named with its server and served", async () => {
    const h = await twoServers({ env: { BURROW_FFMPEG: '/fake/bin/ffmpeg' }, live: true });
    const live = h.lib2.y24[1]!;
    // Through the real merge: s2's Live Photo reaches the wall beside primary's photos, carrying its server.
    expect(storedToday(h.db, 's2')!.payload.years.find((y) => y.year === 2024)!.live!.map((i) => i.id)).toEqual([live.id]);
    const MP4 = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypisom'), 0, 0, 2, 0, ...new TextEncoder().encode('isomavc1'), ...new Array(64).fill(3)]);
    setMotionDepsForTests({ run: async (argv) => { writeFileSync(argv[argv.length - 1]!, MP4); return { exit: 0, timedOut: false }; } });
    cleanups.push(() => setMotionDepsForTests());
    const block = async () => (await (await h.wall('/api/panel')).json()).blocks.pensieve;
    const src = `${WALL}/asset/s2/${live.id}/preview`;
    expect((await block()).slides.map((s: { src: string }) => s.src)).toContain(src);
    await drainMotionForTests(h.db);
    expect(readdirSync(clipDir())).toEqual([`s2-${live.id}.mp4`]);
    const entry = (await block()).front.live.find((e: { src: string }) => e.src === src);
    expect(entry.motion).toBe(`${WALL}/motion/s2/${live.id}`);
    const clip = await h.wall(entry.motion);
    expect(clip.status).toBe(200);
    expect(clip.headers.get('content-type')).toBe('video/mp4');
    expect(new Uint8Array(await clip.arrayBuffer())).toEqual(MP4);
    // The primary form names primary's clip, which this is not; and primary was never asked about it.
    expect((await h.wall(`${WALL}/motion/${live.id}`)).status).toBe(404);
    expect((await h.wall(`${WALL}/motion/primary/${live.id}`)).status).toBe(404);
    expect((await h.wall(`${WALL}/motion/s9/${live.id}`)).status).toBe(404);
    expect(h.fake.seen.filter((s) => s.path.includes(live.id) || s.path.includes(h.half!.id))).toEqual([]);
    expect(h.fake2.seen.some((s) => s.path === `/api/assets/${h.half!.id}/video/playback`)).toBe(true);
  });
});

describe('Task 6 · views merge the servers', () => {
  const KEY2 = 'SECOND-SENTINEL';
  const MASTER = Buffer.alloc(32, 7).toString('base64');
  const WALL = '/api/panel/m/pensieve';
  const HOUSE = '192.0.2.150';
  type Item = { id: string; server: string; takenAt: string; year: number };

  /** The `.env` house plus page server `s2` on a second fake Immich with its own library, both synced. */
  async function twoServers(opts: { connected?: boolean; extra?: FakeAsset[]; extra2?: FakeAsset[]; albums?: boolean; smart2?: (lib2: ReturnType<typeof library>) => Record<string, string[]> } = {}) {
    const h = house({ connected: opts.connected, extra: opts.extra, env: { BURROW_SECRET_KEY: MASTER, BURROW_WALL_NETS: '192.0.2.0/24' } });
    const lib2 = library(h.today);
    if (opts.extra2) lib2.assets.push(...opts.extra2);
    const album = { id: uid(), albumName: 'Wall two', assetIds: [lib2.y24[1]!.id] };
    const fake2 = fakeImmich({ key: KEY2, assets: lib2.assets, smart: opts.smart2?.(lib2), ...(opts.albums ? { albums: [album] } : {}) });
    cleanups.push(fake2.stop);
    expect(await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, h.ids.Alex!)).toBe('s2');
    const outcome = await syncPensieve(h.db);
    expect(outcome.result).toBe('synced');
    const wall = (path: string, ip = HOUSE) => h.app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), ip);
    return { ...h, lib2, fake2, album, wall };
  }
  const servers = (items: { server: string }[]) => [...new Set(items.map((i) => i.server))].sort();

  test('a year on both servers is one year with up to 12 items and added counts', async () => {
    const h = await twoServers();
    const today = (await h.json(`${P}/today`)).body;
    expect(today.status).toBe('ok');
    expect(today.years.map((y: { year: number }) => y.year)).toEqual([2024, 2020, 2016, 2012]);
    const one = storedToday(h.db, PRIMARY_SERVER)!.payload;
    const two = storedToday(h.db, 's2')!.payload;
    expect(today.total).toBe(one.total + two.total);
    const y24 = today.years[0];
    expect(y24.count).toBe(10);
    expect(y24.items.length).toBeLessThanOrEqual(12);
    expect(y24.items).toHaveLength(10);
    expect(servers(y24.items)).toEqual(['primary', 's2']);
    // Each item's addresses name the server it came from.
    for (const item of y24.items) expect(item.thumb).toBe(`${P}/asset/${item.server}/${item.id}/thumb`);
    const y12 = today.years.find((y: { year: number }) => y.year === 2012);
    expect(y12.videos).toBe(2);
    // The library adds both servers' counts; the home strip agrees on the years.
    const years = (await h.json(`${P}/years`)).body;
    expect(years.years.find((y: { year: number }) => y.year === 2024).count).toBe(10);
    const widget = (await h.json('/api/home')).body.widgets.pensieve;
    expect(widget.dayYears).toEqual([2024, 2020, 2016, 2012]);
    expect(widget.years.length).toBeLessThanOrEqual(8);
    // The wall shows both servers too.
    const memories = await (await h.wall(`${WALL}/memories`)).json();
    expect(servers(memories.years.flatMap((y: { items: Item[] }) => y.items))).toEqual(['primary', 's2']);
    const s2Photo = memories.years[0].items.find((i: Item) => i.server === 's2');
    expect((await h.wall(s2Photo.thumb)).status).toBe(200);
  });

  test('a year on one server only appears', async () => {
    const today = localToday();
    const only = { id: uid(), type: 'IMAGE' as const, ...atLocal(`2018${today.slice(4)}`, 12) };
    const h = await twoServers({ extra2: [only] });
    const body = (await h.json(`${P}/today`)).body;
    const y18 = body.years.find((y: { year: number }) => y.year === 2018);
    expect(y18.count).toBe(1);
    expect(y18.items.map((i: Item) => [i.server, i.id])).toEqual([['s2', only.id]]);
    expect((await h.json(`${P}/years`)).body.years.some((y: { year: number }) => y.year === 2018)).toBe(true);
    const more = (await h.json(`${P}/today/2018`)).body;
    expect(more.items.map((i: Item) => [i.server, i.id])).toEqual([['s2', only.id]]);
  });

  test('a server whose wall fingerprint mismatches contributes no wall photos, the other still does', async () => {
    const h = await twoServers({ albums: true });
    const wallServers = async () => servers((await (await h.wall(`${WALL}/memories`)).json()).years.flatMap((y: { items: Item[] }) => y.items));
    expect(await wallServers()).toEqual(['primary', 's2']);
    const s2Id = h.lib2.y24[0]!.id;
    expect((await h.wall(`${WALL}/asset/s2/${s2Id}/thumb`)).status).toBe(200);
    // s2's picks change; no sync since: s2's stored pool is for other settings, so none of it reaches the wall.
    h.db.transaction(() => saveWallSettings(h.db, 's2', { mode: 'matching', picks: [{ server: 's2', kind: 'album', role: 'include', id: h.album.id, name: 'Wall two' }] }, h.ids.Alex!, new Date().toISOString())).immediate();
    expect(await wallServers()).toEqual(['primary']);
    expect((await h.wall(`${WALL}/asset/s2/${s2Id}/thumb`)).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/primary/${h.lib.y24[0]!.id}/thumb`)).status).toBe(200);
    // The portal still shows both: the wall's picks are the wall's.
    expect(servers((await h.json(`${P}/today`)).body.years[0].items)).toEqual(['primary', 's2']);
    // After a sync, s2 shows its album's photo alone.
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const memories = await (await h.wall(`${WALL}/memories`)).json();
    const s2Photos = memories.years.flatMap((y: { items: Item[] }) => y.items).filter((i: Item) => i.server === 's2');
    expect(s2Photos.map((i: Item) => i.id)).toEqual([h.lib2.y24[1]!.id]);
  });

  test('year paging walks both servers newest first with no repeats or gaps', async () => {
    const today = localToday();
    const rest1 = libraryRest(today);
    const rest2 = libraryRest(today);
    const h = await twoServers({ extra: rest1.assets, extra2: rest2.assets });
    const pages: { items: Item[]; nextCursor: string | null; nextPage: number | null }[] = [];
    let cursor: string | null = null;
    do {
      const r = await h.json(`${P}/year/2009${cursor ? `?cursor=${cursor}` : ''}`);
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('ok');
      pages.push(r.body);
      cursor = r.body.nextCursor;
    } while (cursor && pages.length < 10);
    expect(pages.map((p) => p.items.length)).toEqual([96, 96, 70]);
    // Old clients never see a page number they could not follow in a house of two servers.
    expect(pages.every((p) => p.nextPage === null)).toBe(true);
    const all = pages.flatMap((p) => p.items);
    const want = [...rest1.y09, rest1.video09].map((a) => `primary:${a.id}`).concat([...rest2.y09, rest2.video09].map((a) => `s2:${a.id}`));
    expect(all.map((i) => `${i.server}:${i.id}`).sort()).toEqual(want.sort());
    for (let i = 1; i < all.length; i++) expect(all[i - 1]!.takenAt >= all[i]!.takenAt, `${i}`).toBe(true);
    // A year one server lacks pages through the other alone.
    const y99 = (await h.json(`${P}/year/1999`)).body;
    expect(y99.items.map((i: Item) => i.server).sort()).toEqual(['primary', 's2']);
    expect(y99.nextCursor).toBeNull();
    // A page number past the first means nothing across two servers.
    expect((await h.call(`${P}/year/2009?page=2`)).status).toBe(404);
  });

  test('a forged cursor is a 400', async () => {
    const h = await twoServers({ extra: libraryRest(localToday()).assets });
    const before = [h.fake.seen.length, h.fake2.seen.length];
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const bad of ['x', '!!', forge([1]), forge({ primary: -1 }), forge({ primary: 'a' }), forge({ evil: 1 }), forge({ primary: 10_000_000 })]) {
      expect((await h.call(`${P}/year/2009?cursor=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    }
    expect([h.fake.seen.length, h.fake2.seen.length]).toEqual(before);
  });

  test('search interleaves both servers\' results', async () => {
    const h = await twoServers({ smart2: (lib2) => ({ crocodile: [lib2.y24[0]!.id, lib2.y20[0]!.id] }) });
    const found = (await h.json(`${P}/search?q=crocodile`)).body;
    expect(found.status).toBe('ok');
    expect(found.items.map((i: Item) => `${i.server}:${i.id}`)).toEqual([
      `primary:${h.lib.crocodile.id}`, `s2:${h.lib2.y24[0]!.id}`, `primary:${h.lib.y12.id}`, `s2:${h.lib2.y20[0]!.id}`,
    ]);
    // One server away: the other still answers.
    h.fake2.stop();
    const half = (await h.json(`${P}/search?q=crocodile`)).body;
    expect(half.status).toBe('ok');
    expect(servers(half.items)).toEqual(['primary']);
  });

  test('"+N more" lists both servers\' whole day', async () => {
    const h = await twoServers();
    const more = (await h.json(`${P}/today/2024`)).body;
    expect(more.status).toBe('ok');
    const got = more.items.map((i: Item) => `${i.server}:${i.id}`).sort();
    expect(got).toEqual([...h.lib.y24.map((a) => `primary:${a.id}`), ...h.lib2.y24.map((a) => `s2:${a.id}`)].sort());
    // On the wall too, each photo's bytes from its own server.
    const wallDay = await (await h.wall(`${WALL}/memories/2024`)).json();
    expect(wallDay.status).toBe('ok');
    expect(wallDay.items.map((i: Item) => `${i.server}:${i.id}`).sort()).toEqual(got);
    for (const item of wallDay.items) expect((await h.wall(item.thumb)).status, item.thumb).toBe(200);
  });

  test('a server whose key cannot be read leaves every view, and its photos 404', async () => {
    const h = await twoServers();
    const s2Id = h.lib2.y24[0]!.id;
    expect(servers((await h.json(`${P}/today`)).body.years[0].items)).toEqual(['primary', 's2']);
    process.env.BURROW_SECRET_KEY = 'ab'.repeat(32);
    expect(registeredIds(h.db)).toEqual(['primary']);
    expect(servers((await h.json(`${P}/today`)).body.years[0].items)).toEqual(['primary']);
    expect(storedTodays(h.db).map((t) => t.server)).toEqual(['primary']);
    const seen = h.fake2.seen.length;
    expect((await h.call(`${P}/asset/s2/${s2Id}/thumb`)).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/s2/${s2Id}/thumb`)).status).toBe(404);
    expect((await h.json(`${P}/today/2024`)).body.items.every((i: Item) => i.server === 'primary')).toBe(true);
    expect(h.fake2.seen.length).toBe(seen);
  });

  test('registeredIds: .env first, then the page by position, capped at four, keys that work only', async () => {
    const h = house({ connected: false, env: { BURROW_SECRET_KEY: MASTER } });
    for (const name of ['B', 'C', 'D', 'E']) await addServer(h.db, { name, url: h.fake.url, key: KEY }, h.ids.Alex!);
    expect(registeredIds(h.db)).toEqual(['s2', 's3', 's4', 's5']);
    process.env.BURROW_IMMICH_URL = h.fake.url;
    process.env.BURROW_IMMICH_KEY = KEY;
    expect(registeredIds(h.db)).toEqual(['primary', 's2', 's3', 's4']);
    expect((await immichServers(h.db)).map((s) => s.id)).toEqual(registeredIds(h.db));
    expect(await serverById(h.db, 's5')).toBeNull();
    expect((await serverById(h.db, 's4'))?.id).toBe('s4');
    // A page server whose key is gone makes no room for the one past the cap.
    h.db.query("DELETE FROM connection_secrets WHERE id = 'immich:s3'").run();
    expect(registeredIds(h.db)).toEqual(['primary', 's2', 's4']);
  });

  test('a house of page servers alone reads as connected, every view merged from them', async () => {
    const h = await twoServers({ connected: false, extra2: libraryRest(localToday()).assets });
    const today = (await h.json(`${P}/today`)).body;
    expect(today.status).toBe('ok');
    expect(servers(today.years[0].items)).toEqual(['s2']);
    expect((await h.json(`${P}/years`)).body.status).toBe('ok');
    const page = (await h.json(`${P}/year/2009`)).body;
    expect(page.status).toBe('ok');
    expect(page.items).toHaveLength(96);
    expect(page.nextPage).toBeNull();
    expect(typeof page.nextCursor).toBe('string');
    expect((await h.json(`${P}/today/2024`)).body.status).toBe('ok');
    expect((await h.wall(`${WALL}/memories`)).status).toBe(200);
    expect(h.fake.seen).toEqual([]);
  });

  test('status is ok while any merged server is current', async () => {
    const h = await twoServers();
    const old = new Date(Date.now() - 46 * 60_000).toISOString();
    h.db.query("UPDATE pensieve_sync SET as_of = ? WHERE server = 'primary'").run(old);
    expect((await h.json(`${P}/today`)).body.status).toBe('ok');
    expect((await h.json(`${P}/years`)).body.status).toBe('ok');
    h.db.query("UPDATE pensieve_sync SET as_of = ? WHERE server = 's2'").run(old);
    expect((await h.json(`${P}/today`)).body.status).toBe('stale');
  });

  test('a key replaced or a server edited on the page forgets that server\'s remembered photo answers', async () => {
    const h = await twoServers();
    const s2Id = h.lib2.y24[0]!.id;
    const p1Id = h.lib.y24[0]!.id;
    const asked = (fake: typeof h.fake, id: string) => fake.seen.filter((s) => s.path === `/api/assets/${id}`).length;
    expect((await h.call(`${P}/asset/s2/${s2Id}/thumb`)).status).toBe(200);
    expect((await h.call(`${P}/asset/primary/${p1Id}/thumb`)).status).toBe(200);
    const once = asked(h.fake2, s2Id);
    const primaryOnce = asked(h.fake, p1Id);
    expect(once).toBe(1);
    // Remembered: the next read does not ask Immich again.
    expect((await h.call(`${P}/asset/s2/${s2Id}/thumb`)).status).toBe(200);
    expect(asked(h.fake2, s2Id)).toBe(once);
    expect((await h.call('/api/admin/connections/immich/s2/key', 'Alex', { method: 'PUT', body: { key: KEY2 } })).status).toBe(200);
    expect((await h.call(`${P}/asset/s2/${s2Id}/thumb`)).status).toBe(200);
    expect(asked(h.fake2, s2Id)).toBe(once + 1);
    // Another server's answers stand.
    expect((await h.call(`${P}/asset/primary/${p1Id}/thumb`)).status).toBe(200);
    expect(asked(h.fake, p1Id)).toBe(primaryOnce);
    expect((await h.call('/api/admin/connections/immich/s2', 'Alex', { method: 'PATCH', body: { name: 'Grandma 2' } })).status).toBe(200);
    expect((await h.call(`${P}/asset/s2/${s2Id}/thumb`)).status).toBe(200);
    expect(asked(h.fake2, s2Id)).toBe(once + 2);
  });

  test('a server whose sync has not turned the day keeps its library years on the rail and its year pages', async () => {
    const rest2 = libraryRest(localToday());
    const h = await twoServers({ extra2: rest2.assets });
    // s2's last stored set is yesterday's: its On This Day years stay out, its library does not.
    expect(h.db.query("UPDATE pensieve_sync SET day = ? WHERE server = 's2' AND kind = 'today'").run(shiftDay(h.today, -1)).changes).toBe(1);
    expect(servers((await h.json(`${P}/today`)).body.years.flatMap((y: { items: Item[] }) => y.items))).toEqual(['primary']);
    const lib = (await h.json(`${P}/years`)).body;
    expect(lib.years.map((y: { year: number }) => y.year)).toContain(2008);
    expect(lib.first).toBe(1999);
    const y08 = await h.json(`${P}/year/2008`);
    expect(y08.status).toBe(200);
    expect(y08.body.status).toBe('ok');
    expect(y08.body.items.map((i: Item) => `${i.server}:${i.id}`).sort()).toEqual(rest2.y08.map((a) => `s2:${a.id}`).sort());
  });
});

describe('Task 7 · people and faces per server', () => {
  const KEY2 = 'SECOND-SENTINEL';
  const MASTER = Buffer.alloc(32, 7).toString('base64');
  const WALL = '/api/panel/m/pensieve';
  const HOUSE = '192.0.2.150';
  type Item = { id: string; server: string; takenAt: string };
  type Row = { userId: string; name: string; face: string | null; servers: { id: string; name: string }[]; href: string };
  type Person = { id: string; server: string; serverName: string; name: string; immichName: string; face: string; userId: string | null };

  /** `count` photos of Maya on one day of 2010, a minute apart. */
  const mayaDay = (count: number): FakeAsset[] =>
    Array.from({ length: count }, (_, i) => ({ id: uid(), type: 'IMAGE' as const, ...atLocal('2010-03-15', 8 + Math.floor(i / 60), i % 60), people: [PEOPLE.maya] }));

  /** The `.env` house plus page server `s2` ("Grandma") on a second fake Immich; both libraries know Nora and Maya by the same ids. */
  async function twoServers(opts: { extra?: FakeAsset[]; extra2?: FakeAsset[] } = {}) {
    const h = house({ extra: opts.extra, env: { BURROW_SECRET_KEY: MASTER, BURROW_WALL_NETS: '192.0.2.0/24' } });
    const lib2 = library(h.today);
    if (opts.extra2) lib2.assets.push(...opts.extra2);
    const fake2 = fakeImmich({ key: KEY2, assets: lib2.assets });
    cleanups.push(fake2.stop);
    expect(await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, h.ids.Alex!)).toBe('s2');
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const link = (server: string | null, personId: string, userId: string | null) =>
      h.json(`${P}/mapping/${server === null ? '' : `${server}/`}${personId}`, 'Alex', { method: 'PUT', body: { userId } });
    const wall = (path: string, ip = HOUSE) => h.app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), ip);
    return { ...h, lib2, fake2, link, wall };
  }

  test('Maya linked on both servers is listed once and her page has both servers\' photos', async () => {
    const h = await twoServers({ extra: mayaDay(60), extra2: mayaDay(60) });
    expect((await h.link('primary', PEOPLE.maya.id, h.ids.Maya!)).status).toBe(200);
    expect((await h.link('s2', PEOPLE.maya.id, h.ids.Maya!)).status).toBe(200);
    const audit = h.db.query<{ target: string; meta: string }, []>("SELECT target, meta FROM audit_log WHERE action = 'pensieve.mapping.set' ORDER BY id").all();
    expect(audit.map((row) => [row.target, JSON.parse(row.meta)])).toEqual([
      [PEOPLE.maya.id, { server: 'primary', userId: h.ids.Maya }],
      [PEOPLE.maya.id, { server: 's2', userId: h.ids.Maya }],
    ]);
    const people = (await h.json(`${P}/people`)).body;
    expect(people.status).toBe('ok');
    const mayas = people.family.filter((row: Row) => row.userId === h.ids.Maya);
    expect(mayas).toEqual([{
      userId: h.ids.Maya, name: 'Maya', face: null, href: `/pensieve/member/${h.ids.Maya}`,
      servers: [{ id: 'primary', name: 'Immich' }, { id: 's2', name: 'Grandma' }],
    }]);
    // Maya is linked on both, so she is under neither server's unlinked people.
    const unlinkedMaya = (people.unlinked as { people: Person[] }[]).some((group) => group.people.some((p) => p.id === PEOPLE.maya.id));
    expect(unlinkedMaya).toBe(false);
    // Her page: every photo of her on both servers, newest first, paged with no repeats or gaps.
    const pages: { items: Item[]; nextCursor: string | null }[] = [];
    let cursor: string | null = null;
    do {
      const r = await h.json(`${P}/member/${h.ids.Maya}${cursor ? `?cursor=${cursor}` : ''}`);
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('ok');
      expect(r.body.member).toEqual({ userId: h.ids.Maya, name: 'Maya', face: null });
      pages.push(r.body);
      cursor = r.body.nextCursor;
    } while (cursor && pages.length < 5);
    expect(pages.length).toBe(2);
    expect(pages[0]!.items).toHaveLength(96);
    const all = pages.flatMap((p) => p.items);
    const hers = (lib: typeof h.lib) => lib.assets.filter((a) => !a.isArchived && (a.people ?? []).some((p) => p.id === PEOPLE.maya.id));
    const want = [...hers(h.lib).map((a) => `primary:${a.id}`), ...hers(h.lib2).map((a) => `s2:${a.id}`)];
    expect(all.map((i) => `${i.server}:${i.id}`).sort()).toEqual(want.sort());
    expect(new Set(all.map((i) => `${i.server}:${i.id}`)).size).toBe(all.length);
    for (let i = 1; i < all.length; i++) expect(all[i - 1]!.takenAt >= all[i]!.takenAt, `${i}`).toBe(true);
    // Her photos carry her Burrow name on both servers.
    expect(all.find((i) => i.server === 's2' && i.id === h.lib2.y24[2]!.id)).toMatchObject({ people: ['Maya'] });
    // A forged cursor is a 400 before any Immich is asked; someone not in the family, or linked nowhere, is a 404.
    const before = [h.fake.seen.length, h.fake2.seen.length];
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const bad of ['x', forge({ evil: 1 }), forge({ primary: 0 }), forge({ [`primary:${PEOPLE.maya.id}`]: -1 }), forge({ [`primary:${PEOPLE.maya.id}`]: 10_000_000 })]) {
      expect((await h.call(`${P}/member/${h.ids.Maya}?cursor=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    }
    for (const who of [h.ids.guest!, 'nobody', h.ids.Eli ?? userId('Eli')]) expect((await h.call(`${P}/member/${who}`)).status, who).toBe(404);
    expect([h.fake.seen.length, h.fake2.seen.length]).toEqual(before);
    expect((await h.call(`${P}/member/${h.ids.Maya}`, 'guest')).status).toBe(403);
    // A face chosen on s2 is her ring on both doors, and only on s2's address.
    expect((await h.json(`${P}/faces/${h.ids.Maya}/photo`, 'Alex', { method: 'PUT', body: { server: 's2', personId: PEOPLE.maya.id } })).status).toBe(200);
    expect(h.db.query('SELECT server, person_id FROM pensieve_faces WHERE user_id = ?').get(h.ids.Maya!)).toEqual({ server: 's2', person_id: PEOPLE.maya.id });
    const row = (await h.json(`${P}/people`)).body.family.find((r: Row) => r.userId === h.ids.Maya);
    expect(row.face).toBe(`${P}/person/s2/${PEOPLE.maya.id}/face`);
    expect((await h.json(`${P}/member/${h.ids.Maya}`)).body.member.face).toBe(`${P}/person/s2/${PEOPLE.maya.id}/face`);
    const panel = (await (await h.wall('/api/panel')).json()).blocks.pensieve;
    const ring = panel.people.find((p: { id: string }) => p.id === h.ids.Maya).face;
    expect(ring).toStartWith(`${WALL}/face/s2/${h.ids.Maya}?v=`);
    expect((await h.wall(ring)).status).toBe(200);
    expect((await h.wall(`${WALL}/face/primary/${h.ids.Maya}`)).status).toBe(404);
    expect((await h.wall(`${WALL}/face/${h.ids.Maya}`)).status).toBe(404);
    // A face on a server that does not know the person is refused.
    expect((await h.json(`${P}/faces/${h.ids.Maya}/photo`, 'Alex', { method: 'PUT', body: { server: 's3', personId: PEOPLE.maya.id } })).status).toBe(400);
  });

  test('two people on one server linked to one member: both people\'s photos, a photo of both once, paged', async () => {
    const day = (people: { id: string; name: string }[], count: number, hh: number): FakeAsset[] =>
      Array.from({ length: count }, (_, i) => ({ id: uid(), type: 'IMAGE' as const, ...atLocal('2010-03-15', hh, i), people }));
    // 50 of Maya, 50 of Nora, and 10 of both, at times that interleave.
    const both = day([PEOPLE.maya, PEOPLE.nora], 10, 11);
    const h = await twoServers({ extra: [...day([PEOPLE.maya], 50, 9), ...day([PEOPLE.nora], 50, 10), ...both] });
    // Immich's people are two clusters of one child: a parent links both to Maya, on primary.
    expect((await h.link('primary', PEOPLE.maya.id, h.ids.Maya!)).status).toBe(200);
    expect((await h.link('primary', PEOPLE.nora.id, h.ids.Maya!)).status).toBe(200);
    const row = (await h.json(`${P}/people`)).body.family;
    expect(row.map((r: Row) => [r.userId, r.servers.map((s) => s.id)])).toEqual([[h.ids.Maya, ['primary']]]);
    const pages: { items: Item[]; nextCursor: string | null }[] = [];
    let cursor: string | null = null;
    do {
      const r = await h.json(`${P}/member/${h.ids.Maya}${cursor ? `?cursor=${cursor}` : ''}`);
      expect(r.status).toBe(200);
      pages.push(r.body);
      cursor = r.body.nextCursor;
    } while (cursor && pages.length < 5);
    expect(pages.length).toBe(2);
    const all = pages.flatMap((p) => p.items).map((i) => `${i.server}:${i.id}`);
    const ofEither = h.lib.assets.filter((a) => !a.isArchived && (a.people ?? []).some((p) => p.id === PEOPLE.maya.id || p.id === PEOPLE.nora.id));
    expect([...all].sort()).toEqual(ofEither.map((a) => `primary:${a.id}`).sort());
    // Each photo once, a photo of both people included (y20's, and the ten on 2010-03-15), across the pages too.
    expect(new Set(all).size).toBe(all.length);
    for (const a of [h.lib.y20[0]!, ...both]) expect(all.filter((ref) => ref === `primary:${a.id}`)).toHaveLength(1);
    const taken = pages.flatMap((p) => p.items).map((i) => i.takenAt);
    for (let i = 1; i < taken.length; i++) expect(taken[i - 1]! >= taken[i]!, `${i}`).toBe(true);
    // The member cursor is per person: a year page's cursor, a foreign key or too many lanes is a 400, asking no Immich.
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const before = h.fake.seen.length;
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`s${i + 2}:${PEOPLE.maya.id}`, 0]));
    for (const bad of [forge({ primary: 0 }), forge({ [`primary:${PEOPLE.maya.id.toUpperCase()}`]: 0 }), forge({ [`evil:${PEOPLE.maya.id}`]: 0 }), forge(many), forge({ [`primary:${PEOPLE.maya.id}`]: -1 })]) {
      expect((await h.call(`${P}/member/${h.ids.Maya}?cursor=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    }
    expect(h.fake.seen.length).toBe(before);
    // The year page's cursor is still one position per server.
    expect((await h.call(`${P}/year/2010?cursor=${forge({ [`primary:${PEOPLE.maya.id}`]: 0 })}`)).status).toBe(400);
  });

  test('an unlinked person on s2 is listed under s2\'s name', async () => {
    const h = await twoServers();
    // Nora is linked on primary only, by the older address, which means primary.
    expect((await h.link(null, PEOPLE.nora.id, h.ids.Nora!)).status).toBe(200);
    expect(h.db.query('SELECT server, person_id, user_id FROM pensieve_people').all()).toEqual([{ server: 'primary', person_id: PEOPLE.nora.id, user_id: h.ids.Nora }]);
    const people = (await h.json(`${P}/people`)).body;
    expect(people.family).toEqual([{
      userId: h.ids.Nora, name: 'Nora', face: null, href: `/pensieve/member/${h.ids.Nora}`, servers: [{ id: 'primary', name: 'Immich' }],
    }]);
    expect(people.unlinked.map((g: { server: string; serverName: string; people: Person[] }) => [g.server, g.serverName, g.people.map((p) => p.immichName)])).toEqual([
      ['primary', 'Immich', ['Maya Reed']],
      ['s2', 'Grandma', ['Nora Reed', 'Maya Reed']],
    ]);
    const nora2 = people.unlinked[1].people[0];
    expect(nora2).toMatchObject({ id: PEOPLE.nora.id, server: 's2', serverName: 'Grandma', name: 'Nora Reed', userId: null, face: `${P}/person/s2/${PEOPLE.nora.id}/face` });
    // Her s2 page and face come from s2.
    const page = (await h.json(`${P}/person/s2/${PEOPLE.nora.id}`)).body;
    expect(page.person).toMatchObject({ server: 's2', name: 'Nora Reed' });
    expect(page.items.map((i: Item) => `${i.server}:${i.id}`)).toEqual([h.lib2.y24[1]!.id, h.lib2.y20[0]!.id].map((id) => `s2:${id}`));
    // On s2 she is not linked, so s2's photos name her as Immich does; on primary she is Nora.
    expect(page.items[0].people).toEqual(['Nora Reed']);
    const today = (await h.json(`${P}/today`)).body.years[0].items as (Item & { people: string[] })[];
    expect(today.find((i) => i.server === 'primary' && i.id === h.lib.y24[1]!.id)!.people).toEqual(['Nora']);
    expect(today.find((i) => i.server === 's2' && i.id === h.lib2.y24[1]!.id)!.people).toEqual(['Nora Reed']);
    expect((await h.call(`${P}/person/s2/${PEOPLE.nora.id}/face`)).status).toBe(200);
    expect((await h.call(`${P}/person/s3/${PEOPLE.nora.id}`)).status).toBe(404);
    // Search by name asks each server for its own Nora.
    const found = (await h.json(`${P}/search?q=nora%20reed`)).body;
    const refs = found.items.map((i: Item) => `${i.server}:${i.id}`);
    for (const ref of [`primary:${h.lib.y24[1]!.id}`, `s2:${h.lib2.y24[1]!.id}`]) expect(refs).toContain(ref);
    // The Keeper's who-is-who page lists every server's people, each with its server's name.
    const mapping = (await h.json(`${P}/mapping`, 'Alex')).body;
    expect(mapping.servers).toEqual([{ id: 'primary', name: 'Immich' }, { id: 's2', name: 'Grandma' }]);
    expect(mapping.people.map((p: Person) => [p.server, p.serverName, p.id, p.userId])).toEqual([
      ['primary', 'Immich', PEOPLE.nora.id, h.ids.Nora],
      ['primary', 'Immich', PEOPLE.maya.id, null],
      ['s2', 'Grandma', PEOPLE.nora.id, null],
      ['s2', 'Grandma', PEOPLE.maya.id, null],
    ]);
    // A server that does not hold the person, or is no server, is a 404 and changes nothing.
    expect((await h.link('s3', PEOPLE.nora.id, h.ids.Nora!)).status).toBe(404);
    expect((await h.link('evil', PEOPLE.nora.id, h.ids.Nora!)).status).toBe(404);
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_people').get()).toEqual({ n: 1 });
  });

  test('old people.md and faces.json restore as primary', async () => {
    const fresh = openDb(':memory:', allMigrations());
    cleanups.push(() => fresh.close());
    seedUsers(fresh);
    const old = [
      '# Pensieve: who is who in the photos',
      '',
      'Every photo and video lives in the house Immich. The Burrow keeps only this',
      'list, which says which person Immich recognises is which person in the family.',
      '',
      '| Immich person | Name in Immich | Burrow person |',
      '| --- | --- | --- |',
      `| ${PEOPLE.nora.id} | Nora Reed | nora |`,
      '',
    ].join('\n');
    const faces = `${JSON.stringify([{ person: 'nora', photo: PEOPLE.nora.id, names: ['Mils'] }], null, 2)}\n`;
    pensieve.restore!(fresh, [{ path: 'pensieve/people.md', content: old }, { path: 'pensieve/faces.json', content: faces }], peopleInDb(fresh), new TextNormalization());
    expect(fresh.query('SELECT server, person_id, user_id, immich_name FROM pensieve_people').all())
      .toEqual([{ server: 'primary', person_id: PEOPLE.nora.id, user_id: userId('Nora'), immich_name: 'Nora Reed' }]);
    expect(fresh.query('SELECT user_id, server, person_id FROM pensieve_faces').all()).toEqual([{ user_id: userId('Nora'), server: 'primary', person_id: PEOPLE.nora.id }]);
    // The export now names each row's server, and reads back the same.
    fresh.query("INSERT INTO pensieve_people (server, person_id, user_id, immich_name) VALUES ('s2', ?, ?, 'Nora R')").run(PEOPLE.nora.id, userId('Nora'));
    const files = collectExport(fresh).filter((f) => f.path.startsWith('pensieve/'));
    const md = files.find((f) => f.path === 'pensieve/people.md')!.content!;
    expect(md).toContain('| Server | Immich person | Name in Immich | Burrow person |');
    expect(md).toContain(`| primary | ${PEOPLE.nora.id} | Nora Reed | nora |`);
    expect(md).toContain(`| s2 | ${PEOPLE.nora.id} | Nora R | nora |`);
    expect(JSON.parse(files.find((f) => f.path === 'pensieve/faces.json')!.content!)).toEqual([{ person: 'nora', server: 'primary', photo: PEOPLE.nora.id, names: ['Mils'] }]);
    const again = openDb(':memory:', allMigrations());
    cleanups.push(() => again.close());
    seedUsers(again);
    pensieve.restore!(again, files, peopleInDb(again), new TextNormalization());
    expect(collectExport(again).filter((f) => f.path.startsWith('pensieve/'))).toEqual(files);
    // A row naming no server is refused by name.
    const bad = openDb(':memory:', allMigrations());
    cleanups.push(() => bad.close());
    seedUsers(bad);
    expect(() => pensieve.restore!(bad, [{ path: 'pensieve/people.md', content: md.replace('| s2 |', '| evil |') }], peopleInDb(bad), new TextNormalization())).toThrow(/pensieve\/people\.md/);
  });

  test('the migration moves a house\'s mappings and faces to primary and runs again harmlessly', () => {
    const migrations = allMigrations();
    const before = migrations.filter((m) => m.name !== 'pensieve/009_people_per_server.sql');
    const db = openDb(':memory:', before);
    cleanups.push(() => db.close());
    seedUsers(db);
    // The tables as they were before 009, rebuilt by hand.
    db.exec('DROP TABLE pensieve_people; CREATE TABLE pensieve_people (person_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), immich_name TEXT NOT NULL);');
    db.query('INSERT INTO pensieve_people VALUES (?, ?, ?)').run(PEOPLE.nora.id, userId('Nora'), 'Nora Reed');
    const step = migrations.find((m) => m.name === 'pensieve/009_people_per_server.sql')!;
    step.run!(db);
    step.run!(db);
    expect(db.query('SELECT server, person_id, user_id, immich_name FROM pensieve_people').all())
      .toEqual([{ server: 'primary', person_id: PEOPLE.nora.id, user_id: userId('Nora'), immich_name: 'Nora Reed' }]);
    expect(db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('pensieve_faces')").all().map((c) => c.name)).toContain('server');
  });
});
