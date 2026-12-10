import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { openDb, type DB } from '../server/db.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  checkPicks, exportWall, FILES, restoreWall, saveWallSettings, wallFingerprint, wallSettings, wallSettingsSet,
  type WallPick, type WallSettings,
} from '../server/modules/pensieve/wall-sources.ts';
import { ImmichError, listAlbums, listTags } from '../server/modules/pensieve/immich.ts';
import { eligibleImages, expandTags, filtering, wallPlan, type WallPlan } from '../server/modules/pensieve/wall-filter.ts';
import type { StoredItem } from '../server/modules/pensieve/items.ts';
import { seedUsers, userId } from '../server/seed.ts';

import { fakeImmich, library, localToday, PEOPLE, uid, ZONE, type FakeAlbum, type FakeTag } from './fixtures/pensieve-immich.ts';
import { bothSlidesView, forgetWallDays } from '../server/modules/pensieve/view.ts';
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
const save = (db: DB, s: WallSettings) => db.transaction(() => saveWallSettings(db, s, userId('alex'), '2026-12-09T10:00:00.000Z')).immediate();
const counts = (db: DB) => [
  db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM pensieve_wall_mode').get()!.n,
  db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM pensieve_wall_sources').get()!.n,
];

describe('wall photo sources: the durable setting', () => {
  test('defaults: no row reads as whole library with no picks', () => {
    const db = fresh();
    expect(wallSettings(db)).toEqual({ mode: 'all', picks: [] });
    expect(wallSettingsSet(db)).toBe(false);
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
    expect(wallSettingsSet(db)).toBe(true);
    const second: WallSettings = { mode: 'all', picks: [pick(C, { kind: 'tag', role: 'exclude' })] };
    save(db, second);
    expect(wallSettings(db)).toEqual(second);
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
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ mode: 'matching', set_by: 'alex', set_at: '2026-12-09T10:00:00.000Z' });
    expect(Object.keys(rows[0]).sort()).toEqual(['mode', 'picks', 'set_at', 'set_by']);
    expect(rows[0].picks).toContainEqual({ server: 'primary', kind: 'album', role: 'include', id: A, name: `Name ${A.slice(0, 2)}` });

    const other = fresh();
    restoreWall(other, files, peopleInDb(other));
    const byKey = (a: WallPick, b: WallPick) => `${a.kind}${a.role}${a.id}`.localeCompare(`${b.kind}${b.role}${b.id}`);
    expect({ ...wallSettings(other), picks: [...wallSettings(other).picks].sort(byKey) }).toEqual({ ...s, picks: [...s.picks].sort(byKey) });
    expect(wallSettings(other)).toEqual(wallSettings(db));
    expect(exportWall(other)).toEqual(files);
  });

  test('restore refuses a malformed wall.json by name', () => {
    const good = { mode: 'matching', set_by: 'alex', set_at: '2026-12-09T10:00:00.000Z', picks: [pick(A)] };
    for (const bad of [
      { ...good, extra: 1 },
      { ...good, mode: 'some' },
      { ...good, picks: [pick(A, { kind: 'person', role: 'exclude' })] },
      { ...good, set_by: 'nobody-here' },
    ]) {
      const db = fresh();
      expect(() => restoreWall(db, [{ path: 'pensieve/wall.json', content: JSON.stringify([bad]) }], peopleInDb(db))).toThrow(/pensieve\/wall\.json/);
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

const year = (db: DB, y: number) => storedToday(db)!.payload.years.find(v => v.year === y)!;
const searchesWith = (fake: { seen: { path: string; body: unknown }[] }, field: string) =>
  fake.seen.filter(s => s.path === '/api/search/metadata' && (s.body as Record<string, unknown>)[field] !== undefined);

describe('wall photo sources: the sync', () => {
  test('whole library, no picks: the payload is byte-for-byte what it was', async () => {
    const h = wallHouse();
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const payload = storedToday(h.db)!.payload;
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
    const plain = storedToday(h.db)!.payload;
    const settings: WallSettings = {
      mode: 'matching',
      picks: [pick(h.wall.id, { name: 'Wall' }), pick(h.family.id, { kind: 'tag', name: 'Family' }), h.mayaPick],
    };
    save(h.db, settings);
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const payload = storedToday(h.db)!.payload;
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
    const years = storedToday(h.db)!.payload.years.map(v => v.year);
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
    const good = storedToday(h.db)!;
    save(h.db, { mode: 'matching', picks: [pick(h.notWall.id)] });
    broken = true;
    const outcome = await syncPensieve(h.db, Date.now() + 60_000);
    expect(outcome.result).toBe('failed');
    const after = storedToday(h.db)!;
    expect(after.payload).toEqual(good.payload);
    expect(after.payload.wallFingerprint).toBe(wallFingerprint(first));
    expect(after.asOf).toBe(good.asOf);
    const row = h.db.query<{ error: string | null }, []>("SELECT error FROM pensieve_sync WHERE kind = 'today'").get()!;
    expect(row.error).toBeTruthy();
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
    while (storedToday(h.db)?.payload.wallFingerprint !== wallFingerprint(next) && Date.now() < deadline) await Bun.sleep(20);
    await Bun.sleep(100); // let the lane log its outcome while the spy still holds
    log.mockRestore();
    expect(storedToday(h.db)!.payload.wallFingerprint).toBe(wallFingerprint(next));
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
  const srcId = (src: string) => /asset\/([^/]+)\//.exec(src)![1]!;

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
    expect([...live.ids]).toEqual([h.ids.inAlbum.id]);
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

  test('whole library with no picks: the wall holds the whole stored day', async () => {
    const h = await wallApp(null);
    const shown = (await h.wallJson(`${WALL}/memories`)).years.flatMap((y: { items: { id: string }[] }) => y.items.map(i => i.id));
    expect(shown).toContain(h.ids.screenshot.id);
    expect(shown).toContain(h.ids.plain.id);
    expect((await h.wall(`${WALL}/asset/${h.ids.plain.id}/thumb`)).status).toBe(200);
  });
});
