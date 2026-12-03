import type { HomeAssistantClient } from '../../ha.ts';
import { houseTimeZone } from '../calendar/time.ts';

const number = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
const text = (v: unknown): string | null => typeof v === 'string' && v.length <= 120 ? v : null;
const date = (v: unknown): string | null => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;

export function houseEnvironment(client: HomeAssistantClient | undefined, at = new Date()) {
  const sun = client?.getState('sun.sun');
  const weather = client?.getState('weather.forecast_home');
  const a = weather?.attributes ?? {};
  const observed = date(weather?.last_updated);
  // Home timezone is independent of browser timezone and client clock.
  return {
    timezone: houseTimeZone(),
    sun: sun ? { state: sun.state, elevation: number(sun.attributes.elevation), azimuth: number(sun.attributes.azimuth),
      next_rising: date(sun.attributes.next_rising), next_setting: date(sun.attributes.next_setting) } : null,
    weather: weather ? {
      state: weather.state, temperature: number(a.temperature), unit: text(a.temperature_unit), humidity: number(a.humidity),
      wind_speed: number(a.wind_speed), wind_unit: text(a.wind_speed_unit), observed_at: observed,
      source: 'weather.forecast_home',
      stale: !client?.getSync().fresh || !observed || at.getTime() - Date.parse(observed) > 2 * 60 * 60 * 1_000
        || Date.parse(observed) > at.getTime() + 60_000 || ['unknown', 'unavailable'].includes(weather.state),
    } : null,
  };
}
