/**
 * Faces on the wall (run ISA wall-kit F1, ISC-10 to ISC-16,
 * ISC-103): the rings each event wears inside the Today row's fixed place, and
 * the person mark in a girl's progress ring and in FAMILY's rows. The parents'
 * page is test/wall-faces-page.test.tsx. Every name, id and title is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, WallPerson } from '../client/src/api.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { HomeBoard } from '../client/src/wall/home/HomeBoard.tsx';
import { EventPeople, eventRings, MOST_RINGS, READY as EVENT_PEOPLE } from '../client/src/wall/people/EventPeople.tsx';
import { RING_PX, RING_TUCK } from '../client/src/wall/people/FaceRing.tsx';
import { READY as FACES, usePersonFace, WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import { PersonMark } from '../client/src/wall/people/PersonMark.tsx';
import { TodayCard } from '../client/src/wall/home/TodayCard.tsx';
import { WALL_PLACES, wallPlacesToday } from '../client/src/wall/home/places.ts';
import { WallRemembrall } from '../client/src/wall/views/WallFamily.tsx';
import { installTinyDom } from './fixtures/tiny-dom.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const person = (id: string, name: string, names: string[] = [name], face: string | null = null): WallPerson => ({ id, name, names, face });
const CORA = person('u-cora', 'Cora', ['Cora', 'Corky']);
const DELL = person('u-dell', 'Dell');
const ETTA = person('u-etta', 'Etta');
const FAYE = person('u-faye', 'Faye');
const GWEN = person('u-gwen', 'Gwen');
const HAL = person('u-hal', 'Hal');
const PEOPLE = [HAL, CORA, DELL, ETTA, FAYE, GWEN];
const withFaces = (people: WallPerson[], node: ReactNode) => renderToStaticMarkup(createElement(WallFacesProvider, { people, children: node }));
const faces = (title: string, opts: { past?: boolean; work?: string | null; people?: WallPerson[] } = {}) =>
  withFaces(opts.people ?? PEOPLE, createElement(EventPeople, { title, past: opts.past ?? false, work: opts.work ?? null }));

describe('the lane is on', () => {
  test('its wall pieces say READY', () => {
    expect([EVENT_PEOPLE, FACES]).toEqual([true, true]);
  });
});

describe('an event wears the faces its title names (ISC-12 to ISC-16)', () => {
  test('one person: their letter in a gold ring, at the row\'s size', () => {
    const html = faces("Corky's piano");
    expect(html).toBe('<span class="wall-faces" data-event-faces="u-cora" aria-label="Cora"><span class="wall-kring" data-size="event" data-face="letter" role="img" aria-label="Cora"><b aria-hidden="true">C</b></span></span>');
  });

  test('several, in the title\'s order; three at the smaller ring', () => {
    expect(faces('Dell and Cora: carpool')).toMatch(/data-event-faces="u-dell u-cora" aria-label="Dell and Cora"><span[^>]*data-size="event"[^>]*><b aria-hidden="true">D<\/b><\/span><span[^>]*data-size="event"[^>]*><b aria-hidden="true">C<\/b>/);
    const three = faces('Etta, Faye and Gwen: swim');
    expect(three).toContain('aria-label="Etta, Faye and Gwen"');
    expect(three.match(/data-size="small"/g)).toHaveLength(3);
  });

  test('four or more: the first two and a ring that counts the rest', () => {
    const html = faces('Cora, Dell, Etta, Faye and Gwen: the fair');
    expect(html).toContain('data-event-faces="u-cora u-dell u-etta u-faye u-gwen"');
    expect(html.match(/class="wall-kring"/g)).toHaveLength(2);
    expect(html).toContain('<span class="wall-kring wall-kring-more" data-size="small" role="img" aria-label="and 3 more"><b aria-hidden="true">+3</b></span>');
  });

  test('a struck row draws its rings at the struck size', () => {
    expect(faces('Dell nap', { past: true })).toContain('data-size="past"');
    expect(faces('Church', { past: true })).toContain('data-size="past"');
  });

  test('no family member named, or only Mom or Dad: the whole family\'s mark, never one person\'s face', () => {
    for (const title of ['Church', 'Pick up mom and Annie', "Dad's dentist", 'Rosemary chicken']) {
      const html = faces(title);
      expect(html, title).toContain('data-event-faces="family"');
      expect(html, title).toContain('aria-label="The whole family"');
      expect(html, title).not.toContain('data-face="letter"');
    }
    // An older server that sends no people: every event is the family's.
    expect(faces("Corky's piano", { people: [] })).toContain('data-event-faces="family"');
  });

  test('a work event wears its person\'s face first, and keeps no family mark (ISC-16)', () => {
    expect(faces('Studio shoot', { work: 'u-hal' })).toContain('data-event-faces="u-hal"');
    expect(faces('Edit with Cora', { work: 'u-hal' })).toContain('data-event-faces="u-hal u-cora"');
  });

  test('a chosen face is its ring with the face drawn in it by the person mark, never the letter', () => {
    const chosen = [person('u-cora', 'Cora', ['Cora'], '/api/panel/m/pensieve/face/u-cora?v=0a0b0c0d')];
    const html = faces('Cora swim', { people: chosen }).replace(/^<link rel="preload"[^>]*\/>/, '');
    expect(html).toContain('<span class="wall-kring" data-size="event" data-face="photo"><span class="wall-kring-pic" role="img" aria-label="Cora"><img class="wall-person-face" data-person-face="" src="/api/panel/m/pensieve/face/u-cora?v=0a0b0c0d" alt="" draggable="false"');
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html).not.toContain('<b');
    // Beside someone with no face chosen, each ring keeps its own: the face, then the letter.
    const two = faces('Cora and Dell', { people: [...chosen, DELL] });
    expect(two.match(/<img\b/g)).toHaveLength(1);
    expect(two).toContain('<b aria-hidden="true">D</b>');
  });
});

describe('the rings fit the Today row\'s place the foundation cut (ISC-102)', () => {
  test('every count of people, ahead or struck, stays inside 120 by 54 (48 struck)', () => {
    for (let count = 0; count <= 8; count++) {
      for (const past of [false, true]) {
        const named = Array.from({ length: count }, (_, i) => person(`u-${i}`, `Name${String.fromCharCode(97 + i)}`));
        const title = named.map((p) => p.name).join(' and ') || 'Nothing named';
        const rings = eventRings(title, past, named);
        const drawn = rings.family ? 1 : rings.shown.length + (rings.more ? 1 : 0);
        expect(drawn, `${count} ${past}`).toBeLessThanOrEqual(MOST_RINGS);
        const size = RING_PX[rings.size];
        const width = size + (drawn - 1) * size * (1 - RING_TUCK);
        expect(width, `${count} people, past ${past}`).toBeLessThanOrEqual(WALL_PLACES.people.width);
        expect(size).toBeLessThanOrEqual(past ? WALL_PLACES.people.pastHeight : WALL_PLACES.people.height);
      }
    }
  });

  test('people.css carries FaceRing\'s numbers, no text under 20 px, and a letter on a row ahead at 32 px', () => {
    const css = source('client/src/wall/people/people.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(Number(/\.wall-kring \{[^}]*--s:\s*(\d+)px/.exec(css)?.[1])).toBe(RING_PX.event);
    expect(Number(/\[data-size="small"\], \.wall-kring\[data-size="past"\] \{\s*--s:\s*(\d+)px/.exec(css)?.[1])).toBe(RING_PX.small);
    expect(RING_PX.past).toBe(RING_PX.small);
    expect(Number(/\[data-size="avatar"\] \{\s*--s:\s*(\d+)px/.exec(css)?.[1])).toBe(RING_PX.avatar);
    expect(Number(/\.wall-kring \+ \.wall-kring \{ margin-left: calc\(var\(--s\) \* -([\d.]+)\)/.exec(css)?.[1])).toBe(RING_TUCK);
    expect(Number(/\.wall-kring > b \{[^}]*font-size:\s*(\d+)px/.exec(css)?.[1])).toBe(32);
    const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(2);
    expect(sizes.filter((n) => n < 20)).toEqual([]);
  });
});

describe('the person mark everywhere else the wall shows a person (ISC-10)', () => {
  test('in a girl\'s progress ring: her letter until a face is chosen, then her face in its box', () => {
    const ring = createElement(PersonMark, { shape: 'ring', id: 'u-cora', initial: 'C' });
    expect(withFaces([CORA], ring)).toBe('<i>C</i>');
    expect(withFaces([{ ...CORA, face: '/x?v=1' }], ring).replace(/^<link rel="preload"[^>]*\/>/, '')).toMatch(/^<span class="wall-ring-pic" role="img" aria-label="Cora"><img class="wall-person-face" data-person-face="" src="\/x\?v=1" alt="" draggable="false"[^>]*\/><\/span>$/);
    // Not in the panel's people (an older server): exactly as before.
    expect(renderToStaticMarkup(ring)).toBe('<i>C</i>');
  });

  test('in FAMILY\'s rows: a gold ring with their letter in place of the avatar\'s glyph', () => {
    const row = { id: 'u-cora', name: 'Cora', glyph: 'x', due: 2, studied_today: 0, mastered: 1 } as never;
    const html = withFaces([CORA], createElement(WallRemembrall, { people: [row] }));
    expect(html).toContain('<div class="wall-remembrall-who"><span class="wall-kring" data-size="avatar" data-face="letter" role="img" aria-label="Cora"><b aria-hidden="true">C</b></span><span class="name">Cora</span></div>');
    expect(html).not.toContain('class="avatar"');
    expect(renderToStaticMarkup(createElement(WallRemembrall, { people: [row] }))).toContain('<div class="avatar" aria-hidden="true">x</div>');
    // With a face chosen: the same gold ring, her face drawn in it.
    const face = withFaces([{ ...CORA, face: '/x?v=2' }], createElement(WallRemembrall, { people: [row] }));
    expect(face).toContain('<span class="wall-kring" data-size="avatar" data-face="photo"><span class="wall-kring-pic" role="img" aria-label="Cora"><img class="wall-person-face" data-person-face="" src="/x?v=2"');
    expect(face).not.toContain('class="avatar"');
  });

  test('a face that will not load is put away: the mark draws the letter it drew before a face was chosen', () => {
    const mark = source('client/src/wall/people/PersonMark.tsx');
    expect(mark).toContain('onError={() => setFailed(face)}');
    expect(mark).toContain('const face = chosen && chosen !== failed ? chosen : null;');
    // With no picture the event ring, the FAMILY ring and the progress ring are the letter's.
    expect(withFaces([CORA], createElement(PersonMark, { shape: 'event', id: 'u-cora', size: 'event' }))).toBe('<span class="wall-kring" data-size="event" data-face="letter" role="img" aria-label="Cora"><b aria-hidden="true">C</b></span>');
    expect(withFaces([{ ...CORA, face: '/x' }], createElement(PersonMark, { shape: 'event', id: 'u-cora', size: 'event', face: null }))).toContain('data-face="letter"');
    // Nobody the panel names: an event ring draws nothing, never a stray letter.
    expect(withFaces([CORA], createElement(PersonMark, { shape: 'event', id: 'u-nobody', size: 'event' }))).toBe('');
  });

  test('a failed portrait recovers on the next fresh panel poll', async () => {
    const dom = installTinyDom();
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as unknown as HTMLElement);
      const src = '/api/panel/m/pensieve/face/u-cora?v=0a0b0c0d';
      await act(async () => {
        root.render(createElement(WallFacesProvider, {
          people: [person('u-cora', 'Cora', ['Cora'], src)],
          children: createElement(PersonMark, { shape: 'event', id: 'u-cora', size: 'event' }),
        }));
      });
      const img = dom.container.querySelector('img')!;
      expect(img).not.toBeNull();
      const err = img.listeners.find((l) => l.type === 'error');
      expect(err).toBeDefined();
      await act(async () => { (err!.fn as (e: unknown) => void)({ type: 'error', target: img }); });
      expect(dom.container.querySelector('img')).toBeNull();
      expect(dom.container.textContent).toBe('C');

      // A fresh panel poll returns a new person object for Cora with the same URL: the portrait retries.
      await act(async () => {
        root.render(createElement(WallFacesProvider, {
          people: [person('u-cora', 'Cora', ['Cora'], src)],
          children: createElement(PersonMark, { shape: 'event', id: 'u-cora', size: 'event' }),
        }));
      });
      expect(dom.container.querySelector('img')?.getAttribute('src')).toBe(src);
      await act(async () => { root.unmount(); });
    } finally {
      dom.restore();
    }
  });

  test('usePersonFace answers the chosen face or null', () => {
    const Probe = ({ id }: { id: string }) => createElement('i', null, String(usePersonFace(id)));
    expect(withFaces([{ ...CORA, face: '/f' }], createElement(Probe, { id: 'u-cora' }))).toBe('<i>/f</i>');
    expect(withFaces([CORA], createElement(Probe, { id: 'u-cora' }))).toBe('<i>null</i>');
    expect(withFaces([CORA], createElement(Probe, { id: 'u-nobody' }))).toBe('<i>null</i>');
  });
});

describe('the Today card with the faces place on', () => {
  const DAY = '2026-11-22';
  const AT = new Date(`${DAY}T23:18:00Z`);
  const calendar = {
    date: DAY, stale: false, synced_at: `${DAY}T22:00:00Z`, pill: null,
    feeds: [{ id: 'family', label: 'Family', person: null, state: 'connected', account_email: null, last_synced_at: `${DAY}T22:00:00Z`, last_error: null, stale: false }],
    events: [["Corky's recital", -2], ['Dinner out', 1], ['Dell and Etta: swim', 2]].map(([title, hours], index) => ({
      id: `family:e${index}`, feed: 'family', title, location: null, all_day: false,
      start: new Date(AT.getTime() + Number(hours) * 3_600_000).toISOString(), end: new Date(AT.getTime() + Number(hours) * 3_600_000 + 1_800_000).toISOString(),
      start_date: null, end_date: null, days: [DAY], start_label: 'x', end_label: null,
    })),
  } as unknown as CalendarDayView;

  test('each row wears its own faces in its place: a person, the whole family, two people', () => {
    const html = withFaces(PEOPLE, createElement(TodayCard, { calendar, now: AT, places: ['people'] }));
    const marks = [...html.matchAll(/data-event-faces="([^"]+)"/g)].map((m) => m[1]);
    expect(marks).toEqual(['u-cora', 'family', 'u-dell u-etta']);
    expect(html.match(/<span class="wall-place" data-place="people"><span class="wall-faces"/g)).toHaveLength(3);
  });

  test('a Dad\'s-work event on the home board wears the work person\'s face first (ISC-16)', () => {
    const work = {
      ...calendar,
      feeds: [...calendar.feeds, { id: 'work', label: 'Dad · work', person: { id: 'u-hal', name: 'Hal' }, state: 'connected', account_email: null, last_synced_at: `${DAY}T22:00:00Z`, last_error: null, stale: false }],
      events: [{ ...calendar.events[1]!, id: 'work:w1', feed: 'work', title: 'Studio shoot' }],
    } as unknown as CalendarDayView;
    const html = withFaces(PEOPLE, createElement(TodayCard, { calendar: work, now: AT, places: ['people'] }));
    expect([...html.matchAll(/data-event-faces="([^"]+)"/g)].map((m) => m[1])).toEqual(['u-hal']);
    expect(source('client/src/wall/home/TodayCard.tsx')).toContain("<EventPeople title={row.title} past={row.kind === 'past'} work={workOf(calendar, row.id)} owners={ownersOf(calendar, row.id, family)} />");
  });
});

describe('the Today card on the home board: the faces take room only once a face is chosen (the Today-card rule)', () => {
  const DAY = '2026-11-22';
  const AT = new Date(`${DAY}T23:18:00Z`); // 5:18 PM in the house
  const feed = { id: 'family', label: 'Family', person: null, state: 'connected', account_email: null, last_synced_at: `${DAY}T23:10:00Z`, last_error: null, stale: false };
  /** Events every 30 minutes from noon in the house: some done by 5:18 PM, some to come. Each names a made-up person. */
  const event = (index: number, allDay = false) => {
    const start = new Date(Date.parse(`${DAY}T18:00:00Z`) + index * 30 * 60_000);
    return {
      id: `family:e${index}${allDay ? 'a' : ''}`, feed: 'family', title: `${PEOPLE[index % PEOPLE.length]!.name} made-up ${index}`, location: null,
      all_day: allDay, start: allDay ? null : start.toISOString(), end: allDay ? null : new Date(start.getTime() + 25 * 60_000).toISOString(),
      start_date: allDay ? DAY : null, end_date: allDay ? '2026-11-23' : null, days: [DAY], start_label: allDay ? null : 'x', end_label: null,
    };
  };
  const today = (html: string) => (html.match(/<section[^>]*data-wall-card="today"[\s\S]*?<\/section>/)?.[0] ?? '').replace(/<link rel="preload"[^>]*\/>/g, '');
  const rowsOf = (html: string) => (today(html).match(/data-today-row=/g) ?? []).length;
  const board = (calendar: CalendarDayView, people?: WallPerson[]) => renderToStaticMarkup(createElement(HomeBoard, {
    panel: { today: AT.toISOString(), blocks: { calendar, grocery: { needs: 1 }, ...(people ? { pensieve: { status: 'not_connected', asOf: null, slides: [], people } } : {}) } } as unknown as WallPanel,
    now: AT, lost: null, music: { busy: false, problem: '', onMedia: () => {} }, onDoor: () => {}, onRing: () => {}, pat: null,
  }));
  const days = () => {
    const out: CalendarDayView[] = [];
    for (let count = 0; count <= 14; count += 1) for (const withAllDay of [false, true]) {
      out.push({ date: DAY, stale: false, synced_at: feed.last_synced_at, pill: null, feeds: [feed], events: [...(withAllDay ? [event(99, true)] : []), ...Array.from({ length: count }, (_, i) => event(i))] } as unknown as CalendarDayView);
    }
    return out;
  };

  test('an ordinary day (no dinner, no face chosen): the card is the live card, row for row, with the family on the panel or not', () => {
    let compared = 0;
    for (const calendar of days()) {
      const live = renderToStaticMarkup(createElement(TodayCard, { calendar, now: AT, places: [] }));
      for (const people of [undefined, [], PEOPLE]) {
        const built = board(calendar, people);
        expect(today(built), `${calendar.events.length} events, ${people ? people.length : 'no'} people`).toBe(live);
        expect(built).not.toContain('data-place="people"');
        compared++;
      }
    }
    expect(compared).toBe(30 * 3);
    expect(wallPlacesToday(['people'], undefined, DAY, undefined, AT, PEOPLE)).toEqual([]);
    expect(wallPlacesToday(['people'], undefined, DAY, undefined, AT, undefined)).toEqual([]);
  });

  test('once a face is chosen every row wears its faces, and the card keeps at most one row fewer than the live card, counted on its more line', () => {
    const chosen = PEOPLE.map((p, i) => (i === 1 ? { ...p, face: '/api/panel/m/pensieve/face/u-cora?v=0a0b0c0d' } : p));
    expect(wallPlacesToday(['people'], undefined, DAY, undefined, AT, chosen)).toEqual(['people']);
    let fewer = 0;
    for (const calendar of days()) {
      const live = renderToStaticMarkup(createElement(TodayCard, { calendar, now: AT, places: [] }));
      const built = board(calendar, chosen);
      const kept = rowsOf(built);
      expect(today(built).match(/data-place="people"/g)?.length ?? 0).toBe(kept);
      expect(kept, `${calendar.events.length} events`).toBeGreaterThanOrEqual(rowsOf(live) - 1);
      expect(kept).toBeLessThanOrEqual(rowsOf(live));
      if (kept < rowsOf(live)) {
        fewer++;
        expect(today(built), 'a row left out is counted').toContain('data-today-more=""');
      }
    }
    // Only the struck rows grow (69 to 78 px for their 48 px rings), so most days keep every row.
    expect(fewer).toBeLessThan(days().length);
  });
});

describe('the wall files draw no picture element and no emoji', () => {
  test('people/ draws a picture in the person mark alone, and holds no glyph and none of the words the privacy guard fails an eager build on', () => {
    // test/wall-memories.test.tsx names PersonMark.tsx as the wall's one file for a family member's face.
    expect(source('client/src/wall/people/PersonMark.tsx').match(/<img\b/g)).toHaveLength(1);
    for (const file of ['EventPeople.tsx', 'FaceRing.tsx', 'PersonMark.tsx', 'faces.tsx', 'match.ts', 'people.css']) {
      const text = source(`client/src/wall/people/${file}`);
      if (file !== 'PersonMark.tsx') expect(text, file).not.toMatch(/<img\b/);
      expect(text, file).not.toMatch(/[\p{Extended_Pictographic}\u{FE0F}]/u);
      expect(text, file).not.toMatch(/pms|\bcycle\b|period/i);
    }
  });
});

