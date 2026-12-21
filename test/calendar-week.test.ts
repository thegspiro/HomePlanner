import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  CalendarEvent,
  CalendarFeed,
  CalendarRange,
} from '../client/src/api.ts';
import {
  CalendarView,
  fetchWindow,
  readCalendarView,
  shiftWeek,
  sundayOf,
  weekGrid,
  weekTitle,
  writeCalendarView,
} from '../client/src/screens/Calendar.tsx';

const ROOT = join(import.meta.dir, '..');
const NOW = new Date('2026-11-05T15:00:00.000Z');
const NOOP = () => undefined;

function source(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

/** Every rule body for a selector, including declarations repeated in media lanes. */
function bodies(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(^|[,{}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
    .map((match) => match[2] ?? '');
}

const FAMILY: CalendarFeed = {
  id: 'family',
  label: 'Family',
  person: null,
  kind: 'house',
  color: null,
  people: [],
  state: 'connected',
  account_email: 'family@example.com',
  last_synced_at: '2026-11-05T14:56:00.000Z',
  last_error: null,
  stale: false,
};

const WORK: CalendarFeed = {
  id: 'work',
  label: 'Dad · work',
  person: { id: 'usr_alex', name: 'Dad' },
  kind: 'work',
  color: null,
  people: [{ id: 'usr_alex', name: 'Dad' }],
  state: 'connected',
  account_email: 'alex@example.com',
  last_synced_at: '2026-11-05T14:56:00.000Z',
  last_error: null,
  stale: false,
};

/**
 * The 2026-11-01 week is the DST seam in America/Chicago — the clocks go back
 * at 02:00 on the Sunday the grid opens on. Every placement below is by the
 * server's `days`, so the seam can only bite if the grid stops trusting it.
 */
const EVENTS: CalendarEvent[] = [
  {
    id: 'work:dst-sunday',
    feed: 'work',
    title: 'Contract review — Acme (confidential)',
    location: 'Zoom',
    all_day: false,
    start: '2026-11-01T20:00:00.000Z',
    end: '2026-11-01T21:00:00.000Z',
    start_date: null,
    end_date: null,
    days: ['2026-11-01'],
    start_label: '2:00 PM',
    end_label: '3:00 PM',
  },
  {
    id: 'family:fall-break',
    feed: 'family',
    title: 'Fall break',
    location: null,
    all_day: true,
    start: null,
    end: null,
    start_date: '2026-11-02',
    end_date: '2026-11-03',
    days: ['2026-11-02'],
    start_label: null,
    end_label: null,
  },
  {
    id: 'family:grandma',
    feed: 'family',
    title: 'Grandma stays',
    location: 'The Burrow',
    all_day: true,
    start: null,
    end: null,
    start_date: '2026-11-10',
    end_date: '2026-11-13',
    days: ['2026-11-10', '2026-11-11', '2026-11-12'],
    start_label: null,
    end_label: null,
  },
  {
    id: 'family:late-drive',
    feed: 'family',
    title: 'Drive home from Nana’s',
    location: 'I-30',
    all_day: false,
    start: '2026-11-08T04:30:00.000Z',
    end: '2026-11-08T06:30:00.000Z',
    start_date: null,
    end_date: null,
    days: ['2026-11-07', '2026-11-08'],
    start_label: '10:30 PM',
    end_label: '12:30 AM',
  },
  ...Array.from({ length: 4 }, (_, index): CalendarEvent => ({
    id: `work:busy-${index}`,
    feed: 'work',
    title: `Sponsor call ${index + 1}`,
    location: null,
    all_day: false,
    start: `2026-11-05T1${index + 4}:00:00.000Z`,
    end: `2026-11-05T1${index + 4}:30:00.000Z`,
    start_date: null,
    end_date: null,
    days: ['2026-11-05'],
    start_label: `${index + 8}:00 AM`,
    end_label: `${index + 8}:30 AM`,
  })),
];

const RANGE: CalendarRange = {
  from: '2026-11-01',
  to: '2026-12-05',
  tz: 'America/Chicago',
  events: EVENTS,
  synced_at: '2026-11-05T14:56:00.000Z',
  stale: false,
  feeds: [FAMILY, WORK],
};

function weekHtml(
  week = '2026-11-01',
  over: Partial<{
    today: string;
    selected: string | null;
    range: CalendarRange | null;
    reachable: boolean;
  }> = {},
): string {
  return renderToStaticMarkup(
    createElement(CalendarView, {
      cursor: { year: 2026, month: 10 },
      today: over.today ?? '2026-11-05',
      selected: over.selected ?? null,
      range: over.range === undefined ? RANGE : over.range,
      reachable: over.reachable ?? true,
      now: NOW,
      keeper: false,
      view: 'week',
      week,
      onMonth: NOOP,
      onView: NOOP,
      onWeek: NOOP,
      onToday: NOOP,
      onOpenDay: NOOP,
      onCloseDay: NOOP,
      onKeeper: NOOP,
    }),
  );
}

function monthHtml(today = '2026-11-05'): string {
  return renderToStaticMarkup(
    createElement(CalendarView, {
      cursor: { year: 2026, month: 10 },
      today,
      selected: null,
      range: RANGE,
      reachable: true,
      now: NOW,
      keeper: false,
      view: 'month',
      week: '2026-11-01',
      onMonth: NOOP,
      onView: NOOP,
      onWeek: NOOP,
      onToday: NOOP,
      onOpenDay: NOOP,
      onCloseDay: NOOP,
      onKeeper: NOOP,
    }),
  );
}

function cellFor(html: string, day: string): string {
  const start = html.indexOf(`data-cal-day="${day}"`);
  expect(start, `the grid prints a cell for ${day}`).toBeGreaterThan(-1);
  const open = html.lastIndexOf('<button', start);
  const close = html.indexOf('</button>', start);
  return html.slice(open, close + '</button>'.length);
}

function todayDays(html: string): string[] {
  return [...html.matchAll(
    /<button[^>]*data-cal-day="([^"]+)"[^>]*data-today="true"[^>]*>/g,
  )].map((match) => match[1] ?? '');
}

describe('the week helpers', () => {
  test('finds the Sunday on or before a day, including the spring DST seam', () => {
    expect(sundayOf('2026-11-05')).toBe('2026-11-01');
    expect(sundayOf('2026-11-01')).toBe('2026-11-01');
    expect(sundayOf('2026-11-07')).toBe('2026-11-01');
    expect(sundayOf('2026-03-11')).toBe('2026-03-08');
  });

  test('builds one exact Sunday-through-Saturday fetch window across DST', () => {
    expect(weekGrid('2026-03-08').days).toEqual([
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
      '2026-03-11',
      '2026-03-12',
      '2026-03-13',
      '2026-03-14',
    ]);
    expect(weekGrid('2026-11-01').to).toBe('2026-11-07');
  });

  test('titles weeks within a month, across months, and across years', () => {
    expect(weekTitle('2026-11-01')).toBe('Nov 1 – 7, 2026');
    expect(weekTitle('2026-11-29')).toBe('Nov 29 – Dec 5, 2026');
    expect(weekTitle('2026-12-27')).toBe('Dec 27, 2026 – Jan 2, 2027');
  });

  test('shifts whole weeks in either direction and leaves zero unchanged', () => {
    expect(shiftWeek('2026-11-01', -1)).toBe('2026-10-25');
    expect(shiftWeek('2026-11-01', 0)).toBe('2026-11-01');
    expect(shiftWeek('2026-11-01', 1)).toBe('2026-11-08');
  });

  test('reads only the week preference and falls back honestly', () => {
    expect(readCalendarView({ getItem: () => 'week' })).toBe('week');
    expect(readCalendarView({ getItem: () => 'month' })).toBe('month');
    expect(readCalendarView({ getItem: () => null })).toBe('month');
    expect(readCalendarView({
      getItem: () => { throw new Error('storage is blocked'); },
    })).toBe('month');
  });

  test('a blocked preference write cannot break the calendar', () => {
    expect(() => writeCalendarView('week', {
      setItem: () => { throw new Error('storage is blocked'); },
    })).not.toThrow();
  });
});

describe('the wrapper', () => {
  test('selects exact month and seven-day week fetch windows', () => {
    const cursor = { year: 2026, month: 10 };
    const month = fetchWindow('month', cursor, '2026-11-01');
    const week = fetchWindow('week', cursor, '2026-11-01');

    expect(month).toEqual({ from: '2026-11-01', to: '2026-12-05' });
    expect(week).toEqual({ from: '2026-11-01', to: '2026-11-07' });
    expect(weekGrid(week.from).days).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
    ]);
  });

  test('feeds either grid through the same range request', () => {
    const screen = source('client/src/screens/Calendar.tsx');
    const helperStart = screen.indexOf('export function fetchWindow(');
    const helperEnd = screen.indexOf('\nexport const CALENDAR_VIEW_KEY', helperStart);
    const wrapperStart = screen.indexOf('export function Calendar(');
    const helper = screen.slice(helperStart, helperEnd);
    const wrapper = screen.slice(wrapperStart);

    expect(helperStart).toBeGreaterThan(-1);
    expect(helperEnd).toBeGreaterThan(helperStart);
    expect(wrapperStart).toBeGreaterThan(-1);
    expect(helper).toContain('weekGrid(week)');
    expect(helper).toContain('monthGrid(cursor)');
    expect(wrapper).toContain('() => fetchWindow(view, cursor, week)');
    expect(wrapper).toContain('api.calendarRange(fetchRange.from, fetchRange.to)');
    expect(wrapper.match(/api\.calendarRange\(/g) ?? []).toHaveLength(1);
  });

  test('Escape and the close callback dismiss only the sheet', () => {
    const screen = source('client/src/screens/Calendar.tsx');
    const wrapperStart = screen.indexOf('export function Calendar(');
    const wrapper = screen.slice(wrapperStart);
    const escapeStart = wrapper.indexOf('const onKey =');
    const escapeEnd = wrapper.indexOf("window.addEventListener('keydown'", escapeStart);
    const closeStart = wrapper.indexOf('onCloseDay=');
    const closeEnd = wrapper.indexOf('\n      onKeeper=', closeStart);
    const escapePath = wrapper.slice(escapeStart, escapeEnd);
    const closePath = wrapper.slice(closeStart, closeEnd);

    expect(wrapperStart).toBeGreaterThan(-1);
    expect(escapeStart).toBeGreaterThan(-1);
    expect(escapeEnd).toBeGreaterThan(escapeStart);
    expect(closeStart).toBeGreaterThan(-1);
    expect(closeEnd).toBeGreaterThan(closeStart);
    expect(escapePath).toContain("if (event.key === 'Escape') setSelected(null)");
    expect(closePath).toContain('onCloseDay={() => setSelected(null)}');
    expect(escapePath).not.toContain('setView');
    expect(escapePath).not.toContain('writeCalendarView');
    expect(closePath).not.toContain('setView');
    expect(closePath).not.toContain('writeCalendarView');
  });

  test('Today derives its jump from the active house timezone', () => {
    const screen = source('client/src/screens/Calendar.tsx');
    const wrapperStart = screen.indexOf('export function Calendar(');
    const wrapper = screen.slice(wrapperStart);
    const todayStart = wrapper.indexOf('onToday={() => {');
    const todayEnd = wrapper.indexOf('\n      onOpenDay=', todayStart);
    const todayPath = wrapper.slice(todayStart, todayEnd);

    expect(wrapperStart).toBeGreaterThan(-1);
    expect(todayStart).toBeGreaterThan(-1);
    expect(todayEnd).toBeGreaterThan(todayStart);
    expect(todayPath).toContain('const houseToday = todayIn(range?.tz ?? null);');
    expect(todayPath).toContain('setCursor(monthOf(houseToday))');
    expect(todayPath).toContain('setWeek(sundayOf(houseToday))');
    expect(todayPath).not.toContain('new Date(');
    expect(todayPath).not.toContain('Date.now(');
  });
});

describe('the week view', () => {
  test('draws seven ordered days with the week bar and selected view control', () => {
    const html = weekHtml();
    const days = [...html.matchAll(/class="cal-wk-day"[^>]*data-cal-day="([^"]+)"/g)]
      .map((match) => match[1] ?? '');
    const viewButtons = [...html.matchAll(/<button class="cal-view"[^>]*>/g)]
      .map((match) => match[0]);

    expect(html.length).toBeGreaterThan(0);
    expect(days.length).toBeGreaterThan(0);
    expect(days).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
    ]);
    expect(html).toContain(`>${weekTitle('2026-11-01')}<`);
    expect(html).toContain('aria-label="The week before"');
    expect(html).toContain('aria-label="The week after"');
    expect(html).toContain('class="cal-viewbar"');
    expect(html).toContain('class="cal-viewtoggle"');
    expect(viewButtons.length).toBeGreaterThan(0);
    expect(viewButtons).toHaveLength(2);
    expect(viewButtons.find((button) => button.includes('data-view="month"')))
      .toContain('aria-pressed="false"');
    expect(viewButtons.find((button) => button.includes('data-view="week"')))
      .toContain('aria-pressed="true"');
  });

  test('prints every event on every touched day without the month overflow cap', () => {
    const first = weekHtml('2026-11-01');
    const second = weekHtml('2026-11-08');
    const busy = cellFor(first, '2026-11-05');

    expect(EVENTS.length).toBeGreaterThan(0);
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    expect(first).not.toContain('>Grandma stays<');
    expect(second.match(/>Grandma stays</g) ?? []).toHaveLength(3);
    for (const day of ['2026-11-10', '2026-11-11', '2026-11-12']) {
      expect(cellFor(second, day), day).toContain('>Grandma stays<');
    }
    for (const day of ['2026-11-08', '2026-11-09', '2026-11-13', '2026-11-14']) {
      expect(cellFor(second, day), day).not.toContain('>Grandma stays<');
    }
    expect(cellFor(first, '2026-11-07')).toContain('>Drive home from Nana’s<');
    expect(cellFor(second, '2026-11-08')).toContain('>Drive home from Nana’s<');
    for (let index = 1; index <= 4; index += 1) {
      expect(busy).toContain(`>Sponsor call ${index}<`);
    }
    expect(busy.match(/>Sponsor call \d</g) ?? []).toHaveLength(4);
    expect(busy).not.toContain('more<');
  });

  test('marks today once, opens the selected day sheet, and keeps an offline week useful', () => {
    const html = weekHtml();
    const selected = weekHtml('2026-11-01', { selected: '2026-11-07' });
    const offline = weekHtml('2026-11-01', { range: null });
    const today = cellFor(html, '2026-11-05');

    expect(html.length).toBeGreaterThan(0);
    expect(selected.length).toBeGreaterThan(0);
    expect(offline.length).toBeGreaterThan(0);
    expect(html.match(/data-today="true"/g) ?? []).toHaveLength(1);
    expect(today).toContain('data-today="true"');
    expect(today).toContain('class="cal-wk-head"');
    expect(selected).toContain('data-cal-detail="2026-11-07"');
    expect(selected).toContain('class="cal-detail-backdrop touch-only"');
    expect(offline.match(/class="cal-wk-day"/g) ?? []).toHaveLength(7);
    expect(offline).toContain('data-cal-state="not-connected"');
    expect(offline).toContain('The Calendar isn&#x27;t connected yet');
  });

  test('month and week obey the same today prop without consulting a clock in CalendarView', () => {
    const month = monthHtml('2026-11-05');
    const week = weekHtml('2026-11-01', { today: '2026-11-05' });
    const screen = source('client/src/screens/Calendar.tsx');
    const start = screen.indexOf('export function CalendarView(');
    const end = screen.indexOf('\nexport function Calendar(', start);
    const viewSource = screen.slice(start, end);

    expect(month.length).toBeGreaterThan(0);
    expect(week.length).toBeGreaterThan(0);
    expect(todayDays(month).length).toBeGreaterThan(0);
    expect(todayDays(week).length).toBeGreaterThan(0);
    expect(todayDays(month)).toEqual(['2026-11-05']);
    expect(todayDays(week)).toEqual(todayDays(month));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(viewSource.length).toBeGreaterThan(0);
    expect(viewSource).not.toContain('new Date(');
    expect(viewSource).not.toContain('Date.now(');
  });

  test('week CSS is token-only, one column on glass, seven on a wide desk, and touch-safe', () => {
    const css = source('client/src/calendar.css');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map((match) => ({ selector: (match[1] ?? '').trim(), body: match[2] ?? '' }))
      .filter(({ selector }) => /(?:^|[\s,])\.cal-wk-/.test(selector));
    const single = bodies(css, '.cal-wk');
    const dayRules = bodies(css, '.cal-wk-day');
    const wideStart = css.indexOf('@media (min-width: 700px) {');
    const wide = css.slice(wideStart);
    const seven = bodies(wide, '.cal-wk');

    expect(css.length).toBeGreaterThan(0);
    expect(rules.length).toBeGreaterThan(0);
    for (const { selector, body } of rules) {
      expect(selector.length, 'a week selector is present').toBeGreaterThan(0);
      expect(body.length, `${selector} has a non-empty rule`).toBeGreaterThan(0);
      expect(body, `${selector} carries no colour literal`).not.toMatch(
        /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i,
      );
      const paint = [...body.matchAll(
        /(?:^|;)\s*(?:color|background(?:-color)?|border|box-shadow|outline)\s*:\s*([^;]+)/gi,
      )].map((match) => (match[1] ?? '').trim());
      for (const value of paint) {
        if (value === '0' || value === 'none') continue;
        expect(value, `${selector} paint resolves through a token`).toMatch(/var\(--[\w-]+\)/);
      }
    }
    expect(single.length).toBeGreaterThan(0);
    expect(single[0]).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(wideStart).toBeGreaterThan(-1);
    expect(wide.length).toBeGreaterThan(0);
    expect(seven.length).toBeGreaterThan(0);
    expect(seven[0]).toMatch(/grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\)/);
    expect(dayRules.length).toBeGreaterThan(0);
    expect(dayRules[0]).toMatch(/overflow-wrap:\s*anywhere/);
    expect(dayRules[0]).toMatch(/touch-action:\s*manipulation/);
  });
});
