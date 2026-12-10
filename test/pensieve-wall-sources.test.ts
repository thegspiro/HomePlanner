import { afterEach, describe, expect, test } from 'bun:test';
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

import { fakeImmich, library, localToday, uid } from './fixtures/pensieve-immich.ts';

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
