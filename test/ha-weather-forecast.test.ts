/**
 * The one house read the wall's forecast needs (run ISA
 * wall-kit ISC-105): `weather.get_forecasts`, named to Alex
 * on 2026-11-22. A door of its own in `server/ha.ts`, shaped like `sonosQueue`,
 * and never an entry in the allowed list. The answer is a made-up recording
 * (test/fixtures/ha-weather-forecasts.json) in Home Assistant's documented
 * shape: `?return_response` gives `{ changed_states, service_response }`.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HA_FORECAST_MAX_DAYS, HomeAssistantClient, forecastDays } from '../server/ha.ts';

const RECORDED = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/ha-weather-forecasts.json'), 'utf8'));
const ENTITY = 'weather.forecast_home';

type Sent = { url: string; method: string; body: string; type: string | null; auth: string | null; redirect: string | undefined };

function house(answer: () => Response) {
  const sent: Sent[] = [];
  const client = new HomeAssistantClient('http://ha.fixture.invalid:8123', 'fixture-only', {
    fetch: (async (input: unknown, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      sent.push({ url: String(input), method: String(init.method), body: String(init.body ?? ''), type: headers.get('content-type'), auth: headers.get('authorization'), redirect: init.redirect });
      return answer();
    }) as typeof fetch,
  });
  return { client, sent };
}

describe('weather.get_forecasts, the forecast read', () => {
  test('asks exactly the daily forecast of one weather entity, with return_response, and nothing else', async () => {
    const { client, sent } = house(() => Response.json(RECORDED));
    const days = await client.weatherForecasts(ENTITY);
    expect(sent).toEqual([{
      url: 'http://ha.fixture.invalid:8123/api/services/weather/get_forecasts?return_response',
      method: 'POST',
      body: JSON.stringify({ entity_id: ENTITY, type: 'daily' }),
      type: 'application/json',
      auth: 'Bearer fixture-only',
      redirect: 'error',
    }]);
    expect(days.length).toBe(7);
    expect(days[0]).toEqual({ datetime: '2026-11-22T18:00:00.000Z', condition: 'partlycloudy', temperature: 61, templow: 45 });
    expect(days.map(({ condition }) => condition)).toEqual(['partlycloudy', 'rainy', 'lightning-rainy', 'sunny', 'cloudy', 'snowy-rainy', 'windy-variant']);
    // Only the four fields the wall reads come through.
    for (const day of days) expect(Object.keys(day).sort()).toEqual(['condition', 'datetime', 'temperature', 'templow']);
  });

  test('refuses any entity that is not a weather entity before anything is sent', async () => {
    const { client, sent } = house(() => Response.json(RECORDED));
    for (const id of ['light.starter_kitchen', 'weather', 'weather.', 'weather.Home', 'weather.home/../x', 'lock.front_door', 'weather.a b']) {
      await expect(client.weatherForecasts(id)).rejects.toThrow('Invalid weather entity');
    }
    expect(sent).toEqual([]);
  });

  test('a refused or malformed answer is a failure, never a forecast', async () => {
    for (const answer of [
      () => new Response('Bad request', { status: 400 }),
      () => new Response('Server error', { status: 500 }),
      () => Response.json([]),
      () => Response.json({ changed_states: [] }),
      () => Response.json({ changed_states: [], service_response: { 'weather.other': { forecast: [] } } }),
      () => Response.json({ changed_states: [], service_response: { [ENTITY]: { forecast: 'soon' } } }),
    ]) {
      const { client } = house(answer);
      await expect(client.weatherForecasts(ENTITY)).rejects.toThrow(/Weather forecast/);
    }
  });

  test('an answer over its size bound is refused', async () => {
    const { client } = house(() => new Response('x'.repeat(300_000)));
    await expect(client.weatherForecasts(ENTITY)).rejects.toThrow();
  });

  test('the checked answer drops unreadable days, nulls an unknown sky and a wild number, and keeps at most sixteen days', () => {
    const answer = (forecast: unknown[]) => ({ changed_states: [], service_response: { [ENTITY]: { forecast } } });
    expect(forecastDays(ENTITY, answer([
      { datetime: 'not a time', condition: 'sunny', temperature: 50, templow: 40 },
      { condition: 'sunny', temperature: 50 },
      null,
      { datetime: '2026-11-22T06:00:00-06:00', condition: 'raining frogs', temperature: '50', templow: 9999 },
    ]))).toEqual([{ datetime: '2026-11-22T12:00:00.000Z', condition: null, temperature: null, templow: null }]);
    const many = Array.from({ length: 40 }, (_, i) => ({ datetime: new Date(Date.UTC(2026, 10, 22 + i, 18)).toISOString(), condition: 'cloudy', temperature: 50, templow: 40 }));
    expect(forecastDays(ENTITY, answer(many))!.length).toBe(HA_FORECAST_MAX_DAYS);
  });

  test('the allowed list does not gain the weather domain: the generic door still refuses it', async () => {
    const { client, sent } = house(() => Response.json(RECORDED));
    expect(await client.callService('test', ENTITY, 'weather', 'get_forecasts', { data: { type: 'daily' } }))
      .toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(await client.callService('test', ENTITY, 'weather', 'get_forecasts')).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(sent).toEqual([]);
    const source = readFileSync(join(import.meta.dir, '../server/ha.ts'), 'utf8');
    const list = source.slice(source.indexOf('const ALLOWED_SERVICES'), source.indexOf(']);', source.indexOf('const ALLOWED_SERVICES')));
    expect(list.length).toBeGreaterThan(100);
    expect(list).not.toContain('weather');
    // The read is the only weather service the client names.
    expect(source.match(/\/api\/services\/weather\/[a-z_]+/g)).toEqual(['/api/services/weather/get_forecasts']);
  });
});
