/**
 * THE IMMICH DOOR — the only file in Pensieve that reaches the network (C9).
 *
 * Read-only by construction (C10): every request is a GET, except the two
 * searches Immich only offers as a POST, `/search/metadata` and
 * `/search/smart`. Nothing here can upload, edit, archive, favourite or
 * delete, and the key Alex mints has no write permission either.
 *
 * The key travels in the `x-api-key` header and nowhere else: never in a URL,
 * an error message, a log line, a response or an audit row. Errors name the
 * status and the path, never a body Immich sent back.
 */

import { text, uuid } from './items.ts';

export type ImmichConfig = { base: string; key: string };

/** Read per call so a test can stand a fake Immich up without a fresh process. */
export function immichConfig(): ImmichConfig | null {
  const url = (process.env.BURROW_IMMICH_URL ?? '').trim().replace(/\/+$/, '');
  const key = (process.env.BURROW_IMMICH_KEY ?? '').trim();
  if (!url || !key) return null;
  return { base: url.endsWith('/api') ? url : `${url}/api`, key };
}

/** The `.env` server's name as set in BURROW_IMMICH_NAME, trimmed; '' when unset. */
export function immichEnvName(): string {
  return (process.env.BURROW_IMMICH_NAME ?? '').trim();
}

export class ImmichError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
  }
}

/** How long Immich has to start answering. A video keeps streaming after this. */
const DEADLINE_MS = 10_000;
/** A search can wait on Immich loading its CLIP model after a restart. */
export const SEARCH_DEADLINE_MS = 25_000;
/**
 * The longest a Pensieve request can be quiet: a search's deadline, or an
 * asset check followed by its bytes. `server/lib/request-timeout.ts` grants
 * this, because Bun drops a request that sends nothing for 10 seconds.
 */
export const PENSIEVE_QUIET_SECONDS = Math.ceil(Math.max(SEARCH_DEADLINE_MS, 2 * DEADLINE_MS) / 1000) + 5;
/** No thumbnail, preview or face is anywhere near this; anything bigger is refused. */
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

type SearchPath = '/search/metadata' | '/search/smart';

type ImmichRequest =
  | { method: 'GET'; path: string; range?: string | null }
  | { method: 'POST'; path: SearchPath; body: unknown };

/**
 * The one network call. `done` clears the deadline; JSON and byte readers
 * call it after the body is read. A video stream calls `headersIn` instead:
 * it keeps its link to the caller's signal, so a phone that stops watching
 * stops the upstream read too, and only the header deadline ends.
 */
async function send(cfg: ImmichConfig, request: ImmichRequest, signal?: AbortSignal): Promise<{ response: Response; done: () => void; headersIn: () => void }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.method === 'POST' ? SEARCH_DEADLINE_MS : DEADLINE_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const done = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  };
  const headersIn = () => clearTimeout(timer);
  const headers: Record<string, string> = { 'x-api-key': cfg.key, accept: request.method === 'POST' ? 'application/json' : '*/*' };
  if (request.method === 'GET' && request.range) headers.range = request.range;
  if (request.method === 'POST') headers['content-type'] = 'application/json';
  try {
    const response = await fetch(cfg.base + request.path, {
      method: request.method,
      headers,
      body: request.method === 'POST' ? JSON.stringify(request.body) : undefined,
      signal: controller.signal,
      redirect: 'error',
    });
    return { response, done, headersIn };
  } catch {
    done();
    throw new ImmichError(null, `Immich could not be reached for ${request.path.split('?')[0]}`);
  }
}

async function readJson(cfg: ImmichConfig, request: ImmichRequest, signal?: AbortSignal): Promise<unknown> {
  const { response, done } = await send(cfg, request, signal);
  try {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ImmichError(response.status, `Immich answered ${response.status} for ${request.path.split('?')[0]}`);
    }
    try {
      return await response.json();
    } catch {
      throw new ImmichError(response.status, `Immich sent unreadable JSON for ${request.path.split('?')[0]}`);
    }
  } finally {
    done();
  }
}

/** Image bytes, bounded. Null when Immich has no such image (any non-2xx). */
async function readImage(cfg: ImmichConfig, path: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  const { response, done } = await send(cfg, { method: 'GET', path }, signal);
  try {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status >= 500) throw new ImmichError(response.status, `Immich answered ${response.status} for ${path.split('?')[0]}`);
      return null;
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > MAX_IMAGE_BYTES) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    for (;;) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
    return out;
  } catch (error) {
    if (error instanceof ImmichError) throw error;
    throw new ImmichError(null, `Immich stopped answering for ${path.split('?')[0]}`);
  } finally {
    done();
  }
}

export type TimelineBucket = { timeBucket: string; count: number };

/** Months that hold assets: how "on this day" finds its years (D1), and the library's year rail (C42). */
export async function timelineBuckets(cfg: ImmichConfig, signal?: AbortSignal): Promise<TimelineBucket[]> {
  const value = await readJson(cfg, { method: 'GET', path: '/timeline/buckets?size=MONTH' }, signal);
  if (!Array.isArray(value)) throw new ImmichError(200, 'Immich sent timeline buckets that are not a list');
  return value.filter((b): b is TimelineBucket => !!b && typeof b === 'object'
    && typeof (b as TimelineBucket).timeBucket === 'string' && typeof (b as TimelineBucket).count === 'number');
}

export type SearchPage = { items: unknown[]; nextPage: number | null };

/**
 * A search answer: its assets, and the page after this one when Immich says
 * there is one. Immich sends `nextPage` as a string ("2"); anything that is
 * not a whole page number past the first reads as "no more".
 */
function searchPage(value: unknown): SearchPage {
  const assets = (value as { assets?: { items?: unknown; nextPage?: unknown } } | null)?.assets;
  const items = assets?.items;
  if (!Array.isArray(items)) throw new ImmichError(200, 'Immich sent a search answer without assets');
  const raw = assets?.nextPage;
  const next = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number(raw) : Number.NaN;
  return { items, nextPage: Number.isInteger(next) && next >= 2 ? next : null };
}

/** `POST /search/metadata`, one page of it: a date window, or one person's assets. */
export async function searchMetadataPage(cfg: ImmichConfig, body: Record<string, unknown>, signal?: AbortSignal): Promise<SearchPage> {
  return searchPage(await readJson(cfg, { method: 'POST', path: '/search/metadata', body }, signal));
}

/** `POST /search/metadata`, the first page's assets alone: for asks the caller caps at one page (a person's 96, a search's 48). */
export async function searchMetadata(cfg: ImmichConfig, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown[]> {
  return (await searchMetadataPage(cfg, body, signal)).items;
}

/** The most pages one whole-answer ask follows, so a server that never stops saying "more" cannot loop us. */
export const MAX_SEARCH_PAGES = 20;

/**
 * `POST /search/metadata`, every page: follows Immich's `nextPage` until it
 * is null, a page number fails to move forward, or MAX_SEARCH_PAGES pages are
 * in. The first ask is sent exactly as given; later ones add `page`.
 * All pages share ONE deadline (C45): each page alone may take up to
 * SEARCH_DEADLINE_MS, but together they must not outlast the request allowance.
 */
export async function searchMetadataAll(cfg: ImmichConfig, body: Record<string, unknown>, signal?: AbortSignal, deadlineMs = SEARCH_DEADLINE_MS): Promise<unknown[]> {
  const overall = AbortSignal.timeout(deadlineMs);
  const shared = signal ? AbortSignal.any([signal, overall]) : overall;
  const items: unknown[] = [];
  let page = 1;
  for (let asked = 0; asked < MAX_SEARCH_PAGES; asked++) {
    if (shared.aborted) throw new ImmichError(null, `search/metadata gave up after ${deadlineMs} ms across ${asked} pages`);
    const answer = await searchMetadataPage(cfg, page === 1 ? body : { ...body, page }, shared);
    items.push(...answer.items);
    if (answer.nextPage === null || answer.nextPage <= page) break;
    page = answer.nextPage;
  }
  return items;
}

/** `POST /search/smart`: what is in the picture, in words. */
export async function searchSmart(cfg: ImmichConfig, body: { query: string; size: number; withExif: boolean }, signal?: AbortSignal): Promise<unknown[]> {
  return searchPage(await readJson(cfg, { method: 'POST', path: '/search/smart', body }, signal)).items;
}

/** Every person Immich knows, hidden ones excluded. */
export async function listPeople(cfg: ImmichConfig, signal?: AbortSignal): Promise<unknown[]> {
  const value = await readJson(cfg, { method: 'GET', path: '/people?withHidden=false&size=500' }, signal);
  const people = (value as { people?: unknown } | null)?.people;
  if (!Array.isArray(people)) throw new ImmichError(200, 'Immich sent a people answer without people');
  return people;
}

export type ImmichVersion = { major: number; minor: number; patch: number };

/** The oldest Immich whose `/search/metadata` honours `albumIds` and `tagIds` (tags 1.126, albums 1.135). */
export const MIN_FILTER_VERSION: ImmichVersion = { major: 1, minor: 135, patch: 0 };

/** Whether `v` is `min` or newer. */
export function versionAtLeast(v: ImmichVersion, min: ImmichVersion): boolean {
  return v.major !== min.major ? v.major > min.major : v.minor !== min.minor ? v.minor > min.minor : v.patch >= min.patch;
}

/** The server's version, from `GET /server/version`. */
export async function serverVersion(cfg: ImmichConfig, signal?: AbortSignal): Promise<ImmichVersion> {
  const value = await readJson(cfg, { method: 'GET', path: '/server/version' }, signal) as Record<string, unknown> | null;
  const { major, minor, patch } = value ?? {};
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (!whole(major) || !whole(minor) || !whole(patch)) throw new ImmichError(200, 'Immich sent a version answer without a version');
  return { major, minor, patch };
}

export type ImmichAlbum = { id: string; name: string; assetCount: number };
export type ImmichTag = { id: string; name: string; value: string; parentId: string | null };

/**
 * Every album the key can see: its own and the ones shared with it. An older
 * Immich (1.135 among them) answers a plain `GET /albums` with owned albums
 * only, so the shared ones are asked for apart (`shared=true`) and merged by
 * id. A newer Immich lists both to the plain ask; should it refuse the old
 * filter (a 400), the plain answer already holds them. Entries without a
 * UUID or a name are dropped.
 */
export async function listAlbums(cfg: ImmichConfig, signal?: AbortSignal): Promise<ImmichAlbum[]> {
  const [owned, shared] = await Promise.all([
    readJson(cfg, { method: 'GET', path: '/albums' }, signal),
    readJson(cfg, { method: 'GET', path: '/albums?shared=true' }, signal).catch((error: unknown) => {
      if (error instanceof ImmichError && error.status === 400) return [];
      throw error;
    }),
  ]);
  if (!Array.isArray(owned) || !Array.isArray(shared)) throw new ImmichError(200, 'Immich sent an albums answer that is not a list');
  const out: ImmichAlbum[] = [];
  const seen = new Set<string>();
  for (const raw of [...owned, ...shared] as Record<string, unknown>[]) {
    const id = uuid(raw?.id);
    const name = text(raw?.albumName);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const count = raw.assetCount;
    out.push({ id, name, assetCount: typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0 });
  }
  return out;
}

/** Every tag, `value` being its full path. Null when this Immich has no tags endpoint (404). */
export async function listTags(cfg: ImmichConfig, signal?: AbortSignal): Promise<ImmichTag[] | null> {
  let value: unknown;
  try {
    value = await readJson(cfg, { method: 'GET', path: '/tags' }, signal);
  } catch (error) {
    if (error instanceof ImmichError && error.status === 404) return null;
    throw error;
  }
  if (!Array.isArray(value)) throw new ImmichError(200, 'Immich sent a tags answer that is not a list');
  const out: ImmichTag[] = [];
  for (const raw of value as Record<string, unknown>[]) {
    const id = uuid(raw?.id);
    const name = text(raw?.name);
    if (!id || !name) continue;
    out.push({ id, name, value: text(raw.value) ?? name, parentId: uuid(raw.parentId) });
  }
  return out;
}

/** One asset's info, or null when Immich says there is no such asset. */
export async function assetInfo(cfg: ImmichConfig, id: string, signal?: AbortSignal): Promise<unknown | null> {
  try {
    return await readJson(cfg, { method: 'GET', path: `/assets/${id}` }, signal);
  } catch (error) {
    if (error instanceof ImmichError && error.status !== null && error.status >= 400 && error.status < 500) return null;
    throw error;
  }
}

export function assetImage(cfg: ImmichConfig, id: string, size: 'thumbnail' | 'preview', signal?: AbortSignal): Promise<Uint8Array | null> {
  return readImage(cfg, `/assets/${id}/thumbnail?size=${size}`, signal);
}

export function personFace(cfg: ImmichConfig, id: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  return readImage(cfg, `/people/${id}/thumbnail`, signal);
}

/**
 * The video, streamed through untouched, with the caller's Range forwarded
 * so a phone can seek (C23). The deadline covers only the wait for headers.
 */
export async function videoPlayback(cfg: ImmichConfig, id: string, range: string | null, signal?: AbortSignal): Promise<Response> {
  const { response, headersIn } = await send(cfg, { method: 'GET', path: `/assets/${id}/video/playback`, range }, signal);
  headersIn();
  return response;
}
