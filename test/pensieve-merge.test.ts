import { describe, expect, test } from 'bun:test';
import { decodeCursor, encodeCursor, interleave, mergeLibrary, mergeYears } from '../server/modules/pensieve/merge.ts';
import { YEAR_ITEMS, type StoredItem } from '../server/modules/pensieve/items.ts';
import type { StoredYear } from '../server/modules/pensieve/sync.ts';

let n = 0;
function item(year: number, extra: Partial<StoredItem> = {}): StoredItem {
  n += 1;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  return { id, kind: 'image', year, takenAt: `${year}-06-01T10:00:00`, people: [], place: null, durationSec: null, w: 4000, h: 3000, ...extra };
}
const year = (y: number, items: StoredItem[], extra: Partial<StoredYear> = {}): StoredYear => ({
  year: y, count: items.length, videos: items.filter((i) => i.kind === 'video').length, items, ...extra,
});

describe('Task 6 · the pure merge', () => {
  test('a year on both servers is one year with up to 12 items and added counts', () => {
    const named = item(2024, { people: [{ id: 'p', name: 'Nora' }] });
    const a = year(2024, Array.from({ length: 10 }, () => item(2024)), { count: 40, videos: 3 });
    const b = year(2024, [named, ...Array.from({ length: 9 }, () => item(2024))], { count: 15, videos: 1, live: [named] });
    const merged = mergeYears([{ server: 'primary', years: [a] }, { server: 's2', years: [b] }]);
    expect(merged).toHaveLength(1);
    const [y] = merged;
    expect(y!.year).toBe(2024);
    expect(y!.count).toBe(55);
    expect(y!.videos).toBe(4);
    expect(y!.items).toHaveLength(YEAR_ITEMS);
    // Ranked again together: s2's named photo leads, and every item carries its server.
    expect(y!.items[0]).toEqual({ ...named, server: 's2' });
    expect(new Set(y!.items.map((i) => i.server))).toEqual(new Set(['primary', 's2']));
    expect(y!.live).toEqual([{ ...named, server: 's2' }]);
  });

  test('a year on one server only appears', () => {
    const only = year(2012, [item(2012)]);
    const merged = mergeYears([
      { server: 'primary', years: [year(2024, [item(2024)])] },
      { server: 's2', years: [only, year(2024, [item(2024)])] },
    ]);
    expect(merged.map((y) => y.year)).toEqual([2024, 2012]);
    expect(merged[1]!.items).toEqual([{ ...only.items[0]!, server: 's2' }]);
    expect(merged[1]!.count).toBe(1);
    expect(merged[1]).not.toHaveProperty('live');
  });

  test('a merged year keeps at most one video', () => {
    const v1 = item(2020, { kind: 'video', durationSec: 10 });
    const v2 = item(2020, { kind: 'video', durationSec: 4 });
    const merged = mergeYears([{ server: 'primary', years: [year(2020, [v1])] }, { server: 's2', years: [year(2020, [v2])] }]);
    expect(merged[0]!.items).toEqual([{ ...v2, server: 's2' }]);
    expect(merged[0]!.videos).toBe(2);
  });

  test('the library is the union of years, counts added, newest first', () => {
    expect(mergeLibrary([
      { server: 'primary', library: [{ year: 2024, count: 5 }, { year: 2009, count: 131 }] },
      { server: 's2', library: [{ year: 2020, count: 2 }, { year: 2009, count: 4 }] },
    ])).toEqual([{ year: 2024, count: 5 }, { year: 2020, count: 2 }, { year: 2009, count: 135 }]);
  });

  test('search interleaves both servers\' results', () => {
    expect(interleave([['a1', 'a2', 'a3'], ['b1'], [], ['c1', 'c2']])).toEqual(['a1', 'b1', 'c1', 'a2', 'c2', 'a3']);
    expect(interleave([])).toEqual([]);
  });

  test('a cursor round-trips, and a forged one is refused', () => {
    const c = { primary: 96, s2: 0 };
    const raw = encodeCursor(c);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(raw)).toEqual(c);
    expect(decodeCursor(null)).toBeNull();
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const bad of [
      '', '!!!', 'not base64 at all', Buffer.from('{nope').toString('base64url'),
      forge([1]), forge(null), forge(3), forge('x'), forge({ primary: -1 }), forge({ primary: 1.5 }), forge({ primary: '1' }),
      forge({ bogus: 1 }), forge({ S2: 1 }), Buffer.from('{"__proto__":1}').toString('base64url'), forge({ primary: 1e300 }),
      forge({ primary: 0, s2: 0, s3: 0, s4: 0, s5: 0 }),
    ]) {
      expect(decodeCursor(bad), bad).toBeNull();
    }
  });
});
