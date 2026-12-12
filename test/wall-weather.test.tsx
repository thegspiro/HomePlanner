/**
 * The wall's weather, wall side (run ISA wall-kit F3):
 * the header's reading (ISC-30), a day's forecast for the Week, Month and
 * front pages (ISC-31), nothing old shown as current (ISC-32), and nothing
 * asked of anyone but the panel the wall already read (ISC-33). Made-up
 * readings only.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapWeather } from '../client/src/api.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { todaysPanel } from '../client/src/wall/home/reader.ts';
import { WALL_CARDS, WALL_PLACES } from '../client/src/wall/home/places.ts';
import { DayForecast } from '../client/src/wall/weather/DayForecast.tsx';
import { HeaderWeather } from '../client/src/wall/weather/HeaderWeather.tsx';
import { SKY, ageWords, currentWeather, degrees, forecastFor, forecastHeld, skyWord } from '../client/src/wall/weather/sky.ts';
import { KIT, type KitLists } from '../client/src/wall/kit/kit.ts';
import { HA_WEATHER_CONDITIONS } from '../server/ha.ts';
import { QUIET_ROOM, headerRoom, useHeaderRoom } from '../client/src/wall/weather/HeaderRoom.tsx';
import { WallHeader } from '../client/src/wall/home/WallHeader.tsx';
import type { WallPlaceId } from '../client/src/wall/home/places.ts';
import { TimersShow, useTimersInHeader } from '../client/src/wall/timers/Timers.tsx';
import { timersFront } from '../client/src/wall/timers/front.ts';
import { initialTimersState, type TimersState, type WallTimer } from '../client/src/wall/timers/model.ts';
import { installTinyDom, renderCounter } from './fixtures/tiny-dom.ts';

const ROOT = join(import.meta.dir, '..');
const DIR = 'client/src/wall/weather';
const FILES = readdirSync(join(ROOT, DIR)).map((name) => `${DIR}/${name}`);
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const NOW = new Date('2026-11-22T21:30:00Z'); // 3:30 PM in the house
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

// A forecast the house gave ten minutes ago unless a test says when (forecast_at, the lead's call of 2026-11-22 14:01).
const wx = (now: Partial<NonNullable<MapWeather['now']>> | null = {}, forecast: MapWeather['forecast'] = [], forecastAt: string | null = forecast.length ? ago(10 * MIN) : null): MapWeather => ({
  now: now === null ? null : { condition: 'partlycloudy', temperature: 61.4, unit: '°F', observed_at: ago(20 * MIN), stale: false, ...now },
  forecast,
  forecast_at: forecastAt,
});
// React's static render writes a preload hint for an image it meets; it is not part of the component's markup.
const unhoisted = (markup: string) => markup.replace(/<link rel="preload"[^>]*>/g, '');
// The kit without its weather marks: every mark's box stays empty, never a glyph.
const NO_WX: KitLists = { ...KIT, wx: [] };
const WEEK: MapWeather['forecast'] = [
  { day: '2026-11-22', condition: 'partlycloudy', high: 61, low: 45 },
  { day: '2026-11-23', condition: 'rainy', high: 54, low: 47 },
  { day: '2026-11-24', condition: 'lightning-rainy', high: 58, low: null },
  { day: '2026-11-25', condition: '', high: 52, low: 36 },
];
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

describe('the sky in a word', () => {
  test('every one of Home Assistant\'s fifteen skies has a word and a mark; nothing else does', () => {
    expect(Object.keys(SKY).sort()).toEqual([...HA_WEATHER_CONDITIONS].sort());
    for (const sky of HA_WEATHER_CONDITIONS) {
      expect(SKY[sky]!.word.length, sky).toBeGreaterThan(2);
      expect(SKY[sky]!.mark, sky).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
    for (const odd of ['', 'unknown', 'unavailable', 'toString', '__proto__']) expect(skyWord(odd), odd).toBeNull();
  });

  test('degrees are whole, with the sign; the age is in words', () => {
    expect([degrees(61.4), degrees(61.5), degrees(-0.2), degrees(104), degrees(null)]).toEqual(['61°', '62°', '0°', '104°', null]);
    expect([ageWords(30_000), ageWords(MIN), ageWords(40 * MIN), ageWords(HOUR), ageWords(3 * HOUR + 59 * MIN)])
      .toEqual(['1 minute old', '1 minute old', '40 minutes old', '1 hour old', '3 hours old']);
  });
});

describe('the reading now, on the wall\'s own clock (ISC-30, ISC-32)', () => {
  test('a fresh reading is current: the temperature and the sky', () => {
    expect(currentWeather(wx(), NOW)).toEqual({ kind: 'current', temperature: '61°', word: 'Partly cloudy', mark: 'partly-cloudy' });
  });

  test('the server\'s stale mark, or over two hours on the wall\'s clock, is old and says how old', () => {
    expect(currentWeather(wx({ stale: true }), NOW)).toMatchObject({ kind: 'old', age: '20 minutes old' });
    // A panel held while the house was out of reach: the server called it fresh, the wall's clock says not.
    expect(currentWeather(wx({ observed_at: ago(2 * HOUR + MIN) }), NOW)).toMatchObject({ kind: 'old', age: '2 hours old' });
    expect(currentWeather(wx({ observed_at: ago(2 * HOUR - MIN) }), NOW)).toMatchObject({ kind: 'current' });
  });

  test('unavailable, an unknown sky, no time, from the future or over a day old: nothing', () => {
    expect(currentWeather(undefined, NOW)).toBeNull();
    expect(currentWeather(wx(null), NOW)).toBeNull();
    expect(currentWeather(wx({ condition: 'unavailable' }), NOW)).toBeNull();
    expect(currentWeather(wx({ observed_at: null }), NOW)).toBeNull();
    expect(currentWeather(wx({ observed_at: ago(-10 * MIN) }), NOW)).toBeNull();
    expect(currentWeather(wx({ observed_at: ago(25 * HOUR) }), NOW)).toBeNull();
  });
});

describe('the header\'s weather (ISC-30, ISC-32)', () => {
  test('current: the kit\'s mark for the ground in its 64 px box, the temperature and the word, and no age', () => {
    const out = html(createElement(HeaderWeather, { weather: wx(), now: NOW }));
    expect(out).toContain('data-wx="current"');
    expect(out).toContain('<span class="wall-wx-mark" data-mark="partly-cloudy" aria-hidden="true"><img class="wall-kit-picture" src="/wall/kit/wx/partly-cloudy.ground.svg" alt="Partly cloudy: a sun behind a cloud" width="64" height="64" draggable="false"/></span>');
    expect(out).toContain('<b class="wall-wx-temp" aria-hidden="true">61°</b>');
    expect(out).toContain('<span>Partly cloudy</span>');
    expect(out).toContain('aria-label="Partly cloudy, 61 degrees"');
    expect(out).not.toContain('old');
  });

  test('old: how old it is, in words, beside the reading; never shown as now', () => {
    const out = html(createElement(HeaderWeather, { weather: wx({ observed_at: ago(3 * HOUR + 5 * MIN) }), now: NOW }));
    expect(out).toContain('data-wx="old"');
    expect(out).toContain('<span class="wall-wx-age">3 hours old</span>');
    expect(out).toContain('aria-label="Weather 3 hours old: Partly cloudy, 61 degrees"');
  });

  test('dormant, unavailable or gone: nothing at all', () => {
    for (const weather of [undefined, wx(null), wx({ condition: 'unknown' }), wx({ observed_at: ago(30 * HOUR) })]) {
      expect(html(createElement(HeaderWeather, { weather, now: NOW }))).toBe('');
    }
  });

  test('a panel from another house day carries no weather to the header (the one day rule, todaysPanel)', () => {
    const panel = { today: '2026-11-21T21:30:00Z', blocks: { map: { weather: wx() } } } as unknown as WallPanel;
    const held = todaysPanel(panel, NOW)!;
    expect((held.blocks.map as { weather?: MapWeather }).weather).toBeUndefined();
    expect(html(createElement(HeaderWeather, { weather: (held.blocks.map as { weather?: MapWeather }).weather, now: NOW }))).toBe('');
  });

  test('a temperature the house did not send leaves the word alone', () => {
    const out = html(createElement(HeaderWeather, { weather: wx({ temperature: null }), now: NOW }));
    expect(out).not.toContain('wall-wx-temp');
    expect(out).toContain('aria-label="Partly cloudy"');
  });

  test('a kit without the sky\'s mark leaves its box empty, never a glyph, and the word still names the sky', () => {
    const out = html(createElement(HeaderWeather, { weather: wx(), now: NOW, kit: NO_WX }));
    expect(out).toContain('<span class="wall-wx-mark" data-mark="partly-cloudy" aria-hidden="true"></span>');
    expect(out).toContain('<span>Partly cloudy</span>');
    expect(out).not.toContain('<img');
  });
});

describe('a day\'s forecast (ISC-31)', () => {
  test('the Week page: the kit\'s mark for a card in its 44 px box, the high over the low', () => {
    const out = unhoisted(html(createElement(DayForecast, { weather: wx({}, WEEK), day: '2026-11-23', now: NOW, on: 'card' })));
    expect(out).toBe('<span class="wall-dwx" data-size="week" data-on="card" role="img" aria-label="Rain, high 54 degrees, low 47 degrees">'
      + '<span class="wall-dwx-mark" data-mark="rain" aria-hidden="true"><img class="wall-kit-picture" src="/wall/kit/wx/rain.svg" alt="Rain: a cloud with raindrops" width="44" height="44" draggable="false"/></span>'
      + '<span class="wall-dwx-nums" aria-hidden="true"><b>54°</b><small>47°</small></span></span>');
  });

  test('the Month page and the line: their sizes, the same day, each mark at its box\'s size and for its ground', () => {
    const month = html(createElement(DayForecast, { weather: wx({}, WEEK), day: '2026-11-22', now: NOW, on: 'card', size: 'month' }));
    expect(month).toContain('data-size="month"');
    expect(month).toContain('src="/wall/kit/wx/partly-cloudy.svg"');
    expect(month).toContain('width="34" height="34"');
    expect(month).toContain('<b>61°</b><small>45°</small>');
    const line = html(createElement(DayForecast, { weather: wx({}, WEEK), day: '2026-11-23', now: NOW, on: 'ground', size: 'line' }));
    expect(line).toContain('data-on="ground"');
    expect(line).toContain('src="/wall/kit/wx/rain.ground.svg"');
    expect(line).toContain('width="48" height="48"');
    expect(line).toContain('<span class="wall-dwx-line" aria-hidden="true"><b>Rain</b>, high 54°, low 47°</span>');
  });

  test('what the house did not send is left out; a day it holds nothing for draws nothing', () => {
    const noLow = html(createElement(DayForecast, { weather: wx({}, WEEK), day: '2026-11-24', now: NOW, on: 'card', size: 'line' }));
    expect(noLow).toContain('<b>Storms</b>, high 58°</span>');
    const noSky = forecastFor(wx({}, WEEK), '2026-11-25', NOW)!;
    expect(noSky).toMatchObject({ word: null, mark: null, high: '52°', low: '36°', label: 'high 52 degrees, low 36 degrees' });
    // A day with no sky has no mark: its box is empty.
    const noSkyLine = html(createElement(DayForecast, { weather: wx({}, WEEK), day: '2026-11-25', now: NOW, on: 'card', size: 'line' }));
    expect(noSkyLine).toContain('<span class="wall-dwx-mark" aria-hidden="true"></span>');
    expect(noSkyLine).toContain('<span class="wall-dwx-line" aria-hidden="true">high 52°, low 36°</span>');
    for (const [weather, day] of [[wx({}, WEEK), '2026-11-30'], [wx({}, WEEK), '2026-11-21'], [undefined, '2026-11-22'], [wx({}, []), '2026-11-22']] as const) {
      expect(html(createElement(DayForecast, { weather, day, now: NOW, on: 'card' }))).toBe('');
    }
    // Past entries left inside a recently fetched forecast (e.g. fetched 11:30 PM, read at 12:15 AM) are ignored for yesterday.
    const pastMidnight = new Date('2026-11-23T06:15:00Z'); // 12:15 AM CST on 2026-11-23
    const fetchedLate = new Date('2026-11-23T05:30:00Z').toISOString(); // 11:30 PM CST on 2026-11-22
    expect(forecastFor(wx({}, WEEK, fetchedLate), '2026-11-22', pastMidnight)).toBeNull();
    expect(forecastFor(wx({}, WEEK, fetchedLate), '2026-11-23', pastMidnight)?.word).toBe('Rain');
    // When high is null and only low is present, label the lone low clearly instead of drawing it unmarked.
    const lowOnlyWx = wx({}, [{ day: '2026-11-22', condition: 'cloudy', high: null, low: 42 }]);
    const lowWeek = html(createElement(DayForecast, { weather: lowOnlyWx, day: '2026-11-22', now: NOW, on: 'card', size: 'week' }));
    const lowMonth = html(createElement(DayForecast, { weather: lowOnlyWx, day: '2026-11-22', now: NOW, on: 'card', size: 'month' }));
    expect(lowWeek).toContain('<small>Low 42°</small>');
    expect(lowWeek).not.toContain('<b>');
    expect(lowMonth).toContain('<small>Low 42°</small>');
    expect(lowMonth).not.toContain('<b>');
  });

  test('a kit without the sky\'s mark leaves its box empty at every size, never a glyph', () => {
    for (const size of ['week', 'month', 'line'] as const) {
      for (const on of ['card', 'ground'] as const) {
        const out = html(createElement(DayForecast, { weather: wx({}, WEEK), day: '2026-11-23', now: NOW, on, size, kit: NO_WX }));
        expect(out, `${size} ${on}`).toContain('<span class="wall-dwx-mark" data-mark="rain" aria-hidden="true"></span>');
        expect(out, `${size} ${on}`).not.toContain('<img');
      }
    }
  });

  test('a forecast the wall has held over two hours on its own clock is withheld for every day (ISC-32, forecast_at)', () => {
    // The server gave it fresh; the wall then could not reach the server and kept the panel.
    expect(forecastHeld(wx({}, WEEK, ago(2 * HOUR - MIN)), NOW)).toBe(true);
    expect(forecastHeld(wx({}, WEEK, ago(2 * HOUR + MIN)), NOW)).toBe(false);
    for (const day of WEEK.map((entry) => entry.day)) {
      expect(forecastFor(wx({}, WEEK, ago(2 * HOUR + MIN)), day, NOW), day).toBeNull();
      expect(html(createElement(DayForecast, { weather: wx({}, WEEK, ago(2 * HOUR + MIN)), day, now: NOW, on: 'card' })), day).toBe('');
    }
    // A forecast with no time, or a time from the future, is not shown either.
    for (const at of [null, 'not a time', ago(-10 * MIN)]) {
      expect(forecastFor(wx({}, WEEK, at), '2026-11-23', NOW), String(at)).toBeNull();
    }
    // The same panel, read by a wall whose clock is ten minutes after the house gave it, shows it.
    expect(forecastFor(wx({}, WEEK, ago(10 * MIN)), '2026-11-23', NOW)).toMatchObject({ word: 'Rain' });
  });
});

describe('the weather\'s files keep the wall\'s rules', () => {
  test('the corpus is the folder\'s five files', () => {
    expect(FILES.sort()).toEqual([`${DIR}/DayForecast.tsx`, `${DIR}/HeaderRoom.tsx`, `${DIR}/HeaderWeather.tsx`, `${DIR}/sky.ts`, `${DIR}/wall-weather.css`]);
  });

  test('nothing asks anyone for anything: no fetch, no call, no address, no socket, no picture tag (ISC-33)', () => {
    for (const file of FILES) {
      const text = source(file);
      expect(text, file).not.toMatch(/\bfetch\s*\(|\bcall\s*[<(]|XMLHttpRequest|EventSource|WebSocket|https?:\/\/|<img|url\(|@import|\/api\//);
    }
  });

  test('none of the words the privacy guard fails an eager build on', () => {
    for (const file of FILES) {
      const text = source(file);
      expect(text, file).not.toMatch(/pms|\bcycle\b|Luteal|Follicular|Ovulation|period week/i);
      if (file.endsWith('.css')) expect(text, file).not.toMatch(/cycle|period|pms/i);
    }
  });

  test('the CSS: tokens only, no transition, no text under 20 px, every box it clips', () => {
    const css = source(`${DIR}/wall-weather.css`);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(\s*[\d.]|\b(white|black)\b(?!-)/i);
    expect(css).not.toMatch(/transition|animation/i);
    const sizes = [...css.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(6);
    expect(sizes.filter((size) => size < 20)).toEqual([]);
    expect(css).not.toMatch(/:hover|:active/);
  });
});

describe('the header\'s weather fits its place (ISC-102, by the mockup\'s numbers)', () => {
  const css = source(`${DIR}/wall-weather.css`);
  const px = (selector: string, prop: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    const body = css.slice(at, css.indexOf('}', at));
    return Number(new RegExp(`${prop}:\\s*([\\d.]+)px`).exec(body)?.[1]);
  };

  test('its tallest part is inside the place, and the place is the header\'s height', () => {
    expect(WALL_PLACES.weather.height).toBe(WALL_CARDS.header.height);
    const mark = px('.wall-wx-mark', 'height');
    const temp = px('.wall-wx-temp', 'font-size');
    // The word and the age stacked, each at the column's 1.15 line height.
    const words = (px('.wall-wx-words', 'font-size') + px('.wall-wx-age', 'font-size')) * 1.15;
    expect(Math.max(mark, temp, words)).toBeLessThanOrEqual(WALL_PLACES.weather.height);
    // Read from across the kitchen: the temperature is at least 32 px; nothing in it under 20.
    expect(temp).toBeGreaterThanOrEqual(32);
    expect(px('.wall-wx-age', 'font-size')).toBeGreaterThanOrEqual(20);
  });

  test('the widest reading fits its width at a generous half an em a letter', () => {
    // An estimate only; the lead measures the real face on the Mac and P052 on the Pi.
    const em = 0.5;
    const column = Math.max(
      ...Object.values(SKY).map(({ word }) => word.length * px('.wall-wx-words', 'font-size') * em),
      ageWords(23 * HOUR + 59 * MIN).length * px('.wall-wx-age', 'font-size') * em,
      ageWords(59 * MIN).length * px('.wall-wx-age', 'font-size') * em,
    );
    const width = px('.wall-wx-mark', 'width') + 14 + '104°'.length * px('.wall-wx-temp', 'font-size') * em + 14 + column;
    expect(width).toBeLessThanOrEqual(WALL_PLACES.weather.width);
  });
});

describe('the weather steps out of the header for the timers (the rule agreed with the timers\' owner, 2026-11-22)', () => {
  const at = NOW.getTime();
  const NAMES = ['pasta', 'cookies', 'bread'];
  const timer = (i: number): WallTimer => ({ id: `t${i + 1}`, name: NAMES[i]!, totalSeconds: 600 + i * 120, endsAt: at + 300_000 + i * 120_000 });
  /** `running` timers on the timers' own clock `at + tick` seconds, and the quiet notice when `missed`. */
  const timers = (running: number, missed = false, tick = 0): TimersState => {
    const done: WallTimer = { id: 'm1', name: 'tea', totalSeconds: 300, endsAt: at - 10 * MIN };
    return {
      ...initialTimersState(at + tick * 1_000),
      timers: Array.from({ length: running }, (_, i) => timer(i)),
      missed: missed ? { timers: [done], alarms: [{ timers: [done], startedAt: at - 10 * MIN }], until: at + 50 * MIN } : null,
    };
  };
  const reading = wx();
  const header = (state: TimersState, places: readonly WallPlaceId[], lost: string | null = null) =>
    unhoisted(html(createElement(TimersShow, { state }, createElement(WallHeader, { now: NOW, lost, weather: reading, places }))));
  /** The header's own children, in order, as `tag.class[place]`. */
  const parts = (markup: string) => {
    const inner = /^<header class="wall-header" data-wall-card="header">([\s\S]*)<\/header>$/.exec(markup)?.[1];
    expect(inner, 'the header renders').toBeDefined();
    const out: string[] = [];
    let depth = 0;
    for (const tag of inner!.matchAll(/<(\/?)([a-z]+)([^>]*?)(\/?)>/g)) {
      const [, close, name, attrs, selfClose] = tag;
      if (close) { depth--; continue; }
      const place = /data-place="(\w+)"/.exec(attrs!)?.[1];
      if (depth === 0) out.push(`${name}.${/class="([^"]*)"/.exec(attrs!)?.[1] ?? ''}${place ? `[${place}]` : ''}`);
      if (!selfClose && !['img', 'br', 'input'].includes(name!)) depth++;
    }
    return out;
  };
  const LOST = 'Lost the house · last heard 3:12 PM';

  test('the room: the weather while one timer runs at most and no notice stands; the row holds the timers\' as the timers say', () => {
    const InRow = () => createElement('i', null, String(useTimersInHeader()));
    const cases: [string, TimersState, { timers: boolean; weather: boolean }][] = [
      ['none', timers(0), { timers: false, weather: true }],
      ['one', timers(1), { timers: true, weather: true }],
      ['two', timers(2), { timers: true, weather: false }],
      ['three', timers(3), { timers: true, weather: false }],
      ['the notice, none running', timers(0, true), { timers: true, weather: false }],
      ['the notice and one running', timers(1, true), { timers: true, weather: false }],
    ];
    for (const [name, state, want] of cases) {
      const room = headerRoom(timersFront(state));
      expect(room, name).toEqual(want);
      // The same answer as the timers' own reader of "something of ours is in the row".
      expect(html(createElement(TimersShow, { state }, createElement(InRow))), name).toBe(`<i>${room.timers}</i>`);
      // One fixed object per room, whatever second it is: the header's context changes only when a fact does.
      expect(headerRoom(timersFront({ ...state, now: state.now + 7_000 })), name).toBe(room);
    }
    expect(headerRoom(timersFront(timers(0)))).toBe(QUIET_ROOM);
    // Outside the gate (and outside the timers' provider) the header reads the quiet room.
    const Read = () => createElement('i', null, JSON.stringify(useHeaderRoom()));
    expect(html(createElement(Read))).toBe(`<i>${JSON.stringify(QUIET_ROOM).replace(/"/g, '&quot;')}</i>`);
  });

  test('none running: the weather in its place and the whole date beside the clock, as today', () => {
    const quiet = header(timers(0), ['weather']);
    expect(parts(quiet)).toEqual(['div.wall-word', 'div.wall-place[weather]', 'div.wall-when']);
    expect(quiet).toContain('<small>FAMILY PORTAL</small>');
    expect(quiet).toContain('<div class="wall-date">Sunday 22 November</div>');
    expect(quiet).toContain('class="wall-wx"');
  });

  test('one running: the weather stays, the pill beside it and the date under THE BURROW, as today', () => {
    const one = header(timers(1), ['weather']);
    expect(parts(one)).toEqual(['div.wall-word', 'div.wall-timer-pills', 'div.wall-place[weather]', 'div.wall-when']);
    expect(one.match(/data-timers="pill"/g)).toHaveLength(1);
    expect(one).toContain('<small>Sunday 22 November</small>');
    expect(one).not.toContain('class="wall-date"');
  });

  test('two and three running: the weather steps out, and the header is the very header drawn with no weather on', () => {
    for (const running of [2, 3]) {
      const state = timers(running);
      const busy = header(state, ['weather']);
      expect(parts(busy), String(running)).toEqual(['div.wall-word', 'div.wall-timer-pills', 'div.wall-when']);
      expect(busy, String(running)).not.toMatch(/data-place=|wall-wx/);
      // The date is back beside the clock, short, as the timers draw it; the family's name under THE BURROW.
      expect(busy, String(running)).toContain('<small>FAMILY PORTAL</small>');
      expect(busy, String(running)).toContain('class="wall-date"');
      expect(busy, String(running)).toBe(header(state, []));
      expect(busy.match(/data-timers="pill"/g)!.length + (busy.includes('data-timers="more"') ? 1 : 0), String(running)).toBeGreaterThanOrEqual(2);
    }
  });

  test('the quiet notice with none running: the weather steps out, the header is the no-weather header', () => {
    const state = timers(0, true);
    const tagged = header(state, ['weather']);
    expect(parts(tagged)).toEqual(['div.wall-word', 'div.wall-timer-pills', 'div.wall-when']);
    expect(tagged).toContain('data-timers="missed"');
    expect(tagged).not.toMatch(/data-place=|wall-wx/);
    expect(tagged).toBe(header(state, []));
    // And beside one running timer too: the notice alone decides it.
    expect(header(timers(1, true), ['weather'])).toBe(header(timers(1, true), []));
  });

  test('lost the house: with the timers in the row the weather gives way, as today; with none it keeps its place', () => {
    for (const running of [1, 2, 3]) {
      const lost = header(timers(running), ['weather'], LOST);
      expect(parts(lost), String(running)).toEqual(['div.wall-word', 'div.wall-timer-pills', 'div.wall-when']);
      expect(lost, String(running)).toContain('role="alert"');
      expect(lost, String(running)).toContain('class="wall-date"');
      expect(lost, String(running)).toBe(header(timers(running), [], LOST));
    }
    expect(parts(header(timers(0, true), ['weather'], LOST))).toEqual(['div.wall-word', 'div.wall-timer-pills', 'div.wall-when']);
    expect(parts(header(timers(0), ['weather'], LOST))).toEqual(['div.wall-word', 'div.wall-place[weather]', 'div.wall-when']);
  });

  test('the places sheet: the header\'s gap only while a place is in its row, so a weather that stepped out leaves no gap', () => {
    const css = source('client/src/wall/wall-places.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const gaps = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /\.wall-header/.test(m[1]!) && /\bgap:/.test(m[2]!)).map((m) => m[1]!.trim());
    expect(gaps).toEqual(['.wall:is([data-places~="weather"], [data-places~="timer"], [data-places~="print"]) .wall-header:has(> .wall-place)']);
  });

  test('a second ticking by draws the gate, never the header; the header draws again only when its room changes', async () => {
    const dom = installTinyDom();
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const counts = renderCounter(dom.container);
      const root = createRoot(dom.container as unknown as HTMLElement);
      // The header's element is made once, as the board makes it between its own clock ticks.
      const board = createElement(WallHeader, { now: NOW, lost: null, weather: reading, places: ['weather'] });
      const show = (state: TimersState) => act(() => { root.render(createElement(TimersShow, { state }, board)); });
      const has = (selector: 'weather' | 'date') => dom.container.findAll(selector === 'weather' ? 'data-place' : 'class', selector === 'weather' ? 'weather' : 'wall-date').length > 0;
      let tick = 0;
      const seconds = async (running: number, missed: boolean, n: number) => {
        for (let i = 0; i < n; i++) await show(timers(running, missed, tick++));
      };

      await seconds(0, false, 1);
      expect(counts.totals()).toMatchObject({ WallHeader: 1, HeaderRoomGate: 1, WallHeaderRow: 1 });
      expect(has('weather')).toBe(true);
      await seconds(0, false, 3);
      expect(counts.totals()).toMatchObject({ WallHeader: 1, HeaderRoomGate: 4, WallHeaderRow: 1 });

      // One timer: the row draws once for the change, then not for its seconds; the pills draw every second.
      await seconds(1, false, 5);
      let now = counts.totals();
      expect(now).toMatchObject({ WallHeader: 1, HeaderRoomGate: 9, WallHeaderRow: 2 });
      expect(now.TimerPills).toBe(5);
      expect(has('weather')).toBe(true);

      // Two, then three: the weather steps out once, at the second timer, and the row stays still through both.
      await seconds(2, false, 4);
      await seconds(3, false, 4);
      now = counts.totals();
      expect(now).toMatchObject({ WallHeader: 1, HeaderRoomGate: 17, WallHeaderRow: 3 });
      expect(now.TimerPills).toBe(13);
      expect(has('weather')).toBe(false);
      expect(has('date')).toBe(true);

      // The quiet notice with none running keeps the same room: still no weather, no draw of the row.
      await seconds(0, true, 3);
      expect(counts.totals()).toMatchObject({ WallHeader: 1, WallHeaderRow: 3 });
      expect(has('weather')).toBe(false);

      // Back to quiet: the row draws once and the weather is back.
      await seconds(0, false, 3);
      expect(counts.totals()).toMatchObject({ WallHeader: 1, WallHeaderRow: 4 });
      expect(has('weather')).toBe(true);
      // The counter saw every second's commit: it counted something, not nothing.
      expect(counts.commits()).toBeGreaterThanOrEqual(tick);

      await act(() => { root.unmount(); });
      counts.stop();
    } finally {
      dom.restore();
    }
  });
});
