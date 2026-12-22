/**
 * A calendar chosen on the Connections page shows its color, its name and its
 * people wherever its events are drawn; a house set up in .env looks as it did.
 * Every name, id and title is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed, WallPerson } from '../client/src/api.ts';
import { besideHouse, feedColor, feedOf } from '../client/src/calendar-feed.ts';
import { CalendarLegend, DayCell } from '../client/src/screens/Calendar.tsx';
import { CalendarDayBody } from '../client/src/screens/CalendarToday.tsx';
import { TodayCard } from '../client/src/wall/home/TodayCard.tsx';
import { WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import { eventFaces, ownersOf } from '../client/src/wall/people/match.ts';
import { WallDaySheet, WallMonth } from '../client/src/wall/views/WallMonth.tsx';
import { buildMonth, dayCard, type WallCalendarMonth } from '../client/src/wall/views/month.ts';
import { WeekEventSheet } from '../client/src/wall/views/week/WallWeek.tsx';
import { buildWeek, eventFacts, weekDayCard, type WallCalendarWeek } from '../client/src/wall/views/week/week.ts';

/** Tuesday 24 November 2026, 8 AM in the house's zone. */
const NOW = Date.parse('2026-11-24T14:00:00Z');
const DAY = '2026-11-25';
const person = (id: string, name: string): WallPerson => ({ id, name, names: [name], face: `/face/${id}` });
const PEOPLE = [person('u-alex', 'Alex'), person('u-sam', 'Sam'), person('u-nora', 'Nora')];
const feed = (id: string, label: string, over: Partial<CalendarFeed> = {}): CalendarFeed => ({
  id, label, person: null, kind: id === 'family' ? 'house' : id === 'work' ? 'work' : 'people', color: null, people: [], state: 'connected',
  account_email: null, last_synced_at: new Date(NOW - 60_000).toISOString(), last_error: null, stale: false, ...over,
}) as CalendarFeed;
const JOINT = 'c0a1b2c3d';
// As the wall is told them: the people's names, never their ids.
const PAGE = [feed('family', 'House', { color: 'green' }), feed(JOINT, 'Alex & Sam', { color: 'plum', people: [{ id: '', name: 'Alex' }, { id: '', name: 'Sam' }] })];
const ENV = [feed('family', 'Family'), feed('work', 'Alex · work', { person: { id: '', name: 'Alex' }, people: [{ id: '', name: 'Alex' }] })];
const event = (from: string, title: string, hour: number | null): CalendarEvent => ({
  id: `${from}:${title}`, feed: from as CalendarEvent['feed'], title, location: null, all_day: hour === null,
  start: hour === null ? null : `${DAY}T${hour + 6}:00:00.000Z`, end: hour === null ? null : `${DAY}T${hour + 7}:00:00.000Z`,
  start_date: hour === null ? DAY : null, end_date: hour === null ? '2026-11-26' : null, days: [DAY],
  start_label: hour === null ? null : `${hour}:00 AM`, end_label: null,
});
const PAGE_EVENTS = [event('family', 'Bins out', 9), event(JOINT, 'Dinner booking', 10), event(JOINT, 'Anniversary', null)];
const ENV_EVENTS = [event('family', 'Bins out', 9), event('work', 'Site visit', 10)];
const monthData = (feeds: CalendarFeed[], events: CalendarEvent[]): WallCalendarMonth => ({
  month: '2026-11', today: '2026-11-24', now: new Date(NOW).toISOString(), tz: 'America/Chicago', grid: { from: '2026-11-01', to: '2026-12-05' },
  kept: { from: '2026-10-25', to: '2027-01-23' }, events, work_label: 'Work', synced_at: new Date(NOW).toISOString(), stale: false, feeds,
});
const weekData = (feeds: CalendarFeed[], events: CalendarEvent[]): WallCalendarWeek => ({
  from: '2026-11-22', to: '2026-11-28', today: '2026-11-24', now: new Date(NOW).toISOString(), tz: 'America/Chicago',
  kept: { from: '2026-10-25', to: '2027-01-23' }, events, work_label: 'Work', synced_at: new Date(NOW).toISOString(), stale: false, feeds,
});
const draw = (node: ReactNode) => renderToStaticMarkup(createElement(WallFacesProvider, { people: PEOPLE, children: node }));
const monthOf = (feeds: CalendarFeed[], events: CalendarEvent[]) => {
  const data = monthData(feeds, events);
  const model = buildMonth({ cursor: { year: 2026, month: 10 }, data, kept: data.kept, now: NOW, failed: false });
  return draw(createElement(WallMonth, { model, data, kept: data.kept, failed: false, now: NOW, visible: false }));
};
const weekOf = (feeds: CalendarFeed[], events: CalendarEvent[], who: string | null = null) =>
  buildWeek({ from: '2026-11-22', data: weekData(feeds, events), now: NOW, failed: false, person: who, people: PEOPLE });

describe('a calendar\'s color and name', () => {
  test('come from its feed; one set in .env has neither', () => {
    expect(feedOf(`${JOINT}:a:b`)).toBe(JOINT);
    expect(feedColor(PAGE, JOINT)).toBe('plum');
    expect(feedColor(ENV, 'family')).toBeUndefined();
    expect(feedColor(undefined, 'family')).toBeUndefined();
    expect(besideHouse(PAGE, JOINT)).toBe('Alex & Sam');
    expect(besideHouse(PAGE, 'family')).toBeNull();
    expect(besideHouse(ENV, 'work')).toBeNull();
  });

  test('every color a parent can pick is an ink rule in app.css', () => {
    const css = readFileSync(new URL('../client/src/app.css', import.meta.url), 'utf8');
    for (const color of ['green', 'plum', 'blue', 'ochre']) {
      expect(css).toContain(`[data-cal-color='${color}'] { --cal-family: var(--cal-${color}); --on-cal-family: var(--on-cal-${color}); }`);
    }
  });
});

describe('whose faces an event wears', () => {
  const calendar = { feeds: PAGE };
  const faces = (title: string) => eventFaces(title, PEOPLE, null, ownersOf(calendar, `${JOINT}:x`, PEOPLE));

  test('the calendar\'s people, matched by the names the wall is told', () => {
    expect(faces('Dinner booking')).toEqual({ kind: 'people', ids: ['u-alex', 'u-sam'] });
    expect(ownersOf(calendar, 'family:x', PEOPLE)).toEqual([]);
    expect(ownersOf({ feeds: ENV }, 'work:x', PEOPLE)).toEqual([]);
    expect(ownersOf(null, `${JOINT}:x`, PEOPLE)).toEqual([]);
  });

  test('a title that says which of them it is for shows that one; anyone else it names comes after', () => {
    expect(faces('Sam: dentist')).toEqual({ kind: 'people', ids: ['u-sam'] });
    expect(faces('Nora\'s recital')).toEqual({ kind: 'people', ids: ['u-alex', 'u-sam', 'u-nora'] });
  });

  test('a name two people share, or nobody on the wall has, picks no face', () => {
    expect(ownersOf(calendar, `${JOINT}:x`, [...PEOPLE, { id: 'u-sam-2', name: 'Sam' }])).toEqual(['u-alex']);
    expect(ownersOf(calendar, `${JOINT}:x`, [])).toEqual([]);
  });

  test('and so the week of one person holds their calendar\'s events', () => {
    const titles = (who: string) => weekOf(PAGE, PAGE_EVENTS, who).timed.flat().map((part) => part.event.title);
    expect(titles('u-sam')).toEqual(['Bins out', 'Dinner booking']);
    expect(titles('u-nora')).toEqual(['Bins out']);
  });
});

describe('the wall', () => {
  test('Month: lines, bars and the key carry each calendar\'s color, and there is no work key without a work calendar', () => {
    const html = monthOf(PAGE, PAGE_EVENTS);
    expect(html).toMatch(/data-month-chip="" data-cal-color="green"/);
    expect(html).toMatch(/data-month-chip="" data-cal-color="plum"/);
    expect(html).toMatch(/data-month-bar="[^"]*Anniversary" data-cal-color="plum"/);
    expect(html).toContain('<em>House</em>');
    expect(html).toContain('<em>Alex &amp; Sam</em>');
    expect(html).not.toContain('wall-month-key-work');
  });

  test('Month: says how many calendars are up to date in words that fit the number', () => {
    expect(monthOf(PAGE, PAGE_EVENTS)).toContain('Both calendars up to date');
    expect(monthOf([...PAGE, feed('c11111111', 'Garden', { color: 'ochre' })], PAGE_EVENTS)).toContain('All calendars up to date');
  });

  test('a day opened from Month or Week names the calendar beside the house\'s', () => {
    const data = monthData(PAGE, PAGE_EVENTS);
    const cards = [dayCard(DAY, data, data.kept, NOW, false), weekDayCard(DAY, weekOf(PAGE, PAGE_EVENTS), weekData(PAGE, PAGE_EVENTS), NOW, null, PEOPLE)];
    for (const card of cards) {
      const html = draw(createElement(WallDaySheet, { card, mark: 'WORK', onClose: () => {} }));
      expect(html.match(/wall-month-tag is-calendar">Alex &amp; Sam</g)).toHaveLength(2);
      expect(html).not.toContain('is-calendar">House');
      expect(html.match(/data-event-faces="u-alex u-sam"/g)).toHaveLength(2);
    }
  });

  test('Week: an opened event says its calendar\'s name in its color', () => {
    const data = weekData(PAGE, PAGE_EVENTS);
    const html = draw(createElement(WeekEventSheet, {
      model: weekOf(PAGE, PAGE_EVENTS), data, id: `${JOINT}:Dinner booking`, day: DAY, now: NOW, people: PEOPLE, weather: undefined, dinner: undefined, onClose: () => {},
    }));
    expect(html).toContain('data-cal-color="plum">Alex &amp; Sam</span>');
    expect(eventFacts(PAGE_EVENTS[0]!, DAY, '2026-11-24', 'America/Chicago', 'Work', PAGE).calendar).toBe('House');
  });

  test('Week: an event before or after the grid\'s hours keeps its calendar\'s color', () => {
    const read = (file: string) => readFileSync(new URL(`../client/src/wall/views/week/${file}`, import.meta.url), 'utf8');
    expect(read('WallWeek.tsx')).toMatch(/className="wall-week-strip"[^>]*data-cal-color=\{feedColor\(model\.feeds, line\.first\.event\.feed\)\}/);
    expect(read('wall-week.css')).toContain('.wall-week-strip[data-cal-color] time { color: var(--cal-family); }');
  });

  test('Today: a row carries the color, and the calendar\'s people', () => {
    const calendar = { date: DAY, events: PAGE_EVENTS, stale: false, feeds: PAGE, synced_at: null } as unknown as CalendarDayView;
    const html = draw(createElement(TodayCard, { calendar, now: new Date(`${DAY}T13:00:00Z`), places: ['people'] }));
    expect(html).toMatch(/data-today-row="later" data-cal-color="plum"/);
    expect(html).toContain('data-event-faces="u-alex u-sam"');
  });

  test('a house set up in .env is drawn with no color and the key it always had', () => {
    const html = monthOf(ENV, ENV_EVENTS);
    expect(html).not.toContain('data-cal-color');
    expect(html).toContain('aria-hidden="true"></i>Family</span>');
    expect(html).toContain('wall-month-key-work');
    expect(eventFacts(ENV_EVENTS[0]!, DAY, '2026-11-24', 'America/Chicago', 'Work', ENV).calendar).toBe('Family calendar');
  });
});

describe('the phone and desktop calendar', () => {
  test('the legend, the grid and today\'s list carry each calendar\'s color', () => {
    expect(renderToStaticMarkup(createElement(CalendarLegend, { feeds: PAGE }))).toContain(`data-feed="${JOINT}" data-cal-color="plum"`);
    const cell = renderToStaticMarkup(createElement(DayCell, {
      day: DAY, cursor: { year: 2026, month: 10 }, today: '2026-11-24', selected: null, events: PAGE_EVENTS, feeds: PAGE, onOpen: () => {},
    }));
    expect(cell).toContain('data-cal-color="green"');
    // The title gets the cell's room, not the calendar's name.
    expect(cell).toContain('Dinner booking');
    expect(cell).not.toContain('Alex &amp; Sam');
    const view = { date: DAY, events: PAGE_EVENTS, stale: false, feeds: PAGE, synced_at: null, pill: null } as unknown as CalendarDayView;
    expect(renderToStaticMarkup(createElement(CalendarDayBody, { view, surface: 'card' } as never))).toContain(`data-cal-feed="${JOINT}" data-cal-color="plum"`);
  });

  test('every calendar but work takes the family rules, so a chosen one is never left without a color', () => {
    for (const path of ['calendar.css', 'calendar-today.css']) {
      expect(readFileSync(new URL(`../client/src/${path}`, import.meta.url), 'utf8')).not.toMatch(/feed=['"]family['"]\]/);
    }
  });
});
