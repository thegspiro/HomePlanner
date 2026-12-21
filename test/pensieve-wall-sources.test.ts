import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, familyGrants, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { openDb, type DB } from '../server/db.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import {
  checkPicks, exportWall, FILES, PRIMARY_SERVER, restoreWall, allWallSettings, saveWallSettings, wallFingerprint, wallSettings, wallSettingsSet,
  type WallPick, type WallSettings,
} from '../server/modules/pensieve/wall-sources.ts';
import { ImmichError, listAlbums, listTags, MIN_FILTER_VERSION, serverVersion, versionAtLeast } from '../server/modules/pensieve/immich.ts';
import { eligibleImages, expandTags, filtering, wallPlan, type WallPlan } from '../server/modules/pensieve/wall-filter.ts';
import type { StoredItem } from '../server/modules/pensieve/items.ts';
import { seedUsers, userId } from '../server/seed.ts';

import { fakeImmich, library, localToday, PEOPLE, uid, ZONE, type FakeAlbum, type FakeTag } from './fixtures/pensieve-immich.ts';
import { bothSlidesView, forgetWallDays } from '../server/modules/pensieve/view.ts';
import { addServer, removeServer } from '../server/modules/pensieve/servers.ts';
import { dayWindow, nudgePensieve, startPensieve, stopPensieve, storedToday, syncPensieve } from '../server/modules/pensieve/sync.ts';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function fresh(): DB {
  const db = openDb(':memory:', allMigrations());
  cleanups.push(() => db.close());
  seedUsers(db);
  return db;
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const pick = (id: string, over: Partial<WallPick> = {}): WallPick => ({ server: 'primary', kind: 'album', role: 'include', id, name: `Name ${id.slice(0, 2)}`, ...over });
const save = (db: DB, s: WallSettings, server = 'primary') => db.transaction(() => saveWallSettings(db, server, s, userId('alex'), '2026-12-09T10:00:00.000Z')).immediate();
const counts = (db: DB) => [
  db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM pensieve_wall_mode').get()!.n,
  db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM pensieve_wall_sources').get()!.n,
];

describe('wall photo sources: the durable setting', () => {
  test('defaults: no row reads as whole library with no picks', () => {
    const db = fresh();
    expect(wallSettings(db, 'primary')).toEqual({ mode: 'all', picks: [] });
    expect(wallSettingsSet(db, 'primary')).toBe(false);
  });

  test('fingerprint: whole library ignores include picks; excludes and matching count; order does not matter', () => {
    expect(wallFingerprint({ mode: 'all', picks: [] })).toBe('all|');
    expect(wallFingerprint({ mode: 'all', picks: [pick(A)] })).toBe('all|');
    expect(wallFingerprint({ mode: 'all', picks: [pick(A), pick(B, { role: 'exclude' })] })).not.toBe('all|');
    expect(wallFingerprint({ mode: 'matching', picks: [pick(A), pick(B)] })).toBe(wallFingerprint({ mode: 'matching', picks: [pick(B), pick(A)] }));
    expect(wallFingerprint({ mode: 'matching', picks: [pick(A)] })).not.toBe(wallFingerprint({ mode: 'matching', picks: [pick(B)] }));
  });

  test('checkPicks refuses', () => {
    expect(checkPicks({ mode: 'matching', picks: [pick(A), pick(B, { kind: 'tag' }), pick(C, { kind: 'person' })] })).toBeNull();
    const many = Array.from({ length: 21 }, (_, i) => pick(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
    for (const bad of [
      many,
      [pick(A, { server: 'other' })],
      [pick(A, { kind: 'person', role: 'exclude' })],
      [pick('not-a-uuid')],
      [pick(A), pick(A, { role: 'exclude' })],
    ]) expect(typeof checkPicks({ mode: 'matching', picks: bad })).toBe('string');
  });

  test('save replaces the whole set and the mode in one call', () => {
    const db = fresh();
    save(db, { mode: 'matching', picks: [pick(A), pick(B, { role: 'exclude' })] });
    expect(wallSettingsSet(db, 'primary')).toBe(true);
    const second: WallSettings = { mode: 'all', picks: [pick(C, { kind: 'tag', role: 'exclude' })] };
    save(db, second);
    expect(wallSettings(db, 'primary')).toEqual(second);
  });

  test('export/restore round-trips pensieve/wall.json; the setter is written by username', () => {
    const db = fresh();
    expect(exportWall(db)).toEqual([]);
    const s: WallSettings = { mode: 'matching', picks: [pick(A), pick(B, { kind: 'person' }), pick(C, { role: 'exclude' })] };
    save(db, s);
    const files = exportWall(db);
    expect(files.map((f) => f.path)).toEqual(['pensieve/wall.json']);
    expect(FILES).toEqual(['pensieve/wall.json']);
    const rows = JSON.parse(files[0]!.content as string);
    expect(Object.keys(rows)).toEqual(['servers']);
    expect(Object.keys(rows.servers)).toEqual(['primary']);
    const row = rows.servers.primary;
    expect(row).toMatchObject({ mode: 'matching', set_by: 'alex', set_at: '2026-12-09T10:00:00.000Z' });
    expect(Object.keys(row).sort()).toEqual(['mode', 'picks', 'set_at', 'set_by']);
    expect(row.picks).toContainEqual({ server: 'primary', kind: 'album', role: 'include', id: A, name: `Name ${A.slice(0, 2)}` });

    const other = fresh();
    restoreWall(other, files, peopleInDb(other));
    const byKey = (a: WallPick, b: WallPick) => `${a.kind}${a.role}${a.id}`.localeCompare(`${b.kind}${b.role}${b.id}`);
    expect({ ...wallSettings(other, 'primary'), picks: [...wallSettings(other, 'primary').picks].sort(byKey) }).toEqual({ ...s, picks: [...s.picks].sort(byKey) });
    expect(wallSettings(other, 'primary')).toEqual(wallSettings(db, 'primary'));
    expect(exportWall(other)).toEqual(files);
  });

  test('the old single row migrates to primary', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'burrow-wall-')), 'old.sqlite');
    cleanups.push(() => rmSync(path, { force: true }));
    // A house from before: migrations up to 005, one `id = 1` mode row.
    const old = openDb(path, allMigrations().filter((m) => !m.name.includes('007_wall_mode')));
    seedUsers(old);
    expect(old.query("SELECT name FROM pragma_table_info('pensieve_wall_mode') WHERE name = 'id'").all()).toHaveLength(1);
    old.query("INSERT INTO pensieve_wall_mode (id, mode, set_by, set_at) VALUES (1, 'matching', ?, '2026-12-01T08:00:00.000Z')").run(userId('alex'));
    old.query("INSERT INTO pensieve_wall_sources (server, kind, role, immich_id, immich_name) VALUES ('primary', 'album', 'include', ?, 'Wall')").run(A);
    old.close();
    const db = openDb(path, allMigrations());
    cleanups.push(() => db.close());
    expect(db.query('SELECT server, mode, set_by, set_at FROM pensieve_wall_mode').all()).toEqual([
      { server: 'primary', mode: 'matching', set_by: userId('alex'), set_at: '2026-12-01T08:00:00.000Z' },
    ]);
    expect(wallSettings(db, 'primary')).toEqual({ mode: 'matching', picks: [pick(A, { name: 'Wall' })] });
    expect(wallSettingsSet(db, 'primary')).toBe(true);
    // Reopening, and running the rebuild again, leaves the one row where it is.
    const again = allMigrations().find((m) => m.name.includes('007_wall_mode'))!;
    again.run!(db);
    expect(db.query('SELECT server FROM pensieve_wall_mode').all()).toEqual([{ server: 'primary' }]);
  });

  test('a house with no old row gets an empty per-server table', () => {
    const db = fresh();
    expect(counts(db)).toEqual([0, 0]);
    expect(db.query("SELECT name FROM pragma_table_info('pensieve_wall_mode') ORDER BY cid").all()).toEqual([{ name: 'server' }, { name: 'mode' }, { name: 'set_by' }, { name: 'set_at' }]);
  });

  test("saving s2's settings leaves primary's mode, picks and fingerprint untouched", () => {
    const db = fresh();
    save(db, { mode: 'matching', picks: [pick(A), pick(B, { role: 'exclude' })] });
    const before = [wallSettings(db, 'primary'), wallFingerprint(wallSettings(db, 'primary')), db.query("SELECT * FROM pensieve_wall_mode WHERE server = 'primary'").get()];
    const s2: WallSettings = { mode: 'all', picks: [pick(C, { server: 's2', role: 'exclude' })] };
    save(db, s2, 's2');
    expect(wallSettings(db, 's2')).toEqual(s2);
    expect(wallSettingsSet(db, 's2')).toBe(true);
    expect([wallSettings(db, 'primary'), wallFingerprint(wallSettings(db, 'primary')), db.query("SELECT * FROM pensieve_wall_mode WHERE server = 'primary'").get()]).toEqual(before);
    expect(wallSettings(db, 's3')).toEqual({ mode: 'all', picks: [] });
    expect(wallSettingsSet(db, 's3')).toBe(false);
    expect([...allWallSettings(db).keys()]).toEqual(['primary', 's2']);
    expect(allWallSettings(db).get('s2')).toEqual(s2);
    save(db, { mode: 'matching', picks: [] }, 's2');
    expect(wallSettings(db, 'primary')).toEqual(before[0] as WallSettings);
    expect(() => save(db, { mode: 'all', picks: [pick(A)] }, 's2')).toThrow(/cannot be saved under s2/);
  });

  test('export/restore keeps each server apart; an old-shape wall.json restores as primary\'s', () => {
    const db = fresh();
    save(db, { mode: 'matching', picks: [pick(A)] });
    save(db, { mode: 'all', picks: [pick(B, { server: 's2', role: 'exclude' })] }, 's2');
    const files = exportWall(db);
    expect(Object.keys(JSON.parse(files[0]!.content as string).servers)).toEqual(['primary', 's2']);
    const other = fresh();
    restoreWall(other, files, peopleInDb(other));
    expect(allWallSettings(other)).toEqual(allWallSettings(db));
    expect(exportWall(other)).toEqual(files);

    const old = { mode: 'matching', set_by: 'alex', set_at: '2026-12-09T10:00:00.000Z', picks: [pick(A)] };
    const legacy = fresh();
    restoreWall(legacy, [{ path: 'pensieve/wall.json', content: JSON.stringify([old]) }], peopleInDb(legacy));
    expect([...allWallSettings(legacy).keys()]).toEqual(['primary']);
    expect(wallSettings(legacy, 'primary')).toEqual({ mode: 'matching', picks: [pick(A)] });
    const mismatched = fresh();
    const bad = { servers: { s2: { ...old, picks: [pick(A)] } } };
    expect(() => restoreWall(mismatched, [{ path: 'pensieve/wall.json', content: JSON.stringify(bad) }], peopleInDb(mismatched))).toThrow(/server s2/);
  });

  test('restore refuses a malformed wall.json by name', () => {
    const good = { mode: 'matching', set_by: 'alex', set_at: '2026-12-09T10:00:00.000Z', picks: [pick(A)] };
    for (const bad of [
      { ...good, extra: 1 },
      { ...good, mode: 'some' },
      { ...good, picks: [pick(A, { kind: 'person', role: 'exclude' })] },
      { ...good, set_by: 'nobody-here' },
      { ...good, set_by: 7 },
      { ...good, set_by: null },
    ]) {
      const db = fresh();
      expect(() => restoreWall(db, [{ path: 'pensieve/wall.json', content: JSON.stringify({ servers: { primary: bad } }) }], peopleInDb(db))).toThrow(/pensieve\/wall\.json/);
      expect(counts(db)).toEqual([0, 0]);
    }
  });
});

describe('wall photo sources: the Immich door reads albums and tags', () => {
  const KEY = 'test-key-albums';
  const lib = library(localToday());
  function door(opts: Partial<Parameters<typeof fakeImmich>[0]>) {
    const fake = fakeImmich({ key: KEY, assets: lib.assets, ...opts });
    cleanups.push(() => fake.stop());
    return { cfg: { base: `${fake.url}/api`, key: KEY }, fake };
  }

  test('listAlbums reads id, name and count, and drops entries without a UUID or a name', async () => {
    const { cfg } = door({ albums: [
      { id: A, albumName: '  Summer  trip ', assetIds: [uid(), uid()] },
      { id: B, albumName: '', assetIds: [] },
      { id: 'not-a-uuid', albumName: 'Bad id', assetIds: [] },
    ] });
    expect(await listAlbums(cfg)).toEqual([{ id: A, name: 'Summer  trip', assetCount: 2 }]);
  });

  test('listAlbums also lists albums shared with the key, which an older Immich leaves out of the plain ask', async () => {
    const { cfg, fake } = door({ albums: [
      { id: A, albumName: 'Mine', assetIds: [uid()] },
      { id: B, albumName: 'Screenshots (shared)', assetIds: [uid(), uid()], shared: true },
    ] });
    expect(await listAlbums(cfg)).toEqual([{ id: A, name: 'Mine', assetCount: 1 }, { id: B, name: 'Screenshots (shared)', assetCount: 2 }]);
    expect(fake.seen.filter((s) => s.path === '/api/albums').map((s) => s.search).sort()).toEqual(['', '?shared=true']);
  });

  test('listAlbums on an Immich that lists everything to the plain ask: no album twice, and a refused shared ask is fine', async () => {
    const both = [{ id: A, albumName: 'Mine', assetCount: 1 }, { id: B, albumName: 'Shared', assetCount: 2 }];
    const same = door({ fail: (p) => (p === '/api/albums' ? Response.json(both) : null) });
    expect((await listAlbums(same.cfg)).map((a) => a.id)).toEqual([A, B]);
    const sharedAsk = (p: string, q: string) => p === '/api/albums' && q === '?shared=true';
    const refused = door({ fail: (p, _b, q) => (sharedAsk(p, q) ? new Response('', { status: 400 }) : p === '/api/albums' ? Response.json(both) : null) });
    expect((await listAlbums(refused.cfg)).map((a) => a.id)).toEqual([A, B]);
    const broken = door({ fail: (p, _b, q) => (sharedAsk(p, q) ? new Response('', { status: 500 }) : null) });
    await expect(listAlbums(broken.cfg)).rejects.toBeInstanceOf(ImmichError);
  });

  test('listTags reads the full path as value and the parent; a 404 reads as null (tags unsupported)', async () => {
    const { cfg } = door({ tags: [
      { id: A, name: 'Family', value: 'Family', assetIds: [] },
      { id: B, name: 'Holidays', value: 'Family/Holidays', parentId: A, assetIds: [] },
    ] });
    expect(await listTags(cfg)).toEqual([
      { id: A, name: 'Family', value: 'Family', parentId: null },
      { id: B, name: 'Holidays', value: 'Family/Holidays', parentId: A },
    ]);
    const gone = door({ fail: (p) => (p === '/api/tags' ? new Response('', { status: 404 }) : null) });
    expect(await listTags(gone.cfg)).toBeNull();
  });

  test('listTags on a 500 throws ImmichError', async () => {
    const { cfg } = door({ fail: (p) => (p === '/api/tags' ? new Response('', { status: 500 }) : null) });
    await expect(listTags(cfg)).rejects.toBeInstanceOf(ImmichError);
  });

  test('the fake search honours albumIds (AND), tagIds (with descendants) and 400s on unknown ids', async () => {
    const [x, y, z] = lib.y24;
    const h = door({
      albums: [{ id: A, albumName: 'One', assetIds: [x!.id, y!.id] }, { id: B, albumName: 'Two', assetIds: [y!.id, z!.id] }],
      tags: [
        { id: C, name: 'Family', value: 'Family', assetIds: [z!.id] },
        { id: '44444444-4444-4444-8444-444444444444', name: 'Holidays', value: 'Family/Holidays', parentId: C, assetIds: [x!.id] },
      ],
    });
    const ids = async (body: Record<string, unknown>) => {
      const r = await fetch(`${h.cfg.base}/search/metadata`, { method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return r.status === 200 ? ((await r.json()) as { assets: { items: { id: string }[] } }).assets.items.map((a) => a.id).sort() : r.status;
    };
    expect(await ids({ albumIds: [A, B] })).toEqual([y!.id]);
    expect(await ids({ tagIds: [C] })).toEqual([x!.id, z!.id].sort());
    expect(await ids({ albumIds: [A], tagIds: [C] })).toEqual([x!.id]);
    expect(await ids({ albumIds: [uid()] })).toBe(400);
    expect(await ids({ tagIds: [uid()] })).toBe(400);
  });
});

describe('wall-filter eligibility', () => {
  const tag = (id: string, parentId: string | null) => ({ id, name: id.slice(0, 2), value: id.slice(0, 2), parentId });
  const T1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const T2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const T3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const T4 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const album = (id: string) => ({ id, name: 'Album', assetCount: 1 });
  const item = (id: string, over: Partial<StoredItem> = {}): StoredItem => ({
    id, kind: 'image', year: 2019, takenAt: '2019-12-09T10:00:00.000Z', people: [], place: null, durationSec: null, w: 10, h: 10, ...over,
  });
  const plan = (over: Partial<WallPlan> = {}): WallPlan => ({
    fingerprint: 'x', mode: 'matching', includeAlbums: [], includeTags: [], excludeAlbums: [], excludeTags: [], includePeople: new Set(), ...over,
  });
  const none = { included: new Set<string>(), excluded: new Set<string>() };

  test('expandTags: Family covers Family/Holidays and Family/Holidays/2019', () => {
    const tags = [tag(T1, null), tag(T2, T1), tag(T3, T2), tag(T4, null)];
    expect(expandTags([T1], tags).sort()).toEqual([T1, T2, T3].sort());
    expect(expandTags([T2, T1], tags).sort()).toEqual([T1, T2, T3].sort());
    expect(expandTags([T4], tags)).toEqual([T4]);
    const cyc = [tag(T1, T2), tag(T2, T1)];
    expect(expandTags([T1], cyc).sort()).toEqual([T1, T2].sort());
  });

  test('wallPlan: an album or tag Immich no longer lists is missing and contributes nothing', () => {
    const gone = pick(C, { kind: 'album' });
    const goneTag = pick(B, { kind: 'tag' });
    const s: WallSettings = { mode: 'matching', picks: [pick(A), gone, pick(T1, { kind: 'tag' }), goneTag, pick(B, { kind: 'person' })] };
    const { plan: p, missing } = wallPlan(s, [album(A)], [tag(T1, null), tag(T2, T1)]);
    expect(missing).toEqual([gone, goneTag]);
    expect(p.includeAlbums).toEqual([A]);
    expect(p.includeTags.sort()).toEqual([T1, T2].sort());
    expect([...p.includePeople]).toEqual([B]);
    expect(p.fingerprint).toBe(wallFingerprint(s));
    const noTags = wallPlan(s, [album(A)], null);
    expect(noTags.missing.filter(m => m.kind === 'tag').length).toBe(2);
    expect(noTags.plan.includeTags).toEqual([]);
    expect(noTags.missing.some(m => m.kind === 'person')).toBe(false);
  });

  test('wallPlan: in whole-library mode include picks are ignored', () => {
    const s: WallSettings = { mode: 'all', picks: [pick(A), pick(T1, { kind: 'tag' }), pick(B, { kind: 'person' }), pick(C, { role: 'exclude' })] };
    const { plan: p } = wallPlan(s, [album(A), album(C)], [tag(T1, null)]);
    expect(p.includeAlbums).toEqual([]);
    expect(p.includeTags).toEqual([]);
    expect(p.includePeople.size).toBe(0);
    expect(p.excludeAlbums).toEqual([C]);
    expect(p.fingerprint).toBe(wallFingerprint(s));
    expect(filtering(p)).toBe(true);
    expect(filtering(wallPlan({ mode: 'all', picks: [] }, [], []).plan)).toBe(false);
  });

  test('eligibleImages: all mode keeps every image not excluded; videos never', () => {
    const items = [item('a'), item('b'), item('v', { kind: 'video' }), item('c')];
    const got = eligibleImages(items, plan({ mode: 'all' }), { included: new Set(), excluded: new Set(['b']) });
    expect(got.map(i => i.id)).toEqual(['a', 'c']);
  });

  test('eligibleImages: matching keeps an image in an included album OR with an included tag OR showing an included person', () => {
    const items = [item('a'), item('b'), item('c', { people: [{ id: B, name: 'Bo' }] }), item('d')];
    const got = eligibleImages(items, plan({ includePeople: new Set([B]) }), { included: new Set(['a', 'b']), excluded: new Set() });
    expect(got.map(i => i.id)).toEqual(['a', 'b', 'c']);
  });

  test('eligibleImages: Keep off beats include', () => {
    const items = [item('a', { people: [{ id: B, name: 'Bo' }] }), item('b')];
    const got = eligibleImages(items, plan({ includePeople: new Set([B]) }), { included: new Set(['a', 'b']), excluded: new Set(['a']) });
    expect(got.map(i => i.id)).toEqual(['b']);
  });

  test('Keep off a parent TAG excludes a photo carrying only the child tag', () => {
    const tags = [tag(T1, null), tag(T2, T1)];
    const { plan: p } = wallPlan({ mode: 'all', picks: [pick(T1, { kind: 'tag', role: 'exclude' })] }, [], tags);
    expect(p.excludeTags.sort()).toEqual([T1, T2].sort());
    // Immich answers the child-tag ask with the photo that carries only the child tag.
    const got = eligibleImages([item('child-only'), item('plain')], p, { included: new Set(), excluded: new Set(['child-only']) });
    expect(got.map(i => i.id)).toEqual(['plain']);
  });

  test('eligibleImages: matching with no include picks keeps nothing', () => {
    expect(eligibleImages([item('a'), item('b')], plan(), none)).toEqual([]);
  });
});

// ── the sync: a fingerprinted wall pool ──────────────────────────────────────

const KEY = 'SENTINEL';

function isolateEnv(vars: Record<string, string>): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

/** 2024 holds: Wall album, Family/Holidays tag, Maya, Not-wall album (a screenshot), and nothing. */
function wallHouse(fail?: Parameters<typeof fakeImmich>[0]['fail']) {
  const today = localToday();
  const lib = library(today);
  const [inAlbum, tagged, maya, screenshot, plain] = lib.y24 as [typeof lib.y24[0], ...typeof lib.y24];
  // Two Live Photos: one in the Wall album (eligible when matching), one in Not wall (not).
  Object.assign(inAlbum, { livePhotoVideoId: uid() });
  Object.assign(screenshot, { livePhotoVideoId: uid() });
  const wall: FakeAlbum = { id: uid(), albumName: 'Wall', assetIds: [inAlbum.id] };
  const notWall: FakeAlbum = { id: uid(), albumName: 'Not wall', assetIds: [screenshot.id] };
  const family: FakeTag = { id: uid(), name: 'Family', value: 'Family', parentId: null, assetIds: [] };
  const holidays: FakeTag = { id: uid(), name: 'Holidays', value: 'Family/Holidays', parentId: family.id, assetIds: [tagged.id] };
  const fake = fakeImmich({ key: KEY, assets: lib.assets, albums: [wall, notWall], tags: [family, holidays], fail });
  cleanups.push(fake.stop);
  isolateEnv({ BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY });
  const db = fresh();
  const mayaPick = pick(PEOPLE.maya.id, { kind: 'person', name: 'Maya' });
  return { today, lib, fake, db, wall, notWall, family, holidays, ids: { inAlbum, tagged, maya, screenshot, plain }, mayaPick };
}

const year = (db: DB, y: number) => storedToday(db, PRIMARY_SERVER)!.payload.years.find(v => v.year === y)!;
const searchesWith = (fake: { seen: { path: string; body: unknown }[] }, field: string) =>
  fake.seen.filter(s => s.path === '/api/search/metadata' && (s.body as Record<string, unknown>)[field] !== undefined);

describe('wall photo sources: the sync', () => {
  test('whole library, no picks: the payload is byte-for-byte what it was', async () => {
    const h = wallHouse();
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const payload = storedToday(h.db, PRIMARY_SERVER)!.payload;
    expect(Object.keys(payload)).not.toContain('wallFingerprint');
    for (const y of payload.years) for (const k of ['wall', 'wallLive', 'wallIds']) expect(Object.keys(y), `${y.year} ${k}`).not.toContain(k);
    expect(payload).not.toHaveProperty('wallFingerprint');
    expect(searchesWith(h.fake, 'albumIds')).toEqual([]);
    expect(searchesWith(h.fake, 'tagIds')).toEqual([]);
    expect(h.fake.seen.some(s => s.path === '/api/albums' || s.path === '/api/tags')).toBe(false);
  });

  test('matching: each year\'s wall pool holds exactly the album, tag and person photos; wallIds lists them; the portal items are unchanged', async () => {
    const h = wallHouse();
    const before = await syncPensieve(h.db);
    expect(before.result).toBe('synced');
    const plain = storedToday(h.db, PRIMARY_SERVER)!.payload;
    const settings: WallSettings = {
      mode: 'matching',
      picks: [pick(h.wall.id, { name: 'Wall' }), pick(h.family.id, { kind: 'tag', name: 'Family' }), h.mayaPick],
    };
    save(h.db, settings);
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const payload = storedToday(h.db, PRIMARY_SERVER)!.payload;
    expect(payload.wallFingerprint).toBe(wallFingerprint(settings));
    const y24 = year(h.db, 2024);
    const want = [h.ids.inAlbum.id, h.ids.tagged.id, h.ids.maya.id].sort();
    expect(y24.wallIds!.slice().sort()).toEqual(want);
    expect(y24.wall!.map(i => i.id).sort()).toEqual(want);
    expect(y24.wallLive!.map(i => i.id)).toEqual([h.ids.inAlbum.id]);
    expect(y24.live!.map(i => i.id).sort()).toEqual([h.ids.inAlbum.id, h.ids.screenshot.id].sort());
    // 2020 holds Maya (with Nora); 2012 has only a Maya video and an unpicked photo.
    expect(year(h.db, 2020).wallIds).toEqual([h.lib.y20[0]!.id]);
    expect(year(h.db, 2012).wallIds).toEqual([]);
    // The portal side is untouched.
    const strip = (p: typeof payload) => ({ ...p, wallFingerprint: undefined, years: p.years.map(v => ({ ...v, wall: undefined, wallLive: undefined, wallIds: undefined })) });
    expect(JSON.parse(JSON.stringify(strip(payload)))).toEqual(JSON.parse(JSON.stringify(strip(plain))));
  });

  test('whole library + Keep off: the screenshot is absent from wall and wallIds and still present in items', async () => {
    const h = wallHouse();
    save(h.db, { mode: 'all', picks: [pick(h.notWall.id, { role: 'exclude', name: 'Not wall' })] });
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const y24 = year(h.db, 2024);
    expect(y24.wallIds).not.toContain(h.ids.screenshot.id);
    expect(y24.wall!.map(i => i.id)).not.toContain(h.ids.screenshot.id);
    expect(y24.wallIds!.length).toBe(4);
    expect(y24.items.map(i => i.id)).toContain(h.ids.screenshot.id);
  });

  test('membership asks are one per album or tag id per year, each with that year\'s day window', async () => {
    const h = wallHouse();
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id), pick(h.family.id, { kind: 'tag' }), pick(h.notWall.id, { role: 'exclude' })] });
    await syncPensieve(h.db);
    const asks = h.fake.seen.filter(s => s.path === '/api/search/metadata').map(s => s.body as Record<string, unknown>)
      .filter(b => b.albumIds || b.tagIds);
    const years = storedToday(h.db, PRIMARY_SERVER)!.payload.years.map(v => v.year);
    // include album, exclude album, and the tag Family plus its descendant Holidays.
    expect(years.length).toBeGreaterThan(0);
    expect(asks.length).toBe(years.length * 4);
    for (const y of years) {
      const key = `${y}${h.today.slice(4)}`;
      const window = dayWindow(key);
      const mine = asks.filter(b => b.takenAfter === window.takenAfter);
      expect(mine.length).toBe(4);
      for (const b of mine) {
        expect(b.takenBefore).toBe(window.takenBefore);
        expect(((b.albumIds as string[] | undefined) ?? (b.tagIds as string[])).length).toBe(1);
      }
      expect(mine.flatMap(b => (b.albumIds ?? b.tagIds) as string[]).sort())
        .toEqual([h.wall.id, h.notWall.id, h.family.id, h.holidays.id].sort());
    }
  });

  test('a membership read that fails keeps the last good set and its fingerprint', async () => {
    let broken = false;
    const h = wallHouse((path, body) => (broken && path === '/api/search/metadata' && (body as { albumIds?: unknown })?.albumIds
      ? new Response('boom', { status: 500 }) : null));
    const first: WallSettings = { mode: 'matching', picks: [pick(h.wall.id)] };
    save(h.db, first);
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const good = storedToday(h.db, PRIMARY_SERVER)!;
    save(h.db, { mode: 'matching', picks: [pick(h.notWall.id)] });
    broken = true;
    const outcome = await syncPensieve(h.db, Date.now() + 60_000);
    expect(outcome.result).toBe('failed');
    const after = storedToday(h.db, PRIMARY_SERVER)!;
    expect(after.payload).toEqual(good.payload);
    expect(after.payload.wallFingerprint).toBe(wallFingerprint(first));
    expect(after.asOf).toBe(good.asOf);
    const row = h.db.query<{ error: string | null }, []>("SELECT error FROM pensieve_sync WHERE kind = 'today'").get()!;
    expect(row.error).toBeTruthy();
  });

  test('Keep off a parent tag keeps a child-tag-only photo out of the stored wallIds', async () => {
    const h = wallHouse();
    save(h.db, { mode: 'all', picks: [pick(h.family.id, { kind: 'tag', role: 'exclude', name: 'Family' })] });
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const y24 = year(h.db, 2024);
    expect(y24.wallIds).not.toContain(h.ids.tagged.id);
    expect(y24.wallIds!.length).toBe(4);
    expect(y24.items.some(i => i.id === h.ids.tagged.id)).toBe(true);
  });

  test('an Immich older than 1.135: matching fails closed, keeps the last good set and records why', async () => {
    let old = false;
    const h = wallHouse((path) => (old && path === '/api/server/version' ? Response.json({ major: 1, minor: 134, patch: 0 }) : null));
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id)] });
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const good = storedToday(h.db, PRIMARY_SERVER)!;
    save(h.db, { mode: 'matching', picks: [pick(h.notWall.id)] });
    old = true;
    const searches = h.fake.seen.length;
    const outcome = await syncPensieve(h.db, Date.now() + 60_000);
    expect(outcome.result).toBe('failed');
    expect(outcome.error).toContain('1.135');
    expect(storedToday(h.db, PRIMARY_SERVER)!.payload).toEqual(good.payload);
    expect(storedToday(h.db, PRIMARY_SERVER)!.asOf).toBe(good.asOf);
    const row = h.db.query<{ error: string | null }, []>("SELECT error FROM pensieve_sync WHERE kind = 'today'").get()!;
    expect(row.error).toContain('1.135');
    // The only filter-related asks after the save were the version read: no membership search was sent.
    expect(h.fake.seen.slice(searches).some(s => s.path === '/api/search/metadata' && ((s.body as Record<string, unknown>).albumIds || (s.body as Record<string, unknown>).tagIds))).toBe(false);
  });

  test('an Immich older than 1.135 does not touch whole library with no picks, and no version is read', async () => {
    const h = wallHouse((path) => (path === '/api/server/version' ? Response.json({ major: 1, minor: 134, patch: 0 }) : null));
    expect((await syncPensieve(h.db)).result).toBe('synced');
    expect(h.fake.seen.some(s => s.path === '/api/server/version')).toBe(false);
  });

  test('a picked album Immich no longer lists is skipped, not fatal', async () => {
    const h = wallHouse();
    const gone = uid();
    save(h.db, { mode: 'matching', picks: [pick(gone, { name: 'Deleted' }), pick(h.wall.id)] });
    expect((await syncPensieve(h.db)).result).toBe('synced');
    expect(searchesWith(h.fake, 'albumIds').every(s => (s.body as { albumIds: string[] }).albumIds[0] !== gone)).toBe(true);
    expect(year(h.db, 2024).wallIds).toEqual([h.ids.inAlbum.id]);
  });

  test('nudge after a save runs another sync, even when one is in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let hold = true;
    let holding!: () => void;
    const held = new Promise<void>(r => { holding = r; });
    const h = wallHouse(async (path) => {
      if (hold && path === '/api/timeline/buckets') { hold = false; holding(); await gate; }
      return null;
    });
    const interval = spyOn(globalThis, 'setInterval');
    const log = spyOn(console, 'log');
    try {
      startPensieve(h.db);
      cleanups.push(() => stopPensieve(h.db));
    } finally {
      interval.mockRestore();
    }
    await held; // the first sync has read the old (whole library) settings and is stuck
    const next: WallSettings = { mode: 'matching', picks: [pick(h.wall.id)] };
    save(h.db, next);
    nudgePensieve(h.db);
    nudgePensieve(h.db); // coalesces
    release();
    const deadline = Date.now() + 5000;
    while (storedToday(h.db, PRIMARY_SERVER)?.payload.wallFingerprint !== wallFingerprint(next) && Date.now() < deadline) await Bun.sleep(20);
    await Bun.sleep(100); // let the lane log its outcome while the spy still holds
    log.mockRestore();
    expect(storedToday(h.db, PRIMARY_SERVER)!.payload.wallFingerprint).toBe(wallFingerprint(next));
  });

  test('nudge is a no-op when the lane is not running', () => {
    const h = wallHouse();
    nudgePensieve(h.db);
    expect(h.fake.seen).toEqual([]);
  });
});

describe('wall photo sources: every wall surface reads the wall pool', () => {
  const HOUSE = '192.0.2.150';
  const WALL = '/api/panel/m/pensieve';
  type Asset = ReturnType<typeof library>['assets'][number];

  /** A real app on the wallHouse library, wall networks open to HOUSE, synced under `settings`. */
  async function wallApp(settings: ((h: ReturnType<typeof wallHouse>) => WallSettings) | null) {
    const h = wallHouse();
    const cache = mkdtempSync(join(tmpdir(), 'pensieve-cache-'));
    cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
    Object.assign(process.env, { BURROW_PENSIEVE_CACHE: cache, BURROW_WALL_NETS: '192.0.2.0/24' });
    const app = createApp(':memory:');
    cleanups.push(() => app.db.close());
    seedUsers(app.db);
    if (settings) save(app.db, settings(h));
    expect((await syncPensieve(app.db)).result).toBe('synced');
    const raw = rid('session');
    app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES(?,?,?,?,?)')
      .run(sha256(raw), userId('Nora'), new Date().toISOString(), '2100-01-01T00:00:00Z', null);
    const wall = (path: string) => app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local', origin: 'http://burrow.local' } }), HOUSE);
    const wallJson = async (path: string) => (await wall(path)).json() as Promise<any>;
    const portal = async (path: string) => (await app.fetch(new Request(`http://burrow.local${path}`, {
      headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: `${COOKIE}=${raw}` },
    }))).json() as Promise<any>;
    return { ...h, album: h.wall, app, db: app.db, wall, wallJson, portal };
  }
  const matching = (h: ReturnType<typeof wallHouse>): WallSettings => ({
    mode: 'matching', picks: [pick(h.wall.id, { name: 'Wall' }), pick(h.family.id, { kind: 'tag', name: 'Family' }), h.mayaPick],
  });
  const srcId = (src: string) => /asset\/(?:primary\/)?([^/]+)\//.exec(src)![1]!;

  test('the wall\'s slides, memories and live pool hold only eligible photos', async () => {
    const h = await wallApp(matching);
    const eligible = new Set(year(h.db, 2024).wallIds);
    expect(eligible.has(h.ids.screenshot.id)).toBe(false);
    const slides = (await h.wallJson('/api/panel')).blocks.pensieve.slides as { src: string }[];
    expect(slides.length).toBeGreaterThan(0);
    for (const s of slides) expect(eligible.has(srcId(s.src)) || year(h.db, 2020).wallIds!.includes(srcId(s.src))).toBe(true);
    const memories = await h.wallJson(`${WALL}/memories`);
    const shown = memories.years.flatMap((y: { items: { id: string }[] }) => y.items.map(i => i.id));
    expect(shown).not.toContain(h.ids.screenshot.id);
    expect(shown).not.toContain(h.ids.plain.id);
    expect(shown).toContain(h.ids.inAlbum.id);
    expect(memories.years.find((y: { year: number }) => y.year === 2012)).toBeUndefined();
    expect(memories.years.find((y: { year: number }) => y.year === 2024).photos).toBe(3);
    const live = bothSlidesView(h.db).live;
    expect([...live.ids]).toEqual([`primary:${h.ids.inAlbum.id}`]);
  });

  test('the portal still shows the whole day', async () => {
    const h = await wallApp(matching);
    const today = await h.portal('/api/m/pensieve/today');
    const ids = today.years.flatMap((y: { items: { id: string }[] }) => y.items.map(i => i.id));
    expect(ids).toContain(h.ids.screenshot.id);
    expect(ids).toContain(h.ids.plain.id);
  });

  test('an ineligible photo\'s preview and thumb on the wall are 404', async () => {
    const h = await wallApp(matching);
    for (const size of ['preview', 'thumb']) {
      expect((await h.wall(`${WALL}/asset/${h.ids.screenshot.id}/${size}`)).status, size).toBe(404);
      expect((await h.wall(`${WALL}/asset/${h.ids.inAlbum.id}/${size}`)).status, size).toBe(200);
    }
  });

  test('settings changed and no sync since: every wall surface is empty, the portal is unchanged', async () => {
    const h = await wallApp(matching);
    save(h.db, { mode: 'all', picks: [] });
    const block = (await h.wallJson('/api/panel')).blocks.pensieve;
    expect(block.slides).toEqual([]);
    expect(block.status).toBe('ok');
    expect(block.asOf).not.toBeNull();
    expect((await h.wallJson(`${WALL}/memories`)).years).toEqual([]);
    expect((await h.wall(`${WALL}/memories/2024`)).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/${h.ids.inAlbum.id}/preview`)).status).toBe(404);
    expect([...bothSlidesView(h.db).live.ids]).toEqual([]);
    const ids = (await h.portal('/api/m/pensieve/today')).years.flatMap((y: { items: { id: string }[] }) => y.items.map(i => i.id));
    expect(ids).toContain(h.ids.screenshot.id);
  });

  test('the whole-day viewer hides a photo added to the day after the sync', async () => {
    const h = await wallApp(matching);
    const extra: Asset = { ...h.lib.y24[0]!, id: uid(), exifInfo: {}, people: undefined };
    h.lib.assets.push(extra);
    const day = await h.wallJson(`${WALL}/memories/2024`);
    const ids = day.items.map((i: { id: string }) => i.id).sort();
    expect(ids).toEqual(year(h.db, 2024).wallIds!.slice().sort());
    expect(ids).not.toContain(extra.id);
  });

  test('after a restart the whole-day viewer is still filtered', async () => {
    const h = await wallApp(matching);
    await h.wallJson(`${WALL}/memories/2024`);
    forgetWallDays(h.db);
    const day = await h.wallJson(`${WALL}/memories/2024`);
    expect(day.items.map((i: { id: string }) => i.id).sort()).toEqual(year(h.db, 2024).wallIds!.slice().sort());
    expect((await h.wall(`${WALL}/asset/${h.ids.screenshot.id}/preview`)).status).toBe(404);
  });

  test('a same-day settings change drops the whole-day cache: nothing asked under the old plan is served', async () => {
    const h = await wallApp(null);
    const before = (await h.wallJson(`${WALL}/memories/2024`)).items.map((i: { id: string }) => i.id);
    expect(before).toContain(h.ids.screenshot.id);
    save(h.db, { mode: 'matching', picks: [pick(h.album.id, { name: 'Wall' })] });
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const day = await h.wallJson(`${WALL}/memories/2024`);
    expect(day.items.map((i: { id: string }) => i.id).sort()).toEqual(year(h.db, 2024).wallIds!.slice().sort());
    expect((await h.wall(`${WALL}/asset/${h.ids.screenshot.id}/preview`)).status).toBe(404);
  });

  test('a re-sync under the same plan that drops a photo takes it out of the kept whole day at once', async () => {
    const h = await wallApp(matching);
    const before = (await h.wallJson(`${WALL}/memories/2024`)).items.map((i: { id: string }) => i.id);
    expect(before).toContain(h.ids.inAlbum.id);
    expect((await h.wall(`${WALL}/asset/${h.ids.inAlbum.id}/preview`)).status).toBe(200);
    // Taken out of the Show album in Immich: the settings and so the plan's fingerprint are unchanged.
    h.album.assetIds.splice(h.album.assetIds.indexOf(h.ids.inAlbum.id), 1);
    expect((await syncPensieve(h.db)).result).toBe('synced');
    expect(year(h.db, 2024).wallIds).not.toContain(h.ids.inAlbum.id);
    expect(year(h.db, 2024).wallIds!.length).toBeGreaterThan(0); // the year itself is still on the wall
    const day = (await h.wallJson(`${WALL}/memories/2024`)).items.map((i: { id: string }) => i.id);
    expect(day).not.toContain(h.ids.inAlbum.id);
    expect((await h.wall(`${WALL}/asset/${h.ids.inAlbum.id}/preview`)).status).toBe(404);
  });

  test('whole library with no picks: the wall holds the whole stored day', async () => {
    const h = await wallApp(null);
    const shown = (await h.wallJson(`${WALL}/memories`)).years.flatMap((y: { items: { id: string }[] }) => y.items.map(i => i.id));
    expect(shown).toContain(h.ids.screenshot.id);
    expect(shown).toContain(h.ids.plain.id);
    expect((await h.wall(`${WALL}/asset/${h.ids.plain.id}/thumb`)).status).toBe(200);
  });
});

describe('wall photo sources: the parents\' page', () => {
  const URL = '/api/m/pensieve/wall-sources';

  /** A real app on the wallHouse library, synced so Immich's people are stored; `broken` makes the albums and tags lists fail. */
  async function parentsApp() {
    let broken = false;
    let reported: { major: number; minor: number; patch: number } | null = null;
    const h = wallHouse((path) => (broken && (path === '/api/albums' || path === '/api/tags') ? new Response('boom', { status: 500 })
      : reported && path === '/api/server/version' ? Response.json(reported) : null));
    const cache = mkdtempSync(join(tmpdir(), 'pensieve-cache-'));
    cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
    Object.assign(process.env, { BURROW_PENSIEVE_CACHE: cache, BURROW_WALL_NETS: '192.0.2.0/24' });
    const app = createApp(':memory:');
    cleanups.push(() => app.db.close());
    seedUsers(app.db);
    const guest = createUser(app.db, { name: 'Pensieve Guest', username: 'pensieve.guest', role: 'guest', auth_kind: 'password', glyph: 'g' });
    setGrants(app.db, guest.id, familyGrants(MODULES.map((m) => m.id)));
    const ids: Record<string, string> = { Alex: userId('Alex'), Nora: userId('Nora'), guest: guest.id };
    expect((await syncPensieve(app.db)).result).toBe('synced');
    const cookie = (who: string) => {
      const raw = rid('session');
      app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES(?,?,?,?,?)')
        .run(sha256(raw), ids[who]!, new Date().toISOString(), '2100-01-01T00:00:00Z', null);
      return `${COOKIE}=${raw}`;
    };
    const cookies = Object.fromEntries(Object.keys(ids).map((who) => [who, cookie(who)]));
    async function call(who: string, init: { method?: string; body?: unknown } = {}, path = URL) {
      const response = await app.fetch(new Request(`http://burrow.local${path}`, {
        method: init.method ?? 'GET',
        headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', cookie: cookies[who]! },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }), HOUSE_IP);
      const text = await response.text();
      const raw = text ? JSON.parse(text) : null;
      // A page answer: `body` is primary's section with the house-wide counts, `house` the whole answer.
      const body = raw && Array.isArray(raw.servers)
        ? { ...raw.servers.find((s: { server: string }) => s.server === 'primary'), maxPicks: raw.maxPicks, picksUsed: raw.picksUsed }
        : raw;
      return { status: response.status, body, house: raw };
    }
    const put = (body: unknown, who = 'Alex') => call(who, { method: 'PUT', body });
    const rows = () => [wallSettings(app.db, 'primary'), wallSettingsSet(app.db, 'primary'), app.db.query('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get('pensieve.wall_sources.set')];
    /** Adds a second server, `s2` named Grandma, with its own key, albums and tags; `offline2` makes its lists fail. */
    async function second() {
      let broken2 = false;
      process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
      const lib2 = library(h.today);
      const cabin: FakeAlbum = { id: uid(), albumName: 'Cabin', assetIds: [lib2.y24[0]!.id] };
      const trips: FakeTag = { id: uid(), name: 'Trips', value: 'Trips', parentId: null, assetIds: [] };
      const fake2 = fakeImmich({
        key: KEY2, assets: lib2.assets, albums: [cabin], tags: [trips],
        fail: (path) => (broken2 && (path === '/api/albums' || path === '/api/tags') ? new Response('boom', { status: 500 }) : null),
      });
      cleanups.push(fake2.stop);
      expect(await addServer(app.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, ids.Alex!)).toBe('s2');
      return { fake2, cabin, trips, offline2: (on: boolean) => { broken2 = on; } };
    }
    return { ...h, app, db: app.db, ids, call, put, rows, second, offline: (on: boolean) => { broken = on; }, version: (v: typeof reported) => { reported = v; } };
  }
  const KEY2 = 'second-key-Hy8Pq2LmXc4Vb7Nz';
  const ask2 = (kind: string, id: string, role = 'include') => ({ server: 's2', kind, role, id });
  const section = (house: { servers: Record<string, unknown>[] }, id: string) => house.servers.find((s) => s.server === id) as Record<string, unknown>;

  test('GET answers { maxPicks, picksUsed, servers } with one section per server, each with its own lists', async () => {
    const h = await parentsApp();
    const one = await h.call('Alex');
    expect(Object.keys(one.house).sort()).toEqual(['maxPicks', 'picksUsed', 'servers']);
    expect(one.house.servers.map((s: { server: string; name: string }) => [s.server, s.name])).toEqual([['primary', 'Immich']]);
    expect(one.house.servers[0]).not.toHaveProperty('maxPicks');
    const two = await h.second();
    const { house } = await h.call('Alex');
    expect(house.servers.map((s: { server: string; name: string }) => [s.server, s.name])).toEqual([['primary', 'Immich'], ['s2', 'Grandma']]);
    expect(section(house, 's2')).toMatchObject({ immich: 'ok', mode: 'all', set: false, picks: [], albums: [{ id: two.cabin.id, name: 'Cabin', count: 1 }], tags: [{ id: two.trips.id, name: 'Trips' }] });
    expect((section(house, 'primary').albums as { name: string }[]).map((a) => a.name).sort()).toEqual(['Not wall', 'Wall']);
    // Each server's lists were read with that server's own key.
    expect(two.fake2.seen.some((s) => s.path === '/api/albums')).toBe(true);
    expect(two.fake2.seen.every((s) => s.key === KEY2)).toBe(true);
  });

  test("saving s2's section leaves primary's untouched", async () => {
    const h = await parentsApp();
    const two = await h.second();
    expect((await h.put({ mode: 'all', picks: [ask('album', h.notWall.id, 'exclude')] })).status).toBe(200);
    const before = JSON.stringify(wallSettings(h.db, 'primary'));
    const res = await h.put({ server: 's2', mode: 'matching', picks: [ask2('album', two.cabin.id), ask2('tag', two.trips.id, 'exclude')] });
    expect(res.status).toBe(200);
    expect(JSON.stringify(wallSettings(h.db, 'primary'))).toBe(before);
    expect(wallSettings(h.db, 's2')).toEqual({ mode: 'matching', picks: expect.arrayContaining([
      { server: 's2', kind: 'album', role: 'include', id: two.cabin.id, name: 'Cabin' },
      { server: 's2', kind: 'tag', role: 'exclude', id: two.trips.id, name: 'Trips' },
    ]) });
    expect(section(res.house, 's2')).toMatchObject({ mode: 'matching', set: true });
    expect(res.house.picksUsed).toBe(3);
    const meta = JSON.parse(h.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action = 'pensieve.wall_sources.set' ORDER BY rowid DESC").get()!.meta);
    expect(meta).toMatchObject({ server: 's2', mode: 'matching', include: 1, exclude: 1 });
    // A pick for primary cannot be saved under s2, and an album only primary lists is not s2's.
    expect((await h.put({ server: 's2', mode: 'all', picks: [ask('album', h.wall.id)] })).status).toBe(400);
    expect((await h.put({ server: 's2', mode: 'all', picks: [ask2('album', h.wall.id)] })).status).toBe(400);
  });

  test("an old-shape PUT saves primary's", async () => {
    const h = await parentsApp();
    await h.second();
    const res = await h.put({ mode: 'matching', picks: [ask('album', h.wall.id)] });
    expect(res.status).toBe(200);
    expect(wallSettings(h.db, 'primary')).toEqual({ mode: 'matching', picks: [pick(h.wall.id, { name: 'Wall' })] });
    expect(wallSettingsSet(h.db, 's2')).toBe(false);
    expect((await h.put({ server: 'primary', mode: 'all', picks: [] })).status).toBe(200);
    expect(wallSettings(h.db, 'primary')).toEqual({ mode: 'all', picks: [] });
  });

  test('an unknown, removed or malformed server is refused and nothing is saved or audited', async () => {
    const h = await parentsApp();
    await h.second();
    const before = JSON.stringify([h.rows(), allWallSettings(h.db).size]);
    for (const [server, status] of [['s9', 404], ['S2', 400], ['../s2', 400], [2, 400], [null, 400]] as const) {
      const r = await h.put({ server, mode: 'all', picks: [] });
      expect(r.status, String(server)).toBe(status);
      expect(typeof r.house.message).toBe('string');
    }
    removeServer(h.db, 's2');
    expect((await h.put({ server: 's2', mode: 'all', picks: [] })).status).toBe(404);
    expect(JSON.stringify([h.rows(), allWallSettings(h.db).size])).toBe(before);
  });

  test("s2 offline blocks adding s2's albums only", async () => {
    const h = await parentsApp();
    const two = await h.second();
    two.offline2(true);
    const { house } = await h.call('Alex');
    expect(section(house, 's2')).toMatchObject({ immich: 'offline', albums: null, tags: null });
    expect(section(house, 'primary')).toMatchObject({ immich: 'ok' });
    const refused = await h.put({ server: 's2', mode: 'all', picks: [ask2('album', two.cabin.id, 'exclude')] });
    expect(refused.status).toBe(400);
    expect(refused.house.message).toMatch(/Immich can't be reached/);
    expect(wallSettingsSet(h.db, 's2')).toBe(false);
    // s2's mode still switches; primary still adds albums.
    expect((await h.put({ server: 's2', mode: 'matching', picks: [] })).status).toBe(200);
    expect((await h.put({ mode: 'all', picks: [ask('album', h.notWall.id, 'exclude')] })).status).toBe(200);
    expect(wallSettings(h.db, 'primary').picks.map((p) => p.name)).toEqual(['Not wall']);
  });

  test('the 20-pick cap counts both servers', async () => {
    const h = await parentsApp();
    const two = await h.second();
    const filler = Array.from({ length: 19 }, (_, i) => pick(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, { role: 'exclude', name: `Old ${i}` }));
    save(h.db, { mode: 'all', picks: filler });
    expect((await h.call('Alex')).house.picksUsed).toBe(19);
    expect((await h.put({ server: 's2', mode: 'all', picks: [ask2('album', two.cabin.id, 'exclude')] })).status).toBe(200);
    expect((await h.call('Alex')).house.picksUsed).toBe(20);
    const before = JSON.stringify([wallSettings(h.db, 'primary'), wallSettings(h.db, 's2')]);
    const over = await h.put({ server: 's2', mode: 'all', picks: [ask2('album', two.cabin.id, 'exclude'), ask2('tag', two.trips.id, 'exclude')] });
    expect(over.status).toBe(400);
    expect(over.house.message).toBe('Those picks cannot be kept: at most 20 picks.');
    const overPrimary = await h.put({ mode: 'all', picks: [...filler.map((p) => ask('album', p.id, 'exclude')), ask('album', h.notWall.id, 'exclude')] });
    expect(overPrimary.status).toBe(400);
    expect(JSON.stringify([wallSettings(h.db, 'primary'), wallSettings(h.db, 's2')])).toBe(before);
    // Removing from one server frees a slot for the other.
    expect((await h.put({ mode: 'all', picks: filler.slice(1).map((p) => ask('album', p.id, 'exclude')) })).status).toBe(200);
    expect((await h.put({ server: 's2', mode: 'all', picks: [ask2('album', two.cabin.id, 'exclude'), ask2('tag', two.trips.id, 'exclude')] })).status).toBe(200);
  });

  test("picks the page has no section for do not count: .env unset with a page server, primary's stale picks", async () => {
    const h = await parentsApp();
    const two = await h.second();
    const stale = Array.from({ length: 19 }, (_, i) => pick(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, { role: 'exclude', name: `Old ${i}` }));
    save(h.db, { mode: 'all', picks: stale });
    expect((await h.call('Alex')).house.picksUsed).toBe(19);
    delete process.env.BURROW_IMMICH_URL;
    delete process.env.BURROW_IMMICH_KEY;
    const { house } = await h.call('Alex');
    expect(house.servers.map((s: { server: string }) => s.server)).toEqual(['s2']);
    expect(house.picksUsed).toBe(0);
    // Primary's rows are still saved, but they no longer take any of the house's 20.
    expect(wallSettings(h.db, 'primary').picks).toHaveLength(19);
    const res = await h.put({ server: 's2', mode: 'all', picks: [ask2('album', two.cabin.id, 'exclude'), ask2('tag', two.trips.id, 'exclude')] });
    expect(res.status).toBe(200);
    expect(res.house.picksUsed).toBe(2);
  });

  test('a house over 20 after a restore can still remove picks, one step at a time, but not add', async () => {
    const h = await parentsApp();
    const two = await h.second();
    const ids = (n: number, from: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(from + i).padStart(12, '0')}`);
    // A restore checks each server alone, so the house can hold 15 + 10.
    save(h.db, { mode: 'all', picks: ids(15, 0).map((id) => pick(id, { role: 'exclude', name: id })) });
    save(h.db, { mode: 'all', picks: ids(10, 100).map((id) => pick(id, { server: 's2', role: 'exclude', name: id })) }, 's2');
    expect((await h.call('Alex')).house.picksUsed).toBe(25);
    const s2Kept = ids(10, 100).map((id) => ask2('album', id, 'exclude'));
    const removed = await h.put({ server: 's2', mode: 'all', picks: s2Kept.slice(1) });
    expect(removed.status).toBe(200);
    expect(removed.house.picksUsed).toBe(24);
    // Primary may step back too, and switch modes keeping the same count.
    expect((await h.put({ mode: 'all', picks: ids(14, 0).map((id) => ask('album', id, 'exclude')) })).status).toBe(200);
    expect((await h.put({ mode: 'matching', picks: ids(14, 0).map((id) => ask('album', id, 'exclude')) })).status).toBe(200);
    // An add while over the cap is still refused.
    const add = await h.put({ server: 's2', mode: 'all', picks: [...s2Kept.slice(1), ask2('album', two.cabin.id, 'exclude')] });
    expect(add.status).toBe(400);
    expect(add.house.message).toBe('Those picks cannot be kept: at most 20 picks.');
    expect(wallSettings(h.db, 's2').picks).toHaveLength(9);
  });
  const HOUSE_IP = '192.0.2.150';
  const ask = (kind: string, id: string, role = 'include') => ({ server: 'primary', kind, role, id });

  test('GET reports filterSupported: true on 1.135, false on 1.134, null when Immich is away', async () => {
    const h = await parentsApp();
    expect((await h.call('Alex')).body.filterSupported).toBe(true);
    h.version({ major: 1, minor: 134, patch: 9 });
    expect((await h.call('Alex')).body).toMatchObject({ immich: 'ok', filterSupported: false });
    h.offline(true);
    expect((await h.call('Alex')).body).toMatchObject({ immich: 'offline', filterSupported: null });
  });

  test('on an Immich older than 1.135 nothing new may filter, but removing picks and going back always save', async () => {
    const h = await parentsApp();
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id, { role: 'exclude', name: 'Wall' }), pick(h.family.id, { kind: 'tag', role: 'exclude', name: 'Family' })] });
    h.version({ major: 1, minor: 134, patch: 0 });
    const before = h.rows();
    const kept = [ask('album', h.wall.id, 'exclude'), ask('tag', h.family.id, 'exclude')];
    for (const body of [
      { mode: 'matching', picks: [...kept, ask('person', PEOPLE.maya.id)] },
      { mode: 'matching', picks: [...kept, ask('album', h.notWall.id, 'exclude')] },
    ]) {
      const res = await h.put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.message).toContain('needs Immich 1.135 or newer');
    }
    expect(h.rows()).toEqual(before);
    // The page's own steps, one at a time: back to the whole library with the Keep off picks still saved...
    expect((await h.put({ mode: 'all', picks: kept })).status).toBe(200);
    // ...not back to matching from there...
    expect((await h.put({ mode: 'matching', picks: kept })).status).toBe(400);
    // ...then each Keep off pick removed.
    expect((await h.put({ mode: 'all', picks: [kept[0]] })).status).toBe(200);
    expect((await h.put({ mode: 'all', picks: [] })).status).toBe(200);
    expect(wallFingerprint(wallSettings(h.db, 'primary'))).toBe('all|');
    // Removing a pick while still matching saves too.
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id, { role: 'exclude', name: 'Wall' })] });
    expect((await h.put({ mode: 'matching', picks: [] })).status).toBe(200);
    // Immich away: the version is unknown, so a mode switch is not refused for it.
    save(h.db, { mode: 'all', picks: [] });
    h.offline(true);
    expect((await h.put({ mode: 'matching', picks: [] })).status).toBe(200);
    expect(wallSettings(h.db, 'primary').mode).toBe('matching');
  });

  test('only a parent reads or writes', async () => {
    const h = await parentsApp();
    expect((await h.call('Alex')).status).toBe(200);
    expect((await h.call('Nora')).status).toBe(403);
    expect((await h.call('guest')).status).toBe(403);
    expect((await h.put({ mode: 'all', picks: [] }, 'Nora')).status).toBe(403);
    expect((await h.put({ mode: 'all', picks: [] }, 'guest')).status).toBe(403);
    expect(h.rows()[1]).toBe(false);
  });

  test('GET lists albums, tags by full path, people, and marks a saved pick Immich no longer has as missing', async () => {
    const h = await parentsApp();
    const gone = uid();
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id, { name: 'Wall' }), pick(gone, { name: 'Deleted' }), h.mayaPick] });
    const { status, body } = await h.call('Alex');
    expect(status).toBe(200);
    expect(body).toMatchObject({ immich: 'ok', mode: 'matching', set: true, maxPicks: 20, tagsSupported: true });
    expect(body.albums).toContainEqual({ id: h.wall.id, name: 'Wall', count: 1 });
    expect(body.tags).toContainEqual({ id: h.holidays.id, name: 'Family/Holidays' });
    expect(body.people.map((p: { id: string }) => p.id)).toContain(PEOPLE.maya.id);
    const flags = Object.fromEntries(body.picks.map((p: { id: string; missing: boolean }) => [p.id, p.missing]));
    expect(flags).toEqual({ [h.wall.id]: false, [gone]: true, [PEOPLE.maya.id]: false });
  });

  test('GET flags every saved pick Immich no longer has, in either mode, people included', async () => {
    const h = await parentsApp();
    const goneAlbum = uid();
    const goneTag = uid();
    const goneMan = uid();
    save(h.db, { mode: 'all', picks: [
      pick(goneAlbum, { name: 'Deleted' }), pick(goneTag, { kind: 'tag', name: 'Old tag' }), pick(goneMan, { kind: 'person', name: 'Gone' }),
      pick(h.wall.id, { name: 'Wall' }), h.mayaPick,
    ] });
    const flags = (body: { picks: { id: string; missing: boolean }[] }) => Object.fromEntries(body.picks.map(p => [p.id, p.missing]));
    const want = { [goneAlbum]: true, [goneTag]: true, [goneMan]: true, [h.wall.id]: false, [PEOPLE.maya.id]: false };
    expect(flags((await h.call('Alex')).body)).toEqual(want);
    save(h.db, { mode: 'matching', picks: wallSettings(h.db, 'primary').picks });
    expect(flags((await h.call('Alex')).body)).toEqual(want);
  });

  test('GET before anyone saves: whole library, set false', async () => {
    const h = await parentsApp();
    expect((await h.call('Alex')).body).toMatchObject({ mode: 'all', set: false, picks: [] });
  });

  test('PUT saves mode and picks, audited as pensieve.wall_sources.set with counts and ids', async () => {
    const h = await parentsApp();
    const { status, body } = await h.put({
      mode: 'matching',
      picks: [ask('album', h.wall.id), ask('tag', h.holidays.id), ask('album', h.notWall.id, 'exclude'), ask('person', PEOPLE.maya.id)],
    });
    expect(status).toBe(200);
    expect(body.mode).toBe('matching');
    expect(body.set).toBe(true);
    expect(body.picks).toHaveLength(4);
    expect(wallSettings(h.db, 'primary').picks.map((p) => p.name).sort()).toEqual(['Family/Holidays', 'Maya Reed', 'Not wall', 'Wall']);
    const row = h.db.query<{ actor: string; target: string; meta: string }, []>("SELECT * FROM audit_log WHERE action = 'pensieve.wall_sources.set'").get()!;
    expect(row).toMatchObject({ actor: `user:${h.ids.Alex}`, target: 'wall' });
    const meta = JSON.parse(row.meta);
    expect(meta).toEqual({ server: 'primary', mode: 'matching', include: 3, exclude: 1, ids: expect.any(Array) });
    expect(meta.ids.sort()).toEqual([h.wall.id, h.holidays.id, h.notWall.id, PEOPLE.maya.id].sort());
    expect(row.meta).not.toMatch(/Wall|Maya|Holidays/);
    expect(wallSettings(h.db, 'primary')).toEqual({ mode: 'matching', picks: expect.any(Array) });
    expect(h.db.query<{ set_by: string }, []>('SELECT set_by FROM pensieve_wall_mode').get()!.set_by).toBe(h.ids.Alex);
  });

  test('PUT ignores any name the request tries to carry: extra keys are refused', async () => {
    const h = await parentsApp();
    const r = await h.put({ mode: 'matching', picks: [{ ...ask('album', h.wall.id), name: 'Sneaky' }] });
    expect(r.status).toBe(400);
  });

  test('PUT refuses, each with a message, and changes nothing', async () => {
    const h = await parentsApp();
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id, { name: 'Wall' })] });
    const before = JSON.stringify(h.rows());
    const many = Array.from({ length: 21 }, (_, i) => ask('album', `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
    for (const bad of [
      { mode: 'matching', picks: [], extra: 1 },
      { mode: 'matching' },
      [],
      { mode: 'matching', picks: many },
      { mode: 'matching', picks: [{ ...ask('album', h.wall.id), server: 'other' }] },
      { mode: 'matching', picks: [ask('person', PEOPLE.maya.id, 'exclude')] },
      { mode: 'matching', picks: [ask('album', h.notWall.id), ask('album', h.notWall.id, 'exclude')] },
      { mode: 'matching', picks: [ask('album', uid())] },
      { mode: 'matching', picks: [ask('tag', uid())] },
      { mode: 'matching', picks: [ask('person', uid())] },
      { mode: 'some', picks: [] },
    ]) {
      const r = await h.put(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(typeof r.body.message, JSON.stringify(bad)).toBe('string');
      expect(JSON.stringify(h.rows())).toBe(before);
    }
  });

  test('PUT keeps a saved missing pick', async () => {
    const h = await parentsApp();
    const gone = uid();
    save(h.db, { mode: 'matching', picks: [pick(gone, { name: 'Deleted' })] });
    const r = await h.put({ mode: 'matching', picks: [ask('album', gone), ask('album', h.wall.id)] });
    expect(r.status).toBe(200);
    expect(r.body.picks.find((p: { id: string }) => p.id === gone)).toMatchObject({ name: 'Deleted', missing: true });
    expect(wallSettings(h.db, 'primary').picks.map((p) => p.name).sort()).toEqual(['Deleted', 'Wall']);
  });

  test('Immich offline: a mode-only or remove-only PUT succeeds; adding an album or tag is refused naming the outage', async () => {
    const h = await parentsApp();
    save(h.db, { mode: 'matching', picks: [pick(h.wall.id, { name: 'Wall' }), pick(h.notWall.id, { name: 'Not wall', role: 'exclude' })] });
    h.offline(true);
    const view = await h.call('Alex');
    expect(view.body).toMatchObject({ immich: 'offline', albums: null, tags: null, tagsSupported: null });
    expect(view.body.picks.every((p: { missing: boolean }) => p.missing === false)).toBe(true);
    expect((await h.put({ mode: 'all', picks: [ask('album', h.wall.id), ask('album', h.notWall.id, 'exclude')] })).status).toBe(200);
    expect((await h.put({ mode: 'all', picks: [ask('album', h.wall.id)] })).status).toBe(200);
    const before = JSON.stringify(h.rows());
    for (const add of [ask('album', h.notWall.id), ask('tag', h.family.id)]) {
      const r = await h.put({ mode: 'all', picks: [ask('album', h.wall.id), add] });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/Immich can't be reached/);
      expect(JSON.stringify(h.rows())).toBe(before);
    }
    // A person is named from the stored people, so it needs no live read.
    expect((await h.put({ mode: 'matching', picks: [ask('album', h.wall.id), ask('person', PEOPLE.maya.id)] })).status).toBe(200);
  });

  test('not connected: PUT is refused', async () => {
    const h = await parentsApp();
    delete process.env.BURROW_IMMICH_URL;
    delete process.env.BURROW_IMMICH_KEY;
    expect((await h.call('Alex')).body).toMatchObject({ immich: 'not_connected', albums: null, tags: null });
    const r = await h.put({ mode: 'all', picks: [] });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Connect Immich first/);
    expect(h.rows()[1]).toBe(false);
  });

  test('a save clears the wall\'s whole-day cache: the next /memories/:year asks Immich again', async () => {
    const h = await parentsApp();
    const day = () => h.app.fetch(new Request('http://burrow.local/api/panel/m/pensieve/memories/2024', { headers: { host: 'burrow.local', origin: 'http://burrow.local' } }), HOUSE_IP);
    const asks = () => h.fake.seen.filter((s) => s.path === '/api/search/metadata').length;
    expect((await day()).status).toBe(200);
    const first = asks();
    expect((await day()).status).toBe(200);
    expect(asks()).toBe(first); // cached
    // Same fingerprint as the synced pool (whole library, nothing excluded), so the wall still serves the day.
    expect((await h.put({ mode: 'all', picks: [ask('album', h.notWall.id)] })).status).toBe(200);
    expect((await day()).status).toBe(200);
    expect(asks()).toBeGreaterThan(first);
  });
});

describe('wall photo sources: Immich versions', () => {
  const v = (major: number, minor: number, patch: number) => ({ major, minor, patch });
  test('versionAtLeast compares major, then minor, then patch', () => {
    expect(MIN_FILTER_VERSION).toEqual(v(1, 135, 0));
    expect(versionAtLeast(v(1, 135, 0), MIN_FILTER_VERSION)).toBe(true);
    expect(versionAtLeast(v(1, 134, 99), MIN_FILTER_VERSION)).toBe(false);
    expect(versionAtLeast(v(1, 136, 0), MIN_FILTER_VERSION)).toBe(true);
    expect(versionAtLeast(v(2, 0, 0), MIN_FILTER_VERSION)).toBe(true);
    expect(versionAtLeast(v(0, 200, 0), MIN_FILTER_VERSION)).toBe(false);
    expect(versionAtLeast(v(1, 135, 1), v(1, 135, 2))).toBe(false);
  });

  test('serverVersion reads whole numbers and refuses anything else', async () => {
    let answer: unknown = v(1, 135, 2);
    const fake = fakeImmich({ key: KEY, assets: [], fail: (path) => (path === '/api/server/version' ? Response.json(answer) : null) });
    cleanups.push(fake.stop);
    const cfg = { base: `${fake.url}/api`, key: KEY };
    expect(await serverVersion(cfg)).toEqual(v(1, 135, 2));
    for (answer of [{ major: 1, minor: '135', patch: 0 }, { major: 1, minor: 1.5, patch: 0 }, {}, null]) {
      await expect(serverVersion(cfg)).rejects.toBeInstanceOf(ImmichError);
    }
  });
});
