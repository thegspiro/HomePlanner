/**
 * THE WEATHER WITHOUT HOME ASSISTANT: where the house is (core migration 022), and Open-Meteo, which is asked about it.
 *
 * Open-Meteo (https://open-meteo.com) is free for a home and takes no key. It is sent the words a parent searches for and
 * the town's position to two decimals, nothing else, and only once a parent sets a place on the Connections page. Its
 * answers are checked here and handed on in Home Assistant's own words for the sky, so the wall and the slips read one
 * kind of weather. When it is asked, and whose forecast is shown, is server/modules/map/weather.ts.
 */
import type { DB } from './db.ts';
import { boundedHABytes, type HAForecastDay, type HAWeatherCondition } from './ha.ts';
import { badRequest } from './lib/http.ts';
import { exactKeys, validIso } from './lib/restore.ts';
import { houseTimeZone, startOfDay } from './modules/calendar/time.ts';

export type WeatherPlace = { name: string; latitude: number; longitude: number; unit: 'F' | 'C'; set_at: string };
export type FoundPlace = { name: string; country: string; latitude: number; longitude: number; unit: 'F' | 'C' };
export type PlaceReading = { condition: HAWeatherCondition | null; temperature: number | null; unit: string; observed_at: string };
export type PlaceForecast = { days: HAForecastDay[]; now: PlaceReading | null };

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 262_144;
const FORECAST_DAYS = 10;
const PLACES = 8;
const MAX_NAME = 120;
/** Where the weather is said in Fahrenheit. */
const FAHRENHEIT = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH', 'LR']);

/** Open-Meteo answered, but with a refusal: it is there, so the internet connection is not what is wrong. */
export class PlaceRefusal extends Error {
  constructor(readonly status: number) { super(`Open-Meteo answered ${status}`); }
}

/** A failure to hear from Open-Meteo, in the house's words. */
export function placeProblem(status: number | null): string {
  return status === 429 ? 'Open-Meteo is getting too many requests from this internet address right now. Try again in a while.'
    : status !== null ? `Open-Meteo answered ${status}. Try again in a while.`
    : 'Open-Meteo could not be reached. Check this server\u2019s internet connection.';
}

type PlaceFetch = (url: string, init: RequestInit) => Promise<Response>;
const realFetch: PlaceFetch = (url, init) => fetch(url, init);
let placeFetch = realFetch;
/** The transport, for tests; null puts the real one back. */
export function setPlaceFetch(next: PlaceFetch | null): void { placeFetch = next ?? realFetch; }

// ── the place ───────────────────────────────────────────────────────────────

const near = (n: number): number => Math.round(n * 100) / 100 + 0;
const isName = (v: unknown): v is string => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= MAX_NAME && !/[\u0000-\u001f\u007f]/.test(v);
const within = (v: unknown, most: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= most;
const isUnit = (v: unknown): v is 'F' | 'C' => v === 'F' || v === 'C';

export function weatherPlace(db: DB): WeatherPlace | null {
  return db.query<WeatherPlace, []>('SELECT name, latitude, longitude, unit, set_at FROM weather_place WHERE id = 1').get();
}

export function setWeatherPlace(db: DB, place: WeatherPlace): void {
  db.query(
    `INSERT INTO weather_place (id, name, latitude, longitude, unit, set_at) VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, latitude = excluded.latitude, longitude = excluded.longitude,
       unit = excluded.unit, set_at = excluded.set_at`,
  ).run(place.name, near(place.latitude), near(place.longitude), place.unit, place.set_at);
}

export function removeWeatherPlace(db: DB): boolean {
  return db.query('DELETE FROM weather_place').run().changes > 0;
}

/** What Save sends: one of the places the search found. */
export function placeChoice(sent: unknown): Omit<WeatherPlace, 'set_at'> {
  const one = sent as Record<string, unknown> | null;
  if (!one || typeof one !== 'object' || Array.isArray(one) || !exactKeys(one, ['name', 'latitude', 'longitude', 'unit'])
    || !isName(one.name) || !within(one.latitude, 90) || !within(one.longitude, 180) || !isUnit(one.unit)) {
    throw badRequest('Choose one of the places found.');
  }
  return { name: one.name, latitude: one.latitude, longitude: one.longitude, unit: one.unit };
}

// ── the service ─────────────────────────────────────────────────────────────

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

async function ask(base: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await placeFetch(`${base}?${new URLSearchParams(params)}`, { method: 'GET', redirect: 'error', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new PlaceRefusal(response.status);
  const answer: unknown = JSON.parse(new TextDecoder().decode(await boundedHABytes(response, MAX_BYTES)));
  if (!record(answer)) throw new Error('Open-Meteo\u2019s answer was malformed');
  return answer;
}

/** The words a parent searches for, or a refusal. */
export function placeQuery(sent: unknown): string {
  const query = record(sent) && exactKeys(sent, ['query']) && typeof sent.query === 'string' ? sent.query.trim() : '';
  if (query.length < 2 || query.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(query)) throw badRequest('Type a town or a ZIP code.');
  return query;
}

/** The places that go by a town's name or a postal code; none is an empty list. */
export async function findPlaces(query: string): Promise<FoundPlace[]> {
  const { results } = await ask(SEARCH_URL, { name: query, count: String(PLACES), language: 'en', format: 'json' });
  if (results === undefined) return [];
  if (!Array.isArray(results)) throw new Error('Open-Meteo\u2019s answer was malformed');
  return results.slice(0, PLACES).flatMap((one: unknown): FoundPlace[] => {
    if (!record(one) || !isName(one.name) || !within(one.latitude, 90) || !within(one.longitude, 180)) return [];
    const country = isName(one.country) ? one.country : '';
    const region = isName(one.admin1) && one.admin1 !== one.name ? one.admin1 : country;
    const name = region ? `${one.name}, ${region}` : one.name;
    if (!isName(name)) return [];
    return [{ name, country, latitude: near(one.latitude), longitude: near(one.longitude), unit: FAHRENHEIT.has(String(one.country_code)) ? 'F' : 'C' }];
  });
}

/** The WMO weather code Open-Meteo gives, as Home Assistant names that sky; null for one it does not list. */
export function skyOf(code: unknown, night = false): HAWeatherCondition | null {
  switch (code) {
    case 0: case 1: return night ? 'clear-night' : 'sunny';
    case 2: return 'partlycloudy';
    case 3: return 'cloudy';
    case 45: case 48: return 'fog';
    case 51: case 53: case 55: case 61: case 63: case 80: case 81: return 'rainy';
    case 65: case 82: return 'pouring';
    case 56: case 57: case 66: case 67: return 'snowy-rainy';
    case 71: case 73: case 75: case 77: case 85: case 86: return 'snowy';
    case 95: case 96: case 97: case 99: return 'lightning-rainy';
    default: return null;
  }
}

const degrees = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 200 ? v : null);

/** The days ahead and the reading now, for the house's own days. Throws when there is no usable answer. */
export async function readPlace(place: WeatherPlace): Promise<PlaceForecast> {
  const zone = houseTimeZone();
  const answer = await ask(FORECAST_URL, {
    latitude: String(place.latitude), longitude: String(place.longitude),
    daily: 'weather_code,temperature_2m_max,temperature_2m_min', current: 'temperature_2m,weather_code,is_day',
    temperature_unit: place.unit === 'F' ? 'fahrenheit' : 'celsius', timezone: zone, forecast_days: String(FORECAST_DAYS),
  });
  const { daily, current, utc_offset_seconds: offset } = answer;
  if (!record(daily) || !Array.isArray(daily.time)) throw new Error('Open-Meteo\u2019s answer was malformed');
  const column = (name: string): unknown[] => (Array.isArray(daily[name]) ? daily[name] as unknown[] : []);
  const [codes, highs, lows] = [column('weather_code'), column('temperature_2m_max'), column('temperature_2m_min')];
  const days = daily.time.slice(0, FORECAST_DAYS).flatMap((day: unknown, i): HAForecastDay[] => {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) return [];
    // Noon in the house, so the day stays its own in every time zone.
    return [{ datetime: new Date(startOfDay(day, zone) + 12 * 3_600_000).toISOString(), condition: skyOf(codes[i]), temperature: degrees(highs[i]), templow: degrees(lows[i]) }];
  });
  if (!days.length) throw new Error('Open-Meteo gave no days');
  // `current.time` is the place's local time with no zone on it; the answer carries how far that is from UTC.
  const at = record(current) && typeof current.time === 'string' && typeof offset === 'number' ? Date.parse(`${current.time}Z`) - offset * 1_000 : NaN;
  const now = record(current) && Number.isFinite(at)
    ? { condition: skyOf(current.weather_code, current.is_day === 0), temperature: degrees(current.temperature_2m), unit: `\u00b0${place.unit}`, observed_at: new Date(at).toISOString() } : null;
  return { days, now };
}

// ── the export ──────────────────────────────────────────────────────────────

export const WEATHER_PLACE_EXPORT_PATH = 'weather-place.json';

/** weather-place.json, or null while no place is set. */
export function weatherPlaceExport(db: DB): string | null {
  const place = weatherPlace(db);
  return place && `${JSON.stringify(place, null, 2)}\n`;
}

export function restoreWeatherPlace(db: DB, content: string): void {
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { parsed = null; }
  if (!record(parsed) || !exactKeys(parsed, ['name', 'latitude', 'longitude', 'unit', 'set_at']) || !validIso(parsed.set_at)) {
    throw new Error(`${WEATHER_PLACE_EXPORT_PATH}: malformed`);
  }
  const { set_at, ...rest } = parsed;
  try {
    setWeatherPlace(db, { ...placeChoice(rest), set_at: set_at as string });
  } catch {
    throw new Error(`${WEATHER_PLACE_EXPORT_PATH}: malformed`);
  }
}
