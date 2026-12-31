/**
 * The wall's weather, server side (run ISA wall-kit F3):
 * ISC-30 the reading now, ISC-31 the days ahead with their high and low,
 * ISC-32 nothing unavailable or over two hours old handed on as current,
 * ISC-33 through the Burrow's server from the house's Home Assistant.
 *
 * Every answer here is made up: the recorded forecast in
 * test/fixtures/ha-weather-forecasts.json and a house client whose only
 * transport is the fixture's own fetch and socket.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { configureHomeAssistant, forecastDays, HomeAssistantClient, type HAState } from '../server/ha.ts';
import { rid } from '../server/lib/ids.ts';
import { seedUsers } from '../server/seed.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import * as weather from '../server/modules/map/weather.ts';

const RECORDED = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/ha-weather-forecasts.json'), 'utf8'));
const ENTITY = 'weather.forecast_home';
/** A house that has set no place of its own. */
const NO_PLACE = openDb(':memory:', allMigrations());
const HOUR = 60 * 60 * 1_000;
// 2:00 PM in the house on the recorded forecast's first day.
const AT = new Date('2026-11-22T20:00:00Z');

const reading = (over: Partial<HAState> = {}, attributes: Record<string, unknown> = {}): HAState => ({
  entity_id: ENTITY, state: 'partlycloudy', last_updated: new Date(AT.getTime() - 20 * 60_000).toISOString(),
  attributes: { temperature: 61, temperature_unit: '°F', humidity: 62, ...attributes }, ...over,
});

/** A house client over a made-up house: its states, its forecast answer, and every URL it was asked. */
function house(opts: { state?: HAState; states?: HAState[]; forecast?: () => Response } = {}) {
  const asked: string[] = [];
  let forecast = opts.forecast ?? (() => Response.json(RECORDED));
  class Socket {
    readyState = 1;
    onmessage: ((e: { data: string }) => void) | null = null;
    onopen = null; onerror = null; onclose = null;
    constructor() { queueMicrotask(() => this.emit({ type: 'auth_required' })); }
    emit(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
    send(raw: string) {
      const m = JSON.parse(raw);
      queueMicrotask(() => {
        if (m.type === 'auth') this.emit({ type: 'auth_ok' });
        else if (m.type === 'ping') this.emit({ type: 'pong', id: m.id });
        else this.emit({ id: m.id, type: 'result', success: true, result: null });
      });
    }
    close() { this.readyState = 3; }
  }
  const client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-only', {
    WebSocket: Socket as unknown as typeof WebSocket,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: (async (input: unknown) => {
      const url = String(input); asked.push(url);
      const path = new URL(url).pathname;
      if (path === '/api/states') return Response.json(opts.states ?? (opts.state ? [opts.state] : []));
      if (path === '/api/services/weather/get_forecasts') return forecast();
      return Response.json([]);
    }) as typeof fetch,
  });
  return { client, asked, answer: (next: () => Response) => { forecast = next; } };
}

describe('the weather entity: named, or the feature is dormant', () => {
  test('unset, blank or malformed is dormant; a weather entity is taken', () => {
    expect(weather.weatherEntity({})).toBeNull();
    expect(weather.weatherEntity({ BURROW_WEATHER_ENTITY: '  ' })).toBeNull();
    for (const bad of ['light.starter_kitchen', 'weather.Home', 'weather.home;x', 'sensor.outside_temperature']) {
      expect(weather.weatherEntity({ BURROW_WEATHER_ENTITY: bad }), bad).toBeNull();
    }
    expect(weather.weatherEntity({ BURROW_WEATHER_ENTITY: ' weather.forecast_home ' })).toBe(ENTITY);
  });

  test('dormant answers no weather and asks the house nothing', async () => {
    const before = process.env.BURROW_WEATHER_ENTITY;
    delete process.env.BURROW_WEATHER_ENTITY;
    try {
      const { client, asked } = house({ state: reading() });
      expect(weather.panelWeather(NO_PLACE, client, AT)).toBeUndefined();
      expect(weather.panelWeather(NO_PLACE, undefined, AT)).toBeUndefined();
      expect(asked).toEqual([]);
    } finally {
      if (before !== undefined) process.env.BURROW_WEATHER_ENTITY = before;
    }
  });
});

describe('the reading now (ISC-30, ISC-32)', () => {
  test('a fresh reading: the sky, the temperature and its unit, when it was taken, not stale', () => {
    expect(weather.readingNow(reading(), true, AT)).toEqual({
      condition: 'partlycloudy', temperature: 61, unit: '°F', observed_at: '2026-11-22T19:40:00.000Z', stale: false,
    });
  });

  test('unavailable, unknown, a sky Home Assistant does not name, or no state at all: no reading', () => {
    for (const state of ['unavailable', 'unknown', '', 'raining frogs']) {
      expect(weather.readingNow(reading({ state }), true, AT), state).toBeNull();
    }
    expect(weather.readingNow(undefined, true, AT)).toBeNull();
  });

  test('over two hours old, with no time, from the future, or with the house out of step: stale', () => {
    const at = (ms: number) => new Date(AT.getTime() - ms).toISOString();
    expect(weather.readingNow(reading({ last_updated: at(2 * HOUR - 1_000) }), true, AT)!.stale).toBe(false);
    expect(weather.readingNow(reading({ last_updated: at(2 * HOUR + 1_000) }), true, AT)!.stale).toBe(true);
    expect(weather.readingNow(reading({ last_updated: undefined }), true, AT)).toMatchObject({ observed_at: null, stale: true });
    expect(weather.readingNow(reading({ last_updated: 'yesterday' }), true, AT)).toMatchObject({ observed_at: null, stale: true });
    expect(weather.readingNow(reading({ last_updated: at(-5 * 60_000) }), true, AT)!.stale).toBe(true);
    expect(weather.readingNow(reading(), false, AT)!.stale).toBe(true);
  });

  test('a temperature that is not a number, or a unit that is not a short word, is null', () => {
    expect(weather.readingNow(reading({}, { temperature: '61', temperature_unit: 'degrees fahrenheit please' }), true, AT))
      .toMatchObject({ temperature: null, unit: null });
  });
});

describe('the days ahead (ISC-31, ISC-32)', () => {
  const days = forecastDays(ENTITY, RECORDED)!;
  const fetched = AT.getTime() - 10 * 60_000;

  test('the recorded forecast: one entry per house day from today, with its sky, high and low', () => {
    expect(weather.daysAhead(days, fetched, AT)).toEqual([
      { day: '2026-11-22', condition: 'partlycloudy', high: 61, low: 45 },
      { day: '2026-11-23', condition: 'rainy', high: 54, low: 47 },
      { day: '2026-11-24', condition: 'lightning-rainy', high: 58, low: 50 },
      { day: '2026-11-25', condition: 'sunny', high: 52, low: 36 },
      { day: '2026-11-26', condition: 'cloudy', high: 49, low: 38 },
      { day: '2026-11-27', condition: 'snowy-rainy', high: 36, low: 29 },
      { day: '2026-11-28', condition: 'windy-variant', high: 47, low: 31 },
    ]);
  });

  test('the house day, not UTC: 11:30 PM in the house is still today, and a day gone by is dropped', () => {
    const lateEvening = new Date('2026-11-23T05:30:00Z'); // 11:30 PM on 22 November in the house
    expect(weather.daysAhead(days, lateEvening.getTime() - 60_000, lateEvening)[0]!.day).toBe('2026-11-22');
    const nextMorning = new Date('2026-11-23T14:00:00Z');
    expect(weather.daysAhead(days, nextMorning.getTime() - 60_000, nextMorning).map(({ day }) => day)[0]).toBe('2026-11-23');
    // A midnight-local datetime (as some integrations send) lands on its own day.
    expect(weather.daysAhead(forecastDays(ENTITY, { service_response: { [ENTITY]: { forecast: [
      { datetime: '2026-11-24T06:00:00+00:00', condition: 'fog', temperature: 50, templow: 40 },
    ] } } })!, fetched, AT)).toEqual([{ day: '2026-11-24', condition: 'fog', high: 50, low: 40 }]);
  });

  test('a forecast read over two hours ago, never read, or dated ahead of the clock is no forecast', () => {
    expect(weather.daysAhead(days, AT.getTime() - 2 * HOUR + 1_000, AT).length).toBe(7);
    expect(weather.daysAhead(days, AT.getTime() - 2 * HOUR - 1_000, AT)).toEqual([]);
    expect(weather.daysAhead(days, null, AT)).toEqual([]);
    expect(weather.daysAhead(days, AT.getTime() + 5 * 60_000, AT)).toEqual([]);
  });

  test('one entry a day, at most ten, an unknown sky as an empty word, a day that says nothing left out', () => {
    const many = Array.from({ length: 16 }, (_, i) => ({ datetime: new Date(Date.UTC(2026, 10, 22 + Math.floor(i / 1), 18)).toISOString(), condition: 'cloudy' as const, temperature: 50, templow: 40 }));
    expect(weather.daysAhead(many, fetched, AT).length).toBe(weather.FORECAST_DAYS);
    const twice = [
      { datetime: '2026-11-23T15:00:00Z', condition: null, temperature: 51, templow: null },
      { datetime: '2026-11-23T23:00:00Z', condition: 'sunny' as const, temperature: 99, templow: 98 },
      { datetime: '2026-11-24T18:00:00Z', condition: null, temperature: null, templow: null },
    ];
    expect(weather.daysAhead(twice, fetched, AT)).toEqual([{ day: '2026-11-23', condition: '', high: 51, low: null }]);
  });
});

describe('through the house client: the forecast kept in memory', () => {
  const before = process.env.BURROW_WEATHER_ENTITY;
  beforeAll(() => { process.env.BURROW_WEATHER_ENTITY = ENTITY; });
  afterAll(() => { if (before === undefined) delete process.env.BURROW_WEATHER_ENTITY; else process.env.BURROW_WEATHER_ENTITY = before; });

  test('the first read answers at once with the reading, and the next read carries the forecast', async () => {
    const now = new Date();
    const f = house({ state: reading({ last_updated: new Date(now.getTime() - 5 * 60_000).toISOString() }) });
    await f.client.start();
    try {
      const first = weather.panelWeather(NO_PLACE, f.client, now)!;
      expect(first.now).toMatchObject({ condition: 'partlycloudy', temperature: 61, stale: false });
      expect(first.forecast).toEqual([]);
      await weather.forecastSettled(f.client);
      const second = weather.panelWeather(NO_PLACE, f.client, now)!;
      // The recorded days are in November 2026; only those from the house's today on come through.
      expect(second.forecast.every(({ day }) => day >= weather.houseDayOf(now))).toBe(true);
      expect(f.asked.filter((url) => url.includes('get_forecasts')).length).toBe(1);
    } finally { f.client.stop(); }
  });

  test('one read at a time, again after thirty minutes, and five minutes after a failure', async () => {
    const f = house({ state: reading() });
    const forecasts = () => f.asked.filter((url) => url.includes('get_forecasts')).length;
    const at = (ms: number) => new Date(AT.getTime() + ms);
    weather.panelWeather(NO_PLACE, f.client, at(0));
    weather.panelWeather(NO_PLACE, f.client, at(1_000));
    await weather.forecastSettled(f.client);
    expect(forecasts()).toBe(1);
    expect(weather.panelWeather(NO_PLACE, f.client, at(60_000))!.forecast.length).toBe(7);
    weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS - 1));
    expect(forecasts()).toBe(1);
    f.answer(() => new Response('Server error', { status: 500 }));
    weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS));
    await weather.forecastSettled(f.client);
    expect(forecasts()).toBe(2);
    // The failure keeps what was held, still inside its two hours.
    expect(weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS + 1_000))!.forecast.length).toBe(7);
    weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS + weather.FORECAST_RETRY_MS - 1));
    expect(forecasts()).toBe(2);
    f.answer(() => Response.json({ changed_states: [] }));
    weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS + weather.FORECAST_RETRY_MS));
    await weather.forecastSettled(f.client);
    expect(forecasts()).toBe(3);
    // Failures go on; two hours after the last good read the forecast is gone.
    expect(weather.panelWeather(NO_PLACE, f.client, at(2 * HOUR + 1_000))!.forecast).toEqual([]);
  });

  test('the forecast carries the time the house gave it, so the wall can age it on its own clock (ISC-32, forecast_at)', async () => {
    const f = house({ state: reading() });
    const at = (ms: number) => new Date(AT.getTime() + ms);
    // Never read: no days and no time.
    expect(weather.panelWeather(NO_PLACE, f.client, at(0))!.forecast_at).toBeNull();
    await weather.forecastSettled(f.client);
    const held = weather.panelWeather(NO_PLACE, f.client, at(60_000))!;
    expect(held.forecast.length).toBe(7);
    expect(held.forecast_at).toBe(at(0).toISOString());
    // A failed read keeps the last good forecast and its own time, not the time of the failure.
    f.answer(() => new Response('Server error', { status: 500 }));
    weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS));
    await weather.forecastSettled(f.client);
    expect(weather.panelWeather(NO_PLACE, f.client, at(weather.FORECAST_EVERY_MS + 1_000))!.forecast_at).toBe(at(0).toISOString());
    // Past two hours there are no days and so no time.
    const gone = weather.panelWeather(NO_PLACE, f.client, at(2 * HOUR + 1_000))!;
    expect([gone.forecast, gone.forecast_at]).toEqual([[], null]);
  });

  test('the house client is the only thing asked: every request goes to the house, none elsewhere (ISC-33)', async () => {
    const f = house({ state: reading() });
    await f.client.start();
    try {
      weather.panelWeather(NO_PLACE, f.client, AT);
      await weather.forecastSettled(f.client);
      expect(f.asked.length).toBeGreaterThan(1);
      expect(f.asked.every((url) => url.startsWith('http://ha.fixture.invalid/'))).toBe(true);
    } finally { f.client.stop(); }
  });
});

describe('on the wall panel', () => {
  let tmp: string;
  const before = process.env.BURROW_WEATHER_ENTITY;
  beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'burrow-weather-')); });
  afterEach(() => {
    configureHomeAssistant(null);
    if (before === undefined) delete process.env.BURROW_WEATHER_ENTITY; else process.env.BURROW_WEATHER_ENTITY = before;
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const panel = async (app: ReturnType<typeof createApp>) =>
    (await (await app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json()).blocks.map;

  test('with an entity named, the Map block carries the weather; the next read its days', async () => {
    expect(weather.READY).toBe(true);
    process.env.BURROW_WEATHER_ENTITY = ENTITY;
    const now = Date.now();
    const [y, m, d] = weather.houseDayOf(new Date(now)).split('-').map(Number);
    const days = Array.from({ length: 3 }, (_, i) => ({
      datetime: new Date(Date.UTC(y!, m! - 1, d! + i, 18)).toISOString(), condition: 'sunny', temperature: 60 + i, templow: 40 + i,
    }));
    const f = house({ state: reading({ last_updated: new Date(now - 60_000).toISOString() }), forecast: () => Response.json({ changed_states: [], service_response: { [ENTITY]: { forecast: days } } }) });
    await f.client.start();
    configureHomeAssistant(f.client);
    const app = createApp(join(tmp, `${rid('wx')}.sqlite`));
    seedUsers(app.db);
    try {
      const first = await panel(app);
      expect(first.weather.now).toMatchObject({ condition: 'partlycloudy', temperature: 61, unit: '°F', stale: false });
      expect(first.weather.forecast_at).toBeNull();
      await weather.forecastSettled(f.client);
      const second = await panel(app);
      expect(second.weather.forecast.length).toBe(3);
      expect(second.weather.forecast[0]).toMatchObject({ condition: 'sunny', high: 60, low: 40 });
      // When the house gave the forecast: a time, at or before this read.
      expect(Date.parse(second.weather.forecast_at)).toBeLessThanOrEqual(Date.now());
      expect(new Date(second.weather.forecast_at).toISOString()).toBe(second.weather.forecast_at);
      // Only the weather's own fields: no entity name, no humidity, nothing else from the house.
      expect(Object.keys(second.weather).sort()).toEqual(['forecast', 'forecast_at', 'now']);
      expect(JSON.stringify(second.weather)).not.toContain('forecast_home');
    } finally { f.client.stop(); app.db.close(); }
  });

  /** The panel's Map block with these weather entities in the house and, unless given, none named. */
  async function blockWith(ids: string[], named?: string) {
    if (named === undefined) delete process.env.BURROW_WEATHER_ENTITY; else process.env.BURROW_WEATHER_ENTITY = named;
    const f = house({ states: ids.map((entity_id) => reading({ entity_id })) });
    await f.client.start();
    configureHomeAssistant(f.client);
    const app = createApp(join(tmp, `${rid('wx')}.sqlite`));
    seedUsers(app.db);
    try {
      const block = await panel(app);
      await weather.forecastSettled(f.client);
      return { keys: Object.keys(block), source: weather.weatherSource(f.client), asked: f.asked.some((url) => url.includes('get_forecasts')) };
    } finally { f.client.stop(); app.db.close(); }
  }

  test('with no entity named, the house\'s own weather is found', async () => {
    for (const [ids, found] of [
      [[ENTITY], ENTITY],
      [['weather.home', 'weather.aunt_mays'], 'weather.home'],
      [['weather.aunt_mays', 'weather.home', ENTITY], ENTITY],
      [['weather.kitchen_sky'], 'weather.kitchen_sky'],
    ] as const) {
      const read = await blockWith([...ids]);
      expect(read.source).toBe(found);
      expect(read.keys).toContain('weather');
      expect(read.asked).toBe(true);
    }
  });

  test('with none, several that cannot be told apart, or `off`, the Map block has no weather key', async () => {
    for (const read of [await blockWith([]), await blockWith(['weather.aunt_mays', 'weather.office']), await blockWith([ENTITY], 'off')]) {
      expect(read).toMatchObject({ source: null, asked: false });
      expect(read.keys).not.toContain('weather');
    }
  });

  test('the public door is still refused first: a request carrying cf-connecting-ip gets no panel', async () => {
    process.env.BURROW_WEATHER_ENTITY = ENTITY;
    const app = createApp(join(tmp, `${rid('wx')}.sqlite`));
    seedUsers(app.db);
    try {
      const res = await app.fetch(new Request('http://burrow.local/api/panel', { headers: { 'cf-connecting-ip': '203.0.113.9' } }), '192.0.2.42');
      expect(res.status).toBe(404);
    } finally { app.db.close(); }
  });
});
