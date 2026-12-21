/**
 * The people row and the person filter (run ISA wall-kit F1,
 * ISC-17, ISC-18; approved mockup beats-2-week.html, its default and one-person states).
 * Every name, id and title is made up. The real touches on the built page are
 * walked in Chrome by evidence/beats-week.ts (week-person, week-after-home).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarEvent, CalendarFeed, WallPerson } from '../client/src/api.ts';
import { WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import { chooseFace, showsFor } from '../client/src/wall/people/filter.ts';
import { EVENT_RING_PX, ringsFor } from '../client/src/wall/people/EventRings.tsx';
import { PeopleRow } from '../client/src/wall/people/PeopleRow.tsx';
import { buildWeek, weekDayCard, type WallCalendarWeek } from '../client/src/wall/views/week/week.ts';
import { createWeekStore, WEEK_START } from '../client/src/wall/views/week/state.ts';
import { WallWeekNav } from '../client/src/wall/views/week/WallWeek.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const NOW = Date.parse('2026-11-24T20:34:00Z');

const person = (id: string, name: string, face: string | null = null): WallPerson => ({ id, name, names: [name], face });
const PAPA = person('u-papa', 'Papa', '/api/panel/m/pensieve/face/u-papa?v=1');
const ALMA = person('u-alma', 'Alma');
const BEA = person('u-bea', 'Beatrix');
const PEOPLE = [PAPA, ALMA, BEA];
const withFaces = (node: ReactNode, people: WallPerson[] = PEOPLE) => renderToStaticMarkup(createElement(WallFacesProvider, { people, children: node }));

let n = 0;
const at = (day: string, hour: number) => new Date(Date.parse(`${day}T${String(hour + 6).padStart(2, '0')}:00:00Z`)).toISOString();
function event(title: string, feed: 'family' | 'work' = 'family', day = '2026-11-25', hour = 10): CalendarEvent {
  n += 1;
  return { id: `${feed}:p${n}`, feed, title, location: null, all_day: false, start: at(day, hour), end: at(day, hour + 1), start_date: null, end_date: null, days: [day], start_label: null, end_label: null };
}
const FEEDS: CalendarFeed[] = [
  { id: 'family', label: 'Family', person: null, kind: 'house', color: null, people: [], state: 'connected', account_email: null, last_synced_at: new Date(NOW - 60_000).toISOString(), last_error: null, stale: false },
  { id: 'work', label: 'Papa · work', person: { id: 'u-papa', name: 'Papa' }, kind: 'work', color: null, people: [{ id: 'u-papa', name: 'Papa' }], state: 'connected', account_email: null, last_synced_at: new Date(NOW - 60_000).toISOString(), last_error: null, stale: false },
];
const week = (events: CalendarEvent[]): WallCalendarWeek => ({
  from: '2026-11-22', to: '2026-11-28', today: '2026-11-24', now: new Date(NOW).toISOString(), tz: 'America/Chicago',
  kept: { from: '2026-10-25', to: '2027-01-23' }, events, work_label: 'Papa', synced_at: new Date(NOW - 60_000).toISOString(), stale: false, feeds: FEEDS,
});

describe('filter: one person\'s week plus the whole family\'s, said in words (ISC-17)', () => {
  const EVENTS = [event("Alma's piano"), event('Beatrix and Alma swim'), event('Bake the pies'), event('Sponsor call', 'work'), event("Beatrix's dentist")];

  test('filter: a person shows their events and the family\'s; a work event is its person\'s; everyone shows all', () => {
    const titles = (personId: string | null) => buildWeek({ from: '2026-11-22', data: week(EVENTS), now: NOW, failed: false, person: personId, people: PEOPLE })
      .timed.flat().map((part) => part.event.title).sort();
    expect(titles(null)).toEqual(["Alma's piano", 'Bake the pies', 'Beatrix and Alma swim', "Beatrix's dentist", 'Sponsor call']);
    expect(titles('u-alma')).toEqual(["Alma's piano", 'Bake the pies', 'Beatrix and Alma swim']);
    expect(titles('u-papa')).toEqual(['Bake the pies', 'Sponsor call']);
    expect(showsFor('u-alma', { kind: 'family' })).toBe(true);
    expect(showsFor('u-alma', { kind: 'people', ids: ['u-bea'] })).toBe(false);
    expect(showsFor(null, { kind: 'people', ids: ['u-bea'] })).toBe(true);
  });

  test('filter: the words say whose week shows, in the bar and on an opened day', () => {
    const m = buildWeek({ from: '2026-11-22', data: week(EVENTS), now: NOW, failed: false, person: 'u-bea', people: PEOPLE });
    expect(m.whose).toBe('Beatrix + family');
    expect(buildWeek({ from: '2026-11-22', data: week(EVENTS), now: NOW, failed: false, person: null, people: PEOPLE }).whose).toBe("everyone's week");
    expect(weekDayCard('2026-11-25', m, week(EVENTS), NOW, 'u-bea', PEOPLE).sub).toBe('3 things · Beatrix and the whole family');
    expect(withFaces(createElement(WallWeekNav))).toContain('<small data-week-whose="">everyone&#x27;s week</small>');
  });

  test('filter: a tap chooses a face, the same face again or All shows everyone', () => {
    expect(chooseFace(null, 'u-alma')).toBe('u-alma');
    expect(chooseFace('u-alma', 'u-alma')).toBeNull();
    expect(chooseFace('u-alma', 'u-bea')).toBe('u-bea');
    expect(chooseFace('u-alma', null)).toBeNull();
  });

  test('filter: the row is All then each person, the chosen one told by a tick, its name underlined and its words, never colour alone', () => {
    const html = withFaces(createElement(PeopleRow, { people: PEOPLE, chosen: 'u-bea', onChoose: () => {} }));
    expect(html.match(/<button/g)).toHaveLength(4);
    expect(html).toMatch(/data-wall-person="all" aria-pressed="false" aria-label="Everyone"/);
    expect(html).toMatch(/class="wall-ppl-btn is-on" data-wall-person="u-bea" aria-pressed="true" aria-label="Beatrix&#x27;s week, showing"/);
    expect(html.match(/class="wall-ppl-tick"/g)).toHaveLength(1);
    expect(html).toContain('<span class="wall-ppl-name">Beatrix</span>');
    // Papa's chosen face is his picture; a person with none is their letter.
    expect(html).toContain('data-person-face=""');
    expect(html).toContain('<b aria-hidden="true">A</b>');
    const css = source('client/src/wall/people/people-row.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.wall-ppl-btn\.is-on \.wall-ppl-name \{[^}]*text-decoration: underline/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|transition/);
    const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(4);
    expect(sizes.filter((px) => px < 20)).toEqual([]);
    // Each control is a finger's size.
    expect(css).toMatch(/\.wall-ppl-btn \{[^}]*min-width: 66px; height: 104px/);
    // With no family on the panel there is no row to filter by.
    expect(renderToStaticMarkup(createElement(PeopleRow, { people: [], chosen: null, onChoose: () => {} }))).toBe('');
  });

  test('filter: an event\'s rings at a page\'s size: the people it names, the family\'s mark for none, a count past the most', () => {
    expect(ringsFor({ kind: 'family' }, PEOPLE)).toMatchObject({ family: true });
    expect(ringsFor({ kind: 'people', ids: ['u-bea', 'u-alma'] }, PEOPLE).shown.map((p) => p.id)).toEqual(['u-bea', 'u-alma']);
    expect(ringsFor({ kind: 'people', ids: ['u-bea', 'u-alma', 'u-papa'] }, PEOPLE)).toMatchObject({ more: 2 });
    expect(EVENT_RING_PX).toEqual({ tiny: 30, bar: 40, chip: 28 });
  });
});

describe('filter clears: the wall is shared, so going home shows everyone again (ISC-18)', () => {
  test('filter clears: the page empties its store when it is drawn and when it goes, which the door does on every return home', () => {
    const store = createWeekStore();
    const told: number[] = [];
    store.subscribe(() => told.push(1));
    store.set({ person: 'u-bea', offset: 1 });
    store.reset();
    expect(store.get()).toEqual(WEEK_START);
    expect(told).toHaveLength(2);
    // The page resets it on mount and on unmount; the door holding it is unmounted whenever the wall goes home
    // (WallViewHost draws a door only while its view shows; the idle return and Home both set the view to home).
    const page = source('client/src/wall/views/week/WallWeek.tsx');
    expect(page).toMatch(/useEffect\(\(\) => \{\n    weekStore\.reset\(\);\n    return \(\) => weekStore\.reset\(\);\n  \}, \[\]\);/);
    expect(source('client/src/wall/views/WallViewHost.tsx')).toContain(") : view === 'day' ? (\n        <WallDayDoor");
  });
});
