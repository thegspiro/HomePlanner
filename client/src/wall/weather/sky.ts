/**
 * The wall's weather in words (run ISA wall-kit F3): lane
 * D3's pure rules, read by the header (HeaderWeather), a day's forecast
 * (DayForecast) and the front page (lane F imports `currentWeather`).
 *
 * The Burrow's server sends Home Assistant's own sky names (`partlycloudy`,
 * `lightning-rainy`); the wall says them as a word and names the painted mark
 * for each. The mark is the kit's painted `wx/<mark>` (`kit.ts`), drawn by
 * KitPicture; a kit without it leaves the mark's box empty at its size, and the
 * word always carries the sky (no state is told by a picture or a colour alone).
 *
 * The wall checks the age of a reading and of the forecast itself, against its
 * own clock: a panel held while the house was unreachable must not keep calling
 * an old reading current, nor keep showing a forecast over two hours old
 * (ISC-32; `forecast_at`, the lead's call of 2026-11-22 14:01).
 */
import type { MapWeather, MapWeatherDay } from '../../api.ts';
import { houseDay } from '../home/header.ts';

/** Weather older than this is not current (ISC-32): the server's rule, applied again on the wall's clock. */
export const WEATHER_MAX_AGE_MS = 2 * 60 * 60 * 1_000;
/** A reading older than this is not shown at all, not even with its age. */
export const WEATHER_GONE_MS = 24 * 60 * 60 * 1_000;

/** Each of Home Assistant's fifteen skies: its word on the wall and the kit mark that draws it. */
export const SKY: Readonly<Record<string, { word: string; mark: string }>> = {
  'clear-night': { word: 'Clear', mark: 'clear-night' },
  sunny: { word: 'Sunny', mark: 'clear' },
  partlycloudy: { word: 'Partly cloudy', mark: 'partly-cloudy' },
  cloudy: { word: 'Cloudy', mark: 'cloudy' },
  fog: { word: 'Fog', mark: 'fog' },
  rainy: { word: 'Rain', mark: 'rain' },
  pouring: { word: 'Pouring', mark: 'rain' },
  hail: { word: 'Hail', mark: 'storm' },
  lightning: { word: 'Storms', mark: 'storm' },
  'lightning-rainy': { word: 'Storms', mark: 'storm' },
  snowy: { word: 'Snow', mark: 'snow' },
  'snowy-rainy': { word: 'Sleet', mark: 'snow' },
  windy: { word: 'Windy', mark: 'wind' },
  'windy-variant': { word: 'Windy', mark: 'wind' },
  exceptional: { word: 'Wild weather', mark: 'storm' },
};

/** The sky's word, or null for a sky the wall does not know (it then names no sky). */
export function skyWord(condition: string): string | null {
  return Object.hasOwn(SKY, condition) ? SKY[condition]!.word : null;
}

/** The kit mark for a sky, or null. */
export function skyMark(condition: string): string | null {
  return Object.hasOwn(SKY, condition) ? SKY[condition]!.mark : null;
}

/** A temperature as the wall prints it: whole degrees and the degree sign. */
export function degrees(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  const whole = Math.round(value);
  return `${Object.is(whole, -0) ? 0 : whole}°`;
}

/** How old a reading is, in words: "40 minutes old", "3 hours old". */
export function ageWords(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} old`;
  const hours = Math.floor(minutes / 60);
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} old`;
}

/**
 * What the wall says about the weather now:
 * - `current`: a reading under two hours old with the house in step: the temperature and the sky;
 * - `old`: a reading that is stale but under a day old: the temperature, the sky and how old it is;
 * - null: nothing to say (dormant, unavailable, no time on it, or over a day old).
 */
export type WeatherNow =
  | { kind: 'current'; temperature: string | null; word: string; mark: string }
  | { kind: 'old'; temperature: string | null; word: string; mark: string; age: string };

export function currentWeather(weather: MapWeather | undefined, now: Date): WeatherNow | null {
  const reading = weather?.now;
  if (!reading) return null;
  const word = skyWord(reading.condition);
  const mark = skyMark(reading.condition);
  if (!word || !mark) return null;
  const temperature = degrees(reading.temperature);
  const observed = reading.observed_at === null ? NaN : Date.parse(reading.observed_at);
  if (!Number.isFinite(observed)) return null;
  const age = now.getTime() - observed;
  if (age > WEATHER_GONE_MS) return null;
  if (!reading.stale && age <= WEATHER_MAX_AGE_MS && age >= -60_000) return { kind: 'current', temperature, word, mark };
  // From the future is an unknown age: nothing honest to say.
  if (age < -60_000) return null;
  return { kind: 'old', temperature, word, mark, age: ageWords(age) };
}

/** One day's forecast as the wall says it, or null when the forecast has nothing for that day or is held too long. */
export type DaySky = { day: string; word: string | null; mark: string | null; high: string | null; low: string | null; label: string };

/**
 * Whether the forecast the wall holds may still be shown at `now` (ISC-32): the
 * house gave it under two hours ago on the wall's own clock. A forecast with no
 * time, or a time from the future, is not shown.
 */
export function forecastHeld(weather: MapWeather | undefined, now: Date): boolean {
  const given = weather?.forecast_at ? Date.parse(weather.forecast_at) : NaN;
  if (!Number.isFinite(given)) return false;
  const age = now.getTime() - given;
  return age <= WEATHER_MAX_AGE_MS && age >= -60_000;
}

export function forecastFor(weather: MapWeather | undefined, day: string, now: Date): DaySky | null {
  if (day < houseDay(now)) return null;
  if (!forecastHeld(weather, now)) return null;
  const entry: MapWeatherDay | undefined = weather?.forecast.find((item) => item.day === day);
  if (!entry) return null;
  const word = skyWord(entry.condition);
  const high = degrees(entry.high);
  const low = degrees(entry.low);
  if (!word && !high && !low) return null;
  const label = [word, high ? `high ${high.slice(0, -1)} degrees` : null, low ? `low ${low.slice(0, -1)} degrees` : null]
    .filter(Boolean).join(', ');
  return { day, word, mark: skyMark(entry.condition), high, low, label };
}
