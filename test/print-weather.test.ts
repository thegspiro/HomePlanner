/**
 * The slip's weather when nobody has looked at the wall. The forecast is kept in memory and was only ever read again
 * while a wall page was open, so a slip printed before the wall woke, or soon after a restart, said "No forecast right
 * now." The slip, its preview and its summary now ask Home Assistant themselves, and wait a bounded time for it.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { handleAdmin } from '../server/admin.ts';
import { resetAiFetch, setAiFetch } from '../server/ai.ts';
import { putHelper } from '../server/ai-helper.ts';
import { createApp } from '../server/app.ts';
import { getUser, type Actor } from '../server/auth.ts';
import { configureHomeAssistant, HomeAssistantClient } from '../server/ha.ts';
import { requestTimeoutSeconds } from '../server/lib/request-timeout.ts';
import { dayOf } from '../server/modules/calendar/time.ts';
import * as weather from '../server/modules/map/weather.ts';
import { enqueue, setPrintPerson, type PrintSection } from '../server/printer/store.ts';
import { summaryNow, writeSummary } from '../server/printer/summary.ts';
import { gatherSheet } from '../server/printer/sheet.ts';
import { seedUsers, userId } from '../server/seed.ts';

const ENTITY = 'weather.forecast_home';
const ALEX = userId('Alex');
const HOUR = 60 * 60 * 1_000;
const NONE = 'No forecast right now.';
const NAMES = ['BURROW_TZ', 'BURROW_WALL_NETS', 'BURROW_WEATHER_ENTITY'];

let saved: Map<string, string | undefined>;
let errors: ReturnType<typeof spyOn>;
let asked: number;
let answer: () => Response | Promise<Response>;
let client: HomeAssistantClient;
let app: ReturnType<typeof createApp>;

/** Three days from today, high 60 up. */
function days(): Response {
  const [y, m, d] = weather.houseDayOf(new Date()).split('-').map(Number) as [number, number, number];
  const forecast = [0, 1, 2].map((i) => ({ datetime: new Date(Date.UTC(y, m - 1, d + i, 18)).toISOString(), condition: 'sunny', temperature: 60 + i, templow: 40 + i }));
  return Response.json({ changed_states: [], service_response: { [ENTITY]: { forecast } } });
}

beforeEach(() => {
  saved = new Map(NAMES.map((name) => [name, process.env[name]]));
  Object.assign(process.env, { BURROW_TZ: 'America/New_York', BURROW_WALL_NETS: '127.0.0.1', BURROW_WEATHER_ENTITY: ENTITY });
  errors = spyOn(console, 'error').mockImplementation(() => {});
  asked = 0;
  answer = days;
  client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-only', {
    fetch: (async (input: unknown) => {
      if (!String(input).includes('get_forecasts')) return Response.json([{ entity_id: ENTITY, state: 'sunny', attributes: {} }]);
      asked++;
      return answer();
    }) as typeof fetch,
  });
  configureHomeAssistant(client);
  app = createApp(':memory:');
  seedUsers(app.db);
  setPrintPerson(app.db, ALEX, {});
});
afterEach(() => {
  configureHomeAssistant(null);
  client.stop();
  app.db.close();
  errors.mockRestore();
  resetAiFetch();
  for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
});

async function claim(reason: 'daily' | 'note' = 'daily'): Promise<string> {
  enqueue(app.db, ALEX, reason, dayOf(Date.now()), new Date());
  const res = await app.fetch(new Request('http://burrow.local/api/panel/print/claim', { method: 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local' } }), '127.0.0.1');
  expect(res.status).toBe(200);
  return new TextDecoder().decode(await res.arrayBuffer());
}
async function preview(): Promise<string> {
  const actor: Actor = { kind: 'user', user: getUser(app.db, ALEX)!, scopes: ['*'] };
  const url = new URL(`http://burrow.local/api/admin/printer/preview/${ALEX}`);
  return ((await handleAdmin(app.db, actor, new Request(url), url, async () => ({}) as never)) as { text: string }).text;
}

describe('the slip asks for its own forecast', () => {
  test('printed with no wall open since the server started, it has the weather', async () => {
    const text = await claim();
    expect(text).not.toContain(NONE);
    expect(text).toMatch(/Today\s+Sunny\s+60\/40/);
    expect(asked).toBe(1);
  });

  test('printed hours after the wall last asked, it has the weather', async () => {
    await weather.readForecast(client, ENTITY, () => Date.now() - 5 * HOUR);
    expect(await claim()).toMatch(/Today\s+Sunny\s+60\/40/);
    expect(asked).toBe(2);
  });

  test('with Home Assistant connected and no weather entity named, the house\'s own is found', async () => {
    delete process.env.BURROW_WEATHER_ENTITY;
    await client.start();
    expect(await claim()).toMatch(/Today\s+Sunny\s+60\/40/);
  });

  test('a forecast just read is used as it is', async () => {
    await weather.readForecast(client, ENTITY);
    expect(await claim()).toContain('60/40');
    expect(asked).toBe(1);
  });

  test('a failure minutes ago does not stop the slip asking again', async () => {
    answer = () => new Response('no', { status: 500 });
    await weather.readForecast(client, ENTITY);
    answer = days;
    expect(await claim()).toContain('60/40');
  });

  test('the preview has it too', async () => {
    expect(await preview()).toMatch(/Today\s+Sunny\s+60\/40/);
  });

  test('a slip without the weather never waits for it', async () => {
    answer = () => new Promise<Response>(() => {});
    const from = Date.now();
    setPrintPerson(app.db, ALEX, { sections: ['tasks'] });
    await claim();
    setPrintPerson(app.db, ALEX, { sections: ['weather', 'tasks'] });
    await claim('note');
    expect(Date.now() - from).toBeLessThan(2_000);
  });

  test('the summary is written from the same weather the slip prints', async () => {
    const sections: PrintSection[] = ['summary', 'weather'];
    setPrintPerson(app.db, ALEX, { sections });
    putHelper(app.db, { provider: 'ollama', url: 'http://ai.lan:11434', model: 'm', uses: { questions: false, summary: true }, set_at: '2026-12-01T00:00:00.000Z' });
    let told = '';
    setAiFetch(async (_url, init) => {
      told = String(init!.body);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ sentences: ['A bright day.'] }) } }] });
    });
    const at = new Date();
    const day = dayOf(at.getTime());
    await writeSummary(app.db, { kind: 'anon', scopes: [] }, ALEX, day, at);
    expect(told).toContain('Sunny');
    expect(summaryNow(app.db, ALEX, day, gatherSheet(app.db, ALEX, day, at), sections)?.state).toBe('ready');
    expect(await claim()).toContain('A bright day.');
  });
});

describe('when Home Assistant cannot say', () => {
  test('the slip still prints, says so, and the log says why, once', async () => {
    answer = () => new Response('no', { status: 500 });
    expect(await claim()).toContain(NONE);
    await weather.readForecast(client, ENTITY);
    const logged = errors.mock.calls.filter(([line]: unknown[]) => String(line).startsWith('[weather]'));
    expect(logged).toEqual([['[weather] forecast read failed', 'Weather forecast unavailable']]);
  });

  test('a house that never answers holds the slip no longer than the wait', async () => {
    answer = () => new Promise<Response>(() => {});
    const from = Date.now();
    await weather.forecastReady(app.db, new Date(), 50);
    expect(Date.now() - from).toBeLessThan(1_000);
  });

  test('the server keeps a waiting slip open longer than the wait', () => {
    for (const [method, path] of [['POST', '/api/panel/print/claim'], ['GET', `/api/admin/printer/preview/${ALEX}`]] as const) {
      expect(requestTimeoutSeconds(method, path)! * 1_000).toBeGreaterThan(weather.FORECAST_WAIT_MS);
    }
  });
});
