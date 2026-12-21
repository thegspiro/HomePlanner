/**
 * THE MOVING HALF OF A LIVE PHOTO: lane F's file (run ISA
 * wall-kit F5, ISC-41, ISC-50, ISC-113, ISC-129, ISC-162).
 *
 * A Live Photo in the library carries `livePhotoVideoId`: a two-second HEVC
 * `.mov` with a sound track. The kitchen wall's Pi cannot decode HEVC, so the
 * Burrow makes each moving half ONCE into a silent H.264 MP4 and keeps it on
 * disk (ISC-162). The clip is made to loop with no seam (ISC-41, Alex
 * 2026-11-24: "a continuous loop, just like Harry Potter"): the moving half
 * plays forward, then backward, so its last frame is next to its first and the
 * wall's `loop` never jumps:
 *
 *   - Only for a photo in today's wall slides (`slidesView`), the photos the
 *     wall already shows. Asking the panel is what starts the making: the
 *     Daily Burrow's `front.live` (`motionLive`) lists the slides whose clip is
 *     ready and queues the rest. A panel read never waits for the library or
 *     for ffmpeg; one worker per database makes one clip at a time.
 *   - A photo with no moving half is remembered as still for the house day; a
 *     failed make is tried again no sooner than ten minutes later.
 *   - Dormant with no `BURROW_FFMPEG` named or no library configured: `live`
 *     is empty, nothing is made, and one line says so at most.
 *
 * Nothing served can make sound (ISC-50): ffmpeg keeps only the first video
 * stream and drops audio (`-an`), subtitles, data and metadata (the iPhone's
 * location included). Its arguments are an array handed to a spawn with no
 * shell; the moving half is refused over 64 MB; the download and the run each
 * have a deadline; temp files are removed on every path, and the kept file
 * appears by rename only once ffmpeg exited cleanly and the result begins as
 * an MP4 does.
 *
 * Clips live in `<BURROW_PENSIEVE_CACHE>/motion-loop/<asset uuid>.mp4` for the
 * `.env` server (`primary`) and `motion-loop/<server>-<asset uuid>.mp4` for a
 * page server, each made from its own server alone, beside the picture cache
 * (whose start-up sweep deletes only its own names). They are a cache: no
 * table, no export; a clip whose photo is no longer in today's slides is
 * deleted by the worker's next prune, at most every ten minutes.
 * The forward-only clips of 2026-11-23 sat in `motion/`; the prune deletes
 * that folder's clip and temp names (and only those), so each is made again.
 *
 * The wall's read (ISC-113, ISC-51): GET `/motion/<uuid>` (primary's) or
 * `/motion/<server>/<uuid>` under the panel,
 * answered only to a source address inside `BURROW_WALL_NETS` (unset =
 * closed), never to a request carrying `cf-connecting-ip`, only for an id in
 * today's slides with a ready clip that the wall may still show as a photo
 * (the preview's own visibility answer). Every other request is passed on, so
 * it ends in the same 404 as before. It honours a single byte Range with 206.
 */

import { existsSync, mkdirSync, openSync, readdirSync, readSync, closeSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { DB, Migration } from '../../db.ts';
import { inNets } from '../../lib/nets.ts';
import type { PanelApiCtx } from '../../module.ts';
import { dayOf, tz } from '../calendar/time.ts';
import { wallShowsPhoto } from './bytes.ts';
import { cacheDir } from './cache.ts';
import { assetInfo, videoPlayback } from './immich.ts';
import { itemRef, uuid, visible } from './items.ts';
import { PAGE_SERVER_ID, SERVER_ID } from './server-id.ts';
import { PRIMARY_SERVER, registeredIds, serverById, serverParam } from './servers.ts';
import { onPensieveSynced } from './sync.ts';
import { bothSlidesView, MAX_SLIDES, type PensieveSlide } from './view.ts';
import { demoMotionPath, isPensieveDemo } from '../../demo/index.ts';

export type MotionLiveEntry = { src: string; motion: string; slide?: PensieveSlide };

export const READY: boolean = true;

/** The kept clips are files under the picture cache, so no table. */
export const MIGRATIONS: Migration[] = [];

const WALL_MOUNT = '/api/panel/m/pensieve';
/** The largest moving half the Burrow will take in (measured: about 3 MB). */
export const MAX_INPUT_BYTES = 64 * 1024 * 1024;
/** How long the library has to give the asset's info and the whole moving half. */
export const FETCH_MS = 60_000;
/** How long ffmpeg has for one clip (measured: about two seconds of video). */
export const FFMPEG_MS = 120_000;
/** A failed make is tried again no sooner than this. */
export const RETRY_MS = 10 * 60_000;
/** At most this many kept clips and bytes stay in `motion-loop/` at once. */
export const MAX_CACHE_CLIPS = 32;
export const MAX_CACHE_BYTES = 256 * 1024 * 1024;
/** How often the worker deletes clips that left today's slides. */
const PRUNE_MS = 10 * 60_000;
/** How long a browser may keep a clip: the wall's photo rule, five minutes at most. */
const BROWSER_MAX_AGE_S = 300;

/** The library calls the maker needs: an asset's info, and a video's bytes, each of the server the photo is on. */
export type MotionLibrary = {
  info(id: string, signal: AbortSignal, server: string): Promise<unknown | null>;
  playback(videoId: string, signal: AbortSignal, server: string): Promise<Response>;
};

/** One ffmpeg run: argv[0] is the binary; no shell. `exit` is null when it was killed. */
export type FfmpegRun = (argv: string[], timeoutMs: number) => Promise<{ exit: number | null; timedOut: boolean }>;

type Deps = { library?: MotionLibrary; run?: FfmpegRun; now?: () => number; maxCacheClips?: number; maxCacheBytes?: number };
let deps: Deps = {};

/** Tests only: a fake library, a fake ffmpeg, a clock. `undefined` restores the real ones. */
export function setMotionDepsForTests(next?: Deps): void {
  deps = next ?? {};
}

/** The real library: each call asks the server the photo is on, while it is registered, and no other. */
function immichLibrary(db: DB): MotionLibrary {
  const server = async (id: string) => {
    const cfg = await serverById(db, id);
    if (!cfg) throw new MotionError('the library is not configured');
    return cfg;
  };
  return {
    async info(id, signal, from) {
      return assetInfo(await server(from), id, signal);
    },
    async playback(videoId, signal, from) {
      return videoPlayback(await server(from), videoId, null, signal);
    },
  };
}

/** The real run: `Bun.spawn` of an argument array, killed at its deadline. */
export const spawnRun: FfmpegRun = async (argv, timeoutMs) => {
  const proc = Bun.spawn(argv, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill('SIGKILL'); }, timeoutMs);
  try {
    const exit = await proc.exited;
    return { exit: timedOut ? null : exit, timedOut };
  } finally {
    clearTimeout(timer);
  }
};

class MotionError extends Error {}

const clock = () => (deps.now ?? Date.now)();

function ffmpegBin(): string | null {
  const named = (process.env.BURROW_FFMPEG ?? '').trim();
  return named || null;
}

/** On only when ffmpeg is named and the house has a server to read: the `.env` one or a page server whose key works. */
function enabled(db: DB): boolean {
  return ffmpegBin() !== null && registeredIds(db).length > 0;
}

/** How much of the moving half is read: a Live Photo is about three seconds, and `reverse` holds every frame in memory. */
export const INPUT_SECONDS = 4;

/**
 * ffmpeg's arguments for one clip, as an array (ISC-50): the first video
 * stream only, no audio, subtitles, data or metadata; at most INPUT_SECONDS of
 * it read; played forward then backward (ISC-41), the backward half without
 * the last frame or the first, so neither the turn nor the loop's wrap shows
 * a frame twice (up to 30 fps); H.264 High, yuv420p, fitting within 1920x1440
 * (even dimensions, aspect kept); index up front (faststart); at most fifteen
 * seconds; never overwrites a file.
 */
export function ffmpegArgs(bin: string, input: string, output: string): string[] {
  return [
    bin, '-hide_banner', '-nostdin', '-loglevel', 'error', '-n',
    '-t', String(INPUT_SECONDS), '-i', input,
    '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-t', '15',
    '-vf', `fps=30,${SCALE},split[forward][back];[back]trim=start_frame=1,setpts=PTS-STARTPTS,reverse,trim=start_frame=1,setpts=PTS-STARTPTS[backward];[forward][backward]concat=n=2:v=1:a=0`,
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '20', '-threads', '2',
    '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

const SCALE = "scale='trunc(min(1920,min(iw,1440*iw/ih))/2)*2':-2";

export function clipDir(): string {
  return join(cacheDir(), 'motion-loop');
}

/** Where the forward-only clips of 2026-11-23 were kept; the prune empties it of this file's names. */
export function oldClipDir(): string {
  return join(cacheDir(), 'motion');
}

/** One photo on one server: `ref` is `server:uuid` (`itemRef`), the key every set and map here uses. */
type Clip = { server: string; id: string; ref: string };

function clipOf(server: string, id: string): Clip {
  return { server, id, ref: itemRef(server, id) };
}

/** A clip's file name without `.mp4`: primary keeps the bare uuid it always had; another server's is `<server>-<uuid>`. */
function clipStem(clip: Clip): string {
  return clip.server === PRIMARY_SERVER ? clip.id : `${clip.server}-${clip.id}`;
}

function clipPath(clip: Clip): string {
  return join(clipDir(), `${clipStem(clip)}.mp4`);
}

/** The wall's address for a clip: `/motion/<uuid>` for primary, as it always was; `/motion/<server>/<uuid>` for another. */
function motionSrc(clip: Clip): string {
  return clip.server === PRIMARY_SERVER ? `${WALL_MOUNT}/motion/${clip.id}` : `${WALL_MOUNT}/motion/${clip.server}/${clip.id}`;
}

const CLIP = new RegExp(`^(?:(${PAGE_SERVER_ID})-)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.mp4$`);
const TEMP = new RegExp(`^\\.(?:${PAGE_SERVER_ID}-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.\\d+\\.\\d+\\.(in|out)\\.tmp$`);
/** A slide's preview address, either form: `/asset/<uuid>/preview` (primary) or `/asset/<server>/<uuid>/preview`. */
const SLIDE_SRC = new RegExp(`^/api/panel/m/pensieve/asset/(?:(${SERVER_ID})/)?([0-9a-f-]{36})/preview$`);

/** The photo a slide shows, or null. */
function slideClip(src: string): Clip | null {
  const match = SLIDE_SRC.exec(src);
  const id = uuid(match?.[2]);
  return match && id ? clipOf(match[1] ?? PRIMARY_SERVER, id) : null;
}

/** The photo a clip file holds, or null for a name this file does not write. */
function fileClip(name: string): Clip | null {
  const match = CLIP.exec(name);
  return match ? clipOf(match[1] ?? PRIMARY_SERVER, match[2]!) : null;
}

function clipOfRef(ref: string): Clip {
  const at = ref.indexOf(':');
  return clipOf(ref.slice(0, at), ref.slice(at + 1));
}

/** Every key below is a `server:uuid` ref. */
type State = {
  queue: Set<string>;
  /** No moving half: the house day it was learned. */
  still: Map<string, string>;
  /** When a make last failed. */
  failed: Map<string, number>;
  /** Active slide clips evicted for cache budget in the current `asOf` set, so polling does not thrash. */
  budgetDropped: Set<string>;
  budgetDroppedFor: string | null;
  running?: Promise<void>;
  prunedAt: number;
};
const states = new WeakMap<DB, State>();
let dormantSaid = false;

function stateOf(db: DB): State {
  let state = states.get(db);
  if (!state) {
    state = {
      queue: new Set(),
      still: new Map(),
      failed: new Map(),
      budgetDropped: new Set(),
      budgetDroppedFor: null,
      prunedAt: Number.NEGATIVE_INFINITY,
    };
    states.set(db, state);
  }
  return state;
}

const houseDay = () => dayOf(clock(), tz());

type MotionCandidates = {
  asOf: string | null;
  budgetKey: string;
  slides: PensieveSlide[];
  /** `server:uuid` refs. */
  ids: Set<string>;
  baseIds: Set<string>;
};

function motionCandidates(db: DB): MotionCandidates {
  const { asOf, live, base } = bothSlidesView(db);
  const hasNamedLive = live.slides.some((slide) => slide.people.length > 0);
  const slides: PensieveSlide[] = [...live.slides];
  const ids = new Set<string>(live.ids);
  for (const slide of base.slides) {
    const clip = slideClip(slide.src);
    if (!clip || ids.has(clip.ref)) continue;
    if (hasNamedLive && slide.people.length === 0) continue;
    slides.push(slide);
    ids.add(clip.ref);
  }
  const budgetKey = asOf === null ? '' : `${houseDay()}:${slides.map((slide) => slide.src).join('|')}`;
  return { asOf, budgetKey, slides, ids, baseIds: base.ids };
}

/**
 * The Daily Burrow's `live`: today's Live Photo slides whose clip is ready, in
 * priority order. Queues the others and wakes the worker; never waits for it.
 */
export function motionLive(db: DB): MotionLiveEntry[] {
  if (isPensieveDemo(db)) {
    const view = motionCandidates(db);
    const live: MotionLiveEntry[] = [];
    for (const slide of view.slides) {
      const clip = slideClip(slide.src);
      if (!clip || !demoMotionPath(clip.id)) continue;
      live.push(view.baseIds.has(clip.ref)
        ? { src: slide.src, motion: motionSrc(clip) }
        : { src: slide.src, motion: motionSrc(clip), slide });
    }
    return live;
  }
  if (!enabled(db)) {
    if (!dormantSaid && registeredIds(db).length > 0) {
      dormantSaid = true;
      console.info('[pensieve] Live Photo motion is off: BURROW_FFMPEG names no ffmpeg');
    }
    return [];
  }
  const state = stateOf(db);
  const today = houseDay();
  const now = clock();
  const view = motionCandidates(db);
  if (state.budgetDroppedFor !== view.budgetKey) {
    state.budgetDropped.clear();
    state.budgetDroppedFor = view.budgetKey;
  }
  const live: MotionLiveEntry[] = [];
  for (const slide of view.slides) {
    const clip = slideClip(slide.src);
    if (!clip) continue;
    const id = clip.ref;
    if (existsSync(clipPath(clip))) {
      if (live.length < MAX_SLIDES) {
        live.push(view.baseIds.has(id)
          ? { src: slide.src, motion: motionSrc(clip) }
          : { src: slide.src, motion: motionSrc(clip), slide });
      }
      continue;
    }
    if (state.still.get(id) === today) continue;
    if (state.budgetDropped.has(id)) continue;
    const failed = state.failed.get(id);
    if (failed !== undefined && now - failed < RETRY_MS) continue;
    state.queue.add(id);
  }
  if (state.queue.size > 0 || now - state.prunedAt >= PRUNE_MS) wake(db, state);
  return live;
}

/** Queue and encode any unencoded Live Photo candidates in the background without returning panel entries. */
export function warmMotion(db: DB): void {
  void motionLive(db);
}

if (READY) onPensieveSynced(warmMotion);

function wake(db: DB, state: State): void {
  if (state.running) return;
  state.running = (async () => {
    await Promise.resolve();
    if (clock() - state.prunedAt >= PRUNE_MS) prune(db, state);
    for (let id = first(state.queue); id; id = first(state.queue)) {
      state.queue.delete(id);
      await makeOne(db, state, id);
    }
  })()
    .catch(() => { console.warn('[pensieve] the Live Photo worker stopped; the next panel read wakes it'); })
    .finally(() => { state.running = undefined; });
}

function first(set: Set<string>): string | undefined {
  for (const value of set) return value;
  return undefined;
}

/** Keep at most MAX_CACHE_CLIPS and MAX_CACHE_BYTES in `motion-loop/`, preserving today's active slides in order first. */
function enforceBudget(dir: string, view: MotionCandidates, state: State): void {
  if (!existsSync(dir)) return;
  const maxClips = deps.maxCacheClips ?? MAX_CACHE_CLIPS;
  const maxBytes = deps.maxCacheBytes ?? MAX_CACHE_BYTES;
  const slideRank = new Map<string, number>();
  view.slides.forEach((slide, index) => {
    const ref = slideClip(slide.src)?.ref;
    if (ref && !slideRank.has(ref)) slideRank.set(ref, index);
  });
  if (state.budgetDroppedFor !== view.budgetKey) {
    state.budgetDropped.clear();
    state.budgetDroppedFor = view.budgetKey;
  }
  const entries: Array<{ id: string; name: string; path: string; size: number; mtimeMs: number; rank: number }> = [];
  for (const name of readdirSync(dir)) {
    const clip = fileClip(name);
    if (!clip) continue;
    const path = join(dir, name);
    try {
      const info = statSync(path);
      entries.push({
        id: clip.ref,
        name,
        path,
        size: info.size,
        mtimeMs: info.mtimeMs,
        rank: slideRank.get(clip.ref) ?? Number.MAX_SAFE_INTEGER,
      });
    } catch {
      // Disappeared concurrently: ignore.
    }
  }
  entries.sort((a, b) => a.rank - b.rank || b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  let kept = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (kept + 1 <= maxClips && bytes + entry.size <= maxBytes) {
      kept += 1;
      bytes += entry.size;
      continue;
    }
    rmSync(entry.path, { force: true });
    if (view.asOf !== null && view.ids.has(entry.id)) state.budgetDropped.add(entry.id);
  }
}

/** Clips whose photo left today's slides, temp files no run is writing, and excess cache entries go. Only names this file writes. */
function prune(db: DB, state: State): void {
  state.prunedAt = clock();
  const view = motionCandidates(db);
  const { asOf, ids } = view;
  const dir = clipDir();
  // No stored set yet (a restart before the first sync): keep within budget only.
  if (asOf === null) {
    enforceBudget(dir, view, state);
    return;
  }
  const old = oldClipDir();
  if (existsSync(old)) {
    for (const name of readdirSync(old)) if (CLIP.test(name) || TEMP.test(name)) rmSync(join(old, name), { force: true });
    if (readdirSync(old).length === 0) rmSync(old, { recursive: true, force: true });
  }
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const clip = fileClip(name);
    if ((clip && !ids.has(clip.ref)) || TEMP.test(name)) rmSync(join(dir, name), { force: true });
  }
  for (const id of state.still.keys()) if (!ids.has(id)) state.still.delete(id);
  for (const id of state.failed.keys()) if (!ids.has(id)) state.failed.delete(id);
  enforceBudget(dir, view, state);
}

/** The moving half's id, or null when the photo has none (or is not one the wall may show). */
function movingHalfOf(info: unknown, id: string): string | null {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  const asset = info as { id?: unknown; type?: unknown; livePhotoVideoId?: unknown };
  if (uuid(asset.id) !== id || asset.type !== 'IMAGE' || !visible(asset)) return null;
  return uuid(asset.livePhotoVideoId);
}

/** `ref` is `server:uuid`: the photo is asked of its own server, and its clip is named for it. */
async function makeOne(db: DB, state: State, ref: string): Promise<void> {
  const clip = clipOfRef(ref);
  const { server, id } = clip;
  const bin = ffmpegBin();
  if (!bin || existsSync(clipPath(clip)) || !motionCandidates(db).ids.has(ref)) return;
  // A panel read during an earlier make may have queued it again: that make's answer still stands.
  if (state.still.get(ref) === houseDay()) return;
  const failedAt = state.failed.get(ref);
  if (failedAt !== undefined && clock() - failedAt < RETRY_MS) return;
  const dir = clipDir();
  const stem = join(dir, `.${clipStem(clip)}.${process.pid}.${clock()}`);
  const input = `${stem}.in.tmp`;
  const output = `${stem}.out.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    const library = deps.library ?? immichLibrary(db);
    const signal = AbortSignal.timeout(FETCH_MS);
    let info: unknown;
    try {
      info = await library.info(id, signal, server);
    } catch {
      throw new MotionError('the library could not be asked for the photo');
    }
    const videoId = movingHalfOf(info, id);
    if (!videoId) {
      state.still.set(ref, houseDay());
      return;
    }
    await download(library, server, videoId, input, signal);
    const result = await (deps.run ?? spawnRun)(ffmpegArgs(bin, input, output), FFMPEG_MS);
    if (result.timedOut) throw new MotionError('ffmpeg ran out of time');
    if (result.exit !== 0) throw new MotionError(`ffmpeg exited ${result.exit}`);
    if (!beginsAsMp4(output)) throw new MotionError('ffmpeg wrote something that is not an MP4');
    renameSync(output, clipPath(clip));
    state.failed.delete(ref);
    enforceBudget(dir, motionCandidates(db), state);
  } catch (error) {
    state.failed.set(ref, clock());
    // No id and no path: what failed, in words, and nothing of the photo.
    const reason = error instanceof MotionError ? error.message : 'the clip could not be written';
    console.warn(`[pensieve] a Live Photo's motion could not be made: ${reason}; trying again in ten minutes`);
  } finally {
    rmSync(input, { force: true });
    rmSync(output, { force: true });
  }
}

/** The moving half onto disk, refused over MAX_INPUT_BYTES whether declared or streamed. */
async function download(library: MotionLibrary, server: string, videoId: string, path: string, signal: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await library.playback(videoId, signal, server);
  } catch {
    throw new MotionError('the library could not be asked for the moving half');
  }
  if (response.status !== 200 || !/^video\//i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => {});
    throw new MotionError(`the library answered ${response.status} for the moving half`);
  }
  if (Number(response.headers.get('content-length') ?? '0') > MAX_INPUT_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new MotionError('the moving half is over 64 MB');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new MotionError('the library sent no moving half');
  const file = await open(path, 'wx');
  let total = 0;
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch {
        throw new MotionError('the library stopped sending the moving half');
      }
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_INPUT_BYTES) {
        await reader.cancel().catch(() => {});
        throw new MotionError('the moving half is over 64 MB');
      }
      await file.write(chunk.value);
    }
  } finally {
    await file.close();
  }
  if (total === 0) throw new MotionError('the library sent an empty moving half');
}

/** An MP4 begins with its `ftyp` box. */
function beginsAsMp4(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const head = new Uint8Array(12);
    if (readSync(fd, head, 0, 12, 0) < 12) return false;
    return String.fromCharCode(...head.subarray(4, 8)) === 'ftyp';
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** One plain byte range: [start, end] inclusive, 'none' to send it whole, 'unsatisfiable' for a 416. */
function rangeOf(header: string | null, size: number): [number, number] | 'none' | 'unsatisfiable' {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!match || (match[1] === '' && match[2] === '')) return 'none';
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'unsatisfiable';
    return [Math.max(0, size - suffix), size - 1];
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size) return 'unsatisfiable';
  if (end < start) return 'none';
  return [start, end];
}

function clipResponse(path: string, range: string | null): Response {
  const file = Bun.file(path);
  const size = file.size;
  const headers: Record<string, string> = {
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'cache-control': `private, max-age=${BROWSER_MAX_AGE_S}`,
    'x-content-type-options': 'nosniff',
  };
  const wanted = rangeOf(range, size);
  if (wanted === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
  }
  if (wanted === 'none') return new Response(file, { status: 200, headers: { ...headers, 'content-length': String(size) } });
  const [start, end] = wanted;
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
  });
}

/** `/motion/<uuid>` (primary's) or `/motion/<server>/<uuid>`. */
const MOTION = /^\/motion\/(?:([^/]+)\/)?([^/]+)$/;

/** The wall's motion read; null passes the request on, so every refusal ends in the wall's usual 404. */
export async function motionPanelApi({ db, req, ip, method, subPath }: PanelApiCtx): Promise<Response | null> {
  const match = MOTION.exec(subPath);
  if (method !== 'GET' || !match) return null;
  if (req.headers.has('cf-connecting-ip')) return null;
  const server = match[1] === undefined ? PRIMARY_SERVER : serverParam(match[1]);
  if (isPensieveDemo(db) && server === PRIMARY_SERVER) {
    const p = demoMotionPath(match[2]!);
    if (p) return clipResponse(p, req.headers.get('range'));
  }
  if (!inNets(ip, process.env.BURROW_WALL_NETS)) return null;
  const id = uuid(match[2]);
  if (!server || !id || !enabled(db)) return null;
  const clip = clipOf(server, id);
  const before = motionCandidates(db);
  if (!before.ids.has(clip.ref)) return null;
  const path = clipPath(clip);
  if (!existsSync(path)) return null;
  if (!(await wallShowsPhoto(db, server, id, req.signal))) return null;
  if (!existsSync(path)) return null;
  // The clip's own server's sync: a page server's set may change while its photo is checked, primary's not.
  const currentAsOf = db.query<{ as_of: string | null }, [string]>("SELECT as_of FROM pensieve_sync WHERE server = ? AND kind = 'today'").get(server)?.as_of ?? null;
  if (currentAsOf !== before.asOf && !motionCandidates(db).ids.has(clip.ref)) return null;
  return clipResponse(path, req.headers.get('range'));
}

/** Tests only: wait until the worker has nothing left to make. */
export async function drainMotionForTests(db: DB): Promise<void> {
  while (states.get(db)?.running) await states.get(db)!.running;
}

/** Tests only: whether a make is running now. */
export function motionRunningForTests(db: DB): boolean {
  return !!states.get(db)?.running;
}

/** Tests only: say the dormant line again. */
export function resetMotionLogForTests(): void {
  dormantSaid = false;
}
