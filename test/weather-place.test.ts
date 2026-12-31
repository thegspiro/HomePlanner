/**
 * Weather without Home Assistant (server/weather-place.ts): the place a parent sets, what Open-Meteo is asked and how its
 * answer is read, when it stands in for Home Assistant or the demo, the routes, the card, and weather-place.json.
 * Open-Meteo is a stand-in behind `setPlaceFetch`, in the shape its documentation gives (read 2026-12-31).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { handleAdmin } from '../server/admin.ts';
import { createApp } from '../server/app.ts';
import { getUser, type Actor } from '../server/auth.ts';
import { connectionsOverview } from '../server/connections.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { configureHomeAssistant, HomeAssistantClient } from '../server/ha.ts';
import { dayOf, shiftDay } from '../server/modules/calendar/time.ts';
import { allMigrations } from '../server/modules/index.ts';
import * as weather from '../server/modules/map/weather.ts';
import { receiptText } from '../server/printer/receipt.ts';
import { dailySheet, gatherSheetReady } from '../server/printer/sheet.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { findPlaces, readPlace, restoreWeatherPlace, setPlaceFetch, setWeatherPlace, skyOf, weatherPlace, weatherPlaceExport, type WeatherPlace } from '../server/weather-place.ts';

const ALEX = userId('Alex');
const NAMES = ['BURROW_TZ', 'BURROW_DEMO_MODE', 'BURROW_WEATHER_ENTITY', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN', 'BURROW_HA_URL', 'BURROW_HA_TOKEN'];
const PLACE: WeatherPlace = { name: 'Portland, Oregon', latitude: 45.52, longitude: -122.68, unit: 'F', set_at: '2026-12-31T00:00:00.000Z' };
const HOUR = 3_600_000;

let saved: Map<string, string | undefined>;
let errors: ReturnType<typeof spyOn>;
let asked: URL[];
let answer: () => Response | Promise<Response>;
let app: ReturnType<typeof createApp>;

/** Three house days from today: rain, snow, clear; 47 now. `current.time` is the place's local time, as Open-Meteo gives it. */
function forecast(at = Date.now(), offset = -5 * 3600): Response {
  const today = dayOf(at);
  return Response.json({
    utc_offset_seconds: offset,
    current: { time: new Date(at + offset * 1000).toISOString().slice(0, 16), interval: 900, temperature_2m: 47.3, weather_code: 61, is_day: 1 },
    daily: { time: [0, 1, 2].map((n) => shiftDay(today, n)), weather_code: [61, 73, 0], temperature_2m_max: [47.4, 33, 50], temperature_2m_min: [39.2, 20, 31] },
  });
}

beforeEach(() => {
  saved = new Map(NAMES.map((name) => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, { BURROW_TZ: 'America/New_York', BURROW_DEMO_MODE: 'off' });
  errors = spyOn(console, 'error').mockImplementation(() => {});
  asked = [];
  answer = () => forecast();
  setPlaceFetch(async (url) => { asked.push(new URL(url)); return answer(); });
  app = createApp(':memory:');
  seedUsers(app.db);
});
afterEach(() => {
  configureHomeAssistant(null);
  setPlaceFetch(null);
  app.db.close();
  errors.mockRestore();
  for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
});

async function slip(): Promise<string> {
  const at = new Date();
  return receiptText(dailySheet(await gatherSheetReady(app.db, ALEX, dayOf(at.getTime()), at, ['weather']), ['weather']));
}
async function admin(method: string, path: string, body?: unknown, actor: Actor = { kind: 'user', user: getUser(app.db, ALEX)!, scopes: ['*'] }) {
  const url = new URL(`http://burrow.local/api/admin/connections/weather${path}`);
  return await handleAdmin(app.db, actor, new Request(url, { method }), url, async () => body as never) as any;
}
/** A connected house with one weather entity, whose forecast read answers with `days` or fails. */
async function house(high: number | null, states = true): Promise<HomeAssistantClient> {
  const client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-only', {
    fetch: (async (input: unknown) => {
      if (!String(input).includes('get_forecasts')) return Response.json(states ? [{ entity_id: 'weather.forecast_home', state: 'sunny', attributes: { temperature_unit: '°F' } }] : []);
      if (high === null) return new Response('no', { status: 500 });
      return Response.json({ service_response: { 'weather.forecast_home': { forecast: [{ datetime: new Date().toISOString(), condition: 'sunny', temperature: high, templow: 1 }] } } });
    }) as typeof fetch,
  });
  await client.start();
  configureHomeAssistant(client);
  return client;
}

describe('what Open-Meteo is asked, and its answer', () => {
  test('the forecast: the rounded place, the house\'s days and unit, no key and nothing about the house', async () => {
    const got = await readPlace(PLACE);
    const [url] = asked;
    expect(url!.origin + url!.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url!.searchParams)).toEqual({
      latitude: '45.52', longitude: '-122.68', daily: 'weather_code,temperature_2m_max,temperature_2m_min', current: 'temperature_2m,weather_code,is_day',
      temperature_unit: 'fahrenheit', timezone: 'America/New_York', forecast_days: '10',
    });
    expect(got.days.map((d) => [d.condition, d.temperature, d.templow])).toEqual([['rainy', 47.4, 39.2], ['snowy', 33, 20], ['sunny', 50, 31]]);
    expect(got.days.map((d) => weather.houseDayOf(new Date(d.datetime)))).toEqual([0, 1, 2].map((n) => shiftDay(dayOf(Date.now()), n)));
    expect(got.now).toMatchObject({ condition: 'rainy', temperature: 47.3, unit: '°F' });
    expect(Math.abs(Date.parse(got.now!.observed_at) - Date.now())).toBeLessThan(61_000);
  });

  test('a day keeps its date far east of Greenwich', async () => {
    process.env.BURROW_TZ = 'Pacific/Auckland';
    answer = () => forecast(Date.now(), 13 * 3600);
    expect(weather.houseDayOf(new Date((await readPlace(PLACE)).days[0]!.datetime))).toBe(dayOf(Date.now()));
  });

  test('a refusal, an error answer or a wrong shape is a failure, never a forecast', async () => {
    for (const bad of [() => Response.json({ error: true, reason: 'no' }, { status: 400 }), () => Response.json({}), () => Response.json([]), () => new Response('<html>'), () => Response.json({ daily: { time: ['soon'] } })]) {
      answer = bad;
      await expect(readPlace(PLACE)).rejects.toThrow();
    }
  });

  test('every documented code is a sky the house knows; anything else is none', () => {
    for (const code of [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 97, 99]) expect(skyOf(code), String(code)).not.toBeNull();
    for (const code of [4, 100, null, '61', undefined]) expect(skyOf(code)).toBeNull();
    expect(skyOf(0, true)).toBe('clear-night');
  });

  test('a search gives places by town and region, rounded, in the unit their country uses', async () => {
    answer = () => Response.json({ results: [
      { name: 'Portland', admin1: 'Oregon', country: 'United States', country_code: 'US', latitude: 45.52345, longitude: -122.67621 },
      { name: 'Singapore', country: 'Singapore', country_code: 'SG', latitude: 1.28967, longitude: 103.85007 },
      { name: 'Nowhere', latitude: 'x', longitude: 1 },
    ] });
    expect(await findPlaces('97201')).toEqual([
      { name: 'Portland, Oregon', country: 'United States', latitude: 45.52, longitude: -122.68, unit: 'F' },
      { name: 'Singapore, Singapore', country: 'Singapore', latitude: 1.29, longitude: 103.85, unit: 'C' },
    ]);
    expect(asked[0]!.searchParams.get('name')).toBe('97201');
    answer = () => Response.json({ generationtime_ms: 0.5 });
    expect(await findPlaces('zzzz')).toEqual([]);
  });
});

describe('when the place is used', () => {
  test('with no Home Assistant, the slip has its weather, in words', async () => {
    expect(await slip()).toContain('No forecast right now.');
    expect(asked).toHaveLength(0);
    setWeatherPlace(app.db, PLACE);
    expect(await slip()).toMatch(/Today\s+Rain\s+47F\/39F/);
  });

  test('a half-filled Home Assistant setting does not stop it', async () => {
    process.env.BURROW_DEMO_MODE = 'on';
    process.env.BURROW_HASS_URL = 'http://homeassistant.local:8123';
    setWeatherPlace(app.db, PLACE);
    expect(await slip()).toMatch(/Today\s+Rain\s+47F\/39F/);
  });

  test('it replaces the demo\'s weather, on the wall too', async () => {
    process.env.BURROW_DEMO_MODE = 'on';
    expect(await slip()).toMatch(/Sunny\s+72/);
    setWeatherPlace(app.db, PLACE);
    expect(await slip()).toMatch(/Today\s+Rain\s+47F\/39F/);
    const block = (await (await app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json()).blocks.map;
    expect(block.weather.now).toMatchObject({ condition: 'rainy', temperature: 47.3, stale: false });
    expect(JSON.stringify(block)).not.toContain('45.52');
  });

  test('Home Assistant\'s forecast comes first, and Open-Meteo is not asked', async () => {
    setWeatherPlace(app.db, PLACE);
    await house(80);
    expect(await slip()).toMatch(/Today\s+Sunny\s+80F\/1F/);
    expect(asked).toHaveLength(0);
  });

  test('Home Assistant without an answer, or without weather, leaves it to the place', async () => {
    setWeatherPlace(app.db, PLACE);
    await house(null);
    expect(await slip()).toMatch(/Today\s+Rain/);
    await house(null, false);
    expect(await slip()).toMatch(/Today\s+Rain/);
  });

  test('it is asked again only when due, and an old answer is not shown', async () => {
    setWeatherPlace(app.db, PLACE);
    const at = Date.now();
    await weather.forecastReady(app.db, new Date(at));
    await weather.forecastReady(app.db, new Date(at + 60_000));
    expect(asked).toHaveLength(1);
    answer = () => new Response('no', { status: 503 });
    await weather.forecastReady(app.db, new Date(at + weather.FORECAST_EVERY_MS));
    expect(weather.panelWeather(app.db, undefined, new Date(at + weather.FORECAST_EVERY_MS))!.forecast).toHaveLength(3);
    expect(weather.panelWeather(app.db, undefined, new Date(at + 3 * HOUR))!.forecast).toEqual([]);
  });

  test('a service that never answers holds the slip no longer than the wait', async () => {
    setWeatherPlace(app.db, PLACE);
    answer = () => new Promise<Response>(() => {});
    const from = Date.now();
    await weather.forecastReady(app.db, new Date(), 60);
    expect(Date.now() - from).toBeLessThan(1_000);
  });
});

describe('setting it', () => {
  const { set_at: _, ...choice } = PLACE;

  test('search, save and remove; the audit never says where', async () => {
    answer = () => Response.json({ results: [{ name: 'Portland', admin1: 'Oregon', country: 'United States', country_code: 'US', latitude: 45.52, longitude: -122.68 }] });
    const found = await admin('POST', '/search', { query: ' Portland ' });
    expect(found.places).toHaveLength(1);
    expect(await admin('PUT', '', choice)).toEqual({ ok: true });
    expect(weatherPlace(app.db)).toMatchObject(choice);
    expect(await admin('DELETE', '')).toEqual({ ok: true });
    expect(weatherPlace(app.db)).toBeNull();
    await expect(admin('DELETE', '')).rejects.toThrow('no place is set');
    const log = JSON.stringify(app.db.query("SELECT * FROM audit_log WHERE action LIKE 'weather.%'").all());
    expect(log).toContain('weather.place.set');
    expect(log).toContain('weather.place.remove');
    expect(log).not.toMatch(/Portland|45\.52/);
  });

  test('a search that fails says so without repeating the answer', async () => {
    answer = () => new Response('secret detail', { status: 500 });
    expect(await admin('POST', '/search', { query: 'Portland' })).toMatchObject({ ok: false, problem: 'Open-Meteo answered 500. Try again in a while.' });
  });

  test('anything else is refused, and so is an agent key', async () => {
    for (const bad of [null, {}, { ...choice, latitude: 91 }, { ...choice, longitude: '1' }, { ...choice, unit: 'K' }, { ...choice, name: '' }, { ...choice, extra: 1 }]) await expect(admin('PUT', '', bad)).rejects.toThrow();
    for (const bad of [null, {}, { query: 'a' }, { query: 'x'.repeat(121) }]) await expect(admin('POST', '/search', bad)).rejects.toThrow();
    const agent: Actor = { kind: 'agent', id: 'key_1', name: 'Helper', scopes: ['admin'] };
    await expect(admin('PUT', '', choice, agent)).rejects.toThrow();
    expect(asked).toHaveLength(0);
  });

  test('the card: not set up, live, a problem, and Home Assistant first', async () => {
    const actor: Actor = { kind: 'user', user: getUser(app.db, ALEX)!, scopes: ['*'] };
    const card = async (at = new Date()) => (await connectionsOverview(app.db, actor, undefined, { at })).connections.find((c) => c.id === 'weather')!;
    expect(await card()).toMatchObject({ state: 'off', weather: { place: null, from_house: false } });
    setWeatherPlace(app.db, PLACE);
    const live = await card();
    expect(live).toMatchObject({ state: 'live', weather: { place: 'Portland, Oregon', from_house: false } });
    expect(live.facts).toEqual([{ label: 'Place', value: 'Portland, Oregon' }, { label: 'Source', value: 'Open-Meteo' }, { label: 'Forecast', value: 'Read just now' }, { label: 'Today', value: 'Rain, 47 / 39 °F' }]);
    answer = () => new Response('no', { status: 503 });
    expect(await card(new Date(Date.now() + HOUR))).toMatchObject({ state: 'problem', problem: expect.stringContaining('Open-Meteo answered 503.') });
    answer = () => { throw new TypeError('no route'); };
    expect((await card(new Date(Date.now() + 2 * HOUR))).problem).toContain('could not be reached');
    answer = () => new Response('', { status: 429 });
    expect((await card(new Date(Date.now() + 3 * HOUR))).problem).toContain('too many requests');
  });
});

test('weather-place.json comes back the same, only when a place is set; anything else is refused by name', () => {
  expect(collectExport(app.db).some((f) => f.path === 'weather-place.json')).toBe(false);
  setWeatherPlace(app.db, PLACE);
  const file = collectExport(app.db).find((f) => f.path === 'weather-place.json')!;
  const other = openDb(':memory:', allMigrations());
  restoreWeatherPlace(other, String(file.content));
  expect(weatherPlaceExport(other)).toBe(weatherPlaceExport(app.db));
  for (const bad of ['', '{}', JSON.stringify({ ...PLACE, latitude: 200 }), JSON.stringify({ ...PLACE, extra: 1 })]) expect(() => restoreWeatherPlace(other, bad)).toThrow('weather-place.json: malformed');
});
