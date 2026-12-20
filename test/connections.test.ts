// The Keeper's Desk Connections tab (server/connections.ts): addresses cut to scheme, host and port; each card's
// states from what the house keeps; the Immich probe's 60-second answer and Check again; the admin-only route,
// which writes nothing; and the printer's last printed slip (server/printer/store.ts lastPrinted).
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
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
import type { HASync } from '../server/ha.ts';
import { enqueue, claimNext, lastPrinted, markPrinted, setPrintPerson, CLAIM_TIMEOUT_MS } from '../server/printer/store.ts';
import {
  addressOf, ago, connectionsOverview, HELPER_DEADLINE_MS, IMMICH_PROBE_TTL_MS, resetConnectionsCache,
  type Connection, type ConnectionDeps, type ConnectionId,
} from '../server/connections.ts';
import type { Actor } from '../server/auth.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const AT = new Date('2026-12-20T15:00:00Z');

const ENV_NAMES = [
  'BURROW_DEMO_MODE', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN', 'BURROW_HA_URL', 'BURROW_HA_TOKEN',
  'BURROW_MUSIC_ASSISTANT_URL', 'BURROW_MUSIC_ASSISTANT_TOKEN', 'BURROW_MUSIC_ASSISTANT_ENTRY', 'BURROW_MUSIC_ASSISTANT_PROVIDER',
  'BURROW_SONOS_INDEPENDENT_VERIFIED', 'BURROW_CAL_CLIENT_ID', 'BURROW_CAL_CLIENT_SECRET', 'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID', 'BURROW_CAL_WORK_REFRESH_TOKEN', 'BURROW_CAL_WALL_REFRESH_TOKEN', 'BURROW_CAL_WALL_ACCOUNT',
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
    homeAssistant: async () => ({ getSync: () => sync() }),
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
    expect(read.connections.map((c) => c.id)).toEqual(['calendar', 'immich', 'home-assistant', 'music', 'printer', 'tasks']);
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
    const polled = await cardOf('home-assistant', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'poll' }) }) }));
    expect(polled.facts).toContainEqual({ label: 'Connection', value: 'Checking every 15 s · last heard just now' });
  });

  test('offline, stale or failing to start is a problem; the rest of the tab still answers', async () => {
    setEnv(live);
    const offline = await cardOf('home-assistant', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'offline', fresh: false }) }) }));
    expect(offline.state).toBe('problem');
    const db = freshDb();
    const read = await connectionsOverview(db, userActor(db, ALEX), deps({ homeAssistant: async () => { throw new Error('Home Assistant is unavailable.'); } }), { at: AT });
    expect(read.connections.find((c) => c.id === 'home-assistant')).toMatchObject({ state: 'problem', problem: 'Home Assistant is unavailable.' });
    expect(read.connections).toHaveLength(6);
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
    await cardOf('printer', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'offline', fresh: false }) }), readHelper: async () => { asked += 1; return '07:00:00'; } }), db);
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
    const c = await cardOf('music', deps({ homeAssistant: async () => ({ getSync: () => sync({ mode: 'offline', fresh: false }) }) }));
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
