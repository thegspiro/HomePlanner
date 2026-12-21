/**
 * PENSIEVE — the seam between the two build lanes (run ISA burrow-pensieve,
 * § API contract). The server and the client were built in parallel to the
 * same contract and could not see each other's code. This file joins them:
 * the server's REAL payloads, against a fake house Immich, go through the
 * client's own helpers and renderers, and every URL the client would draw
 * is fetched back from the app and must answer with bytes.
 *
 * Types are checked too: each server view is assigned to the client's type
 * for it, so `bunx tsc --noEmit` fails if either side's shape drifts.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  PensieveDay,
  PensieveLibrary,
  PensieveMapping,
  PensieveMemberPhotos,
  PensievePanelBlock,
  PensievePeople,
  PensievePersonPhotos,
  PensieveSearch,
  PensieveToday,
  PensieveWidget,
  PensieveYearPage,
} from '../client/src/api.ts';
import { librarySubtitle, pensieveHomeRow, pensieveSrc } from '../client/src/pensieve.ts';
import { PensieveWallSection, wallSlides } from '../client/src/screens/PensieveWall.tsx';
import { NAV_GROUPS } from '../client/src/nav.ts';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import { forgetVerdicts } from '../server/modules/pensieve/bytes.ts';
import { stopPensieve, syncPensieve } from '../server/modules/pensieve/sync.ts';
import {
  dayView,
  libraryView,
  mappingView,
  memberView,
  panelView,
  peopleView,
  personView,
  searchView,
  todayView,
  widgetView,
  yearView,
} from '../server/modules/pensieve/view.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { fakeImmich, library, localToday, PEOPLE, ZONE } from './fixtures/pensieve-immich.ts';

const KEY = 'pensieve-contract-SENTINEL-6d1e';
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/**
 * Compile-time half of the seam: every server view must be assignable to the
 * client type the screens read. Never called; tsc is the judge.
 */
function _typesAgree(db: Parameters<typeof todayView>[0]) {
  const today: PensieveToday = todayView(db, 0, null);
  const widget: PensieveWidget = widgetView(db, 0, null);
  const panel: PensievePanelBlock = panelView(db, 0);
  const people: PensievePeople = peopleView(db, 0, null);
  const mapping: PensieveMapping = mappingView(db);
  const search: Promise<PensieveSearch> = searchView(db, 'x', null);
  const person: Promise<PensievePersonPhotos> = personView(db, 'primary', 'x', null);
  const member: Promise<PensieveMemberPhotos> = memberView(db, 'x', null, null);
  // C42-C43: the library, a year page and a whole day.
  const library: PensieveLibrary = libraryView(db, 0);
  const year: Promise<PensieveYearPage> = yearView(db, '2009', null, null);
  const day: Promise<PensieveDay> = dayView(db, '2012', 0, null);
  return [today, widget, panel, people, mapping, search, person, member, library, year, day];
}
void _typesAgree;

async function house() {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  const today = localToday();
  const lib = library(today);
  const fake = fakeImmich({
    key: KEY,
    assets: lib.assets,
    smart: { crocodile: [lib.archived.id, lib.crocodile.id, lib.y12.id] },
  });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'pensieve-contract-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, BURROW_PENSIEVE_CACHE: cache, BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  cleanups.push(() => stopPensieve(app.db));
  cleanups.push(() => forgetVerdicts(app.db));
  seedUsers(app.db);
  const raw = rid('session');
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES(?,?,?,?,?)')
    .run(sha256(raw), userId('Nora'), new Date().toISOString(), '2100-01-01T00:00:00Z', null);
  const cookie = `${COOKIE}=${raw}`;
  expect((await syncPensieve(app.db)).result).toBe('synced');
  const call = (path: string, member = true, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`http://burrow.local${path}`, {
      headers: { host: 'burrow.local', origin: 'http://burrow.local', ...(member ? { cookie } : {}), ...headers },
    }));
  const json = async <T>(path: string, member = true): Promise<T> => {
    const response = await call(path, member);
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  };
  return { lib, call, json };
}

/** Every URL in a payload must pass the client's own gate and answer from the app with bytes. */
async function fetchesBack(h: Awaited<ReturnType<typeof house>>, urls: string[], member = true) {
  expect(urls.length).toBeGreaterThan(0); // a sweep over nothing proves nothing
  for (const url of urls) {
    expect(pensieveSrc(url), url).toBe(url);
    const response = await h.call(url, member);
    expect(response.status, url).toBe(200);
    expect((await response.arrayBuffer()).byteLength, url).toBeGreaterThan(0);
  }
}

describe('the seam: server payloads, client readers (contract)', () => {
  test('the nav door the server registers is the one the client groups', () => {
    const door = MODULES.find((module) => module.id === 'pensieve')!.nav;
    expect(door.href).toBe('/pensieve');
    expect(NAV_GROUPS.flatMap((group) => group.hrefs).filter((href) => href === door.href)).toHaveLength(1);
  });

  test('home: the widget the server sends draws a row whose every photo loads', async () => {
    const h = await house();
    const home = await h.json<{ widgets: { pensieve?: PensieveWidget } }>('/api/home');
    const widget = home.widgets.pensieve!;
    expect(widget.status).toBe('ok');
    const row = pensieveHomeRow(widget);
    expect(row.kind).toBe('photos');
    if (row.kind !== 'photos') return;
    expect(row.strip.length).toBeGreaterThan(0);
    await fetchesBack(h, row.strip.map((photo) => photo.thumb));
  });

  test('wall: the panel block keeps every slide through wallSlides, draws it, and every src loads without a login', async () => {
    const h = await house();
    const panel = await h.json<{ blocks: { pensieve?: PensievePanelBlock } }>('/api/panel', false);
    const block = panel.blocks.pensieve!;
    const slides = wallSlides(block);
    expect(slides.length).toBe(block.slides.length);
    expect(slides.length).toBeGreaterThan(0);
    const html = renderToStaticMarkup(createElement(PensieveWallSection, { block, index: 0 }));
    expect(html).toContain(`src="${slides[0]!.src}"`);
    await fetchesBack(h, slides.map((slide) => slide.src), false);
  });

  test('page: today, people, a person and a search return items whose thumb, preview, video and face all load', async () => {
    const h = await house();
    const today = await h.json<PensieveToday>('/api/m/pensieve/today');
    const items = today.years.flatMap((year) => year.items);
    const people = await h.json<PensievePeople>('/api/m/pensieve/people');
    const person = await h.json<PensievePersonPhotos>(`/api/m/pensieve/person/${PEOPLE.nora.id}`);
    const search = await h.json<PensieveSearch>('/api/m/pensieve/search?q=crocodile');
    expect(search.items.map((item) => item.id)).toContain(h.lib.crocodile.id);
    const all = [...items, ...person.items, ...search.items];
    const videos = all.filter((item) => item.kind === 'video');
    expect(videos.length).toBeGreaterThan(0);
    for (const item of all) expect(item.kind === 'video' ? typeof item.video : item.video).toBe(item.kind === 'video' ? 'string' : null);
    await fetchesBack(h, [
      ...all.flatMap((item) => [item.thumb, item.preview]),
      ...videos.map((item) => item.video!),
      ...people.people.map((p) => p.face),
    ]);
  });
});

describe('the seam for the year rail, a year page and a whole day (C42, C43, C44)', () => {
  test('the library the server sends names the page subtitle; a year page and "+N more" return items whose pictures and videos load', async () => {
    const h = await house();
    const library = await h.json<PensieveLibrary>('/api/m/pensieve/years');
    expect(library.status).toBe('ok');
    expect(librarySubtitle(library)).toBe(`The family’s photos · ${library.first} to today`);
    expect(library.years.map((entry) => entry.year)).toEqual([...library.years.map((entry) => entry.year)].sort((a, b) => b - a));
    const year = await h.json<PensieveYearPage>(`/api/m/pensieve/year/${library.years.at(-1)!.year}`);
    const day = await h.json<PensieveDay>('/api/m/pensieve/today/2012');
    const items = [...year.items, ...day.items];
    expect(items.length).toBeGreaterThan(0);
    const videos = items.filter((item) => item.kind === 'video');
    expect(videos.length).toBeGreaterThan(0);
    await fetchesBack(h, [...items.flatMap((item) => [item.thumb, item.preview]), ...videos.map((item) => item.video!)]);
  });

  test('the home row and the page count the same years of today', async () => {
    const h = await house();
    const home = await h.json<{ widgets: { pensieve?: PensieveWidget } }>('/api/home');
    const today = await h.json<PensieveToday>('/api/m/pensieve/today');
    const widget = home.widgets.pensieve!;
    expect(widget.dayYears).toEqual(today.years.map((year) => year.year));
    const row = pensieveHomeRow(widget);
    if (row.kind !== 'photos') throw new Error('expected photos');
    expect(row.meta.startsWith(`${today.years.length} `)).toBe(true);
  });
});
