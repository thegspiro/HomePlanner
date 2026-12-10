import { afterEach, describe, expect, test } from 'bun:test';
import { openDb, type DB } from '../server/db.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  checkPicks, exportWall, FILES, restoreWall, saveWallSettings, wallFingerprint, wallSettings, wallSettingsSet,
  type WallPick, type WallSettings,
} from '../server/modules/pensieve/wall-sources.ts';
import { seedUsers, userId } from '../server/seed.ts';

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
