/**
 * The Daily Burrow's stand-ins: on a day the wall has no photo of its own, a
 * few from the rest of the Immich library (Gabriel, 2026-12-24), through the
 * real sync, the panel and the wall's photo route, against the fake Immich.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { addServer } from '../server/modules/pensieve/servers.ts';
import { STAND_IN_MONTHS, STAND_INS_PER_MONTH, storedToday, syncPensieve } from '../server/modules/pensieve/sync.ts';
import { saveWallSettings, type WallPick, type WallSettings } from '../server/modules/pensieve/wall-sources.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { at, fakeImmich, localToday, PEOPLE, uid, ZONE, type FakeAsset } from './fixtures/pensieve-immich.ts';

const KEY = 'pensieve-SENTINEL-key-library-41c9';
const WALL = '/api/panel/m/pensieve';
const cleanups: Array<() => void> = [];
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn(); });

function isolateEnv(vars: Record<string, string>): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

const today = localToday();
/** A date in an earlier year, `days` away from today's date there. */
const other = (year: number, days: number) => shiftDay(`${year}-${today.slice(5) === '02-29' ? '02-28' : today.slice(5)}`, days);
const photo = (key: string, extra: Partial<FakeAsset> = {}): FakeAsset =>
  ({ id: uid(), type: 'IMAGE', ...at(key), exifInfo: { make: 'Apple' }, ...extra });

type Fake = Partial<Parameters<typeof fakeImmich>[0]>;
function house(assets: FakeAsset[], opts: Fake = {}) {
  const fake = fakeImmich({ key: KEY, assets, ...opts });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'library-cache-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  isolateEnv({ BURROW_PENSIEVE_CACHE: cache, BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY, BURROW_SECRET_KEY: Buffer.alloc(32, 7).toString('base64') });
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  seedUsers(app.db);
  const wall = (path: string) => app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), '192.0.2.150');
  const block = async () => (await (await wall('/api/panel')).json()).blocks.pensieve;
  const ids = async (): Promise<string[]> => ((await block()).front.library ?? []).map((s: { src: string }) => s.src.split('/').at(-2)!);
  const save = (s: WallSettings) => app.db.transaction(() => saveWallSettings(app.db, 'primary', s, userId('alex'), '2026-12-09T10:00:00.000Z')).immediate();
  return { app, db: app.db, fake, wall, block, ids, save };
}
const pick = (id: string, over: Partial<WallPick> = {}): WallPick => ({ server: 'primary', kind: 'album', role: 'include', id, name: 'An album', ...over });

describe('a day with no photo of its own', () => {
  test('the panel carries photos from other days with their dates, and the wall serves those pictures and no others', async () => {
    const a = photo(other(2021, 40), { exifInfo: { make: 'Apple', city: 'Tyler' } });
    const b = photo(other(2019, 90));
    const hidden = [photo(other(2018, 60), { isArchived: true }), photo(other(2018, 61), { visibility: 'locked' }), photo(other(2018, 62), { type: 'VIDEO' })];
    const h = house([a, b, ...hidden]);
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const block = await h.block();
    expect(block.slides).toEqual([]);
    expect((await h.ids()).sort()).toEqual([a.id, b.id].sort());
    expect(block.front.library.find((s: { src: string }) => s.src.includes(a.id))).toEqual({
      year: Number(a.localDateTime.slice(0, 4)), ago: expect.any(String), people: [], place: 'Tyler', src: `${WALL}/asset/primary/${a.id}/preview`, taken: a.localDateTime.slice(0, 10),
    });
    expect((await h.wall(`${WALL}/asset/primary/${a.id}/preview`)).status).toBe(200);
    expect((await h.wall(`${WALL}/asset/primary/${a.id}/thumb`)).status).toBe(404);
    for (const no of hidden) expect((await h.wall(`${WALL}/asset/primary/${no.id}/preview`)).status).toBe(404);
    // Every ask is one of the two searches Pensieve may make, with the key in its header alone.
    for (const s of h.fake.seen) expect(s.method === 'GET' || s.path === '/api/search/metadata').toBe(true);
  });

  test('a day with a photo asks for none, carries none, and does not serve another day', async () => {
    const away = photo(other(2021, 40));
    const h = house([photo(other(2020, 0)), away]);
    await syncPensieve(h.db);
    const block = await h.block();
    expect(block.slides).toHaveLength(1);
    expect(block.front).toEqual({ rest: { from: '21:00', to: '06:00' }, live: [] });
    expect(storedToday(h.db, 'primary')!.payload).not.toHaveProperty('standIns');
    expect((await h.wall(`${WALL}/asset/primary/${away.id}/preview`)).status).toBe(404);
  });

  test('a big library: bounded asks, a few from each month, and the same ones at every poll of the day', async () => {
    const assets = Array.from({ length: 20 }, (_, m) => Array.from({ length: 6 }, (_, i) => photo(other(2019, 35 + m * 31), at(other(2019, 35 + m * 31), 8 + i)))).flat()
      .filter((a) => a.localDateTime.slice(5, 10) !== today.slice(5));
    const h = house(assets);
    await syncPensieve(h.db);
    const first = await h.ids();
    expect(first).toHaveLength(STAND_IN_MONTHS * STAND_INS_PER_MONTH);
    expect(new Set(first).size).toBe(first.length);
    const monthsAsked = h.fake.seen.filter((s) => (s.body as { type?: string } | null)?.type === 'IMAGE');
    expect(monthsAsked).toHaveLength(STAND_IN_MONTHS);
    await syncPensieve(h.db);
    expect(await h.ids()).toEqual(first);
  });

  test('screenshots stay out while the month has a camera photo; named people win over the rest', async () => {
    const day = other(2021, 40);
    const camera = photo(day);
    const h = house([camera, photo(day, { exifInfo: {} })]);
    await syncPensieve(h.db);
    expect(await h.ids()).toEqual([camera.id]);
    const named = photo(other(2019, 90), { people: [PEOPLE.nora] });
    const n = house([photo(day), named]);
    await syncPensieve(n.db);
    expect(await n.ids()).toEqual([named.id]);
    expect((await n.block()).front.library[0].people).toEqual(['Nora']);
  });

  test('the wall settings hold: only its albums, never one kept off, and nothing between a save and the next sync', async () => {
    const day = other(2021, 40);
    const [inAlbum, both, loose] = [photo(day), photo(day), photo(day)];
    const [yes, no] = [uid(), uid()];
    const h = house([inAlbum, both, loose], {
      albums: [{ id: yes, albumName: 'Wall', assetIds: [inAlbum.id, both.id] }, { id: no, albumName: 'Not wall', assetIds: [both.id] }],
    });
    await syncPensieve(h.db);
    expect(await h.ids()).toHaveLength(3);
    h.save({ mode: 'all', picks: [pick(no, { role: 'exclude' })] });
    expect(await h.ids()).toEqual([]);
    expect((await h.wall(`${WALL}/asset/primary/${both.id}/preview`)).status).toBe(404);
    await syncPensieve(h.db);
    expect((await h.ids()).sort()).toEqual([inAlbum.id, loose.id].sort());
    h.save({ mode: 'matching', picks: [pick(yes), pick(no, { role: 'exclude' })] });
    await syncPensieve(h.db);
    expect(await h.ids()).toEqual([inAlbum.id]);
    h.save({ mode: 'matching', picks: [] });
    await syncPensieve(h.db);
    expect(await h.ids()).toEqual([]);
  });

  test("another server's photo of today comes first; with none on either, both libraries stand in", async () => {
    const mine = photo(other(2021, 40));
    const theirs = photo(other(2019, 90));
    const h = house([mine]);
    const shelf: FakeAsset[] = [theirs];
    const second = fakeImmich({ key: 'second-key', assets: shelf });
    cleanups.push(second.stop);
    await addServer(h.db, { name: 'Second', url: second.url, key: 'second-key' }, userId('alex'));
    await syncPensieve(h.db);
    expect((await h.ids()).sort()).toEqual([mine.id, theirs.id].sort());
    shelf.push(photo(other(2020, 0)));
    await syncPensieve(h.db);
    expect((await h.block()).slides).toHaveLength(1);
    expect(await h.ids()).toEqual([]);
    expect((await h.wall(`${WALL}/asset/primary/${mine.id}/preview`)).status).toBe(404);
  });

  test('a library that will not answer keeps the day, and the next poll tries again', async () => {
    let down = true;
    const away = photo(other(2021, 40));
    const h = house([away], { fail: (_p, body) => (down && (body as { type?: string } | null)?.type === 'IMAGE' ? new Response('', { status: 500 }) : null) });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await syncPensieve(h.db)).result).toBe('synced');
      expect(warn).toHaveBeenCalledTimes(1);
      expect((await h.block()).front).not.toHaveProperty('library');
      down = false;
      await syncPensieve(h.db);
      expect(await h.ids()).toEqual([away.id]);
    } finally {
      warn.mockRestore();
    }
  });
});
