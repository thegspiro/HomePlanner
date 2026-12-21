/**
 * The moving half of a Live Photo on the server (run ISA
 * wall-kit F5, lane F, release Fb): server/modules/pensieve/motion.ts.
 *
 * ISC-162: for a slide in today's set that is a Live Photo, the Burrow makes one
 * silent H.264 MP4 in the background, once, and keeps it; the Daily Burrow's
 * `front.live` names exactly the slides whose clip is ready. ISC-113 / ISC-51:
 * the clip is a GET under the panel, only to the wall's own networks, only for
 * today's slides, never through the public door; everything else is the 404 it
 * was before. ISC-50: nothing served can make sound.
 *
 * The fixture's invented library, a fake ffmpeg that writes made-up bytes, and
 * (when this machine has ffmpeg) one tiny generated test-pattern clip.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import * as front from '../server/modules/pensieve/front.ts';
import * as motion from '../server/modules/pensieve/motion.ts';
import { pensieve } from '../server/modules/pensieve/index.ts';
import { startPensieve, stopPensieve, syncPensieve } from '../server/modules/pensieve/sync.ts';
import { liveSlidesView, slidesView } from '../server/modules/pensieve/view.ts';
import { seedUsers } from '../server/seed.ts';
import { at, fakeImmich, library, localToday, uid, ZONE, type FakeAsset } from './fixtures/pensieve-immich.ts';

const KEY = 'pensieve-SENTINEL-key-motion-7e2a';
const HOUSE = '192.0.2.150';
const NETS = '192.0.2.0/24';
const WALL = '/api/panel/m/pensieve';
/** Made-up bytes that begin as an MP4 does: a `ftyp` box, then filler. */
const FAKE_MP4 = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypisom'), 0, 0, 2, 0, ...new TextEncoder().encode('isomavc1'), ...Array.from({ length: 200 }, (_, i) => i % 97)]);

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  motion.setMotionDepsForTests();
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

type Run = { argv: string[]; timeoutMs: number };

/** A fake ffmpeg: records each argv, writes FAKE_MP4 to the last argument, or does what `act` says. */
type Outcome = { exit: number | null; timedOut: boolean } | undefined;
function fakeFfmpeg(act?: (argv: string[], index: number) => Promise<Outcome> | Outcome) {
  const runs: Run[] = [];
  let active = 0;
  let most = 0;
  const run: motion.FfmpegRun = async (argv, timeoutMs) => {
    runs.push({ argv, timeoutMs });
    active++;
    most = Math.max(most, active);
    try {
      await Promise.resolve();
      const acted = await act?.(argv, runs.length - 1);
      if (acted) return acted;
      writeFileSync(argv[argv.length - 1]!, FAKE_MP4);
      return { exit: 0, timedOut: false };
    } finally {
      active--;
    }
  };
  return { run, runs, most: () => most };
}

/**
 * A house whose today has three wall slides (the named photos): two are Live
 * Photos, each with a hidden moving half, and one is a still.
 */
async function house(opts: { ffmpeg?: string | null; nets?: string | null; immich?: boolean } = {}) {
  const today = localToday();
  const lib = library(today);
  const away = shiftDay(`2019${today.slice(4)}`, 40);
  const half = (): FakeAsset => ({ id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' });
  const halfA = half();
  const halfB = half();
  const liveA = lib.y24[1]!;
  const liveB = lib.y20[0]!;
  const still = lib.y24[2]!;
  Object.assign(liveA, { livePhotoVideoId: halfA.id });
  Object.assign(liveB, { livePhotoVideoId: halfB.id });
  lib.assets.push(halfA, halfB);
  const fake = fakeImmich({ key: KEY, assets: lib.assets });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'motion-cache-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  const env: Record<string, string> = { BURROW_PENSIEVE_CACHE: cache, BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY };
  if (opts.nets !== null) env.BURROW_WALL_NETS = opts.nets ?? NETS;
  if (opts.ffmpeg !== null) env.BURROW_FFMPEG = opts.ffmpeg ?? '/fake/bin/ffmpeg';
  isolateEnv(env);
  const app = createApp(':memory:');
  cleanups.push(async () => { await motion.drainMotionForTests(app.db); app.db.close(); });
  seedUsers(app.db);
  expect((await syncPensieve(app.db)).result).toBe('synced');
  if (opts.immich === false) delete process.env.BURROW_IMMICH_URL;
  const wall = (path: string, ip = HOUSE, init: { method?: string; headers?: Record<string, string> } = {}) =>
    app.fetch(new Request(`http://burrow.local${path}`, { method: init.method ?? 'GET', headers: { host: 'burrow.local', ...(init.headers ?? {}) } }), ip);
  const block = async () => (await (await wall('/api/panel')).json()).blocks.pensieve;
  const src = (id: string) => `${WALL}/asset/primary/${id}/preview`;
  const seenPlayback = (id: string) => fake.seen.filter((s) => s.path === `/api/assets/${id}/video/playback`).length;
  const seenInfo = (id: string) => fake.seen.filter((s) => s.path === `/api/assets/${id}`).length;
  const files = () => (existsSync(motion.clipDir()) ? readdirSync(motion.clipDir()).sort() : []);
  return { app, db: app.db, lib, liveA, liveB, still, halfA, halfB, wall, block, src, seenPlayback, seenInfo, files, cache, fake };
}

describe('the lane is on', () => {
  test('READY, no table, no export file, no route outside the panel\'s', async () => {
    expect(motion.READY).toBe(true);
    expect(motion.MIGRATIONS).toEqual([]);
    expect(pensieve.migrations.map((m) => m.name).filter((name) => name.includes('motion'))).toEqual([]);
    expect(pensieve.routes.filter((route) => route.path.includes('motion'))).toEqual([]);
    const h = await house();
    const tables = h.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%motion%'").all();
    expect(tables).toEqual([]);
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(pensieve.exportContent(h.db).map((file) => file.path).filter((path) => path.includes('motion'))).toEqual([]);
  });
});

describe('ISC-162: a Live Photo in today\'s slides is made once, in the background, and kept', () => {
  test('the first panel read lists nothing and starts the making; the next lists exactly the ready slides; a later ask never remakes', async () => {
    const h = await house();
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    const first = await h.block();
    const slideSrcs = first.slides.map((s: { src: string }) => s.src);
    expect(slideSrcs).toContain(h.src(h.liveA.id));
    expect(slideSrcs).toContain(h.src(h.liveB.id));
    expect(slideSrcs).toContain(h.src(h.still.id));
    expect(first.front.live).toEqual([]);
    await motion.drainMotionForTests(h.db);
    const second = (await h.block()).front.live;
    const expected = slideSrcs
      .filter((s: string) => s === h.src(h.liveA.id) || s === h.src(h.liveB.id))
      .map((s: string) => ({ src: s, motion: `${WALL}/motion/${s.split('/').at(-2)}` }));
    expect(second).toEqual(expected);
    expect(ff.runs).toHaveLength(2);
    expect(h.seenPlayback(h.halfA.id)).toBe(1);
    expect(h.seenPlayback(h.halfB.id)).toBe(1);
    expect(h.files()).toEqual([`${h.liveA.id}.mp4`, `${h.liveB.id}.mp4`].sort());
    // A second, third ask: nothing is fetched or made again.
    await h.block();
    await motion.drainMotionForTests(h.db);
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(ff.runs).toHaveLength(2);
    expect(h.seenPlayback(h.halfA.id) + h.seenPlayback(h.halfB.id)).toBe(2);
    expect(ff.most()).toBe(1);
  });

  test('a panel read never waits for ffmpeg or for the library, and only one clip is made at a time', async () => {
    const h = await house();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ff = fakeFfmpeg(async () => { await gate; return undefined; });
    motion.setMotionDepsForTests({ run: ff.run });
    await h.block();
    for (let i = 0; i < 20 && ff.runs.length === 0; i++) await Bun.sleep(5);
    expect(ff.runs).toHaveLength(1);
    const started = performance.now();
    const during = await h.block();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(during.front.live).toEqual([]);
    expect(ff.runs).toHaveLength(1);
    release();
    await motion.drainMotionForTests(h.db);
    expect(ff.most()).toBe(1);
    expect((await h.block()).front.live).toHaveLength(2);

    // The library hangs: the panel still answers at once.
    const h2 = await house();
    const hung = new Promise<never>(() => {});
    motion.setMotionDepsForTests({ run: fakeFfmpeg().run, library: { info: () => hung, playback: () => hung } });
    const t0 = performance.now();
    expect((await h2.block()).front.live).toEqual([]);
    expect((await h2.block()).front.live).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(motion.motionRunningForTests(h2.db)).toBe(true);
    // The hung worker is abandoned with its db; nothing waits on it.
    cleanups.splice(cleanups.length - 1, 1, () => h2.db.close());
  });

  test('a photo with no moving half is remembered as still for the day: its info is asked once', async () => {
    const h = await house();
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    for (let i = 0; i < 3; i++) {
      await h.block();
      await motion.drainMotionForTests(h.db);
    }
    expect(h.seenInfo(h.still.id)).toBe(1);
    expect((await h.block()).front.live.map((entry: { src: string }) => entry.src)).not.toContain(h.src(h.still.id));
  });

  test('a panel read while a make runs queues it again, and a failure then is not retried at once (review, 2026-11-24)', async () => {
    const h = await house();
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    const ff = fakeFfmpeg(async (argv) => {
      if (!argv.some((arg) => arg.includes(h.liveA.id))) return undefined;
      await gate;
      return { exit: 1, timedOut: false };
    });
    motion.setMotionDepsForTests({ run: ff.run });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const makesOfA = () => ff.runs.filter((r) => r.argv.some((arg) => arg.includes(h.liveA.id))).length;
    await h.block();
    for (let i = 0; i < 50 && makesOfA() === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(makesOfA()).toBe(1);
    // The wall polls while A's conversion is still running: A goes back in the queue.
    await h.block();
    release();
    await motion.drainMotionForTests(h.db);
    expect(makesOfA()).toBe(1);
  });

  test('a failed make is tried again no sooner than ten minutes later, and then once', async () => {
    const h = await house();
    let clock = Date.now();
    const ff = fakeFfmpeg((argv) => (argv.some((arg) => arg.includes(h.liveA.id)) ? { exit: 1, timedOut: false } : undefined));
    motion.setMotionDepsForTests({ run: ff.run, now: () => clock });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const makesOfA = () => ff.runs.filter((r) => r.argv.some((arg) => arg.includes(h.liveA.id))).length;
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(makesOfA()).toBe(1);
    for (const minutes of [1, 5, 9.9]) {
      clock = Date.now() + minutes * 60_000;
      await h.block();
      await motion.drainMotionForTests(h.db);
    }
    expect(makesOfA()).toBe(1);
    clock = Date.now() + 10 * 60_000 + 1000;
    await h.block();
    await motion.drainMotionForTests(h.db);
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(makesOfA()).toBe(2);
    // The log says what failed and nothing of the photo: no id, no path.
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain(h.liveA.id);
      expect(line).not.toContain(h.halfA.id);
      expect(line).not.toContain(h.cache);
    }
  });

  test('dormant with no ffmpeg named or no library: live is empty, nothing is made, one line at most', async () => {
    motion.resetMotionLogForTests();
    const info = spyOn(console, 'info').mockImplementation(() => {});
    cleanups.push(() => info.mockRestore());
    const h = await house({ ffmpeg: null });
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    for (let i = 0; i < 3; i++) expect((await h.block()).front.live).toEqual([]);
    await motion.drainMotionForTests(h.db);
    expect(ff.runs).toEqual([]);
    expect(h.seenPlayback(h.halfA.id)).toBe(0);
    const said = info.mock.calls.filter((call) => String(call[0]).includes('Live Photo motion'));
    expect(said.length).toBeLessThanOrEqual(1);
    expect(motion.motionLive(h.db)).toEqual([]);
    expect((await h.wall(`${WALL}/motion/${h.liveA.id}`)).status).toBe(404);

    const h2 = await house({ immich: false });
    expect(motion.motionLive(h2.db)).toEqual([]);
    expect(front.panelFront({ db: h2.db, userId: '', today: new Date() })!.live).toEqual([]);
    await motion.drainMotionForTests(h2.db);
    expect(ff.runs).toEqual([]);
  });

  test('a clip whose photo left today\'s slides, and a temp file no run is writing, are pruned; only this file\'s names', async () => {
    const h = await house();
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    const gone = uid();
    writeFileSync(join(motion.clipDir(), `${gone}.mp4`), FAKE_MP4);
    writeFileSync(join(motion.clipDir(), `.${gone}.123.456.in.tmp`), 'x');
    writeFileSync(join(motion.clipDir(), 'someone-elses.txt'), 'keep');
    const later = Date.now() + 11 * 60_000;
    motion.setMotionDepsForTests({ run: ff.run, now: () => later });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(h.files()).toEqual([`${h.liveA.id}.mp4`, `${h.liveB.id}.mp4`, 'someone-elses.txt'].sort());
    expect(ff.runs).toHaveLength(2);
  });

  test('prune enforces motion-loop clip count and byte caps, keeping today\'s active slide clips first', async () => {
    // 1. Byte cap (default 256 MiB): active slides totaling > 256 MiB keep earliest slides in slidesView order first.
    const h = await house();
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    const firstBlock = await h.block();
    await motion.drainMotionForTests(h.db);
    expect(firstBlock.slides.length).toBeGreaterThanOrEqual(3);

    const bigBytes = 150 * 1024 * 1024;
    truncateSync(join(motion.clipDir(), `${h.liveA.id}.mp4`), bigBytes);
    truncateSync(join(motion.clipDir(), `${h.liveB.id}.mp4`), bigBytes);
    writeFileSync(join(motion.clipDir(), 'someone-elses.txt'), 'keep');
    const later = Date.now() + 11 * 60_000;
    motion.setMotionDepsForTests({ run: ff.run, now: () => later });
    await h.block();
    await motion.drainMotionForTests(h.db);
    const remainingClips = h.files().filter((name) => name.endsWith('.mp4'));
    const totalBytes = remainingClips.reduce((sum, name) => sum + statSync(join(motion.clipDir(), name)).size, 0);
    expect(totalBytes).toBeLessThanOrEqual(motion.MAX_CACHE_BYTES);
    expect(motion.MAX_CACHE_BYTES).toBe(256 * 1024 * 1024);
    expect(motion.MAX_CACHE_CLIPS).toBe(32);
    // liveA precedes liveB in slidesView order, so liveA is kept and liveB is evicted.
    expect(remainingClips).toEqual([`${h.liveA.id}.mp4`]);
    expect(h.files()).toContain('someone-elses.txt');

    // 2. Clip count cap: when active slides exceed maxCacheClips, earliest slides in slidesView order stay and extras are evicted.
    const today = localToday();
    const lib = library(today);
    const away = shiftDay(`2019${today.slice(4)}`, 40);
    // Give y24[0] a person so today has 4 active slides total, all Live Photos.
    Object.assign(lib.y24[0]!, { people: [lib.y24[1]!.people![0]!] });
    for (const item of [lib.y24[0]!, lib.y24[1]!, lib.y24[2]!, lib.y20[0]!]) {
      const vid: FakeAsset = { id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' };
      Object.assign(item, { livePhotoVideoId: vid.id });
      lib.assets.push(vid);
    }
    const fake = fakeImmich({ key: KEY, assets: lib.assets });
    cleanups.push(fake.stop);
    const cache = mkdtempSync(join(tmpdir(), 'motion-cap-cache-'));
    cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
    isolateEnv({ BURROW_PENSIEVE_CACHE: cache, BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY, BURROW_WALL_NETS: NETS, BURROW_FFMPEG: '/fake/bin/ffmpeg' });
    const app = createApp(':memory:');
    cleanups.push(async () => { await motion.drainMotionForTests(app.db); app.db.close(); });
    seedUsers(app.db);
    expect((await syncPensieve(app.db)).result).toBe('synced');
    let clock = Date.now() + 30 * 60_000;
    motion.setMotionDepsForTests({ run: fakeFfmpeg().run, now: () => clock });
    const firstPanel = await (await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }), HOUSE)).json();
    const orderedIds = (firstPanel.blocks.pensieve.slides as Array<{ src: string }>)
      .map((s) => /asset\/primary\/([0-9a-f-]+)\/preview/.exec(s.src)![1]!);
    expect(orderedIds).toHaveLength(4);
    await motion.drainMotionForTests(app.db);
    expect(readdirSync(motion.clipDir()).filter((n) => n.endsWith('.mp4'))).toHaveLength(4);
    writeFileSync(join(motion.clipDir(), `${uid()}.mp4`), FAKE_MP4);
    writeFileSync(join(motion.clipDir(), 'keep-non-clip.txt'), 'keep');
    motion.setMotionDepsForTests({ run: fakeFfmpeg().run, now: () => clock, maxCacheClips: 3 });
    clock += 11 * 60_000;
    await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }), HOUSE);
    await motion.drainMotionForTests(app.db);
    const kept = readdirSync(motion.clipDir()).filter((n) => n.endsWith('.mp4')).sort();
    expect(kept).toEqual(orderedIds.slice(0, 3).map((id) => `${id}.mp4`).sort());
    expect(readdirSync(motion.clipDir())).toContain('keep-non-clip.txt');
  });

  test('ISC-41: the forward-only clips of 2026-11-23 in motion/ are never served and the prune deletes them, keeping anyone else\'s file', async () => {
    const h = await house();
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    expect(motion.clipDir()).not.toBe(motion.oldClipDir());
    mkdirSync(motion.oldClipDir(), { recursive: true });
    writeFileSync(join(motion.oldClipDir(), `${h.liveA.id}.mp4`), FAKE_MP4);
    writeFileSync(join(motion.oldClipDir(), `.${h.liveA.id}.123.456.out.tmp`), 'x');
    // A clip only in the old folder is not ready: the wall is not handed it, and the loop clip is made.
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(ff.runs).toHaveLength(2);
    expect(h.files()).toEqual([`${h.liveA.id}.mp4`, `${h.liveB.id}.mp4`].sort());
    expect(existsSync(motion.oldClipDir())).toBe(false);
    // Anyone else's file there is kept, and so is the folder holding it.
    mkdirSync(motion.oldClipDir(), { recursive: true });
    writeFileSync(join(motion.oldClipDir(), `${h.liveB.id}.mp4`), FAKE_MP4);
    writeFileSync(join(motion.oldClipDir(), 'someone-elses.txt'), 'keep');
    const later = Date.now() + 11 * 60_000;
    motion.setMotionDepsForTests({ run: ff.run, now: () => later });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(readdirSync(motion.oldClipDir())).toEqual(['someone-elses.txt']);
  });
});

describe('ISC-50: nothing served can make sound', () => {
  test('ffmpeg gets an argument array, no shell: first video stream only, -an, H.264 yuv420p, no wider than 1920, faststart, bounded run', async () => {
    const h = await house({ ffmpeg: '/opt/house/ffmpeg' });
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(ff.runs.length).toBe(2);
    for (const { argv, timeoutMs } of ff.runs) {
      expect(Array.isArray(argv)).toBe(true);
      expect(argv[0]).toBe('/opt/house/ffmpeg');
      const input = argv[argv.indexOf('-i') + 1]!;
      const output = argv[argv.length - 1]!;
      expect(argv).toEqual(motion.ffmpegArgs('/opt/house/ffmpeg', input, output));
      expect(timeoutMs).toBe(motion.FFMPEG_MS);
      expect(timeoutMs).toBeLessThanOrEqual(5 * 60_000);
    }
    expect(motion.ffmpegArgs('ffmpeg', 'IN', 'OUT')).toEqual([
      'ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', '-n',
      '-t', '4', '-i', 'IN',
      '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-t', '15',
      '-vf', "fps=30,scale='trunc(min(1920,min(iw,1440*iw/ih))/2)*2':-2,split[forward][back];[back]trim=start_frame=1,setpts=PTS-STARTPTS,reverse,trim=start_frame=1,setpts=PTS-STARTPTS[backward];[forward][backward]concat=n=2:v=1:a=0",
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '20', '-threads', '2',
      '-movflags', '+faststart', '-f', 'mp4', 'OUT',
    ]);
    const args = motion.ffmpegArgs('ffmpeg', 'IN', 'OUT');
    expect(args).toContain('-an');
    expect(args).not.toContain('-c:a');
    expect(args).not.toContain('-acodec');
  });

  test('a moving half over 64 MB is refused, declared or streamed; nothing is run and no file is left', async () => {
    const h = await house();
    const ff = fakeFfmpeg();
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const real = { info: async (id: string) => (await fetch(`${h.fake.url}/api/assets/${id}`, { headers: { 'x-api-key': KEY } })).json() };
    let streamed = 0;
    motion.setMotionDepsForTests({
      run: ff.run,
      library: {
        info: real.info,
        playback: async (videoId) => {
          if (videoId === h.halfA.id) {
            return new Response(new Uint8Array(8), { headers: { 'content-type': 'video/quicktime', 'content-length': String(motion.MAX_INPUT_BYTES + 1) } });
          }
          const mb = new Uint8Array(1024 * 1024);
          let sent = 0;
          return new Response(new ReadableStream({
            pull(controller) {
              if (sent > 70) { controller.close(); return; }
              sent++;
              streamed += mb.byteLength;
              controller.enqueue(mb);
            },
          }), { headers: { 'content-type': 'video/quicktime' } });
        },
      },
    });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(ff.runs).toEqual([]);
    expect(streamed).toBeLessThanOrEqual(motion.MAX_INPUT_BYTES + 2 * 1024 * 1024);
    expect(h.files()).toEqual([]);
    expect((await h.block()).front.live).toEqual([]);
  });

  test('temp files go on every path; the kept file appears only when ffmpeg exited cleanly and wrote an MP4', async () => {
    const h = await house();
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const outcomes = [
      (argv: string[]) => { writeFileSync(argv[argv.length - 1]!, FAKE_MP4.subarray(0, 40)); return { exit: 1, timedOut: false }; },
      (argv: string[]) => { writeFileSync(argv[argv.length - 1]!, FAKE_MP4.subarray(0, 40)); return { exit: null, timedOut: true }; },
      (argv: string[]) => { writeFileSync(argv[argv.length - 1]!, 'not a video at all, just words'); return { exit: 0, timedOut: false }; },
    ];
    for (const outcome of outcomes) {
      const ff = fakeFfmpeg((argv) => outcome(argv));
      const later = Date.now() + outcomes.indexOf(outcome) * 11 * 60_000;
      motion.setMotionDepsForTests({ run: ff.run, now: () => later });
      await h.block();
      await motion.drainMotionForTests(h.db);
      expect(ff.runs.length).toBe(2);
      // Each input was on disk while ffmpeg ran (written whole by the download) and is gone now.
      expect(h.files()).toEqual([]);
      expect((await h.block()).front.live).toEqual([]);
    }
    const ok = fakeFfmpeg((argv) => {
      const input = argv[argv.indexOf('-i') + 1]!;
      const id = /\.([0-9a-f-]{36})\.\d+\.\d+\.in\.tmp$/.exec(input)?.[1];
      // The download is whole on disk before ffmpeg starts; the kept name does not exist yet.
      expect(id && existsSync(input) && readFileSync(input).length > 0 && !existsSync(join(motion.clipDir(), `${id}.mp4`))).toBe(true);
      return undefined;
    });
    const clock = Date.now() + 40 * 60_000;
    motion.setMotionDepsForTests({ run: ok.run, now: () => clock });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(h.files()).toEqual([`${h.liveA.id}.mp4`, `${h.liveB.id}.mp4`].sort());
  });

  test('the real run kills ffmpeg at its deadline', async () => {
    const started = performance.now();
    const result = await motion.spawnRun(['sleep', '5'], 150);
    expect(result).toEqual({ exit: null, timedOut: true });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(await motion.spawnRun(['true'], 5000)).toEqual({ exit: 0, timedOut: false });
  });
});

describe('ISC-113 and ISC-51: the motion read', () => {
  async function ready() {
    const h = await house();
    motion.setMotionDepsForTests({ run: fakeFfmpeg().run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect((await h.block()).front.live).toHaveLength(2);
    return h;
  }

  test('a ready clip, to the wall\'s network: video/mp4 with a length, and a Range answered with 206', async () => {
    const h = await ready();
    const path = `${WALL}/motion/${h.liveA.id}`;
    const whole = await h.wall(path);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('video/mp4');
    expect(whole.headers.get('content-length')).toBe(String(FAKE_MP4.length));
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('cache-control')).toBe('private, max-age=300');
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(FAKE_MP4);

    const part = await h.wall(path, HOUSE, { headers: { range: 'bytes=0-9' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-9/${FAKE_MP4.length}`);
    expect(part.headers.get('content-length')).toBe('10');
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(FAKE_MP4.subarray(0, 10));

    const open = await h.wall(path, HOUSE, { headers: { range: 'bytes=100-' } });
    expect(open.status).toBe(206);
    expect(open.headers.get('content-range')).toBe(`bytes 100-${FAKE_MP4.length - 1}/${FAKE_MP4.length}`);
    expect(new Uint8Array(await open.arrayBuffer())).toEqual(FAKE_MP4.subarray(100));

    const tail = await h.wall(path, HOUSE, { headers: { range: 'bytes=-16' } });
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(FAKE_MP4.subarray(FAKE_MP4.length - 16));

    const beyond = await h.wall(path, HOUSE, { headers: { range: `bytes=${FAKE_MP4.length}-` } });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe(`bytes */${FAKE_MP4.length}`);
  });

  test('every other id, method or caller gets the wall\'s usual 404, exactly as an unknown route does', async () => {
    const h = await ready();
    const unknown = await h.wall(`${WALL}/no-such-route`);
    const before = { status: unknown.status, body: await unknown.text() };
    expect(before.status).toBe(404);
    const path = `${WALL}/motion/${h.liveA.id}`;
    const refused: Array<[string, Promise<Response>]> = [
      ['POST', h.wall(path, HOUSE, { method: 'POST' })],
      ['PUT', h.wall(path, HOUSE, { method: 'PUT' })],
      ['DELETE', h.wall(path, HOUSE, { method: 'DELETE' })],
      ['outside the nets', h.wall(path, '192.168.1.1')],
      ['the public door', h.wall(path, HOUSE, { headers: { 'cf-connecting-ip': '203.0.113.9' } })],
      ['a still slide, no clip', h.wall(`${WALL}/motion/${h.still.id}`)],
      ['a photo not in the slides', h.wall(`${WALL}/motion/${h.lib.y12.id}`)],
      ['the moving half\'s own id', h.wall(`${WALL}/motion/${h.halfA.id}`)],
      ['not an id', h.wall(`${WALL}/motion/not-a-uuid`)],
      ['a path below it', h.wall(`${path}/x`)],
    ];
    for (const [what, answer] of refused) {
      const res = await answer;
      expect(res.status, what).toBe(404);
      if (res.status === 404 && what !== 'the public door') expect(await res.text(), what).toBe(before.body);
    }
    // A clip left on disk for a photo no longer in the slides is not served.
    writeFileSync(join(motion.clipDir(), `${h.lib.y12.id}.mp4`), FAKE_MP4);
    expect((await h.wall(`${WALL}/motion/${h.lib.y12.id}`)).status).toBe(404);
  });

  test('closed while BURROW_WALL_NETS is unset', async () => {
    const h = await house({ nets: null });
    motion.setMotionDepsForTests({ run: fakeFfmpeg().run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect(h.files()).toHaveLength(2);
    expect((await h.wall(`${WALL}/motion/${h.liveA.id}`)).status).toBe(404);
  });

  test('a photo the library has since hidden is not served, though its clip is on disk', async () => {
    const h = await ready();
    expect((await h.wall(`${WALL}/motion/${h.liveA.id}`)).status).toBe(200);
    Object.assign(h.liveA, { isArchived: true });
    // The preview's remembered answer lasts five minutes; a fresh house asks again.
    const { forgetVerdicts } = await import('../server/modules/pensieve/bytes.ts');
    forgetVerdicts(h.db);
    expect((await h.wall(`${WALL}/motion/${h.liveA.id}`)).status).toBe(404);
    expect((await h.wall(h.src(h.liveA.id))).status).toBe(404);
  });
});

describe('a page server\'s motion read', () => {
  test('a page server whose sync drops the clip while its photo is being checked serves nothing, though primary did not change', async () => {
    const h = await house();
    process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
    const KEY2 = 'pensieve-SECOND-key-motion-4b1c';
    const lib2 = library(localToday());
    const half2: FakeAsset = { id: uid(), type: 'VIDEO', ...at(shiftDay(`2019${localToday().slice(4)}`, 40)), visibility: 'hidden', duration: '0:00:02.00000' };
    const live2 = lib2.y24[1]!;
    Object.assign(live2, { livePhotoVideoId: half2.id });
    lib2.assets.push(half2);
    let during: (() => void) | null = null;
    const fake2 = fakeImmich({
      key: KEY2,
      assets: lib2.assets,
      fail: (path) => {
        if (path === `/api/assets/${live2.id}` && during) { const act = during; during = null; act(); }
        return null;
      },
    });
    cleanups.push(fake2.stop);
    const { addServer } = await import('../server/modules/pensieve/servers.ts');
    const { forgetVerdicts } = await import('../server/modules/pensieve/bytes.ts');
    expect(await addServer(h.db, { name: 'Grandma', url: fake2.url, key: KEY2 }, (h.db.query<{ id: string }, []>('SELECT id FROM users LIMIT 1').get())!.id)).toBe('s2');
    expect((await syncPensieve(h.db)).result).toBe('synced');
    // primary holds the newest sync, so the merged as-of is primary's.
    h.db.query("UPDATE pensieve_sync SET as_of = ? WHERE server = 's2' AND kind = 'today'").run(new Date(Date.now() - 60_000).toISOString());
    motion.setMotionDepsForTests({ run: fakeFfmpeg().run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    const live = (await h.block()).front.live as { motion: string }[];
    const path = `${WALL}/motion/s2/${live2.id}`;
    expect(live.map((entry) => entry.motion)).toContain(path);
    expect((await h.wall(path)).status).toBe(200);
    // s2 syncs while its photo is asked about: its new set holds no years, so the clip has left the slides.
    forgetVerdicts(h.db);
    during = () => {
      const row = h.db.query<{ payload: string }, []>("SELECT payload FROM pensieve_sync WHERE server = 's2' AND kind = 'today'").get()!;
      const payload = JSON.parse(row.payload);
      h.db.query("UPDATE pensieve_sync SET payload = ?, as_of = ? WHERE server = 's2' AND kind = 'today'")
        .run(JSON.stringify({ ...payload, years: [] }), new Date(Date.now() - 30_000).toISOString());
    };
    expect((await h.wall(path)).status).toBe(404);
    expect(during).toBeNull();
  });
});

describe('Daily Burrow Live-Photo pool and pre-warm (ISC-1, ISC-2, ISC-3, ISC-4, ISC-8)', () => {
  async function customHouse(assets: FakeAsset[], opts: { autoSync?: boolean } = {}) {
    const fake = fakeImmich({ key: KEY, assets });
    cleanups.push(fake.stop);
    const cache = mkdtempSync(join(tmpdir(), 'motion-live-pool-'));
    cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
    isolateEnv({
      BURROW_PENSIEVE_CACHE: cache,
      BURROW_IMMICH_URL: fake.url,
      BURROW_IMMICH_KEY: KEY,
      BURROW_WALL_NETS: NETS,
      BURROW_FFMPEG: '/fake/bin/ffmpeg',
    });
    const app = createApp(':memory:');
    cleanups.push(async () => {
      stopPensieve(app.db);
      await motion.drainMotionForTests(app.db);
      app.db.close();
    });
    seedUsers(app.db);
    if (opts.autoSync !== false) expect((await syncPensieve(app.db)).result).toBe('synced');
    const wall = (path: string, ip = HOUSE, init: { method?: string; headers?: Record<string, string> } = {}) =>
      app.fetch(new Request(`http://burrow.local${path}`, { method: init.method ?? 'GET', headers: { host: 'burrow.local', ...(init.headers ?? {}) } }), ip);
    const block = async () => (await (await wall('/api/panel')).json()).blocks.pensieve;
    const src = (id: string) => `${WALL}/asset/primary/${id}/preview`;
    return { app, db: app.db, wall, block, src, fake, cache };
  }

  const withLive = (base: FakeAsset, videoId: string): FakeAsset => Object.assign(base, { livePhotoVideoId: videoId });

  test('Live Photos ranked behind >3 (and >12) named stills are dealt by liveSlidesView, encoded into front.live with slide metadata, and served only to BURROW_WALL_NETS', async () => {
    const today = localToday();
    const y24 = `2024${today.slice(4)}`;
    const away = shiftDay(`2019${today.slice(4)}`, 40);
    const maya = { id: uid(), name: 'Maya Reed' };
    const leo = { id: uid(), name: 'Leo Reed' };
    // 13 named stills with 2 people so they outrank the 1-person Live Photos in rankYear (top 12) and slidesView (top 3).
    const stills: FakeAsset[] = Array.from({ length: 13 }, (_, i) => ({
      id: uid(), type: 'IMAGE', ...at(y24, 9 + Math.floor(i / 4)),
      people: [maya, leo], exifInfo: { city: 'Oak Valley' },
    }));
    const half1: FakeAsset = { id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' };
    const half2: FakeAsset = { id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' };
    const live1 = withLive({
      id: uid(), type: 'IMAGE', ...at(y24, 15),
      people: [maya], exifInfo: { city: 'Oak Valley' },
    }, half1.id);
    const live2 = withLive({
      id: uid(), type: 'IMAGE', ...at(y24, 16),
      people: [leo], exifInfo: { city: 'Pine Ridge' },
    }, half2.id);
    const h = await customHouse([...stills, live1, live2, half1, half2]);

    // slidesView holds the 3 top stills, never the lower-ranked Live Photos.
    const base = slidesView(h.db);
    expect(base.slides).toHaveLength(3);
    expect(base.ids.has(`primary:${live1.id}`)).toBe(false);
    expect(base.ids.has(`primary:${live2.id}`)).toBe(false);

    // liveSlidesView finds both Live Photos.
    const liveView = liveSlidesView(h.db);
    expect(liveView.slides.map((s) => s.src)).toEqual([h.src(live1.id), h.src(live2.id)]);

    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    await h.block();
    await motion.drainMotionForTests(h.db);

    // front.live carries { src, motion, slide } for Live Photos outside slidesView.
    const panel = await h.block();
    expect(panel.front.live).toEqual([
      {
        src: h.src(live1.id),
        motion: `${WALL}/motion/${live1.id}`,
        slide: { year: 2024, ago: liveView.slides[0]!.ago, people: ['Maya'], place: 'Oak Valley', src: h.src(live1.id) },
      },
      {
        src: h.src(live2.id),
        motion: `${WALL}/motion/${live2.id}`,
        slide: { year: 2024, ago: liveView.slides[1]!.ago, people: ['Leo'], place: 'Pine Ridge', src: h.src(live2.id) },
      },
    ]);

    // Inside BURROW_WALL_NETS: /asset/:id/preview, /asset/:id/thumb, /motion/:id, and /memories all succeed.
    expect((await h.wall(`${WALL}/asset/${live1.id}/preview`, HOUSE)).status).toBe(200);
    expect((await h.wall(`${WALL}/asset/${live1.id}/thumb`, HOUSE)).status).toBe(200);
    expect((await h.wall(`${WALL}/motion/${live1.id}`, HOUSE)).status).toBe(200);
    const memRes = await h.wall(`${WALL}/memories`, HOUSE);
    expect(memRes.status).toBe(200);
    const mem = await memRes.json();
    const memIds = mem.years.flatMap((y: { items: Array<{ id: string }> }) => y.items.map((item) => item.id));
    expect(memIds).toContain(live1.id);
    expect(memIds).toContain(live2.id);

    // Outside BURROW_WALL_NETS, with missing ip, and through the public door (cf-connecting-ip): 404 for preview, thumb, and motion,
    // and panelFront fails closed ([]) so extra slide metadata never leaves BURROW_WALL_NETS.
    expect(front.panelFront({ db: h.db, userId: '', today: new Date() })!.live).toEqual([]);
    const studioPanel = (await (await h.wall('/api/panel', '192.168.1.1')).json()).blocks.pensieve;
    expect(studioPanel.front.live).toEqual([]);
    expect((await h.wall(`${WALL}/asset/${live1.id}/preview`, '192.168.1.1')).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/${live1.id}/thumb`, '192.168.1.1')).status).toBe(404);
    expect((await h.wall(`${WALL}/motion/${live1.id}`, '192.168.1.1')).status).toBe(404);
    expect((await h.wall(`${WALL}/asset/${live1.id}/preview`, HOUSE, { headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(404);
    expect((await h.wall(`${WALL}/motion/${live1.id}`, HOUSE, { headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(404);
  });

  test('C41 on liveSlidesView: named Live Photos win over unnamed, and named stills never hide unnamed Live Photos', async () => {
    const today = localToday();
    const y24 = `2024${today.slice(4)}`;
    const y22 = `2022${today.slice(4)}`;
    const away = shiftDay(`2019${today.slice(4)}`, 40);
    const nora = { id: uid(), name: 'Nora Reed' };
    const halfA: FakeAsset = { id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' };
    const halfB: FakeAsset = { id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' };

    // Case 1: Named Live Photo wins over unnamed Live Photo.
    const namedLive = withLive({ id: uid(), type: 'IMAGE', ...at(y24, 10), people: [nora] }, halfA.id);
    const unnamedLive = withLive({ id: uid(), type: 'IMAGE', ...at(y22, 10), people: [] }, halfB.id);
    const h1 = await customHouse([namedLive, unnamedLive, halfA, halfB]);
    expect(liveSlidesView(h1.db).slides.map((s) => s.src)).toEqual([h1.src(namedLive.id)]);

    // Case 2: Named stills exist, but all Live Photos are unnamed -> falls back to unnamed Live Photos.
    const namedStill: FakeAsset = { id: uid(), type: 'IMAGE', ...at(y24, 9), people: [nora] };
    const unnamedLive1 = withLive({ id: uid(), type: 'IMAGE', ...at(y24, 11), people: [] }, halfA.id);
    const unnamedLive2 = withLive({ id: uid(), type: 'IMAGE', ...at(y22, 11), people: [] }, halfB.id);
    const h2 = await customHouse([namedStill, unnamedLive1, unnamedLive2, halfA, halfB]);
    expect(slidesView(h2.db).slides.map((s) => s.src)).toEqual([h2.src(namedStill.id)]);
    expect(liveSlidesView(h2.db).slides.map((s) => s.src)).toEqual([h2.src(unnamedLive1.id), h2.src(unnamedLive2.id)]);
  });

  test('single-year depth: a day with 5 Live Photos in a single year deals all 5 without a 3-per-year cap', async () => {
    const today = localToday();
    const y24 = `2024${today.slice(4)}`;
    const away = shiftDay(`2019${today.slice(4)}`, 40);
    const eli = { id: uid(), name: 'Eli Reed' };
    const halves: FakeAsset[] = Array.from({ length: 5 }, () => ({
      id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000',
    }));
    const lives: FakeAsset[] = halves.map((half, i) => withLive({
      id: uid(), type: 'IMAGE', ...at(y24, 10 + i), people: [eli],
    }, half.id));
    const h = await customHouse([...lives, ...halves]);
    expect(slidesView(h.db).slides).toHaveLength(3);
    const liveView = liveSlidesView(h.db);
    expect(liveView.slides).toHaveLength(5);
    expect(liveView.slides.map((s) => s.src)).toEqual(lives.map((l) => h.src(l.id)));

    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    await h.block();
    await motion.drainMotionForTests(h.db);
    expect((await h.block()).front.live).toHaveLength(5);
  });

  test('startPensieve pre-warms Live Photo clips right after background sync without waiting for /api/panel', async () => {
    const today = localToday();
    const y24 = `2024${today.slice(4)}`;
    const away = shiftDay(`2019${today.slice(4)}`, 40);
    const maya = { id: uid(), name: 'Maya Reed' };
    const half: FakeAsset = { id: uid(), type: 'VIDEO', ...at(away), visibility: 'hidden', duration: '0:00:02.00000' };
    const live = withLive({ id: uid(), type: 'IMAGE', ...at(y24, 12), people: [maya] }, half.id);
    const h = await customHouse([live, half], { autoSync: false });
    const ff = fakeFfmpeg();
    motion.setMotionDepsForTests({ run: ff.run });
    const log = spyOn(console, 'log').mockImplementation(() => {});
    cleanups.push(() => log.mockRestore());

    startPensieve(h.db);
    // Await the in-flight sync kicked off by startPensieve, then flush microtasks so its .then calls motionLive.
    expect((await syncPensieve(h.db)).result).toBe('synced');
    for (let i = 0; i < 20 && !motion.motionRunningForTests(h.db) && ff.runs.length === 0; i++) await Bun.sleep(5);
    await motion.drainMotionForTests(h.db);

    expect(ff.runs).toHaveLength(1);
    expect(existsSync(join(motion.clipDir(), `${live.id}.mp4`))).toBe(true);
    // The very first /api/panel read already sees the ready clip.
    expect((await h.block()).front.live).toEqual([{ src: h.src(live.id), motion: `${WALL}/motion/${live.id}` }]);
  });
});

const realFfmpeg = Bun.which('ffmpeg');
const realProbe = Bun.which('ffprobe');

describe('a real ffmpeg, when this machine has one', () => {
  test.skipIf(!realFfmpeg || !realProbe)('a generated 2400-wide clip with a sound track becomes 1920-wide H.264 yuv420p, no audio, index first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'motion-real-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const input = join(dir, 'in.mov');
    const made = Bun.spawnSync([realFfmpeg!, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=2400x1800:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-c:a', 'pcm_s16le', '-f', 'mov', input], { timeout: 60_000 });
    expect(made.exitCode).toBe(0);
    const output = join(dir, 'out.tmp');
    const result = await motion.spawnRun(motion.ffmpegArgs(realFfmpeg!, input, output), 60_000);
    expect(result).toEqual({ exit: 0, timedOut: false });
    const probe = Bun.spawnSync([realProbe!, '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt,width,height', '-of', 'json', output], { timeout: 30_000 });
    const streams = JSON.parse(probe.stdout.toString()).streams as { codec_type: string; codec_name: string; pix_fmt?: string; width?: number; height?: number }[];
    expect(streams).toEqual([{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1440 }]);
    // faststart: the moov box comes before mdat at the top level.
    const bytes = readFileSync(output);
    const boxes: string[] = [];
    for (let at = 0; at + 8 <= bytes.length;) {
      const size = bytes.readUInt32BE(at);
      boxes.push(bytes.toString('latin1', at + 4, at + 8));
      if (size < 8) break;
      at += size;
    }
    expect(boxes[0]).toBe('ftyp');
    expect(boxes.indexOf('moov')).toBeGreaterThan(-1);
    expect(boxes.indexOf('moov')).toBeLessThan(boxes.indexOf('mdat'));
  }, 120_000);

  test.skipIf(!realFfmpeg || !realProbe)('ISC-41: a 3-second, 90-frame moving half becomes one clip that plays forward then back, 178 frames, so the loop never jumps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'motion-loop-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const input = join(dir, 'in.mov');
    const made = Bun.spawnSync([realFfmpeg!, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', '-f', 'mov', input], { timeout: 60_000 });
    expect(made.exitCode).toBe(0);
    const output = join(dir, 'out.tmp');
    expect(await motion.spawnRun(motion.ffmpegArgs(realFfmpeg!, input, output), 60_000)).toEqual({ exit: 0, timedOut: false });
    const frames = (file: string) => {
      const probe = Bun.spawnSync([realProbe!, '-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file], { timeout: 30_000 });
      return Number(probe.stdout.toString().trim());
    };
    // 0..89 forward, then 88..1 back: neither the turn nor the wrap to frame 0 shows a frame twice.
    expect(frames(input)).toBe(90);
    expect(frames(output)).toBe(178);
    // The turn mirrors: frame 89 + k matches frame 89 - k (by a coarse luma signature, past the encoder's noise).
    const sig = (n: number) => {
      const raw = Bun.spawnSync([realFfmpeg!, '-v', 'error', '-i', output, '-vf', `select=eq(n\\,${n}),scale=8:6`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { timeout: 30_000 }).stdout;
      return [...raw];
    };
    const near = (a: number[], b: number[]) => a.length === 48 && a.every((v, i) => Math.abs(v - b[i]!) <= 6);
    expect(near(sig(88), sig(90))).toBe(true);
    expect(near(sig(1), sig(177))).toBe(true);
    // And it is really moving: the far ends of the turn differ.
    expect(near(sig(0), sig(89))).toBe(false);
  }, 120_000);

  test.skipIf(!realFfmpeg || !realProbe)('a portrait 4K 60fps clip is capped within 1920x1440 (even dimensions) at 30fps before reverse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'motion-portrait-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const input = join(dir, 'in.mov');
    const made = Bun.spawnSync([realFfmpeg!, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=2160x3840:rate=60', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', '-f', 'mov', input], { timeout: 60_000 });
    expect(made.exitCode).toBe(0);
    const output = join(dir, 'out.tmp');
    const result = await motion.spawnRun(motion.ffmpegArgs(realFfmpeg!, input, output), 60_000);
    expect(result).toEqual({ exit: 0, timedOut: false });
    const probe = Bun.spawnSync([realProbe!, '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames', '-of', 'json', output], { timeout: 30_000 });
    const streams = JSON.parse(probe.stdout.toString()).streams as { codec_type: string; codec_name: string; pix_fmt?: string; width?: number; height?: number; r_frame_rate?: string; nb_read_frames?: string }[];
    expect(streams).toHaveLength(1);
    const video = streams[0]!;
    expect(video.codec_type).toBe('video');
    expect(video.codec_name).toBe('h264');
    expect(video.pix_fmt).toBe('yuv420p');
    expect(video.width).toBe(810);
    expect(video.height).toBe(1440);
    expect(video.width! % 2).toBe(0);
    expect(video.height! % 2).toBe(0);
    expect(video.r_frame_rate).toBe('30/1');
    // 1 second @ 30fps = 30 frames forward + 28 reversed interior frames = 58 frames (never 60fps * 2).
    expect(Number(video.nb_read_frames)).toBe(58);
  }, 120_000);
});
