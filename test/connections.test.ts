// The Keeper's Desk Connections tab (server/connections.ts): addresses cut to scheme, host and port; each card's
// states from what the house keeps; the Immich probe's 60-second answer and Check again; the admin-only route,
// which writes nothing; and the printer's last printed slip (server/printer/store.ts lastPrinted).
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, getUser } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { ImmichError } from '../server/modules/pensieve/immich.ts';
import { createUser } from '../server/auth.ts';
import { handleAdmin } from '../server/admin.ts';
import { addServer, MAX_SERVERS, serverRows } from '../server/modules/pensieve/servers.ts';
import { fakeImmich, PEOPLE } from './fixtures/pensieve-immich.ts';
import type { HASync, HomeAssistantClient } from '../server/ha.ts';
import { readForecast } from '../server/modules/map/weather.ts';
import { enqueue, enqueueGroceries, claimNext, lastPrinted, markPrinted, setPrintPerson, CLAIM_TIMEOUT_MS } from '../server/printer/store.ts';
import {
  addressOf, ago, connectionsOverview, HELPER_DEADLINE_MS, IMMICH_PROBE_TTL_MS, resetConnectionsCache,
  type Connection, type ConnectionDeps, type ConnectionId,
} from '../server/connections.ts';
import type { Actor } from '../server/auth.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const AT = new Date('2026-12-20T15:00:00Z');

const ENV_NAMES = [
  'BURROW_DEMO_MODE', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN', 'BURROW_HA_URL', 'BURROW_HA_TOKEN', 'BURROW_WEATHER_ENTITY',
  'BURROW_MUSIC_ASSISTANT_URL', 'BURROW_MUSIC_ASSISTANT_TOKEN', 'BURROW_MUSIC_ASSISTANT_ENTRY', 'BURROW_MUSIC_ASSISTANT_PROVIDER',
  'BURROW_SONOS_INDEPENDENT_VERIFIED', 'BURROW_CAL_CLIENT_ID', 'BURROW_CAL_CLIENT_SECRET', 'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID', 'BURROW_CAL_WORK_REFRESH_TOKEN', 'BURROW_CAL_WALL_REFRESH_TOKEN', 'BURROW_CAL_WALL_ACCOUNT',
  'BURROW_SECRET_KEY', 'BURROW_IMMICH_NAME', 'BURROW_ANTHROPIC_KEY',
];
const saved = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
function setEnv(values: Record<string, string>) {
  for (const name of ENV_NAMES) delete process.env[name];
  Object.assign(process.env, values);
}
afterEach(() => {
  for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  resetConnectionsCache();
});

function freshDb() {
  const db = openDb(':memory:', allMigrations());
  seedUsers(db);
  return db;
}
const userActor = (db: ReturnType<typeof freshDb>, id: string): Actor => ({ kind: 'user', user: getUser(db, id)!, scopes: ['*'] });
const agentActor: Actor = { kind: 'agent', id: 'key_1', name: 'Helper', scopes: ['admin'] };

const sync = (over: Partial<HASync> = {}): HASync => ({ mode: 'push', fresh: true, last_success: '2026-12-20T14:59:48Z', ...over });
function deps(over: Partial<ConnectionDeps> = {}): ConnectionDeps & { probes: number } {
  const made = {
    probes: 0,
    probeImmich: async () => { made.probes += 1; },
    probeVikunja: async () => {},
    probeAi: async () => null,
    homeAssistant: async () => ({ getSync: () => sync(), getStates: () => [] }),
    probeMusic: async () => {},
    readHelper: async () => undefined,
    ...over,
  };
  return made;
}
async function cardOf(id: ConnectionId, d = deps(), db = freshDb(), opts: { fresh?: boolean; at?: Date } = {}): Promise<Connection> {
  const read = await connectionsOverview(db, userActor(db, ALEX), d, { at: AT, ...opts });
  return read.connections.find((c) => c.id === id)!;
}

describe('addresses', () => {
  test('scheme, host and port only: never user info, a path, a query or a fragment', () => {
    expect(addressOf('http://immich.local:2283')).toBe('http://immich.local:2283');
    expect(addressOf('https://user:secret@ha.example.com:8123/api?token=abc#x')).toBe('https://ha.example.com:8123');
    expect(addressOf('http://10.0.0.5:2283/api/')).toBe('http://10.0.0.5:2283');
  });
  test('unset is null; anything but an http(s) URL says it is not valid', () => {
    expect(addressOf(undefined)).toBeNull();
    expect(addressOf('   ')).toBeNull();
    expect(addressOf('immich.local:2283')).toBe('Not a valid address');
    expect(addressOf('ftp://files.local')).toBe('Not a valid address');
  });
  test('how long ago reads the way the cards say it', () => {
    expect(ago('2026-12-20T14:59:30Z', AT)).toBe('just now');
    expect(ago('2026-12-20T14:56:00Z', AT)).toBe('4 min ago');
    expect(ago('2026-12-20T12:00:00Z', AT)).toBe('3 h ago');
    expect(ago('2026-12-18T15:00:00Z', AT)).toBe('2 days ago');
    expect(ago(null, AT)).toBe('never');
  });
});

describe('the cards', () => {
  test('every card is there, in the mockup\'s order, and the signed-in person is named', async () => {
    setEnv({});
    const db = freshDb();
    const read = await connectionsOverview(db, userActor(db, ALEX), deps(), { at: AT });
    expect(read.connections.map((c) => c.id)).toEqual(['calendar', 'immich', 'home-assistant', 'weather', 'music', 'printer', 'ai', 'tasks', 'vikunja', 'vikunja']);
    expect(read.me).toEqual({ user_id: ALEX, name: 'Alex' });
    expect(read.checked_at).toBe(AT.toISOString());
  });

  test('an agent key reads the tab with no one to print for', async () => {
    setEnv({});
    const db = freshDb();
    expect((await connectionsOverview(db, agentActor, deps(), { at: AT })).me).toBeNull();
  });

  test('with demo mode on and nothing set, the outside connections are in demo mode and list their variables unset', async () => {
    setEnv({ BURROW_DEMO_MODE: 'on' });
    for (const id of ['calendar', 'immich', 'home-assistant', 'music'] as const) {
      const c = await cardOf(id);
      expect(c.state).toBe('demo');
      expect(c.vars.length).toBeGreaterThan(0);
      expect(c.vars.every((v) => !v.set)).toBe(true);
    }
  });

  test('the three connections with a server always say their address, as Not set until there is one', async () => {
    setEnv({ BURROW_DEMO_MODE: 'on' });
    for (const id of ['immich', 'home-assistant', 'music'] as const) expect((await cardOf(id)).facts).toContainEqual({ label: 'Address', value: 'Not set' });
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_HASS_URL: 'http://homeassistant.local:8123' });
    expect((await cardOf('home-assistant')).facts).toContainEqual({ label: 'Address', value: 'http://homeassistant.local:8123' });
  });

  test('with demo mode off and nothing set, they are not set up', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off' });
    for (const id of ['calendar', 'immich', 'home-assistant', 'music'] as const) expect((await cardOf(id)).state).toBe('off');
  });

  test('a variable reads as set by name, and its value never leaves the server', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_IMMICH_URL: 'http://immich.local:2283', BURROW_IMMICH_KEY: 'sekrit-key-123' });
    const d = deps({ probeImmich: async () => { throw new ImmichError(401, 'Immich answered 401 for /timeline/buckets'); } });
    const db = freshDb();
    const read = await connectionsOverview(db, userActor(db, ALEX), d, { at: AT });
    const c = read.connections.find((x) => x.id === 'immich')!;
    expect(c.vars).toEqual([{ name: 'BURROW_IMMICH_URL', set: true }, { name: 'BURROW_IMMICH_KEY', set: true }]);
    expect(JSON.stringify(read)).not.toContain('sekrit-key-123');
  });
});

describe('Immich', () => {
  const live = { BURROW_DEMO_MODE: 'off', BURROW_IMMICH_URL: 'http://immich.local:2283/', BURROW_IMMICH_KEY: 'k' };

  test('an answer is live, with the address', async () => {
    setEnv(live);
    const c = await cardOf('immich');
    expect(c.state).toBe('live');
    expect(c.address).toBe('http://immich.local:2283');
    expect(c.vars).toEqual([]);
  });

  test('a refused key, an unreachable server and any other answer are each a problem in plain words', async () => {
    setEnv(live);
    const refused = await cardOf('immich', deps({ probeImmich: async () => { throw new ImmichError(401, 'x'); } }));
    expect(refused.state).toBe('problem');
    expect(refused.problem).toContain('API key was refused');
    resetConnectionsCache();
    const gone = await cardOf('immich', deps({ probeImmich: async () => { throw new ImmichError(null, 'x'); } }));
    expect(gone.problem).toContain('could not be reached');
    resetConnectionsCache();
    const odd = await cardOf('immich', deps({ probeImmich: async () => { throw new ImmichError(500, 'x'); } }));
    expect(odd.problem).toBe('Immich answered 500.');
  });

  test('an address that answers but not as Immich says so', async () => {
    setEnv(live);
    const c = await cardOf('immich', deps({ probeImmich: async () => { throw new ImmichError(200, 'Immich answered with unreadable JSON'); } }));
    expect(c.problem).toBe('That address answered, but not as Immich. Check BURROW_IMMICH_URL.');
  });

  test('only one of the two set is a problem that names both', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_IMMICH_URL: 'http://immich.local:2283' });
    const c = await cardOf('immich');
    expect(c.state).toBe('problem');
    expect(c.problem).toContain('BURROW_IMMICH_KEY');
  });

  test('an answer stands for a minute; Check again asks at once', async () => {
    setEnv(live);
    const d = deps();
    const db = freshDb();
    await cardOf('immich', d, db);
    await cardOf('immich', d, db, { at: new Date(AT.getTime() + IMMICH_PROBE_TTL_MS - 1) });
    expect(d.probes).toBe(1);
    await cardOf('immich', d, db, { fresh: true });
    expect(d.probes).toBe(2);
    await cardOf('immich', d, db, { at: new Date(AT.getTime() + IMMICH_PROBE_TTL_MS) });
    expect(d.probes).toBe(3);
  });
});

describe('Home Assistant', () => {
  const live = { BURROW_DEMO_MODE: 'off', BURROW_HASS_URL: 'http://homeassistant.local:8123', BURROW_HASS_TOKEN: 't' };

  test('fresh is live, with how it listens and when it was last heard', async () => {
    setEnv(live);
    const c = await cardOf('home-assistant');
    expect(c.state).toBe('live');
    expect(c.address).toBe('http://homeassistant.local:8123');
    expect(c.facts).toContainEqual({ label: 'Connection', value: 'Live updates · last heard just now' });
    const polled = await cardOf('home-assistant', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'poll' }), getStates: () => [] }) }));
    expect(polled.facts).toContainEqual({ label: 'Connection', value: 'Checking every 15 s · last heard just now' });
  });

  test('it says where the weather comes from, or what to do when it comes from nowhere', async () => {
    const said = async (ids: string[], named?: string) => {
      setEnv({ ...live, ...(named === undefined ? {} : { BURROW_WEATHER_ENTITY: named }) });
      const states = ids.map((entity_id) => ({ entity_id, state: 'sunny', attributes: {} }));
      const c = await cardOf('home-assistant', deps({ homeAssistant: async () => ({ getSync: () => sync(), getStates: () => states }) }));
      return c.facts.find((f) => f.label === 'Weather')!.value;
    };
    expect(await said(['light.den', 'weather.forecast_home'])).toBe('weather.forecast_home');
    expect(await said(['light.den'])).toBe('Home Assistant has no weather service');
    expect(await said(['weather.b', 'weather.a'])).toBe('Set BURROW_WEATHER_ENTITY to one of: weather.a, weather.b');
    expect(await said(['weather.b', 'weather.a'], 'weather.b')).toBe('weather.b');
    expect(await said(['weather.a'], 'weather.gone')).toBe('Home Assistant has no weather.gone');
    expect(await said(['weather.a'], 'off')).toBe('Off');
    expect(await said(['weather.a'], 'sensor.sky')).toBe('BURROW_WEATHER_ENTITY is not a weather entity');
  });

  test('it says when the forecast was read, and when the last read failed', async () => {
    setEnv(live);
    let ok = true;
    const client = {
      getSync: () => sync(), getStates: () => [{ entity_id: 'weather.forecast_home', state: 'sunny', attributes: {} }],
      weatherForecasts: async () => { if (!ok) throw new Error('no'); return []; },
    };
    const said = async () => (await cardOf('home-assistant', deps({ homeAssistant: async () => client }))).facts.find((f) => f.label === 'Weather')!.value;
    const read = () => readForecast(client as unknown as HomeAssistantClient, 'weather.forecast_home', () => AT.getTime() - 5 * 60_000);
    await read();
    expect(await said()).toBe('weather.forecast_home · forecast read 5 min ago');
    ok = false;
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    try { await read(); } finally { quiet.mockRestore(); }
    expect(await said()).toBe('weather.forecast_home · the last forecast read failed');
  });

  test('offline, stale or failing to start is a problem; the rest of the tab still answers', async () => {
    setEnv(live);
    const offline = await cardOf('home-assistant', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'offline', fresh: false }), getStates: () => [] }) }));
    expect(offline.state).toBe('problem');
    const db = freshDb();
    const read = await connectionsOverview(db, userActor(db, ALEX), deps({ homeAssistant: async () => { throw new Error('Home Assistant is unavailable.'); } }), { at: AT });
    expect(read.connections.find((c) => c.id === 'home-assistant')).toMatchObject({ state: 'problem', problem: 'Home Assistant is unavailable.' });
    expect(read.connections).toHaveLength(10);
  });

  test('the older BURROW_HA_* names count as set', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_HA_URL: 'http://homeassistant.local:8123' });
    const c = await cardOf('home-assistant');
    expect(c.vars).toContainEqual({ name: 'BURROW_HASS_URL', set: true });
    expect(c.vars).toContainEqual({ name: 'BURROW_HASS_TOKEN', set: false });
  });

  test('a helper that never answers cannot hold the tab: the fallback time stands in', async () => {
    setEnv(live);
    const db = freshDb();
    setPrintPerson(db, ALEX, { enabled: true, fallback_time: '06:30', ha_entity: 'input_datetime.alex_print' });
    setPrintPerson(db, SAM, { enabled: true, fallback_time: '06:45', ha_entity: 'input_datetime.sam_print' });
    const started = Date.now();
    const c = await cardOf('printer', deps({ readHelper: () => new Promise<string | undefined>(() => {}) }), db);
    expect(Date.now() - started).toBeLessThan(HELPER_DEADLINE_MS + 1_000);
    expect(c.facts.find((f) => f.label === 'Daily slips')!.value).toBe('Alex 06:30 · Sam 06:45');
  });

  test('with Home Assistant not answering, the printer does not ask it for anyone\'s time', async () => {
    setEnv(live);
    const db = freshDb();
    setPrintPerson(db, ALEX, { enabled: true, fallback_time: '06:30', ha_entity: 'input_datetime.alex_print' });
    let asked = 0;
    await cardOf('printer', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'offline', fresh: false }), getStates: () => [] }), readHelper: async () => { asked += 1; return '07:00:00'; } }), db);
    expect(asked).toBe(0);
  });

  test('only one of URL and token is a problem, without starting a client', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_HASS_URL: 'http://homeassistant.local:8123' });
    let started = false;
    const c = await cardOf('home-assistant', deps({ homeAssistant: async () => { started = true; return undefined; } }));
    expect(c.state).toBe('problem');
    expect(started).toBe(false);
  });
});

describe('Music Assistant', () => {
  const ha = { BURROW_DEMO_MODE: 'off', BURROW_HASS_URL: 'http://homeassistant.local:8123', BURROW_HASS_TOKEN: 't' };

  test('the Map\'s own playback check is shown as a fact, with the resolver\'s address', async () => {
    setEnv({ ...ha, BURROW_MUSIC_ASSISTANT_URL: 'http://ma.local:8095' });
    const c = await cardOf('music');
    expect(c.facts).toContainEqual({ label: 'Map playback', value: 'Music library is not connected yet.' });
    expect(c.address).toBe('http://ma.local:8095');
  });

  test('the house-test switch the music message names is listed with the rest', async () => {
    setEnv({ ...ha, BURROW_MUSIC_ASSISTANT_URL: 'http://ma.local:8095' });
    expect((await cardOf('music')).vars.map((v) => v.name)).toContain('BURROW_SONOS_INDEPENDENT_VERIFIED');
  });

  test('Music plays through Home Assistant, so a fresh house connection is live without the Map\'s extra settings', async () => {
    setEnv({ ...ha });
    const c = await cardOf('music');
    expect(c.state).toBe('live');
    expect(c.facts).toContainEqual({ label: 'Map playback', value: 'Music library is not connected yet.' });
  });

  test('Home Assistant answering without its Music Assistant integration is a problem of its own', async () => {
    setEnv({ ...ha });
    let asked = 0;
    const c = await cardOf('music', deps({ probeMusic: async () => { asked += 1; throw new Error('Music catalogue unavailable'); } }));
    expect(asked).toBe(1);
    expect(c.state).toBe('problem');
    expect(c.problem).toBe('Home Assistant answers, but its Music Assistant integration did not. Check that it is installed and running in Home Assistant.');
  });

  test('a failed library read keeps the Map playback line', async () => {
    setEnv({ ...ha });
    const c = await cardOf('music', deps({ probeMusic: async () => { throw new Error('Music catalogue unavailable'); } }));
    expect(c.state).toBe('problem');
    expect(c.facts).toContainEqual({ label: 'Map playback', value: 'Music library is not connected yet.' });
  });

  test('the music check does not wait on Immich: the two slow checks overlap', async () => {
    setEnv({ ...ha, BURROW_IMMICH_URL: 'http://immich.local:2283', BURROW_IMMICH_KEY: 'k' });
    const slow = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const started = Date.now();
    await cardOf('music', deps({ probeImmich: () => slow(400), probeMusic: () => slow(400) }));
    expect(Date.now() - started).toBeLessThan(700);
  });

  test('with Home Assistant not answering, music cannot play', async () => {
    setEnv({ ...ha });
    const c = await cardOf('music', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'offline', fresh: false }), getStates: () => [] }) }));
    expect(c.state).toBe('problem');
    expect(c.problem).toContain('Home Assistant');
  });

  test('every setting and a fresh house connection is live', async () => {
    setEnv({ ...ha, BURROW_MUSIC_ASSISTANT_URL: 'http://ma.local:8095', BURROW_MUSIC_ASSISTANT_TOKEN: 't',
      BURROW_MUSIC_ASSISTANT_ENTRY: 'e', BURROW_MUSIC_ASSISTANT_PROVIDER: 'p', BURROW_SONOS_INDEPENDENT_VERIFIED: '1' });
    const c = await cardOf('music');
    expect(c.state).toBe('live');
    expect(c.facts).toContainEqual({ label: 'Map playback', value: 'Ready' });
    expect(c.vars).toEqual([]);
  });
});

describe('Google Calendar', () => {
  test('a configured feed that has never connected is a problem that says so', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_CAL_CLIENT_ID: 'c', BURROW_CAL_CLIENT_SECRET: 's',
      BURROW_CAL_FAMILY_REFRESH_TOKEN: 'r', BURROW_CAL_FAMILY_CALENDAR_ID: 'family@example.com' });
    const c = await cardOf('calendar');
    expect(c.state).toBe('problem');
    expect(c.facts[0]).toEqual({ label: 'Family feed', value: 'no account yet · not connected yet' });
    expect(c.problem).toContain('has not connected yet');
  });

  test('every feed paused needs attention, not a Live pill', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_CAL_CLIENT_ID: 'c', BURROW_CAL_CLIENT_SECRET: 's',
      BURROW_CAL_FAMILY_REFRESH_TOKEN: 'r', BURROW_CAL_FAMILY_CALENDAR_ID: 'family@example.com' });
    const db = freshDb();
    db.query(`INSERT INTO calendar_feeds (id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at)
      VALUES ('family', NULL, 'Family', 'family@example.com', 'paused', '2026-12-20T14:56:00Z', NULL, '2026-12-20T14:57:00Z', 0, NULL, '2026-12-20T14:57:00Z')`).run();
    const c = await cardOf('calendar', deps(), db);
    expect(c.state).toBe('problem');
    expect(c.problem).toContain('paused');
  });

  test('a feed no longer set in .env is not shown as live', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_CAL_CLIENT_ID: 'c', BURROW_CAL_CLIENT_SECRET: 's' });
    const db = freshDb();
    db.query(`INSERT INTO calendar_feeds (id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at)
      VALUES ('family', NULL, 'Family', 'family@example.com', 'connected', '2026-12-20T14:56:00Z', NULL, NULL, 0, NULL, '2026-12-20T14:56:00Z')`).run();
    const c = await cardOf('calendar', deps(), db);
    expect(c.state).toBe('off');
    expect(c.facts.some((f) => f.label === 'Family feed')).toBe(false);
  });

  test('with no Google account, wall adds are saved in The Burrow, not reported as not set up', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off' });
    expect((await cardOf('calendar')).facts).toContainEqual({ label: 'Wall adds', value: 'Saved in The Burrow' });
  });

  test('a feed that synced within two hours is live, with its account and when', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_CAL_CLIENT_ID: 'c', BURROW_CAL_CLIENT_SECRET: 's',
      BURROW_CAL_FAMILY_REFRESH_TOKEN: 'r', BURROW_CAL_FAMILY_CALENDAR_ID: 'family@example.com' });
    const db = freshDb();
    db.query(`INSERT INTO calendar_feeds (id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at)
      VALUES ('family', NULL, 'Family', 'family@example.com', 'connected', '2026-12-20T14:56:00Z', NULL, NULL, 0, NULL, '2026-12-20T14:56:00Z')`).run();
    const c = await cardOf('calendar', deps(), db);
    expect(c.state).toBe('live');
    expect(c.facts[0]).toEqual({ label: 'Family feed', value: 'family@example.com · synced 4 min ago' });
    expect(c.facts).toContainEqual({ label: 'Wall adds', value: 'Not set up' });
  });
});

describe('the receipt printer', () => {
  test('nobody on and nothing printed is not set up', async () => {
    setEnv({});
    expect((await cardOf('printer')).state).toBe('off');
  });

  test('slips switched on with nothing ever printed is not called Printing', async () => {
    setEnv({});
    const db = freshDb();
    setPrintPerson(db, ALEX, { enabled: true, fallback_time: '06:30' });
    expect((await cardOf('printer', deps(), db)).state).toBe('off');
  });

  test('a slip unclaimed past the claim timeout is waiting, and names whose day it is', async () => {
    setEnv({});
    const db = freshDb();
    setPrintPerson(db, ALEX, { enabled: true, fallback_time: '06:30' });
    enqueue(db, SAM, 'button', '2026-12-20', new Date(AT.getTime() - CLAIM_TIMEOUT_MS - 1000));
    const c = await cardOf('printer', deps(), db);
    expect(c.state).toBe('waiting');
    expect(c.facts).toContainEqual({ label: 'Waiting', value: '1 slip · Sam\'s day, asked 2 min ago' });
    expect(c.facts.find((f) => f.label === 'Daily slips')!.value).toBe('Alex 06:30');
  });

  test('the grocery list is named as itself, waiting and printed, never as a person\'s', async () => {
    setEnv({});
    const db = freshDb();
    const { job } = enqueueGroceries(db, '2026-12-20', new Date(AT.getTime() - CLAIM_TIMEOUT_MS - 1000));
    expect((await cardOf('printer', deps(), db)).facts).toContainEqual({ label: 'Waiting', value: '1 slip · the grocery list, asked 2 min ago' });
    claimNext(db, AT);
    markPrinted(db, job.id, AT);
    expect((await cardOf('printer', deps(), db)).facts.find((f) => f.label === 'Last printed')!.value).toEndWith('· the grocery list');
  });

  test('a slip asked just now is not yet a worry', async () => {
    setEnv({});
    const db = freshDb();
    enqueue(db, ALEX, 'test', '2026-12-20', AT);
    expect((await cardOf('printer', deps(), db)).state).toBe('live');
  });

  test('the last printed slip is the newest printed one', () => {
    const db = freshDb();
    expect(lastPrinted(db)).toBeNull();
    const t0 = new Date('2026-12-20T11:00:00Z');
    const a = enqueue(db, ALEX, 'daily', '2026-12-20', t0)!;
    const b = enqueue(db, SAM, 'daily', '2026-12-20', new Date(t0.getTime() + 1000))!;
    claimNext(db, t0); claimNext(db, t0);
    markPrinted(db, b.id, new Date(t0.getTime() + 5000));
    markPrinted(db, a.id, new Date(t0.getTime() + 9000));
    expect(lastPrinted(db)?.id).toBe(a.id);
  });
});

describe('the route', () => {
  let tmp: string;
  beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'connections-')); });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  function cookieFor(app: ReturnType<typeof createApp>, id: string): string {
    const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
    app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00Z');
    return `${COOKIE}=${raw}`;
  }
  const get = (app: ReturnType<typeof createApp>, cookie: string) => app.fetch(
    new Request('http://burrow.local/api/admin/connections', { headers: { origin: 'http://burrow.local', host: 'burrow.local', cookie } }), '127.0.0.1');

  test('an admin reads it and nothing is written; a member cannot', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off' });
    const app = createApp(join(tmp, `${rid('conn')}.sqlite`));
    seedUsers(app.db);
    const audits = () => app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM audit_log').get()!.n;
    const before = audits();
    const read = await get(app, cookieFor(app, ALEX));
    expect(read.status).toBe(200);
    const body = await read.json() as { connections: Connection[]; me: { user_id: string } };
    expect(body.connections.map((c) => c.id)).toContain('printer');
    expect(body.me.user_id).toBe(ALEX);
    expect(audits()).toBe(before);
    const member = await get(app, cookieFor(app, userId('Nora')));
    expect([401, 403]).toContain(member.status);
  });
});

describe('Immich servers on the Connections tab', () => {
  const MASTER = Buffer.alloc(32, 7).toString('base64');
  const OTHER_MASTER = Buffer.alloc(32, 9).toString('base64');
  const KEY = 'page-key-0123456789abcdef';
  const NEW_KEY = 'page-key-fedcba9876543210';
  let tmp: string;
  beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'connections-servers-')); });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  function cookieFor(app: ReturnType<typeof createApp>, id: string): string {
    const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
    app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00Z');
    return `${COOKIE}=${raw}`;
  }
  function freshApp() {
    const app = createApp(join(tmp, `${rid('srv')}.sqlite`));
    seedUsers(app.db);
    return app;
  }
  async function call(app: ReturnType<typeof createApp>, cookie: string, method: string, path: string, body?: unknown, auth?: string) {
    const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local' };
    if (cookie) headers.cookie = cookie;
    if (auth) headers.authorization = `Bearer ${auth}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.fetch(new Request(`http://burrow.local/api/admin${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), '127.0.0.1');
    const text = await res.text();
    return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
  }
  const audits = (app: ReturnType<typeof createApp>) =>
    app.db.query<{ action: string; target: string | null; meta: string | null }, []>("SELECT action, target, meta FROM audit_log WHERE action LIKE 'pensieve.server.%' ORDER BY id").all();
  const allAudit = (app: ReturnType<typeof createApp>) => JSON.stringify(app.db.query('SELECT * FROM audit_log').all());
  const immichCards = (read: { connections: Connection[] }) => read.connections.filter((c) => c.id === 'immich');

  test('a parent adds, tests, renames, replaces the key of and removes a server, each audited without the key', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const immich = fakeImmich({ key: KEY, assets: [], people: Object.values(PEOPLE),
      albums: [{ id: crypto.randomUUID(), albumName: 'Holidays', assetIds: [] }], tags: [{ id: crypto.randomUUID(), name: 'Kids', value: 'Kids', assetIds: [] }] });
    const next = fakeImmich({ key: NEW_KEY, assets: [] });
    try {
      const app = freshApp();
      const alex = cookieFor(app, ALEX);
      const answers: string[] = [];
      const send = async (method: string, path: string, body?: unknown) => {
        const r = await call(app, alex, method, path, body);
        answers.push(r.text);
        return r;
      };
      const tested = await send('POST', '/connections/immich/test', { url: immich.url, key: KEY });
      expect(tested.status).toBe(200);
      expect(tested.json).toEqual({ ok: true, version: '1.135.0', albums: 1, tags: 1, people: Object.values(PEOPLE).length });
      expect(audits(app)).toEqual([]);

      const added = await send('POST', '/connections/immich', { name: ' Downstairs ', url: `${immich.url}/`, key: KEY });
      expect(added.status).toBe(200);
      const id = added.json.id as string;
      expect(id).toBe('s2');
      const host = new URL(immich.url).host;
      expect(audits(app)).toEqual([{ action: 'pensieve.server.add', target: id, meta: JSON.stringify({ id, name: 'Downstairs', host }) }]);

      const read = await send('GET', '/connections?fresh=1');
      const cards = immichCards(read.json);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.server).toEqual({ id, name: 'Downstairs', source: 'page', problem: null });
      expect(cards[0]!.state).toBe('live');
      expect(cards[0]!.address).toBe(immich.url);
      expect(read.json.immichSetup).toEqual({ secretsReady: true, secretKeySet: true, canAdd: true, max: MAX_SERVERS });

      // Test again with the stored key: no key sent.
      const stored = await send('POST', '/connections/immich/test', { url: immich.url, server: id });
      expect(stored.json.ok).toBe(true);

      const renamed = await send('PATCH', `/connections/immich/${id}`, { name: 'Den' });
      expect(renamed.status).toBe(200);
      const keyed = await send('PUT', `/connections/immich/${id}/key`, { key: NEW_KEY });
      expect(keyed.status).toBe(200);
      // A new origin without the key is refused: nothing saved, nothing audited, nothing sent to the new host.
      const unkeyed = await send('PATCH', `/connections/immich/${id}`, { url: next.url });
      expect(unkeyed.status).toBe(400);
      expect(unkeyed.json.message).toBe('Enter the key again to use a new address.');
      expect(serverRows(app.db)[0]!.url).toBe(immich.url);
      await send('GET', '/connections');
      expect(next.seen).toEqual([]);
      const moved = await send('PATCH', `/connections/immich/${id}`, { url: next.url, key: NEW_KEY });
      expect(moved.status).toBe(200);
      await send('GET', '/connections');
      expect(next.seen.length).toBeGreaterThan(0);
      expect(next.seen.every((r) => r.key === NEW_KEY)).toBe(true);
      // The same origin with a new path keeps its key.
      const pathed = await send('PATCH', `/connections/immich/${id}`, { url: `${next.url}/immich` });
      expect(pathed.status).toBe(200);
      expect(serverRows(app.db)[0]).toMatchObject({ url: `${next.url}/immich`, problem: null });
      expect((await send('PATCH', `/connections/immich/${id}`, { url: next.url })).status).toBe(200);
      expect(serverRows(app.db)).toEqual([{ id, name: 'Den', url: next.url, position: 1, problem: null }]);

      const removed = await send('DELETE', `/connections/immich/${id}`);
      expect(removed.status).toBe(200);
      expect(serverRows(app.db)).toEqual([]);
      expect(audits(app).map((a) => [a.action, JSON.parse(a.meta!)])).toEqual([
        ['pensieve.server.add', { id, name: 'Downstairs', host }],
        ['pensieve.server.edit', { id, name: 'Den', host }],
        ['pensieve.server.key', { id }],
        ['pensieve.server.edit', { id, name: 'Den', host: new URL(next.url).host, key: 'replaced' }],
        ['pensieve.server.edit', { id, name: 'Den', host: new URL(next.url).host }],
        ['pensieve.server.edit', { id, name: 'Den', host: new URL(next.url).host }],
        ['pensieve.server.remove', { id, name: 'Den', host: new URL(next.url).host }],
      ]);
      for (const text of [...answers, allAudit(app)]) {
        expect(text).not.toContain(KEY);
        expect(text).not.toContain(NEW_KEY);
      }
    } finally {
      immich.stop();
      next.stop();
    }
  });

  test('a child and a guest get 403, and an agent key cannot set a server up', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const app = freshApp();
    const guest = createUser(app.db, { name: 'Nana', username: 'nana.guest', role: 'guest', auth_kind: 'password', glyph: '🕯' });
    const routes: [string, string, unknown?][] = [
      ['POST', '/connections/immich/test', { url: 'http://immich.lan:2283', key: KEY }],
      ['POST', '/connections/immich', { name: 'Den', url: 'http://immich.lan:2283', key: KEY }],
      ['PATCH', '/connections/immich/s2', { name: 'Den' }],
      ['PUT', '/connections/immich/s2/key', { key: KEY }],
      ['DELETE', '/connections/immich/s2'],
    ];
    for (const who of [cookieFor(app, userId('Nora')), cookieFor(app, guest.id)]) {
      for (const [method, path, body] of routes) expect((await call(app, who, method, path, body)).status).toBe(403);
    }
    // An agent key with the admin scope reads the tab, but a server is a parent's own act.
    for (const [method, path, body] of routes) {
      const url = new URL(`http://burrow.local/api/admin${path}`);
      const refused = await handleAdmin(app.db, agentActor, new Request(url, { method }), url, async () => body as never).then(() => null, (e: { status?: number }) => e.status);
      expect(refused).toBe(403);
    }
    expect(serverRows(app.db)).toEqual([]);
    expect(audits(app)).toEqual([]);
  });

  test('test with a wrong key reports the refusal and saves nothing', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const immich = fakeImmich({ key: KEY, assets: [] });
    try {
      const app = freshApp();
      const r = await call(app, cookieFor(app, ALEX), 'POST', '/connections/immich/test', { url: immich.url, key: 'not-the-key' });
      expect(r.status).toBe(200);
      expect(r.json.ok).toBe(false);
      expect(r.json.problem).toContain('API key was refused');
      expect(r.text).not.toContain('not-the-key');
      expect(serverRows(app.db)).toEqual([]);
      expect(audits(app)).toEqual([]);
      expect(app.db.query('SELECT COUNT(*) AS n FROM connection_secrets').get()).toEqual({ n: 0 });
    } finally {
      immich.stop();
    }
  });

  test('a stored key is tested only at its own host', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const immich = fakeImmich({ key: KEY, assets: [] });
    try {
      const app = freshApp();
      const id = await addServer(app.db, { name: 'Den', url: immich.url, key: KEY }, ALEX);
      const r = await call(app, cookieFor(app, ALEX), 'POST', '/connections/immich/test', { url: 'http://elsewhere.example:2283', server: id });
      expect(r.status).toBe(400);
      expect(r.json.message).toBe('Enter the key again to test a new address.');
    } finally {
      immich.stop();
    }
  });

  test('the .env server cannot be edited here', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER, BURROW_IMMICH_URL: 'http://immich.lan:2283', BURROW_IMMICH_KEY: 'env-key-abcdef' });
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    for (const [method, path, body] of [
      ['PATCH', '/connections/immich/primary', { name: 'Den' }],
      ['PUT', '/connections/immich/primary/key', { key: KEY }],
      ['DELETE', '/connections/immich/primary', undefined],
    ] as const) {
      const r = await call(app, alex, method, path, body);
      expect(r.status).toBe(400);
      expect(r.json.message).toBe('This server is set in .env.');
    }
    expect(audits(app)).toEqual([]);
  });

  test('an empty or unknown change is refused and nothing is audited', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const app = freshApp();
    const id = await addServer(app.db, { name: 'Den', url: 'http://immich.lan:2283', key: KEY }, ALEX);
    const alex = cookieFor(app, ALEX);
    for (const body of [{}, { key: KEY }, { name: 'Den', colour: 'red' }]) expect((await call(app, alex, 'PATCH', `/connections/immich/${id}`, body)).status).toBe(400);
    for (const body of [{ name: '' }, { name: 'x'.repeat(41) }, { url: 'ftp://immich.lan' }, { url: 'http://a:b@immich.lan' }]) {
      expect((await call(app, alex, 'PATCH', `/connections/immich/${id}`, body)).status).toBe(400);
    }
    expect((await call(app, alex, 'PUT', `/connections/immich/${id}/key`, { key: 'has space' })).status).toBe(400);
    expect((await call(app, alex, 'PUT', `/connections/immich/${id}/key`, { key: 'k'.repeat(513) })).status).toBe(400);
    expect((await call(app, alex, 'POST', '/connections/immich', { name: 'Den', url: 'javascript:alert(1)', key: KEY })).status).toBe(400);
    expect((await call(app, alex, 'PATCH', '/connections/immich/s99', { name: 'Den' })).status).toBe(404);
    expect((await call(app, alex, 'DELETE', '/connections/immich/nope')).status).toBe(404);
    expect(audits(app)).toEqual([]);
    expect(serverRows(app.db).map((r) => r.name)).toEqual(['Den']);
  });

  test('without BURROW_SECRET_KEY add is refused with the copy above, and a key that is set but not valid says so', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off' });
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    const r = await call(app, alex, 'POST', '/connections/immich', { name: 'Den', url: 'http://immich.lan:2283', key: KEY });
    expect(r.status).toBe(400);
    expect(r.json.message).toBe('Set BURROW_SECRET_KEY in .env to add servers here.');
    expect(serverRows(app.db)).toEqual([]);
    expect(audits(app)).toEqual([]);
    expect((await call(app, alex, 'GET', '/connections')).json.immichSetup).toEqual({ secretsReady: false, secretKeySet: false, canAdd: false, max: MAX_SERVERS });
    process.env.BURROW_SECRET_KEY = 'too-short';
    expect((await call(app, alex, 'GET', '/connections')).json.immichSetup).toEqual({ secretsReady: false, secretKeySet: true, canAdd: false, max: MAX_SERVERS });
  });

  test('four servers is the most: Add is off and a fifth is refused', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER, BURROW_IMMICH_URL: 'http://immich.lan:2283', BURROW_IMMICH_KEY: 'env-key-abcdef' });
    const app = freshApp();
    for (const name of ['A', 'B', 'C']) await addServer(app.db, { name, url: `http://${name.toLowerCase()}.lan:2283`, key: KEY }, ALEX);
    const alex = cookieFor(app, ALEX);
    const read = await connectionsOverview(app.db, userActor(app.db as never, ALEX), deps(), { at: AT });
    expect(read.immichSetup.canAdd).toBe(false);
    expect(immichCards(read).map((c) => c.server?.id)).toEqual(['primary', 's2', 's3', 's4']);
    expect(immichCards(read)[0]!.server).toEqual({ id: 'primary', name: 'Immich', source: 'env', problem: null, settings: ['BURROW_IMMICH_NAME', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY'] });
    const r = await call(app, alex, 'POST', '/connections/immich', { name: 'D', url: 'http://d.lan:2283', key: KEY });
    expect(r.status).toBe(400);
    expect(r.json.message).toBe('The Burrow reads up to 4 Immich servers.');
    expect(audits(app)).toEqual([]);
  });

  test('a key that cannot be read shows as unreadable from its row; the other servers keep their cards', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER, BURROW_IMMICH_URL: 'http://immich.lan:2283', BURROW_IMMICH_KEY: 'env-key-abcdef', BURROW_IMMICH_NAME: 'Upstairs' });
    const db = freshDb();
    const s2 = await addServer(db, { name: 'Downstairs', url: 'http://down.lan:2283', key: KEY }, ALEX);
    const s3 = await addServer(db, { name: 'Attic', url: 'http://attic.lan:2283', key: KEY }, ALEX);
    // s3's ciphertext is damaged under a key check that still matches: only opening it can tell.
    db.query("UPDATE connection_secrets SET ciphertext = X'00' WHERE id = ?").run(`immich:${s3}`);
    let cards = immichCards(await connectionsOverview(db, userActor(db, ALEX), deps(), { at: AT }));
    expect(cards.map((c) => [c.server?.name, c.state, c.server?.problem])).toEqual([['Upstairs', 'live', null], ['Downstairs', 'live', null], ['Attic', 'problem', 'unreadable']]);
    expect(cards[2]!.problem).toBe('Key can\'t be read, enter it again.');
    resetConnectionsCache();
    process.env.BURROW_SECRET_KEY = OTHER_MASTER;
    cards = immichCards(await connectionsOverview(db, userActor(db, ALEX), deps(), { at: AT }));
    expect(cards.map((c) => [c.server?.id, c.server?.problem])).toEqual([['primary', null], [s2, 'unreadable'], [s3, 'unreadable']]);
    expect(cards[1]!.facts).toContainEqual({ label: 'Last sync', value: 'Not since the key changed' });
  });

  test('a server that is not answering is offline with when it last sent photos; a people-sync error is a problem too', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const db = freshDb();
    const s2 = await addServer(db, { name: 'Attic', url: 'http://attic.lan:2283', key: KEY }, ALEX);
    const s3 = await addServer(db, { name: 'Den', url: 'http://den.lan:2283', key: KEY }, ALEX);
    const threeHours = new Date(AT.getTime() - 3 * 3_600_000).toISOString();
    db.query("INSERT INTO pensieve_sync (server, kind, day, as_of, attempted_at, error, payload) VALUES (?, 'today', NULL, ?, ?, 'timed out', '{}')").run(s2, threeHours, threeHours);
    db.query("INSERT INTO pensieve_sync (server, kind, day, as_of, attempted_at, error, payload) VALUES (?, 'people', NULL, ?, ?, 'Immich answered 500 for /people', '{}')").run(s3, threeHours, threeHours);
    const d = deps({ probeImmich: async (cfg) => { if (cfg.base.includes('attic')) throw new ImmichError(null, 'x'); } });
    const cards = immichCards(await connectionsOverview(db, userActor(db, ALEX), d, { at: AT }));
    expect(cards[0]!.state).toBe('problem');
    expect(cards[0]!.server?.trouble).toBe('offline');
    expect(cards[0]!.problem).toBe('Immich isn\'t answering. Showing the last photos it sent, from 3 h ago.');
    expect(cards[0]!.facts).toContainEqual({ label: 'Last sync', value: '3 h ago' });
    expect(cards[1]!.state).toBe('problem');
    expect(cards[1]!.problem).toContain('Immich answered 500 for /people');
    expect(JSON.stringify(cards)).not.toContain(KEY);
  });
  test('a refused key shows as refused, and a new key reads live at once, not after the minute', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const immich = fakeImmich({ key: KEY, assets: [] });
    try {
      const app = freshApp();
      const alex = cookieFor(app, ALEX);
      const id = await addServer(app.db, { name: 'Den', url: immich.url, key: 'an-old-key-0000' }, ALEX);
      let card = immichCards((await call(app, alex, 'GET', '/connections')).json)[0]!;
      expect(card.state).toBe('problem');
      expect(card.server?.trouble).toBe('refused');
      expect((await call(app, alex, 'PUT', `/connections/immich/${id}/key`, { key: KEY })).status).toBe(200);
      card = immichCards((await call(app, alex, 'GET', '/connections')).json)[0]!;
      expect(card.state).toBe('live');
    } finally {
      immich.stop();
    }
  });

  test('a stored key is tested only at its own scheme, host and port; a damaged key inside the cap is unreadable', async () => {
    setEnv({ BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: MASTER });
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    const id = await addServer(app.db, { name: 'Den', url: 'https://immich.lan', key: KEY }, ALEX);
    for (const url of ['http://immich.lan', 'https://immich.lan:8443']) {
      const r = await call(app, alex, 'POST', '/connections/immich/test', { url, server: id });
      expect(r.status).toBe(400);
    }
    app.db.query("UPDATE connection_secrets SET ciphertext = X'00' WHERE id = ?").run(`immich:${id}`);
    const r = await call(app, alex, 'POST', '/connections/immich/test', { url: 'https://immich.lan', server: id });
    expect(r.json).toEqual({ ok: false, problem: 'Key can\'t be read, enter it again.' });
  });
});
