/**
 * A fake house Immich for the Pensieve tests: `Bun.serve` on port 0, never
 * the real server (run ISA constraint). It answers the nine endpoints the
 * ISA verified against Immich v3.3.5, records every request it sees, and
 * refuses any request without the right `x-api-key`.
 *
 * It deliberately returns archived, trashed and hidden-visibility assets
 * from its searches, a hidden and an unnamed person from `/people`, so the
 * tests prove Pensieve filters them rather than trusting Immich to.
 */

import { dayOf, shiftDay, startOfDay } from '../../server/modules/calendar/time.ts';

export const ZONE = 'America/Chicago';

export type FakePerson = { id: string; name: string; isHidden?: boolean };
export type FakeAsset = {
  id: string;
  type: 'IMAGE' | 'VIDEO';
  localDateTime: string;
  fileCreatedAt: string;
  isArchived?: boolean;
  isTrashed?: boolean;
  visibility?: string;
  duration?: string;
  exifInfo?: Record<string, unknown>;
  people?: FakePerson[];
};
export type Seen = { method: string; path: string; search: string; key: string | null; range: string | null; body: unknown; url: string };

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, ...new Array(40).fill(7)]);
export const WEBP = new Uint8Array([...new TextEncoder().encode('RIFF'), 0x30, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8 '), ...new Array(40).fill(9)]);
export const VIDEO = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 251));

let counter = 0;
/** A fresh lower-case UUID, readable in a failure message by its last digits. */
export function uid(): string {
  counter++;
  return `0a0b0c0d-1e1f-4a2b-8c3d-${counter.toString(16).padStart(12, '0')}`;
}

export const PEOPLE = {
  nora: { id: uid(), name: 'Nora Reed' },
  maya: { id: uid(), name: 'Maya Reed' },
  hidden: { id: uid(), name: 'Somebody Hidden', isHidden: true },
  unnamed: { id: uid(), name: '' },
};

/** The local wall-clock time on `key`, as Immich's `localDateTime` and its real UTC `fileCreatedAt`. */
export function at(key: string, hh = 18, mm = 22): { localDateTime: string; fileCreatedAt: string } {
  return {
    localDateTime: `${key}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`,
    fileCreatedAt: new Date(startOfDay(key, ZONE) + (hh * 60 + mm) * 60_000).toISOString(),
  };
}

/** Leap years, so the fixture is valid even when a test runs on 29 February. */
export const YEARS = [2024, 2020, 2016, 2012];

/**
 * A family library around `today` (a local date key): memories on this date
 * in each of YEARS, with the rows Pensieve must hide mixed in.
 */
export function library(today: string) {
  const md = today.slice(4);
  const day = (year: number) => `${year}${md}`;
  const assets: FakeAsset[] = [];
  const add = (asset: Omit<FakeAsset, 'id'> & { id?: string }) => {
    const full = { id: asset.id ?? uid(), ...asset } as FakeAsset;
    assets.push(full);
    return full;
  };
  // 2024: five photos (more than the wall takes from one year), Nora in the
  // landscape one, Maya and the hidden person in a portrait, one rotated.
  const y24 = [
    add({ type: 'IMAGE', ...at(day(2024), 9), exifInfo: { city: 'Pine Ridge', state: 'Oregon', exifImageWidth: 4000, exifImageHeight: 3000 } }),
    add({ type: 'IMAGE', ...at(day(2024), 10), exifInfo: { city: 'Oak Valley', exifImageWidth: 4000, exifImageHeight: 3000 }, people: [PEOPLE.nora] }),
    add({ type: 'IMAGE', ...at(day(2024), 11), exifInfo: { exifImageWidth: 3000, exifImageHeight: 4000 }, people: [PEOPLE.maya, PEOPLE.hidden, PEOPLE.unnamed] }),
    add({ type: 'IMAGE', ...at(day(2024), 12), exifInfo: { exifImageWidth: 4000, exifImageHeight: 3000, orientation: '6' } }),
    add({ type: 'IMAGE', ...at(day(2024), 13), exifInfo: {} }),
  ];
  const y20 = [add({ type: 'IMAGE', ...at(day(2020)), people: [PEOPLE.nora, PEOPLE.maya] })];
  // 2016 holds only hidden rows and a video: an archived photo, a trashed
  // photo, a locked one, and one video that is visible.
  const archived = add({ type: 'IMAGE', ...at(day(2016), 8), isArchived: true, people: [PEOPLE.nora] });
  const trashed = add({ type: 'IMAGE', ...at(day(2016), 9), isTrashed: true });
  const locked = add({ type: 'IMAGE', ...at(day(2016), 10), visibility: 'locked' });
  const video16 = add({ type: 'VIDEO', ...at(day(2016), 11), duration: '0:00:42.50000', visibility: 'timeline' });
  // 2012: the crocodile video, and a photo.
  const crocodile = add({ type: 'VIDEO', ...at(day(2012), 15), duration: '0:00:12.34500', exifInfo: { city: 'Tyler' }, people: [PEOPLE.maya] });
  const y12 = add({ type: 'IMAGE', ...at(day(2012), 16), exifInfo: { city: 'Tyler' } });
  // Not today's date: the evening before, and the morning after, in local time.
  const before = add({ type: 'IMAGE', ...at(shiftDay(day(2020), -1), 23, 59) });
  const after = add({ type: 'IMAGE', ...at(shiftDay(day(2020), 1), 0, 1) });
  // This year, today: not a memory.
  const thisYear = add({ type: 'IMAGE', ...at(today, 7) });
  return { assets, y24, y20, archived, trashed, locked, video16, crocodile, y12, before, after, thisYear };
}

/**
 * The rest of the library, for the year rail and year pages (C42): assets in
 * a month that is never today's, so the on-this-day set is untouched.
 * 2009 holds `bigYear` photos (more than a 96 page) and one video; 2008 holds
 * three photos and one archived one; 1999 holds one photo, the library's first.
 */
export function libraryRest(today: string, bigYear = 130) {
  const month = String(((Number(today.slice(5, 7)) + 5) % 12) + 1).padStart(2, '0');
  const day = (year: number) => `${year}-${month}-15`;
  const make = (year: number, hh: number, mm: number, extra: Partial<FakeAsset> = {}): FakeAsset =>
    ({ id: uid(), type: 'IMAGE', ...at(day(year), hh, mm), ...extra });
  const y09 = Array.from({ length: bigYear }, (_, i) => make(2009, 6 + Math.floor(i / 60), i % 60));
  const video09 = make(2009, 22, 0, { type: 'VIDEO', duration: '0:00:07.00000' });
  const y08 = [make(2008, 9, 0), make(2008, 10, 0), make(2008, 11, 0)];
  const archived08 = make(2008, 12, 0, { isArchived: true });
  const y99 = make(1999, 12, 0);
  return { assets: [...y09, video09, ...y08, archived08, y99], y09, video09, y08, archived08, y99, month };
}

/**
 * One more year on today's date, 2004, holding more assets than one 1000
 * page, with the only named person in the very last one (review fix: pagination).
 */
export function crowdedDay(today: string, count = 1001) {
  const key = `2004${today.slice(4)}`;
  const assets: FakeAsset[] = Array.from({ length: count }, (_, i) => ({
    id: uid(), type: 'IMAGE', ...at(key, 1 + Math.floor(i / 60) % 22, i % 60),
    ...(i === count - 1 ? { people: [PEOPLE.nora], exifInfo: { city: 'Oak Valley' } } : {}),
  }));
  // The named one is taken last in the day, so an ascending ask puts it on the second page.
  const last = assets[count - 1]!;
  Object.assign(last, at(key, 23, 59));
  return { assets, last };
}

export function localToday(ms = Date.now()): string {
  return dayOf(ms, ZONE);
}

/** `shared`: shared with the key's user by someone else, so Immich 1.x lists it only under `?shared=true`. */
export type FakeAlbum = { id: string; albumName: string; assetIds: string[]; shared?: boolean };
export type FakeTag = { id: string; name: string; value: string; parentId?: string | null; assetIds: string[] };

type Options = {
  key: string; assets: FakeAsset[]; people?: FakePerson[]; albums?: FakeAlbum[]; tags?: FakeTag[]; version?: { major: number; minor: number; patch: number }; smart?: Record<string, string[]>; fail?: (path: string, body: unknown, search: string) => Response | null | Promise<Response | null>;
};

function visibleRow(a: FakeAsset, withPeople: boolean, withExif: boolean) {
  const { people, exifInfo, ...rest } = a;
  return {
    ...rest,
    isArchived: a.isArchived ?? false,
    isTrashed: a.isTrashed ?? false,
    ...(withExif ? { exifInfo: exifInfo ?? {} } : {}),
    ...(withPeople ? { people: people ?? [] } : {}),
  };
}

export function fakeImmich(options: Options) {
  const seen: Seen[] = [];
  const byId = new Map(options.assets.map((a) => [a.id, a]));
  const people = options.people ?? Object.values(PEOPLE);
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      let body: unknown = null;
      if (req.method === 'POST') body = await req.json().catch(() => null);
      seen.push({ method: req.method, path: url.pathname, search: url.search, key: req.headers.get('x-api-key'), range: req.headers.get('range'), body, url: req.url });
      if (req.headers.get('x-api-key') !== options.key) return Response.json({ message: 'Invalid API key' }, { status: 401 });
      const failed = await options.fail?.(url.pathname, body, url.search);
      if (failed) return failed;
      const path = url.pathname;
      let m: RegExpExecArray | null;
      if (req.method === 'GET' && path === '/api/server/version') {
        return Response.json(options.version ?? { major: 1, minor: 135, patch: 0 });
      }
      if (req.method === 'GET' && path === '/api/timeline/buckets') {
        const counts = new Map<string, number>();
        for (const a of options.assets) {
          const bucket = `${a.localDateTime.slice(0, 7)}-01T00:00:00.000Z`;
          counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
        }
        return Response.json([...counts].map(([timeBucket, count]) => ({ timeBucket, count })));
      }
      if (req.method === 'POST' && path === '/api/search/metadata') {
        const b = body as { takenAfter?: string; takenBefore?: string; personIds?: string[]; albumIds?: string[]; tagIds?: string[]; size?: number; page?: number; order?: string; withPeople?: boolean; withExif?: boolean };
        const albums = options.albums ?? [];
        const tags = options.tags ?? [];
        if ((b.albumIds ?? []).some((id) => !albums.some((al) => al.id === id)) || (b.tagIds ?? []).some((id) => !tags.some((t) => t.id === id))) {
          return Response.json({ message: 'Unknown album or tag' }, { status: 400 });
        }
        // Immich's tag closure: a tag matches its own assets and those of every descendant.
        const closure = (id: string): Set<string> => {
          const ids = new Set<string>([id]);
          for (let grew = true; grew;) {
            grew = false;
            for (const t of tags) if (t.parentId && ids.has(t.parentId) && !ids.has(t.id)) { ids.add(t.id); grew = true; }
          }
          return ids;
        };
        const inAlbums = (a: FakeAsset) => (b.albumIds ?? []).every((id) => albums.find((al) => al.id === id)!.assetIds.includes(a.id));
        const inTags = (a: FakeAsset) => (b.tagIds ?? []).every((id) => { const family = closure(id); return tags.some((t) => family.has(t.id) && t.assetIds.includes(a.id)); });
        let items = options.assets.filter((a) => (!b.takenAfter || a.fileCreatedAt >= b.takenAfter) && (!b.takenBefore || a.fileCreatedAt <= b.takenBefore)
          && inAlbums(a) && inTags(a)
          && (!b.personIds || b.personIds.every((id) => (a.people ?? []).some((p) => p.id === id))));
        items = items.sort((x, y) => (b.order === 'desc' ? y.fileCreatedAt.localeCompare(x.fileCreatedAt) : x.fileCreatedAt.localeCompare(y.fileCreatedAt)));
        // Paged as Immich pages: `page` from 1, and `nextPage` as a string while there is more.
        const size = b.size ?? 250;
        const page = b.page ?? 1;
        const slice = items.slice((page - 1) * size, page * size);
        const nextPage = items.length > page * size ? String(page + 1) : null;
        return Response.json({ assets: { items: slice.map((a) => visibleRow(a, !!b.withPeople, !!b.withExif)), nextPage } });
      }
      if (req.method === 'POST' && path === '/api/search/smart') {
        const b = body as { query: string; size?: number; withExif?: boolean };
        const ids = options.smart?.[b.query.toLowerCase()] ?? [];
        const items = ids.map((id) => byId.get(id)!).filter(Boolean).map((a) => visibleRow(a, false, !!b.withExif));
        return Response.json({ assets: { items, nextPage: null } });
      }
      if (req.method === 'GET' && path === '/api/albums') {
        // As Immich 1.x: the plain ask lists owned albums only; `shared=true` lists the shared ones.
        const sharedAsk = url.searchParams.get('shared') === 'true';
        return Response.json((options.albums ?? []).filter((a) => !!a.shared === sharedAsk).map((a) => ({ id: a.id, albumName: a.albumName, assetCount: a.assetIds.length })));
      }
      if (req.method === 'GET' && path === '/api/tags') {
        return Response.json((options.tags ?? []).map((t) => ({ id: t.id, name: t.name, value: t.value, parentId: t.parentId ?? null })));
      }
      if (req.method === 'GET' && path === '/api/people') {
        return Response.json({ people, total: people.length, hidden: 1, hasNextPage: false });
      }
      if (req.method === 'GET' && (m = /^\/api\/people\/([^/]+)\/thumbnail$/.exec(path))) {
        return people.some((p) => p.id === m![1]) ? new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }) : new Response('nope', { status: 404 });
      }
      if (req.method === 'GET' && (m = /^\/api\/assets\/([^/]+)$/.exec(path))) {
        const a = byId.get(m[1]!);
        return a ? Response.json(visibleRow(a, true, true)) : Response.json({ message: 'Not found' }, { status: 400 });
      }
      if (req.method === 'GET' && (m = /^\/api\/assets\/([^/]+)\/thumbnail$/.exec(path))) {
        if (!byId.has(m[1]!)) return new Response('nope', { status: 404 });
        return url.searchParams.get('size') === 'preview'
          ? new Response(WEBP, { headers: { 'content-type': 'image/webp' } })
          : new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
      }
      if (req.method === 'GET' && (m = /^\/api\/assets\/([^/]+)\/video\/playback$/.exec(path))) {
        if (byId.get(m[1]!)?.type !== 'VIDEO') return new Response('nope', { status: 404 });
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? '');
        if (!range) return new Response(VIDEO, { headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(VIDEO.length) } });
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), VIDEO.length - 1) : VIDEO.length - 1;
        return new Response(VIDEO.slice(start, end + 1), {
          status: 206,
          headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${VIDEO.length}`, 'content-length': String(end - start + 1) },
        });
      }
      return new Response('unknown', { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, seen, stop: () => server.stop(true) };
}
