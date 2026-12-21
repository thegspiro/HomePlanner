/**
 * The wall's Today card (run ISA burrow-wall-command-center, F1: ISC-14, ISC-15,
 * ISC-16, ISC-90, ISC-91). The card's choice of rows is a pure function of the
 * calendar block and the clock; the markup is checked through the real
 * component. Fit inside the card is a layout claim and is measured in a real
 * browser, not here.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed } from '../client/src/api.ts';
import { todayCard, TODAY_BUDGET } from '../client/src/wall/home/today.ts';
import { TodayCard } from '../client/src/wall/home/TodayCard.tsx';

const NOW = new Date('2026-11-21T20:30:00Z'); // 2:30 PM in the house's zone

function timed(id: string, startIso: string, endIso: string, title: string, label: string): CalendarEvent {
  return {
    id: `family:${id}`, feed: 'family', title, location: null, all_day: false,
    start: startIso, end: endIso, start_date: null, end_date: null,
    days: ['2026-11-21'], start_label: label, end_label: null,
  };
}
function allDay(id: string, title: string): CalendarEvent {
  return {
    id: `family:${id}`, feed: 'family', title, location: null, all_day: true,
    start: null, end: null, start_date: '2026-11-21', end_date: '2026-11-22',
    days: ['2026-11-21'], start_label: null, end_label: null,
  };
}
const FRESH: CalendarFeed = {
  id: 'family', label: 'Family', person: null, kind: 'house', color: null, people: [], state: 'connected', account_email: null,
  last_synced_at: '2026-11-21T20:25:00Z', last_error: null, stale: false,
};
function view(events: CalendarEvent[], feeds: CalendarFeed[] = [FRESH], stale = false): CalendarDayView {
  return {
    date: '2026-11-21', events, stale, feeds,
    synced_at: feeds[0]?.last_synced_at ?? null,
    pill: { kind: 'unknown', label: 'Dad', until: null, until_label: null, text: 'Not sure about Dad' },
  };
}

const MORNING = timed('a', '2026-11-21T14:45:00Z', '2026-11-21T15:30:00Z', 'Swim lessons', '8:45 AM');
const LUNCH = timed('b', '2026-11-21T18:00:00Z', '2026-11-21T19:00:00Z', 'Lunch with Grandma', '12:00 PM');
const DINNER = timed('c', '2026-11-22T00:30:00Z', '2026-11-22T02:30:00Z', 'Family movie night', '6:30 PM');

describe('wall Today · order', () => {
  test('time order, past struck and smaller, the next one marked "Next up"', () => {
    const card = todayCard(view([MORNING, LUNCH, DINNER]), NOW);
    expect(card.rows.map((row) => [row.title, row.kind])).toEqual([
      ['Swim lessons', 'past'], ['Lunch with Grandma', 'past'], ['Family movie night', 'next'],
    ]);
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view([MORNING, LUNCH, DINNER]), now: NOW }));
    expect(html).toContain('data-wall-card="today"');
    expect(html.match(/data-today-row="past"/g)).toHaveLength(2);
    expect(html.match(/data-today-row="next"/g)).toHaveLength(1);
    expect(html).toContain('Next up');
    // The next row is told by the words, never by colour alone (ISC-9).
    expect(html.indexOf('Next up')).toBeGreaterThan(html.indexOf('Lunch with Grandma'));
    expect(html).toMatch(/<s[\s>]/);
  });

  test('an event already under way shows as underway while the first future event still carries "Next up"', () => {
    const under = timed('d', '2026-11-21T20:00:00Z', '2026-11-21T21:00:00Z', 'Piano', '2:00 PM');
    const card = todayCard(view([MORNING, under, DINNER]), NOW);
    expect(card.rows.map((row) => [row.title, row.kind, row.time, row.flag])).toEqual([
      ['Swim lessons', 'past', '8:45 AM', null],
      ['Piano', 'later', 'Now', null],
      ['Family movie night', 'next', '6:30 PM', 'Next up'],
    ]);
    expect(card.usedPx).toBeLessThanOrEqual(TODAY_BUDGET);
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view([MORNING, under, DINNER]), now: NOW }));
    expect(html).toContain('wall-ev-now');
    expect(html).toContain('<time>Now</time>');
    expect(html).toContain('<small>Next up</small>');
  });
});

describe('wall Today · start order', () => {
  test('start order: a running 9:00 event stays above a finished 10:00 one', () => {
    const at = new Date('2026-11-21T16:30:00Z'); // 10:30 AM in the house's zone
    const running = timed('r', '2026-11-21T15:00:00Z', '2026-11-21T17:00:00Z', 'Co-op', '9:00 AM');
    const finished = timed('f', '2026-11-21T16:00:00Z', '2026-11-21T16:15:00Z', 'Dentist call', '10:00 AM');
    const card = todayCard(view([finished, running]), at);
    expect(card.rows.map((row) => [row.title, row.kind])).toEqual([['Co-op', 'next'], ['Dentist call', 'past']]);
    expect(card.rows[0]!.flag).toBe('Happening now');
  });
});

describe('wall Today · all-day', () => {
  test('all-day events list first and are never struck through as past', () => {
    const late = new Date('2026-11-22T05:00:00Z'); // 11 PM: every timed event is past
    const card = todayCard(view([MORNING, allDay('z', 'Thanksgiving week'), DINNER]), late);
    expect(card.rows[0]).toMatchObject({ title: 'Thanksgiving week', kind: 'allday', time: 'All day' });
    expect(card.rows.slice(1).map((row) => row.kind)).toEqual(['past', 'past']);
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view([allDay('z', 'Thanksgiving week')]), now: late }));
    expect(html).toContain('data-today-row="allday"');
    expect(html).not.toMatch(/<s[\s>]/);
  });
});

describe('wall Today · overflow', () => {
  test('twelve events: the next ones are kept, a "+N more" line counts the rest, and the rows fit the budget', () => {
    const many = Array.from({ length: 12 }, (_, i) => {
      const hour = 9 + i; // 9 AM .. 8 PM, house time (UTC-6)
      const start = new Date(Date.UTC(2026, 10, 21, hour + 6, 0));
      const end = new Date(start.getTime() + 30 * 60_000);
      return timed(`m${i}`, start.toISOString(), end.toISOString(), `Thing ${i + 1}`, `${hour % 12 || 12}:00 ${hour < 12 ? 'AM' : 'PM'}`);
    });
    const card = todayCard(view(many), NOW);
    const shown = card.rows.map((row) => row.title);
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.length).toBeLessThan(12);
    // 2:30 PM: Thing 7 (3 PM) is next, and it is always on the card.
    expect(card.rows.find((row) => row.kind === 'next')!.title).toBe('Thing 7');
    expect(card.hidden).toBe(12 - shown.length);
    expect(card.more).toMatch(/^\+\d+ more/);
    expect(card.usedPx).toBeLessThanOrEqual(TODAY_BUDGET);
    // Earlier events go before later ones do.
    const firstLaterShown = card.rows.findIndex((row) => row.kind === 'later');
    expect(firstLaterShown).toBeGreaterThan(-1);
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view(many), now: NOW }));
    expect(html).toContain('data-today-more');
    expect(html).toContain(card.more!);
  });

  test('a day that fits shows no more line', () => {
    expect(todayCard(view([MORNING, DINNER]), NOW).more).toBeNull();
  });
});

describe('wall Today · empty', () => {
  test('an empty, fresh day says so in words', () => {
    const card = todayCard(view([]), NOW);
    expect(card.rows).toEqual([]);
    expect(card.empty).toBe('Nothing on the calendar today');
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view([]), now: NOW }));
    expect(html).toContain('Nothing on the calendar today');
  });

  test('a wall with no calendar block at all says so in words', () => {
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: null, now: NOW }));
    expect(html).toContain('data-wall-card="today"');
    expect(html).toContain('The calendar is not on the wall');
  });
});

describe('wall Today · another house day', () => {
  test('Monday\'s calendar held overnight never lists its events under Tuesday\'s date', () => {
    // The reviewer's order: the wall read Saturday's events, then lost the house
    // overnight; the header has moved on to Sunday in the house's zone.
    const sunday = new Date('2026-11-22T15:00:00Z'); // 9:00 AM Sunday in the house
    const card = todayCard(view([MORNING, LUNCH, DINNER]), sunday);
    expect(card.rows).toEqual([]);
    expect(card.hidden).toBe(0);
    expect(card.more).toBeNull();
    expect(card.count).toBe('');
    expect(card.empty).toBe('Not sure what is on today');
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view([MORNING, LUNCH, DINNER]), now: sunday }));
    expect(html).not.toContain('Swim lessons');
    expect(html).not.toContain('Family movie night');
    expect(html).toContain('Not sure what is on today');
  });

  test('the house day is the header\'s: 11:30 PM in the house is still the calendar\'s day, wherever UTC has got to', () => {
    const lateSaturday = new Date('2026-11-22T05:30:00Z'); // 11:30 PM Saturday in the house, Sunday in UTC
    const card = todayCard(view([MORNING, LUNCH, DINNER]), lateSaturday);
    expect(card.rows.map((row) => row.title)).toContain('Family movie night');
    expect(card.empty).toBeNull();
  });
});

describe('wall Today · stale', () => {
  test('a calendar nobody has connected never reads as an empty day', () => {
    const none: CalendarFeed = { ...FRESH, state: 'not_connected', last_synced_at: null, stale: true };
    const card = todayCard(view([], [none], true), NOW);
    expect(card.empty).toBe('Not sure what is on today');
    expect(card.notices).toEqual(['The calendar is not connected yet']);
  });

  test('a disconnected or stale feed is named in words, and an empty day is not claimed for it', () => {
    const work: CalendarFeed = {
      ...FRESH, id: 'work', label: 'Dad · work', state: 'disconnected',
      last_synced_at: '2026-11-21T10:00:00Z', stale: true,
    };
    const staleFamily: CalendarFeed = { ...FRESH, last_synced_at: '2026-11-21T15:40:00Z', stale: true };
    const both = todayCard(view([], [staleFamily, work], true), NOW);
    expect(both.notices).toEqual([
      'Family calendar last checked 9:40 AM',
      'Dad · work calendar is not connected',
    ]);
    expect(both.empty).toBe('Not sure what is on today');
    // A fresh family feed beside a broken work feed: the family's empty day is true and says whose.
    const half = todayCard(view([], [FRESH, work], true), NOW);
    expect(half.empty).toBe('Nothing on the Family calendar today');
    expect(half.notices).toEqual(['Dad · work calendar is not connected']);
    // Notices take room on the card; rows give way to them, counted on the more line.
    const crowded = todayCard(view([MORNING, LUNCH, DINNER], [staleFamily, work], true), NOW);
    expect(crowded.usedPx).toBeLessThanOrEqual(TODAY_BUDGET);
    expect(crowded.rows.find((row) => row.kind === 'next')?.title).toBe('Family movie night');
    expect(crowded.rows.length + crowded.hidden).toBe(3);
    const html = renderToStaticMarkup(createElement(TodayCard, { calendar: view([MORNING], [staleFamily, work], true), now: NOW }));
    expect(html).toContain('data-today-notice');
    expect(html.replace(/<[^>]+>/g, '')).toContain('Family calendar last checked 9:40 AM');
    const longFeed: CalendarFeed = {
      ...FRESH, id: 'work', label: 'Very Long Family Calendar Name That Should Ellipsize Cleanly', state: 'disconnected',
      last_synced_at: null, stale: true,
    };
    const longHtml = renderToStaticMarkup(createElement(TodayCard, { calendar: view([MORNING], [FRESH, longFeed], true), now: NOW }));
    expect(longHtml).toContain('<span class="wall-today-notice-name">Very Long Family Calendar Name That Should Ellipsize Cleanly</span>');
    expect(longHtml).toContain('<span class="wall-today-notice-status"> calendar is not connected</span>');
    const css = readFileSync(new URL('../client/src/wall/wall.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.wall-today-notice-name \{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.wall-today-notice-status \{[^}]*flex:\s*none/);
  });
});
