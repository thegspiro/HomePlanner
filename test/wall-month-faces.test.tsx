/**
 * Faces and the forecast on THE DAY's Month page (run ISA wall-kit
 * F1 and F3, ISC-12 to ISC-16 and ISC-31 on this page; approved mockup
 * beats-10-month.html). Every name, id and title is made up. The month's own
 * rules stay in test/wall-month.test.ts; the page drawn in real Chrome is
 * evidence/beats-week.ts (month, month-day, month-nofaces).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarFeed, MapWeather, WallPerson } from '../client/src/api.ts';
import { WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import { buildMonth, dayCard, type WallCalendarMonth, type WallMonthEvent } from '../client/src/wall/views/month.ts';
import { WallDaySheet, WallMonth } from '../client/src/wall/views/WallMonth.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
/** Tuesday 24 November 2026, 2:34 PM in the house's zone. */
const NOW = Date.parse('2026-11-24T20:34:00Z');

const person = (id: string, name: string, face: string | null = null): WallPerson => ({ id, name, names: [name], face });
const PEOPLE = [person('u-papa', 'Papa', '/api/panel/m/pensieve/face/u-papa?v=1'), person('u-alma', 'Alma'), person('u-bea', 'Beatrix')];
const FEEDS: CalendarFeed[] = [
  { id: 'family', label: 'Family', person: null, kind: 'house', color: null, people: [], state: 'connected', account_email: null, last_synced_at: new Date(NOW - 60_000).toISOString(), last_error: null, stale: false },
  { id: 'work', label: 'Papa · work', person: { id: 'u-papa', name: 'Papa' }, kind: 'work', color: null, people: [{ id: 'u-papa', name: 'Papa' }], state: 'connected', account_email: null, last_synced_at: new Date(NOW - 60_000).toISOString(), last_error: null, stale: false },
];
const at = (day: string, hour: number) => new Date(Date.parse(`${day}T${String(hour + 6).padStart(2, '0')}:00:00Z`)).toISOString();
let n = 0;
function timed(title: string, day: string, hour: number, feed: 'family' | 'work' = 'family'): WallMonthEvent {
  n += 1;
  return { id: `${feed}:m${n}`, feed, title, all_day: false, start: at(day, hour), end: at(day, hour + 1), start_date: null, end_date: null, days: [day], start_label: `${hour > 12 ? hour - 12 : hour}:00 ${hour >= 12 ? 'PM' : 'AM'}`, end_label: null };
}
const EVENTS = [timed("Alma's piano", '2026-11-25', 16), timed('Sponsor call', '2026-11-25', 11, 'work'), timed('Bake the pies', '2026-11-26', 13)];
const DATA: WallCalendarMonth = {
  month: '2026-11', today: '2026-11-24', now: new Date(NOW).toISOString(), tz: 'America/Chicago', grid: { from: '2026-11-01', to: '2026-12-05' },
  kept: { from: '2026-10-25', to: '2027-01-23' }, events: EVENTS, work_label: 'Papa', synced_at: new Date(NOW - 60_000).toISOString(), stale: false, feeds: FEEDS,
};
const WEATHER: MapWeather = {
  now: null,
  forecast: [{ day: '2026-11-24', condition: 'cloudy', high: 60, low: 47 }, { day: '2026-11-25', condition: 'rainy', high: 54, low: 45 }, { day: '2026-11-23', condition: 'sunny', high: 70, low: 50 }],
  forecast_at: new Date(NOW - 20 * 60_000).toISOString(),
};
const withFaces = (node: ReactNode, people: WallPerson[] = PEOPLE) => renderToStaticMarkup(createElement(WallFacesProvider, { people, children: node }));
const model = buildMonth({ cursor: { year: 2026, month: 10 }, data: DATA, kept: DATA.kept, now: NOW, failed: false });
const month = (people: WallPerson[], weather?: MapWeather) => withFaces(createElement(WallMonth, { model, data: DATA, kept: DATA.kept, failed: false, now: NOW, visible: false, weather }), people);
const tile = (html: string, day: string) => {
  const from = html.indexOf(`data-month-day="${day}"`);
  return html.slice(from, html.indexOf('</button>', from));
};

describe('faces on the Month page (ISC-12 to ISC-16)', () => {
  test('faces: each line wears its event\'s faces, a work event its person\'s, a family event the family\'s mark', () => {
    const html = month(PEOPLE);
    expect(model.workPerson).toBe('u-papa');
    expect(html).toMatch(/Alma&#x27;s piano<\/span><span class="wall-erings" data-rings="chip" data-event-faces="u-alma"/);
    expect(html).toMatch(/Sponsor call<\/span><span class="wall-erings" data-rings="chip" data-event-faces="u-papa"/);
    expect(html).toMatch(/Bake the pies<\/span><span class="wall-erings" data-rings="chip" data-event-faces="family"/);
  });

  test('faces: with no family on the panel the month draws no rings, as it did before faces', () => {
    expect(month([])).not.toContain('wall-erings');
  });

  test('faces: with the family on the panel but no face chosen yet, the month and its day draw no mark, as before faces', () => {
    // The look before release: a "whole family" mark on every line narrowed each title 27 px, so lines wrapped
    // further and events went behind "+1 more" (Today already waits for a chosen face: facesChosen).
    const noFaces = PEOPLE.map((each) => ({ ...each, face: null }));
    expect(month(noFaces)).not.toContain('wall-erings');
    const card = dayCard('2026-11-25', DATA, DATA.kept, NOW, false);
    expect(withFaces(createElement(WallDaySheet, { card, mark: 'PAPA', onClose: () => {} }), noFaces)).not.toContain('has-faces');
    // No line stretches its words (its rings sit at the right end by their own margin), and TODAY keeps its size unless a forecast shares its line.
    const css = source('client/src/wall/wall-month.css');
    expect(css).not.toMatch(/^\.wall-month-chip[^{]*> span \{[^}]*flex:/m);
    expect(css.match(/^\.wall-month-num\.is-today( \.wall-month-today-word)? \{[^}]*\}/gm)?.filter((rule) => /gap|font-size/.test(rule))).toEqual([]);
    expect(css).toContain(".wall-month-num.is-today:has(.wall-dwx) .wall-month-today-word { font-size: 20px;");
  });

  test('faces: an opened day\'s rows wear their faces, a work row its person\'s', () => {
    const card = dayCard('2026-11-25', DATA, DATA.kept, NOW, false);
    expect(card.workPerson).toBe('u-papa');
    const html = withFaces(createElement(WallDaySheet, { card, mark: 'PAPA', onClose: () => {} }));
    expect(html.match(/class="wall-month-row[^"]* has-faces"/g)).toHaveLength(2);
    expect(html).toMatch(/Sponsor call<\/b><span class="wall-month-row-faces"><span class="wall-faces" data-event-faces="u-papa"/);
    expect(renderToStaticMarkup(createElement(WallDaySheet, { card, mark: 'PAPA', onClose: () => {} }))).not.toContain('has-faces');
  });
});

describe('forecast on the Month page (ISC-31)', () => {
  test('forecast: today and each coming day the forecast holds carry its mark, high and low; a day gone by never does', () => {
    const html = month(PEOPLE, WEATHER);
    expect(tile(html, '2026-11-24')).toContain('class="wall-dwx" data-size="month" data-on="card"');
    expect(tile(html, '2026-11-24')).toContain('<b>60°</b><small>47°</small>');
    expect(tile(html, '2026-11-25')).toContain('<b>54°</b><small>45°</small>');
    expect(tile(html, '2026-11-26')).not.toContain('wall-dwx');
    // A day gone by is never drawn with a forecast, even one the forecast still names.
    expect(tile(html, '2026-11-23')).not.toContain('wall-dwx');
    expect(month(PEOPLE)).not.toContain('wall-dwx');
  });

  test('forecast: an opened day says its forecast in words; the door hands the month the panel\'s weather', () => {
    const card = dayCard('2026-11-25', DATA, DATA.kept, NOW, false);
    const html = withFaces(createElement(WallDaySheet, { card, mark: 'PAPA', onClose: () => {}, extra: 'Rain, high 54°, low 45°' }));
    expect(html).toContain('<div class="wall-month-sheet-extra">Rain, high 54°, low 45°</div>');
    expect(source('client/src/wall/views/WallMonth.tsx')).toContain('extra={<DayForecast weather={weather} day={card.day} now={new Date(now)} on="card" size="line" />}');
    expect(source('client/src/wall/views/WallDayDoor.tsx')).toContain('weather={panel.blocks.map?.weather}');
  });

  test('forecast: the date row\'s own rules reach only the date, so the forecast keeps its own type', () => {
    const css = source('client/src/wall/wall-month.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.wall-month-num > b {');
    expect(css).not.toMatch(/\.wall-month-num(\.is-[a-z]+)* b \{/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|transition/);
  });
});
