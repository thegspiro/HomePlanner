/**
 * PENSIEVE — the three screens (run ISA burrow-pensieve, F5: C29…C34).
 *
 * Static renders of the home row, the wall section and the page's parts from
 * contract-shaped payloads, plus source sweeps of the client and pensieve.css.
 * No server, no photo server: the client is judged on what it draws from the
 * contract alone.
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, PensieveItem, PensieveLibrary, PensievePanelBlock, PensievePeople, PensievePerson, PensieveToday, PensieveWidget } from '../client/src/api.ts';
import {
  agoWords,
  durationLabel,
  formatAsOf,
  librarySubtitle,
  namesLine,
  pensieveHomeRow,
  pensieveSrc,
  photosAndVideos,
  photoVideoWords,
  staleLine,
  statusLine,
  takenDateLine,
  videoWords,
} from '../client/src/pensieve.ts';
import { HomeHouse } from '../client/src/screens/Home.tsx';
import { PENSIEVE_TURN_MS, PensieveWallSection, wallSlides, wallYears } from '../client/src/screens/PensieveWall.tsx';
import {
  Pensieve,
  PensieveChapters,
  appendNew,
  PensieveMemberPhotos,
  PensievePeopleSection,
  serverWords,
  type MemberView,
  PensieveRail,
  PensieveResults,
  PensieveViewer,
  PensieveYearPhotos,
  SEARCH_DEBOUNCE_MS,
  viewerKey,
  type DayOpen,
  type YearView,
} from '../client/src/screens/Pensieve.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const NOOP = () => undefined;
const NOW = new Date(2026, 9, 31, 10, 0);
const AS_OF = new Date(2026, 9, 31, 9, 40).toISOString();

function item(id: string, year: number, extra: Partial<PensieveItem> = {}): PensieveItem {
  return {
    id,
    server: 'primary',
    kind: 'image',
    year,
    takenAt: `${year}-10-31T18:22:00.000Z`,
    people: [],
    place: null,
    durationSec: null,
    w: 4032,
    h: 3024,
    thumb: `/api/m/pensieve/asset/${id}/thumb`,
    preview: `/api/m/pensieve/asset/${id}/preview`,
    video: null,
    ...extra,
  };
}

const CROC = item('c0c0c0c0-0000-4000-8000-000000000012', 2012, {
  kind: 'video', durationSec: 42, people: ['Maya'], place: 'Pine Ridge',
  video: '/api/m/pensieve/asset/c0c0c0c0-0000-4000-8000-000000000012/video',
});
const NORA = item('a1a1a1a1-0000-4000-8000-000000002019', 2019, { people: ['Nora', 'Eli'], place: 'Pine Ridge' });

const WIDGET: PensieveWidget = {
  status: 'ok',
  asOf: AS_OF,
  total: 40,
  dayYears: [2025, 2019, 2016, 2012],
  years: [
    { year: 2025, ago: 'last year', item: item('y2025', 2025) },
    { year: 2019, ago: 'seven years ago', item: NORA },
    { year: 2016, ago: 'ten years ago', item: item('y2016', 2016) },
    { year: 2012, ago: 'fourteen years ago', item: item('y2012', 2012) },
  ],
};

const FACES: PensievePerson[] = [
  { id: 'p1', server: 'primary', serverName: 'Upstairs', name: 'Nora', immichName: 'Nora Reed', userId: 'u-nora', face: '/api/m/pensieve/person/primary/p1/face' },
  { id: 'p2', server: 'primary', serverName: 'Upstairs', name: 'Eli', immichName: 'Eli', userId: null, face: '/api/m/pensieve/person/primary/p2/face' },
];
/** A house of one server: Nora linked, Eli not. */
const PEOPLE_ONE: PensievePeople = {
  status: 'ok',
  people: FACES,
  family: [{ userId: 'u-nora', name: 'Nora', face: null, servers: [{ id: 'primary', name: 'Upstairs' }], href: '/pensieve/member/u-nora' }],
  unlinked: [{ server: 'primary', serverName: 'Upstairs', people: [FACES[1]!] }],
};
/** Mockup frame I: Maya linked on both servers, Nora on one, and someone unlinked under each server's name. */
const GRANDPA: PensievePerson = { id: 'p3', server: 's2', serverName: 'Downstairs', name: 'Grandpa', immichName: 'Grandpa', userId: null, face: '/api/m/pensieve/person/s2/p3/face' };
const PEOPLE_TWO: PensievePeople = {
  status: 'ok',
  people: [...FACES, GRANDPA],
  family: [
    { userId: 'u-maya', name: 'Maya', face: '/api/m/pensieve/person/s2/p9/face', servers: [{ id: 'primary', name: 'Upstairs' }, { id: 's2', name: 'Downstairs' }], href: '/pensieve/member/u-maya' },
    { userId: 'u-nora', name: 'Nora', face: null, servers: [{ id: 'primary', name: 'Upstairs' }], href: '/pensieve/member/u-nora' },
  ],
  unlinked: [
    { server: 'primary', serverName: 'Upstairs', people: [FACES[1]!] },
    { server: 's2', serverName: 'Downstairs', people: [GRANDPA] },
  ],
};

describe('the shared words (pensieve.ts)', () => {
  test('years ago, names and durations read like a person wrote them', () => {
    expect(agoWords(2025, 2026)).toBe('last year');
    expect(agoWords(2019, 2026)).toBe('seven years ago');
    expect(agoWords(1969, 2026)).toBe('57 years ago');
    expect(agoWords(2026, 2026)).toBe('this year');
    expect(namesLine([])).toBe('');
    expect(namesLine(['Nora', 'Nora'])).toBe('Nora');
    expect(namesLine(['Nora', 'Eli'])).toBe('Nora and Eli');
    expect(namesLine(['Sam', 'Nora', 'Eli'])).toBe('Sam, Nora and Eli');
    expect(namesLine(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 more');
    expect(durationLabel(42)).toBe('0:42');
    expect(durationLabel(3725)).toBe('1:02:05');
    expect(durationLabel(null)).toBe('video');
    expect(takenDateLine('2019-10-31T23:30:00.000Z')).toBe('Thursday, October 31, 2019');
  });

  test('only the contract’s own Burrow routes are drawn', () => {
    expect(pensieveSrc('/api/m/pensieve/asset/abc-123/thumb')).toBe('/api/m/pensieve/asset/abc-123/thumb');
    expect(pensieveSrc('/api/panel/m/pensieve/asset/abc/preview')).toBe('/api/panel/m/pensieve/asset/abc/preview');
    expect(pensieveSrc('/api/m/pensieve/person/p1/face')).toBe('/api/m/pensieve/person/p1/face');
    for (const bad of [
      'http://192.0.2.100:2283/api/assets/abc/thumbnail',
      '//evil.example/api/m/pensieve/asset/x/thumb',
      '/api/m/pensieve//asset/x',
      '/api/m/videos/asset/x/thumb',
      'javascript:alert(1)',
      '/api/m/pensieve/asset/../../admin',
      '',
      null,
      undefined,
    ]) expect(pensieveSrc(bad as string | null | undefined), String(bad)).toBeNull();
  });

  test('status is always words: not connected, offline, nothing today, or "as of" when stale', () => {
    expect(statusLine('not_connected', false)).toBe('The Pensieve is not connected to the house photo server yet.');
    expect(statusLine('not_connected', true)).toBe('The Pensieve is not connected to the house photo server yet.');
    expect(statusLine('offline', false)).toBe('The house photo server is not answering right now.');
    expect(statusLine('ok', false)).toBe('No photos from this day yet.');
    expect(statusLine('ok', true)).toBeNull();
    expect(statusLine('stale', true)).toBeNull();
    expect(staleLine('ok', AS_OF, NOW)).toBeNull();
    expect(staleLine('stale', AS_OF, NOW)).toBe('as of 9:40 AM');
    expect(staleLine('stale', new Date(2026, 9, 30, 21, 5).toISOString(), NOW)).toBe('as of Oct 30, 9:05 PM');
    expect(staleLine('stale', null, NOW)).toBe('not current');
    expect(formatAsOf('not a date', NOW)).toBeNull();
  });
});

describe('C29 the home: a Pensieve row inside The house card (mockup A)', () => {
  const CALENDAR = {
    date: '2026-10-31',
    today: '2026-10-31',
    weekday: 6,
    label: 'Saturday, October 31',
    events: [],
    pill: { kind: 'unknown', label: 'Dad' },
    feeds: [{ id: 'family', state: 'not_connected', lastSyncedAt: null }],
    stale: false,
    asOf: null,
  } as unknown as CalendarDayView;
  const house = (pensieve?: PensieveWidget, calendar: CalendarDayView | null = null) => renderToStaticMarkup(createElement(HomeHouse, {
    calendar, telly: { line: 'Nothing playing' } as never, tellyHref: '/telly', go: NOOP, now: NOW, pensieve,
  }));

  test('the model leads with the newest year someone is in, strips three photos, counts the rest', () => {
    const model = pensieveHomeRow(WIDGET, NOW);
    expect(model.kind).toBe('photos');
    if (model.kind !== 'photos') return;
    expect(model.title).toBe('On this day · 2019, seven years ago · Nora and Eli');
    expect(model.strip.map((photo) => photo.year)).toEqual([2019, 2025, 2016]);
    expect(model.more).toBe(37);
    expect(model.meta).toBe('4 Halloweens, 2012 to 2025');
  });

  test('the row draws one photo per year with its year, "+N more", and opens /pensieve', () => {
    const html = house(WIDGET);
    expect(html).toContain('<span class="home-hk">Pensieve</span>');
    expect(html).toContain('class="home-hrow pv-hrow" type="button" data-href="/pensieve"');
    expect(html.match(/<img /g)).toHaveLength(3);
    expect(html).toContain('alt="2019, seven years ago"');
    expect(html).toContain('src="/api/m/pensieve/asset/y2025/thumb"');
    expect(html).toContain('+37<br/>more');
    expect(html).toContain('4 Halloweens, 2012 to 2025');
    expect(html).not.toContain('as of');
  });

  test('without the widget the house card is exactly what it was', () => {
    const before = renderToStaticMarkup(createElement(HomeHouse, {
      calendar: CALENDAR, telly: { line: 'Nothing playing' } as never, tellyHref: '/telly', go: NOOP, now: NOW,
    }));
    expect(before.length).toBeGreaterThan(0);
    expect(house(undefined, CALENDAR)).toBe(before);
    expect(before).not.toContain('Pensieve');
    expect(renderToStaticMarkup(createElement(HomeHouse, { calendar: null, telly: null, tellyHref: '/telly', go: NOOP }))).toBe('');
  });

  test('the row alone still makes a house card', () => {
    const html = renderToStaticMarkup(createElement(HomeHouse, { calendar: null, telly: null, tellyHref: '/telly', go: NOOP, now: NOW, pensieve: WIDGET }));
    expect(html).toContain('The house');
    expect(html).toContain('pv-hrow');
  });

  test('C33 on the home: one plain line for not_connected, offline and an empty day; "as of" when stale', () => {
    for (const [status, line] of [
      ['not_connected', 'The Pensieve is not connected to the house photo server yet.'],
      ['offline', 'The house photo server is not answering right now.'],
    ] as const) {
      const html = house({ status, asOf: null, total: 0, dayYears: [], years: [] });
      expect(html).toContain(line);
      expect(html).not.toContain('<img');
      expect(html).toContain(`data-pensieve-status="${status}"`);
    }
    expect(house({ status: 'ok', asOf: AS_OF, total: 0, dayYears: [], years: [] })).toContain('No photos from this day yet.');
    expect(house({ ...WIDGET, status: 'stale' })).toContain('4 Halloweens, 2012 to 2025 · as of 9:40 AM');
  });

  test('a year whose thumb is not a Burrow route is dropped, never drawn', () => {
    const html = house({ ...WIDGET, years: [{ year: 2020, ago: 'six years ago', item: item('x', 2020, { thumb: 'http://192.0.2.100:2283/api/assets/x/thumbnail' }) }] });
    expect(html).not.toContain('192.0.2.100');
    expect(html).toContain('No photos from this day yet.');
  });
});

describe('C30 the wall: one memory at a time, turning every 30 s (mockup A)', () => {
  const block: PensievePanelBlock = {
    status: 'ok',
    asOf: AS_OF,
    slides: [
      { year: 2019, ago: 'seven years ago', people: ['Nora', 'Eli'], place: 'Pine Ridge', src: '/api/panel/m/pensieve/asset/a/preview' },
      { year: 2025, ago: 'last year', people: [], place: null, src: '/api/panel/m/pensieve/asset/b/preview' },
      { year: 2012, ago: 'fourteen years ago', people: ['Maya'], place: 'Oak Valley', src: '/api/panel/m/pensieve/asset/c/preview' },
      { year: 2013, ago: 'thirteen years ago', people: [], place: null, src: '/api/m/pensieve/asset/d/preview' },
    ],
  };
  const wall = (index: number, b: PensievePanelBlock | null = block) => renderToStaticMarkup(createElement(PensieveWallSection, { block: b, index, now: NOW }));

  test('the turn is thirty seconds', () => {
    expect(PENSIEVE_TURN_MS).toBe(30_000);
    // The 1920x1080 wall (run ISA burrow-wall-command-center): the home board's
    // photo card and THE DAY's Pensieve both turn on this interval, fed from
    // the shell's one read of /api/panel.
    expect(source('client/src/wall/views/WallDay.tsx')).toContain('<PensieveWallSection block={blocks.pensieve} index={turn} now={now} onOpen={onMemories} />');
    expect(source('client/src/wall/views/WallDay.tsx')).toContain('usePensieveTurn(wallSlides(blocks.pensieve).length)');
    expect(source('client/src/wall/home/HomeBoard.tsx')).toContain('usePensieveTurn(wallSlides(blocks?.pensieve).length)');
    expect(source('client/src/wall/home/HomeBoard.tsx')).toContain('<PhotoCard block={blocks?.pensieve} index={turn} onOpen={onMemories} />');
    expect(source('client/src/wall/home/photo.ts')).toContain('export const PHOTO_TURN_MS = PENSIEVE_TURN_MS;');
  });

  test('only panel preview routes are slides; a member route never reaches the wall', () => {
    expect(wallSlides(block).map((slide) => slide.year)).toEqual([2019, 2025, 2012]);
    expect(wallYears(wallSlides(block))).toEqual([2012, 2019, 2025]);
    expect(wall(0)).not.toContain('/api/m/pensieve/');
  });

  test('one photo shows, with its year, how long ago, names and place, and its year chip marked without colour alone', () => {
    const html = wall(0);
    expect(html.match(/<img /g)).toHaveLength(3);
    expect(html.match(/class="on"/g)).toHaveLength(2); // the shown photo and its year chip
    expect(html).toContain('<img class="on" src="/api/panel/m/pensieve/asset/a/preview"');
    expect(html).toContain('<div class="pv-yr">2019</div>');
    expect(html).toContain('<div class="pv-k">seven years ago</div>');
    expect(html).toContain('<div class="pv-t">Nora and Eli</div>');
    expect(html).toContain('<div class="pv-s">Pine Ridge</div>');
    expect(html).toContain('<li class="on" aria-current="true">2019</li>');
    expect(html).toContain('turns every 30 s');
    expect(html).toContain('The Pensieve · on this day');
  });

  test('the next turn shows the next memory, and the turn wraps around', () => {
    expect(wall(1)).toContain('<div class="pv-yr">2025</div>');
    expect(wall(1)).toContain('<div class="pv-t">The Family</div>');
    expect(wall(4)).toContain('<div class="pv-yr">2025</div>');
    expect(wall(2)).toContain('<li class="on" aria-current="true">2012</li>');
  });

  test('C33 on the wall: plain lines, "as of" when stale, nothing at all without the block', () => {
    expect(wall(0, null)).toBe('');
    expect(wall(0, { status: 'not_connected', asOf: null, slides: [] })).toContain('The Pensieve is not connected to the house photo server yet.');
    expect(wall(0, { status: 'offline', asOf: null, slides: [] })).toContain('The house photo server is not answering right now.');
    expect(wall(0, { status: 'ok', asOf: AS_OF, slides: [] })).toContain('No photos from this day yet.');
    expect(wall(0, { ...block, status: 'stale' })).toContain('<div class="pv-wall-asof">as of 9:40 AM</div>');
  });
});

describe('C31 the page: search on top, chapters, faces, the year rail', () => {
  const today: PensieveToday = {
    status: 'ok',
    asOf: AS_OF,
    date: '2026-10-31',
    total: 30,
    years: [
      { year: 2019, ago: 'seven years ago', count: 24, videos: 1, items: [NORA, item('m2', 2019), item('m3', 2019), item('m4', 2019), item('m5', 2019), item('m6', 2019, { kind: 'video', durationSec: 75, video: '/api/m/pensieve/asset/m6/video' })] },
      { year: 2012, ago: 'fourteen years ago', count: 6, videos: 1, items: [CROC, item('k2', 2012, { people: ['Maya'] })] },
    ],
  };

  test('before anything answers, the page says it is looking — never blank, never an error', () => {
    const html = renderToStaticMarkup(createElement(Pensieve, { now: NOW }));
    expect(html).toContain('<h1 class="pvisually-hidden">The Pensieve</h1>');
    expect(html).toContain('placeholder="Find a photo… “crocodile”"');
    expect(html).toContain('Looking in the Pensieve…');
    expect(html.indexOf('pv-find')).toBeLessThan(html.indexOf('On this day'));
  });

  test('one chapter per year, newest first, a lead photo with names and place, three more and "+N more"', () => {
    const html = renderToStaticMarkup(createElement(PensieveChapters, { today, failed: false, years: today.years, now: NOW, onOpen: NOOP }));
    expect(html).toContain('2 Halloweens · 28 photos, 2 videos');
    expect(html.indexOf('id="pv-year-2019"')).toBeLessThan(html.indexOf('id="pv-year-2012"'));
    expect(html).toContain('<span class="pv-chap-y">2019</span><span class="pv-chap-ago">seven years ago</span><span class="pv-chap-cnt">23 photos, 1 video</span>');
    expect(html).toContain('<b>Nora and Eli</b><span>Pine Ridge</span>');
    expect(html).toContain('src="/api/m/pensieve/asset/a1a1a1a1-0000-4000-8000-000000002019/preview"');
    expect(html).toContain('+20<small>more</small>');
    // A chapter led by a video still leads with a photo when it has one. C44: the
    // badge is the play mark and the length; the button still says "Play the video" in words.
    expect(html).toContain('<b>Maya</b>');
    expect(html).toMatch(/<span class="pv-vid"><svg[^>]*>[\s\S]*?<\/svg><span>0:42<\/span><\/span><span class="pv-vh">Play the video<\/span>/);
    expect(html).not.toContain('video 0:42');
  });

  test('C33 on the page: words for every state', () => {
    const chapters = (t: PensieveToday | null, failed = false) => renderToStaticMarkup(createElement(PensieveChapters, { today: t, failed, years: t?.years ?? [], now: NOW, onOpen: NOOP }));
    expect(chapters(null, true)).toContain('The Pensieve could not be reached just now.');
    expect(chapters({ ...today, status: 'not_connected', years: [] })).toContain('The Pensieve is not connected to the house photo server yet.');
    expect(chapters({ ...today, status: 'offline', years: [] })).toContain('The house photo server is not answering right now.');
    expect(chapters({ ...today, years: [] })).toContain('No photos from this day yet.');
    expect(chapters({ ...today, status: 'stale' })).toContain('These are the photos as of 9:40 AM');
  });

  test('the family’s faces open their photos; the rail marks its year with a dot and aria-pressed', () => {
    const faces = renderToStaticMarkup(createElement(PensievePeopleSection, { people: PEOPLE_ONE, onMember: NOOP, onPerson: NOOP }));
    expect(faces).toContain('<a class="pv-pp-row" href="/pensieve/member/u-nora">');
    expect(faces).toContain('src="/api/m/pensieve/person/primary/p2/face"');
    // One server: no server is named.
    expect(faces).not.toContain('Upstairs');
    expect(renderToStaticMarkup(createElement(PensievePeopleSection, { people: { status: 'ok', people: [], family: [], unlinked: [] }, onMember: NOOP, onPerson: NOOP }))).toBe('');
    expect(renderToStaticMarkup(createElement(PensievePeopleSection, { people: null, onMember: NOOP, onPerson: NOOP }))).toBe('');
    const rail = renderToStaticMarkup(createElement(PensieveRail, { years: [2012, 2019], active: 2012, onJump: NOOP }));
    expect(rail).toContain('2012 to 2019');
    expect(rail).toContain('<button type="button" aria-pressed="true">2012</button>');
    expect(rail).toContain('<button type="button" aria-pressed="false">2019</button>');
  });

  test('results replace the chapters while searching, with years, video badges and every state in words', () => {
    const page = source('client/src/screens/Pensieve.tsx');
    expect(page).toMatch(/\{searchingNow \? \(\s*<PensieveResults/);
    expect(SEARCH_DEBOUNCE_MS).toBeGreaterThanOrEqual(250);
    expect(SEARCH_DEBOUNCE_MS).toBeLessThanOrEqual(500);
    const results = (found: Parameters<typeof PensieveResults>[0]['found'], searching = false) =>
      renderToStaticMarkup(createElement(PensieveResults, { query: 'crocodile', found, searching, onBack: NOOP, onOpen: NOOP, nowYear: 2026 }));
    expect(results(null, true)).toContain('Looking…');
    const hit = results({ query: 'crocodile', status: 'ok', items: [CROC, item('z', 2013)], failed: false });
    expect(hit).toContain('2 for “crocodile”');
    expect(hit).toContain('<span>2012 · 2013</span>');
    expect(hit).toContain('<span class="pv-yrchip">2012</span>');
    expect(hit).toMatch(/<span class="pv-vid"><svg[^>]*>[\s\S]*?<\/svg><span>0:42<\/span><\/span>/);
    expect(hit).not.toContain('video 0:42');
    expect(hit).toContain('Videos are in there too.');
    expect(hit).toContain('Play the video from 2012, fourteen years ago');
    expect(results({ query: 'crocodile', status: 'ok', items: [], failed: false })).toContain('Nothing found for “crocodile”.');
    expect(results({ query: 'crocodile', status: 'offline', items: [], failed: true })).toContain('The Pensieve could not search just now.');
    expect(results({ query: 'crocodile', status: 'not_connected', items: [], failed: false })).toContain('not connected to the house photo server');
    // A stale answer to an older query never shows under a newer one.
    expect(results({ query: 'croc', status: 'ok', items: [CROC], failed: false })).toContain('Looking…');
  });
});

describe('C32 the open photo', () => {
  const list = [NORA, CROC, item('last', 2016)];
  const viewer = (index: number) => renderToStaticMarkup(createElement(PensieveViewer, {
    items: list, index, label: '2019', people: FACES, nowYear: 2026, onIndex: NOOP, onClose: NOOP,
  }));

  test('a photo fills the viewer with its year, names, place and date, and a face chip per person', () => {
    const html = viewer(0);
    expect(html).toContain('role="dialog" aria-modal="true"');
    expect(html).toContain('<img src="/api/m/pensieve/asset/a1a1a1a1-0000-4000-8000-000000002019/preview" alt="Nora and Eli · Pine Ridge"/>');
    expect(html).toContain('2019 · seven years ago');
    expect(html).toContain('<div class="pv-viewer-t">Nora and Eli</div>');
    expect(html).toContain('Pine Ridge · Thursday, October 31, 2019');
    expect(html).toContain('<img src="/api/m/pensieve/person/primary/p1/face" alt=""/>Nora');
    expect(html).toContain('1 of 3 · 2019');
    expect(html).toContain('Close');
    expect(html).toMatch(/<button type="button" disabled="">.*Previous<\/button>/);
  });

  test('a face chip shows the portrait from the photo\'s own server, when a name is on two servers', () => {
    const grandmaNora: PensievePerson = { id: 'p9', server: 's2', serverName: 'Grandma', name: 'Nora', immichName: 'Nora R', userId: 'u-nora', face: '/api/m/pensieve/person/s2/p9/face' };
    const onS2 = item('b2b2b2b2-0000-4000-8000-000000002019', 2019, { server: 's2', people: ['Nora'] });
    const open = (items: PensieveItem[]) => renderToStaticMarkup(createElement(PensieveViewer, {
      items, index: 0, label: '2019', people: [...FACES, grandmaNora], nowYear: 2026, onIndex: NOOP, onClose: NOOP,
    }));
    const primary = open([NORA]);
    expect(primary).toContain('<img src="/api/m/pensieve/person/primary/p1/face" alt=""/>Nora');
    expect(primary).not.toContain('/person/s2/');
    const second = open([onS2]);
    expect(second).toContain('<img src="/api/m/pensieve/person/s2/p9/face" alt=""/>Nora');
    expect(second).not.toContain('/person/primary/');
  });

  test('a video plays inline from its Burrow video route, with the preview as its poster', () => {
    const html = viewer(1);
    expect(html).toContain('<video src="/api/m/pensieve/asset/c0c0c0c0-0000-4000-8000-000000000012/video" poster="/api/m/pensieve/asset/c0c0c0c0-0000-4000-8000-000000000012/preview" controls="" playsInline="" preload="metadata">');
    expect(html).toContain('2012 · fourteen years ago · video 0:42');
    expect(html).not.toMatch(/disabled="">[^<]*<svg[^>]*>.*Previous/);
  });

  test('Escape closes, the arrows step, and the ends stop', () => {
    expect(viewerKey('Escape', 1, 3)).toBe('close');
    expect(viewerKey('ArrowLeft', 1, 3)).toBe(0);
    expect(viewerKey('ArrowRight', 1, 3)).toBe(2);
    expect(viewerKey('ArrowLeft', 0, 3)).toBeNull();
    expect(viewerKey('ArrowRight', 2, 3)).toBeNull();
    expect(viewerKey('a', 1, 3)).toBeNull();
    expect(viewer(2)).toMatch(/<button type="button" disabled="">Next/);
  });
});

describe('C34 and the house rules: tokens only, the right ink, no secrets in the client', () => {
  const css = source('client/src/pensieve.css');

  test('pensieve.css has no colour literal, transitions only opacity, clips rather than hides', () => {
    expect(css.length).toBeGreaterThan(2000);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    const transitions = [...css.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1]!);
    expect(transitions).toEqual(['opacity 1.6s ease', 'none']);
    expect(css).not.toMatch(/overflow(-x)?:\s*hidden/);
    expect(css).not.toMatch(/min-height:\s*100%/);
    expect(css).not.toContain('var(--ink-3)');
  });

  test('sheets take --ink*, the ground and the viewer take --on-*', () => {
    const color = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{[^}]*?(?:^|[;\\s])color:\\s*var\\(--([a-z0-9-]+)\\)`))?.[1];
    };
    const sheet = ['.pv-hline', '.pv-strip-year', '.pv-hmeta', '.pv-sheet', '.pv-line', '.pv-chap-y', '.pv-chap-ago', '.pv-pp-h', '.pv-pp-tx', '.pv-pp-empty', '.pv-how', '.pv-find-box'];
    const ground = ['.pv-page', '.pv-hint', '.pv-sec h2', '.pv-stale', '.pv-asof', '.pv-viewer', '.pv-viewer-k', '.pv-viewer-t', '.pv-viewer-s', '.pv-panel .pv-eyebrow', '.pv-panel .pv-t', '.pv-panel .pv-wall-line'];
    for (const selector of sheet) expect(color(selector), selector).toMatch(/^ink(-2)?$/);
    for (const selector of ground) expect(color(selector), selector).toMatch(/^on-/);
  });

  test('every Pensieve control clears 44px and says touch-action: manipulation', () => {
    for (const selector of ['.pv-go', '.pv-more button, .pv-cells button', '.pv-pp-row', '.pv-rail button', '.pv-back', '.pv-viewer button']) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const body = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
      expect(body.length, selector).toBeGreaterThan(0);
      expect(Number(body.match(/min-height:\s*([\d.]+)px/)?.[1]), selector).toBeGreaterThanOrEqual(44);
      expect(body, selector).toContain('touch-action: manipulation');
    }
  });

  test('a selected year says so in shape and weight, never colour alone', () => {
    expect(css).toMatch(/\.pv-rail button\[aria-pressed='true'\]::before \{ content: '● '; \}/);
    expect(css).toMatch(/\.pv-panel \.pv-yearrow li\.on::before \{ content: '● ';/);
  });

  test('no client file names the photo server’s address, its key, or its own API', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?|css)$/.test(name)) files.push(path);
      }
    };
    walk(join(ROOT, 'client/src'));
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((path) => path.endsWith('Pensieve.tsx'))).toBe(true);
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      expect(text, path).not.toMatch(/10\.7\.1\.100|:2283|x-api-key|BURROW_IMMICH|\/api\/search\/smart|\/api\/assets\//);
    }
  });

  test('the page is a family door: routed for anyone but a guest', () => {
    const app = source('client/src/App.tsx');
    expect(app).toContain("path === '/pensieve' && me.role !== 'guest' ? (");
    expect(app).toContain('<Pensieve key={me.id} go={go} />');
    // A family member's page is a family door too.
    expect(app).toContain("pensieveMember && me.role !== 'guest' ? (");
  });
});

describe('C42 the year rail spans the library; a year opens its photos, newest first', () => {
  const LIBRARY: PensieveLibrary = {
    status: 'ok',
    asOf: AS_OF,
    first: 1969,
    last: 2026,
    years: [2026, 2025, 2019, 2012, 2009, 2008, 1969].map((year) => ({ year, count: 10 })),
  };

  test('the subtitle names the library’s first year, and says nothing it does not know', () => {
    expect(librarySubtitle(LIBRARY)).toBe('The family’s photos · 1969 to today');
    expect(librarySubtitle(null)).toBe('The family’s photos');
    expect(librarySubtitle({ ...LIBRARY, first: null, last: null, years: [] })).toBe('The family’s photos');
    const page = source('client/src/screens/Pensieve.tsx');
    expect(page).toContain('sub={librarySubtitle(library)}');
  });

  test('the rail lists every library year newest first, counts "<first> to <last>", and says "as of" when stale', () => {
    const years = LIBRARY.years.map((entry) => entry.year);
    const rail = renderToStaticMarkup(createElement(PensieveRail, { years, active: null, onJump: NOOP, library: LIBRARY, now: NOW }));
    expect(rail).toContain('<span class="pv-n">1969 to 2026</span>');
    const order = [...rail.matchAll(/aria-pressed="(?:true|false)">(\d{4})</g)].map((m) => Number(m[1]));
    expect(order).toEqual([2026, 2025, 2019, 2012, 2009, 2008, 1969]);
    const stale = renderToStaticMarkup(createElement(PensieveRail, { years, active: 2009, onJump: NOOP, library: { ...LIBRARY, status: 'stale' }, now: NOW }));
    expect(stale).toContain('1969 to 2026 · as of 9:40 AM');
    expect(stale).toContain('<button type="button" aria-pressed="true">2009</button>');
  });

  test('the page wires the rail to the library and to a year page, not to today’s chapters', () => {
    const page = source('client/src/screens/Pensieve.tsx');
    expect(page).toContain('<PensieveRail years={libraryYears} active={null} onJump={openYear} library={library} now={now} />');
    expect(page).toContain('<PensieveRail years={libraryYears} active={yearView.year} onJump={openYear} library={library} now={now} />');
    expect(page).toMatch(/\) : yearView \? \(\s*<>\s*<PensieveRail/);
    expect(page).not.toContain('scrollIntoView');
    const client = source('client/src/api.ts');
    expect(client).toContain("call<PensieveLibrary>('/api/m/pensieve/years', { signal })");
    expect(client).toContain("call<PensieveYearPage>(`/api/m/pensieve/year/${encodeURIComponent(String(year))}${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`, { signal })");
  });

  const cells = (n: number, year: number) => Array.from({ length: n }, (_, i) => item(`y${year}-${i}`, year));
  const yearPage = (view: YearView) => renderToStaticMarkup(createElement(PensieveYearPhotos, { view, onBack: NOOP, onMore: NOOP, onOpen: NOOP, nowYear: 2026 }));
  const base: YearView = { year: 2009, items: null, status: 'ok', nextCursor: null, failed: false, loadingMore: false };

  test('a year shows its photos and videos with "Load more" while the house has more', () => {
    const video = item('v2009', 2009, { kind: 'video', durationSec: 7, video: '/api/m/pensieve/asset/v2009/video' });
    const first = yearPage({ ...base, items: [...cells(95, 2009), video], nextCursor: 'next' });
    expect(first).toContain('<h2>Photos from 2009</h2><span class="pv-n">95 photos, 1 video so far</span>');
    expect(first).toContain('<b>2009</b><span>seventeen years ago · newest first</span>');
    expect(first.match(/<img /g)).toHaveLength(96);
    expect(first).not.toContain('pv-yrchip'); // every cell is the same year
    expect(first).toContain('<button class="pv-load" type="button">Load more from 2009</button>');
    const all = yearPage({ ...base, items: [...cells(130, 2009), video], nextCursor: null });
    expect(all).toContain('<span class="pv-n">130 photos, 1 video</span>');
    expect(all).not.toContain('pv-load');
    expect(yearPage({ ...base, items: cells(96, 2009), nextCursor: 'next', loadingMore: true })).toContain('<button class="pv-load" type="button" disabled="">Loading…</button>');
  });

  test('C33 on a year page: words for every state, never blank', () => {
    expect(yearPage(base)).toContain('Looking…');
    expect(yearPage({ ...base, items: [], failed: true })).toContain('The Pensieve could not open 2009 just now.');
    expect(yearPage({ ...base, items: [], status: 'not_connected' })).toContain('The Pensieve is not connected to the house photo server yet.');
    expect(yearPage({ ...base, items: [], status: 'offline' })).toContain('The house photo server is not answering right now.');
    expect(yearPage({ ...base, items: [] })).toContain('No photos from 2009 on the house photo server.');
    expect(yearPage({ ...base, items: cells(3, 2009), nextCursor: 'next', failed: true })).toContain('The next photos could not be loaded just now. Try again.');
  });

  test('"Load more" clears 44px, says touch-action: manipulation, and takes --ink on the sheet', () => {
    const css = source('client/src/pensieve.css');
    const body = css.match(/\n\.pv-load \{([^}]*)\}/)?.[1] ?? '';
    expect(Number(body.match(/min-height:\s*([\d.]+)px/)?.[1])).toBeGreaterThanOrEqual(44);
    expect(body).toContain('touch-action: manipulation');
    expect(body).toMatch(/(?:^|\s)color: var\(--ink\);/);
  });
});

describe('C43 "+N more" opens the whole day of that year', () => {
  const twelve = [NORA, ...Array.from({ length: 11 }, (_, i) => item(`d${i}`, 2019))];
  const day: PensieveToday = {
    status: 'ok', asOf: AS_OF, date: '2026-10-31', total: 72,
    years: [{ year: 2019, ago: 'seven years ago', count: 72, videos: 0, items: twelve }],
  };
  const chapters = (days?: Record<number, DayOpen>) => renderToStaticMarkup(createElement(PensieveChapters, { today: day, failed: false, years: day.years, now: NOW, onOpen: NOOP, days }));

  test('closed, the chapter shows the lead, three more and "+68 more", and the tile asks for the day', () => {
    const html = chapters();
    expect(html).toContain('+68<small>more</small>');
    expect(html.match(/<img /g)).toHaveLength(4);
    expect(source('client/src/screens/Pensieve.tsx')).toContain('onClick={() => onMore(entry.year)}');
    expect(source('client/src/screens/Pensieve.tsx')).toContain('days={days}\n              onMore={openDay}');
    expect(source('client/src/api.ts')).toContain('call<PensieveDay>(`/api/m/pensieve/today/${encodeURIComponent(String(year))}`, { signal })');
  });

  test('open, every one of the 72 shows, the chapter’s own twelve first, none twice', () => {
    const rest = Array.from({ length: 60 }, (_, i) => item(`r${i}`, 2019));
    const html = chapters({ 2019: { items: [...twelve.slice(3), ...rest, twelve[0]!], status: 'ok', failed: false } });
    expect(html.match(/<img /g)).toHaveLength(72);
    expect(html).not.toContain('<small>more</small>');
    const ids = [...html.matchAll(/asset\/([^/]+)\/(?:thumb|preview)/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(72);
    expect(ids.slice(0, 12)).toEqual(twelve.map((i) => i.id));
    expect(html).not.toContain('Search finds them');
  });

  test('while it loads, or when it cannot, the chapter keeps its photos and says so in words', () => {
    const loading = chapters({ 2019: { items: null, status: 'ok', failed: false } });
    expect(loading).toContain('Looking for the rest…');
    expect(loading.match(/<img /g)).toHaveLength(12);
    expect(chapters({ 2019: { items: [], status: 'offline', failed: true } })).toContain('The rest of this day could not be opened just now.');
    expect(chapters({ 2019: { items: [], status: 'offline', failed: false } })).toContain('the photos the page already had');
    expect(chapters({ 2019: { items: [], status: 'not_connected', failed: false } })).toContain('The Pensieve is not connected to the house photo server yet.');
  });

  test('a day that could not be opened keeps "+N more" so it can be tried again (review 87527a5)', () => {
    expect(chapters({ 2019: { items: [], status: 'offline', failed: true } })).toContain('+60<small>more</small>');
    expect(chapters({ 2019: { items: [], status: 'offline', failed: false } })).toContain('+60<small>more</small>');
    expect(chapters({ 2019: { items: null, status: 'ok', failed: false } })).not.toContain('<small>more</small>');
    expect(chapters({ 2019: { items: [], status: 'not_connected', failed: false } })).not.toContain('<small>more</small>');
    expect(source('client/src/screens/Pensieve.tsx')).toContain('if (before && !dayRetryable(before)) return;');
  });
});

describe('C44 the three surfaces agree in words', () => {
  test('a video badge is the play mark and the length, or "video" once when the length is unknown', () => {
    const unknown = item('vx', 2016, { kind: 'video', durationSec: null, video: '/api/m/pensieve/asset/vx/video' });
    const results = renderToStaticMarkup(createElement(PensieveResults, {
      query: 'x', found: { query: 'x', status: 'ok', items: [unknown, CROC], failed: false }, searching: false, onBack: NOOP, onOpen: NOOP, nowYear: 2026,
    }));
    expect(results).toMatch(/<span class="pv-vid"><svg[^>]*>[\s\S]*?<\/svg><span>video<\/span><\/span>/);
    expect(results).toMatch(/<span class="pv-vid"><svg[^>]*>[\s\S]*?<\/svg><span>0:42<\/span><\/span>/);
    expect(results).not.toMatch(/video\s+video/);
    const viewer = renderToStaticMarkup(createElement(PensieveViewer, { items: [unknown], index: 0, label: 'x', people: [], nowYear: 2026, onIndex: NOOP, onClose: NOOP }));
    expect(viewer).toContain('2016 · ten years ago · video</div>');
    expect(viewer).not.toMatch(/video\s+video/);
    expect(videoWords(null)).toBe('video');
    expect(videoWords(42)).toBe('video 0:42');
  });

  test('photos and videos are named apart', () => {
    expect(photoVideoWords(581, 6)).toBe('581 photos, 6 videos');
    expect(photoVideoWords(1, 1)).toBe('1 photo, 1 video');
    expect(photoVideoWords(0, 2)).toBe('2 videos');
    expect(photoVideoWords(0, 0)).toBe('0 photos');
    expect(photosAndVideos(587, 6)).toBe('581 photos, 6 videos');
  });

  test('the home counts every year of the day, including one that holds only a video', () => {
    const widget: PensieveWidget = { ...WIDGET, dayYears: [2025, 2020, 2019, 2016, 2012] }; // 2020 held only a video
    const model = pensieveHomeRow(widget, NOW);
    if (model.kind !== 'photos') throw new Error('expected photos');
    expect(model.meta).toBe('5 Halloweens, 2012 to 2025');
    const older: PensieveWidget = { ...WIDGET, dayYears: [2025, 2019, 2016, 2012, 2008] };
    const span = pensieveHomeRow(older, NOW);
    expect(span.kind === 'photos' && span.meta).toBe('5 Halloweens, 2008 to 2025');
  });

  test('the home strip leads with every year whose photo has a named person, newest first, before the rest', () => {
    const widget: PensieveWidget = {
      ...WIDGET,
      dayYears: [2025, 2019, 2016, 2012],
      years: [
        { year: 2025, ago: 'last year', item: item('gadget', 2025) },
        { year: 2019, ago: 'seven years ago', item: NORA },
        { year: 2016, ago: 'ten years ago', item: item('box', 2016) },
        { year: 2012, ago: 'fourteen years ago', item: item('k12', 2012, { people: ['Maya'] }) },
      ],
    };
    const model = pensieveHomeRow(widget, NOW);
    if (model.kind !== 'photos') throw new Error('expected photos');
    expect(model.strip.map((photo) => photo.year)).toEqual([2019, 2012, 2025]);
    expect(model.title).toBe('On this day · 2019, seven years ago · Nora and Eli');
  });

  test('People (frame I): a family member once with every server that links them; the unlinked under each server\'s name', () => {
    const html = renderToStaticMarkup(createElement(PensievePeopleSection, { people: PEOPLE_TWO, onMember: NOOP, onPerson: NOOP }));
    expect(html).toContain('<section aria-label="People"><div class="pv-sec"><h2>People</h2><span class="pv-n">who is in the photos</span></div>');
    expect(html).toContain('<h3 class="pv-pp-h">The family</h3>');
    expect(html.match(/>Maya</g)).toHaveLength(1);
    expect(html).toContain('Maya<small>Upstairs and Downstairs</small>');
    expect(html).toContain('Nora<small>Upstairs only</small>');
    expect(html).toContain('src="/api/m/pensieve/person/s2/p9/face"');
    expect(html).toContain('<h3 class="pv-pp-h">Not linked yet</h3>');
    expect(html).toMatch(/<p class="pv-pp-srv">Upstairs<\/p>.*Eli<small>Upstairs<\/small>.*<p class="pv-pp-srv">Downstairs<\/p>.*Grandpa<small>Downstairs<\/small>/s);
    expect(html).toContain('data-un=""');
    expect(serverWords(['A', 'B', 'C'])).toBe('A, B and C');
  });

  test('People (frame J): nobody linked yet says so, in the approved words', () => {
    const empty: PensievePeople = { status: 'ok', people: FACES.map((p) => ({ ...p, userId: null })), family: [], unlinked: [{ server: 'primary', serverName: 'Upstairs', people: FACES }] };
    const html = renderToStaticMarkup(createElement(PensievePeopleSection, { people: empty, onMember: NOOP, onPerson: NOOP }));
    expect(html).toContain('<p class="pv-pp-empty">Nobody is linked to a person in Immich yet.</p>');
  });

  test('a member\'s page reads as a person\'s, with Load more while there are more', () => {
    const view: MemberView = {
      member: { userId: 'u-maya', name: 'Maya', face: '/api/m/pensieve/person/s2/p9/face' },
      items: [item('m1', 2024, { server: 's2' }), item('m1', 2024)], status: 'ok', nextCursor: 'abc', failed: false, gone: false, loadingMore: false,
    };
    const html = renderToStaticMarkup(createElement(PensieveMemberPhotos, { view, onBack: NOOP, onMore: NOOP, onOpen: NOOP, nowYear: 2026 }));
    expect(html).toContain('<b>Maya</b>');
    expect(html).toContain('src="/api/m/pensieve/person/s2/p9/face"');
    expect(html).toContain('Load more of Maya');
    expect(html).toContain('so far');
    const done = renderToStaticMarkup(createElement(PensieveMemberPhotos, { view: { ...view, items: [], nextCursor: null }, onBack: NOOP, onMore: NOOP, onOpen: NOOP }));
    expect(done).toContain('No photos of Maya yet.');
    expect(done).not.toContain('Load more');
    const gone = renderToStaticMarkup(createElement(PensieveMemberPhotos, { view: { ...view, gone: true, failed: true }, onBack: NOOP, onMore: NOOP, onOpen: NOOP }));
    expect(gone).toContain('not linked to anyone in the photos any more');
  });

  test('Load more keeps two servers\' photos that share an id, and drops only a true repeat', () => {
    const a = item('same-id', 2024);
    const b = item('same-id', 2024, { server: 's2' });
    const c = item('other', 2023, { server: 's2' });
    const out = appendNew([a], [b, a, c, b]);
    expect(out.map((i) => `${i.server}:${i.id}`)).toEqual(['primary:same-id', 's2:same-id', 's2:other']);
  });
});
