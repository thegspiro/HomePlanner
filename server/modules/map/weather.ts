/**
 * THE WEATHER: lane D3's file (F3, ISC-30
 * to ISC-33, ISC-105).
 *
 * The wall's weather comes from the house's Home Assistant through this
 * server, never from the wall page (ISC-33): the Map's wall block carries it
 * as `weather` (`index.ts` asks `panelWeather` on every panel read).
 *
 * - The reading now is the weather entity's state, which the house client
 *   already keeps current over its socket: the sky in a word, the
 *   temperature, its unit and when Home Assistant last changed it.
 * - The days ahead come from the one forecast read the house admits
 *   (`HomeAssistantClient.weatherForecasts`, `weather.get_forecasts`), kept in
 *   memory and asked again every FORECAST_EVERY_MS while the wall is read. A
 *   panel read never waits for it. A printed slip does (`forecastReady`): it
 *   gets one look, often before anyone has opened the wall.
 * - Weather unavailable or more than two hours old is never handed on as
 *   current (ISC-32): an unknown or unavailable sky is no reading at all, an
 *   old or unsynced one is marked `stale` with the time it was taken, and a
 *   forecast older than two hours is no forecast.
 * - The weather entity is the one named (`BURROW_WEATHER_ENTITY`, e.g.
 *   `weather.forecast_home`), else the house's own (`foundWeather`). With none
 *   to be told apart, or a name that is no weather entity (`off`), the feature
 *   is dormant: no key on the panel, no read of the house.
 *
 * No table, no route, nothing exported: the forecast is the house's copy,
 * read again within minutes of a restart.
 */

import type { DB } from '../../db.ts';
import {
  HA_WEATHER_ENTITY,
  isWeatherCondition,
  type HAForecastDay,
  type HAState,
  type HomeAssistantClient,
} from '../../ha.ts';
import { demoWeatherForecastDays, isMapDemo, sharedMapHomeAssistant } from '../../demo/index.ts';
import { houseTimeZone } from '../calendar/time.ts';

export const READY: boolean = true;

/** One day ahead, as the wall draws it: shaped like `MapWeatherDay` in `client/src/api.ts`. */
export type WeatherDayView = { day: string; condition: string; high: number | null; low: number | null };

/** The wall's weather: shaped like `MapWeather` in `client/src/api.ts`. */
export type WeatherView = {
  now: { condition: string; temperature: number | null; unit: string | null; observed_at: string | null; stale: boolean } | null;
  forecast: WeatherDayView[];
  /**
   * When the house gave the days in `forecast`, or null when it holds none:
   * the wall withholds a forecast it has held over two hours on its own clock
   * (ISC-32), as it rechecks the reading now.
   */
  forecast_at: string | null;
};

/** Weather older than this is not current (ISC-32). */
export const WEATHER_MAX_AGE_MS = 2 * 60 * 60 * 1_000;
/** How often the forecast is read again while the wall is being read. */
export const FORECAST_EVERY_MS = 30 * 60 * 1_000;
/** After a failed forecast read, the next try waits this long. */
export const FORECAST_RETRY_MS = 5 * 60 * 1_000;
/** The longest a printed slip waits for the forecast: Home Assistant's start and the read, in all. */
export const FORECAST_WAIT_MS = 8_000;
/** The most days ahead the wall is handed, today included (the Month page's ten). */
export const FORECAST_DAYS = 10;

const houseDayFormatters = new Map<string, Intl.DateTimeFormat>();
/** The house day an instant falls on, as YYYY-MM-DD (the calendar block's `date` form). */
export function houseDayOf(at: Date): string {
  const zone = houseTimeZone();
  let fmt = houseDayFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    houseDayFormatters.set(zone, fmt);
  }
  const parts = fmt.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The names Home Assistant's built-in forecast (Met.no) gives the home's weather, newest first. */
const HOME_WEATHER = ['weather.forecast_home', 'weather.home'] as const;

/** Every weather entity the house has, by id: unavailable ones too, so a service that drops out does not change the choice. */
export function houseWeather(house: Pick<HomeAssistantClient, 'getStates'>): string[] {
  return house.getStates().map((state) => state.entity_id).filter((id) => HA_WEATHER_ENTITY.test(id)).sort();
}

/** The house's own weather when none is named: the home's forecast by its usual name, else the only one there is, else null. */
export function foundWeather(house: Pick<HomeAssistantClient, 'getStates'>): string | null {
  const all = houseWeather(house);
  return HOME_WEATHER.find((id) => all.includes(id)) ?? (all.length === 1 ? all[0]! : null);
}

/** The entity this house's weather comes from: the one named, else the one found; null is dormant. */
export function weatherSource(client: HomeAssistantClient): string | null {
  return weatherEntity() ?? (process.env.BURROW_WEATHER_ENTITY?.trim() ? null : foundWeather(client));
}

/** How the forecast read stands, for the Connections page: null while none has been tried since the server started. */
export function forecastStanding(client: object, entity: string): { ok: boolean; fetched_at: string | null } | null {
  const entry = held.get(client as HomeAssistantClient);
  if (!entry || entry.entity !== entity || entry.triedAt === null || (entry.reading && entry.fetchedAt === null)) return null;
  return { ok: entry.ok || entry.reading !== undefined, fetched_at: entry.fetchedAt === null ? null : new Date(entry.fetchedAt).toISOString() };
}

/** The weather entity named for the wall, or null: none named. A malformed name is null too. */
export function weatherEntity(env: Record<string, string | undefined> = process.env): string | null {
  const id = env.BURROW_WEATHER_ENTITY?.trim();
  if (id) return HA_WEATHER_ENTITY.test(id) ? id : null;
  if (env === process.env && isMapDemo()) return 'weather.forecast_home';
  return null;
}

// ---------------------------------------------------------------- the forecast, kept in memory

type Held = { entity: string; days: HAForecastDay[]; fetchedAt: number | null; triedAt: number | null; ok: boolean; reading?: Promise<void> };
const held = new WeakMap<HomeAssistantClient, Held>();

function heldFor(client: HomeAssistantClient, entity: string): Held {
  let entry = held.get(client);
  if (!entry || entry.entity !== entity) {
    entry = { entity, days: [], fetchedAt: null, triedAt: null, ok: false };
    held.set(client, entry);
  }
  return entry;
}

/** Whether the forecast is due a read at `at`: never read, older than FORECAST_EVERY_MS, or FORECAST_RETRY_MS after a failure. */
export function forecastDue(client: HomeAssistantClient, entity: string, at: number): boolean {
  const entry = heldFor(client, entity);
  if (entry.reading) return false;
  if (entry.triedAt === null) return true;
  return at - entry.triedAt >= (entry.ok ? FORECAST_EVERY_MS : FORECAST_RETRY_MS);
}

/**
 * Read the forecast once now. One read at a time per house client; a failure
 * keeps what was held (it ages out after two hours) and is tried again after
 * FORECAST_RETRY_MS. Never throws; the first failure in a row is logged.
 */
export function readForecast(client: HomeAssistantClient, entity: string, at: () => number = Date.now): Promise<void> {
  const entry = heldFor(client, entity);
  if (entry.reading) return entry.reading;
  const failing = entry.triedAt !== null && !entry.ok;
  entry.triedAt = at();
  entry.reading = client.weatherForecasts(entity)
    .then((days) => { entry.days = days; entry.fetchedAt = at(); entry.ok = true; })
    .catch((error: unknown) => {
      entry.ok = false;
      if (!failing) console.error('[weather] forecast read failed', error instanceof Error ? error.message : 'unknown error');
    })
    .finally(() => { entry.reading = undefined; });
  return entry.reading;
}

/** The forecast read in flight for this client, or a settled promise; for tests. */
export function forecastSettled(client: HomeAssistantClient): Promise<void> {
  return held.get(client)?.reading ?? Promise.resolve();
}

// ---------------------------------------------------------------- the view, pure

const finite = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 200 ? v : null;
const unitText = (v: unknown): string | null => typeof v === 'string' && v.length > 0 && v.length <= 8 ? v : null;
const iso = (v: unknown): string | null => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;

/**
 * The reading now, from the entity's state. No state, or a sky Home Assistant
 * does not name (`unknown`, `unavailable`), is no reading: null. A reading
 * taken over two hours ago, from the future, with no time, or while the house
 * client is not in step with the house, is `stale`.
 */
export function readingNow(state: HAState | undefined, houseFresh: boolean, at: Date): WeatherView['now'] {
  if (!state || !isWeatherCondition(state.state)) return null;
  const observed = iso(state.last_updated);
  const age = observed === null ? Infinity : at.getTime() - Date.parse(observed);
  return {
    condition: state.state,
    temperature: finite(state.attributes.temperature),
    unit: unitText(state.attributes.temperature_unit),
    observed_at: observed,
    stale: !houseFresh || observed === null || age > WEATHER_MAX_AGE_MS || age < -60_000,
  };
}

/**
 * The days ahead, from the held forecast: none if it was read over two hours
 * ago (or never); otherwise one entry per house day from today on, the first
 * Home Assistant gives for that day, at most FORECAST_DAYS. A day with no sky,
 * no high and no low says nothing and is left out; an unknown sky is ''.
 */
export function daysAhead(days: readonly HAForecastDay[], fetchedAt: number | null, at: Date): WeatherDayView[] {
  if (fetchedAt === null || at.getTime() - fetchedAt > WEATHER_MAX_AGE_MS || fetchedAt - at.getTime() > 60_000) return [];
  const today = houseDayOf(at);
  const out: WeatherDayView[] = [];
  const seen = new Set<string>();
  for (const item of days) {
    const day = houseDayOf(new Date(item.datetime));
    if (day < today || seen.has(day)) continue;
    if (item.condition === null && item.temperature === null && item.templow === null) continue;
    seen.add(day);
    out.push({ day, condition: item.condition ?? '', high: item.temperature, low: item.templow });
    if (out.length === FORECAST_DAYS) break;
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Has a current forecast in hand for something that gets one look at it, a
 * printed slip: connects to the house if need be, reads the forecast when it
 * is due or none current is held (a recent failure included), and waits for
 * it at most `waitMs`. Never throws: without an answer, what is held stands.
 */
export async function forecastReady(at: Date, waitMs = FORECAST_WAIT_MS): Promise<void> {
  // The demo's forecast is made on each panel read.
  if (isMapDemo()) return;
  const read = async (): Promise<void> => {
    const client = await sharedMapHomeAssistant();
    const entity = client && weatherSource(client);
    if (!client || !entity) return;
    const entry = heldFor(client, entity);
    if (entry.reading || forecastDue(client, entity, at.getTime()) || daysAhead(entry.days, entry.fetchedAt, at).length === 0) {
      await readForecast(client, entity, () => at.getTime());
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([read(), new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** The wall's weather from what the house client holds, or undefined while dormant. */
export function weatherFrom(client: HomeAssistantClient | undefined, entity: string | null, at: Date): WeatherView | undefined {
  if (!client || !entity) return undefined;
  const entry = heldFor(client, entity);
  const forecast = daysAhead(entry.days, entry.fetchedAt, at);
  return {
    now: readingNow(client.getState(entity), client.getSync().fresh, at),
    forecast,
    forecast_at: forecast.length && entry.fetchedAt !== null ? new Date(entry.fetchedAt).toISOString() : null,
  };
}

/**
 * The wall panel's `weather`; undefined adds no key. Each read asks the
 * forecast again when it is due, without waiting for it: this read answers
 * with what is held, and the next one carries the new days.
 */
export function panelWeather(_db: DB, client: HomeAssistantClient | undefined, at: Date): WeatherView | undefined {
  const entity = client && weatherSource(client);
  if (!client || !entity) return undefined;
  if (isMapDemo() && !process.env.BURROW_WEATHER_ENTITY?.trim()) {
    const entry = heldFor(client, entity);
    entry.days = demoWeatherForecastDays(at.getTime());
    entry.fetchedAt = at.getTime();
    entry.triedAt = at.getTime();
    entry.ok = true;
  }
  // One clock for the whole read: the panel's own instant.
  if (forecastDue(client, entity, at.getTime())) void readForecast(client, entity, () => at.getTime());
  return weatherFrom(client, entity, at);
}
