import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, mintToken, setGrants } from '../server/auth.ts';
import { configureHomeAssistant, HomeAssistantClient } from '../server/ha.ts';
import { sha256 } from '../server/lib/ids.ts';
import { format } from 'node:util';
import { FAMILY, seedUsers, userId } from '../server/seed.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MapView } from '../client/src/screens/Map.tsx';
import type { MapState } from '../client/src/api.ts';

const AT = Date.parse('2026-10-17T18:00:00.000Z');
const HA_URL = 'http://dinner-private-house.invalid';
const HA_TOKEN = 'dinner-private-token-canary';
const ENV = ['BURROW_DINNER_SCRIPT', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN'] as const;
type App = ReturnType<typeof createApp>;
let app: App;
let previous: Record<string, string | undefined>;
let clock: { mockRestore(): void; mockReturnValue(value: number): unknown };

beforeEach(() => {
  previous = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
  for (const key of ENV) delete process.env[key];
  process.env.BURROW_DINNER_SCRIPT = 'script.dinner_call';
  setSystemTime(new Date(AT));
  clock = spyOn(Date, 'now').mockReturnValue(AT);
  app = createApp(':memory:');
  seedUsers(app.db);
});

const NATIVE_DTF = Intl.DateTimeFormat;

afterEach(() => {
  configureHomeAssistant(null);
  app.db.close();
  clock.mockRestore();
  setSystemTime();
  Intl.DateTimeFormat = NATIVE_DTF;
  for (const key of ENV) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
});

function cookie(name: string): string {
  const raw = crypto.randomUUID();
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
    .run(sha256(raw), userId(name), new Date(AT).toISOString(), '2099-01-01T00:00:00.000Z');
  return `${COOKIE}=${raw}`;
}

function request(path: string, auth = cookie('Sam'), method = 'POST', body?: unknown) {
  return app.fetch(new Request(`http://burrow.local/api/m/map${path}`, {
    method,
    headers: { host: 'burrow.local', origin: 'http://burrow.local',
      ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

function house(reply: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async input =>
  Response.json(new URL(String(input)).pathname === '/api/states'
    ? ['script.dinner_call', 'script.fixture_other'].map(entity_id => ({ entity_id, state: 'off', attributes: { friendly_name: entity_id } }))
    : [])) {
  const calls: { path: string; body: unknown }[] = [];
  const client = new HomeAssistantClient(HA_URL, HA_TOKEN, {
    now: () => Date.now(),
    WebSocket: class { constructor() { throw new Error('B1016 offline fixture socket'); } } as unknown as
      new (url: string | URL, protocols?: string | string[]) => WebSocket,
    setTimeout: () => 0, clearTimeout: () => {},
    setInterval: () => 0, clearInterval: () => {},
    fetch: (async (input, init) => {
      calls.push({ path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      return reply(input, init);
    }) as typeof fetch,
  });
  configureHomeAssistant(client);
  return { client, calls };
}

test('B1016-ISC-5 a parent calls exactly the configured dinner script through HA', async () => {
  const fake = house();
  const response = await request('/dinner');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, result: 'called', message: 'Dinner called.' });
  expect(fake.calls).toEqual([{ path: '/api/services/script/turn_on', body: { entity_id: 'script.dinner_call' } }]);
});

test.each(['/dinner/', '//dinner'])(
  'B1016-ISC-5 router-equivalent path reaches the dinner handler: %s', async path => {
    const fake = house();
    const response = await request(path);
    expect(response.status).toBe(200);
    expect((await response.json()).result).toBe('called');
    expect(fake.calls).toEqual([{ path: '/api/services/script/turn_on', body: { entity_id: 'script.dinner_call' } }]);
  },
);

test('B1016-ISC-5 an encoded static route word remains unknown and cannot call HA', async () => {
  const fake = house();
  expect((await request('/d%69nner')).status).toBe(404);
  expect(fake.calls).toEqual([]);
});

test('B1016-ISC-5 success waits for HA acceptance', async () => {
  let release!: () => void;
  let arrived!: () => void;
  const called = new Promise<string>(resolve => { arrived = () => resolve('HA called'); });
  const accepted = new Promise<void>(resolve => { release = resolve; });
  const fake = house(async () => { arrived(); await accepted; return Response.json([]); });
  let settled = false;
  const pending = request('/dinner').then(response => { settled = true; return response; });
  try {
    expect(await Promise.race([called, pending.then(() => 'returned early')])).toBe('HA called');
    expect(settled).toBe(false);
    expect(fake.calls).toHaveLength(1);
  } finally { release(); }
  expect((await pending).status).toBe(200);
});

function agent(person: string, scopes = ['map:write', 'map:keeper']) {
  const minted = mintToken(app.db, 'B1016 dinner fixture', scopes, userId(person));
  return { ...minted, auth: `Bearer ${minted.token}` };
}

function advance(ms: number) {
  clock.mockReturnValue(AT + ms);
  setSystemTime(new Date(AT + ms));
}

test.each(['girl', 'guest', 'girl agent', 'parent write-only agent', 'parent keeper-only agent', 'unbound agent'])(
  'B1016-ISC-6 refuses %s without contacting HA', async who => {
    const fake = house();
    const guest = createUser(app.db, { name: 'Dinner fixture guest', username: 'dinner.fixture.guest',
      role: 'guest', auth_kind: 'password', glyph: '🧪' });
    setGrants(app.db, guest.id, ['map']);
    const guestRaw = crypto.randomUUID();
    app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
      .run(sha256(guestRaw), guest.id, new Date(AT).toISOString(), '2099-01-01T00:00:00.000Z');
    const auth = who === 'girl' ? cookie('Nora') : who === 'guest' ? `${COOKIE}=${guestRaw}`
      : who === 'girl agent' ? agent('Nora', ['map:write']).auth
      : who === 'parent write-only agent' ? agent('Sam', ['map:write']).auth
      : who === 'parent keeper-only agent' ? agent('Sam', ['map:keeper']).auth
      : `Bearer ${mintToken(app.db, 'B1016 unbound dinner fixture', ['map:write']).token}`;
    expect((await request('/dinner', auth)).status).toBe(403);
    expect(fake.calls).toEqual([]);
  },
);

test('B1016-ISC-12 a parent-bound agent with both Map scopes calls dinner and the audit names the agent', async () => {
  const fake = house();
  const bound = agent('Sam');
  expect((await request('/dinner', bound.auth)).status).toBe(200);
  expect(fake.calls).toHaveLength(1);
  expect(app.db.query('SELECT actor, action, meta FROM audit_log WHERE action = ?').all('map.dinner'))
    .toEqual([{ actor: `agent:${bound.id}`, action: 'map.dinner', meta: '{"result":"called"}' }]);
});

test.each(['cookie demoted', 'cookie disabled', 'agent demoted', 'agent disabled'])(
  'B1016-ISC-6/12 checks the live parent on the next press: %s', async shape => {
    const fake = house();
    const auth = shape.startsWith('cookie') ? cookie('Sam') : agent('Sam').auth;
    expect((await request('/dinner', auth)).status).toBe(200);
    if (shape.endsWith('demoted')) app.db.query("UPDATE users SET role = 'member' WHERE id = ?").run(userId('Sam'));
    else app.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date(AT).toISOString(), userId('Sam'));
    const refused = await request('/dinner', auth);
    if (shape.endsWith('demoted')) expect(refused.status).toBe(403);
    else expect([401, 403]).toContain(refused.status);
    expect(fake.calls).toHaveLength(1);
  },
);

test.each([undefined, '', '  ', 'scene.dinner_call', 'script.Bad-Name', 'script.dinner_call/extra'])(
  'B1016-ISC-7 an unset or invalid script is honestly dormant (%s)', async script => {
    const fake = house();
    if (script === undefined) delete process.env.BURROW_DINNER_SCRIPT;
    else process.env.BURROW_DINNER_SCRIPT = script;
    const response = await request('/dinner');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: false, result: 'not_set_up', message: 'Dinner call is not set up.' });
    expect(fake.calls).toEqual([]);
    expect(app.db.query("SELECT meta FROM audit_log WHERE action = 'map.dinner'").all())
      .toEqual([{ meta: '{"result":"not_set_up"}' }]);
  },
);

test('B1016-ISC-7 a valid script without a house client is honestly dormant', async () => {
  const response = await request('/dinner');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: false, result: 'not_set_up', message: 'Dinner call is not set up.' });
});

test.each(['timeout', '500', 'entity_cooldown', 'actor_budget'])(
  'B1016-ISC-9/10 %s is an audited failure without leaking HA details', async failure => {
    const messages: string[] = [];
    const capture = (...args: unknown[]) => { messages.push(format(...args)); };
    const spies = [
      spyOn(console, 'error').mockImplementation(capture),
      spyOn(console, 'warn').mockImplementation(capture),
      spyOn(console, 'log').mockImplementation(capture),
    ];
    try {
      // Audit the audit: Error.message is not enumerable, but console prints it.
      console.error(new Error(`${HA_URL} ${HA_TOKEN}`));
      expect(messages.join('\n')).toContain(HA_URL);
      expect(messages.join('\n')).toContain(HA_TOKEN);
      messages.length = 0;
      const fake = house(async () => {
        if (failure === 'timeout') throw new DOMException(`${HA_URL} ${HA_TOKEN}`, 'TimeoutError');
        return new Response(`${HA_URL} ${HA_TOKEN}`, { status: 500 });
      });
      if (failure === 'entity_cooldown') {
        expect(fake.client.reserveCommands('other parent', ['script.dinner_call'], true)).toBeUndefined();
      }
      if (failure === 'actor_budget') {
        for (let i = 0; i < 40; i++) {
          expect(fake.client.reserveCommands(`user:${userId('Sam')}`, [`script.fixture_${i}`], true)).toBeUndefined();
        }
      }
      const response = await request('/dinner');
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toEqual({ ok: false, result: failure === 'timeout' || failure === '500' ? 'failed' : failure,
        message: "The house didn't answer." });
      expect(fake.calls).toHaveLength(['entity_cooldown', 'actor_budget'].includes(failure) ? 0 : 1);
      const rows = app.db.query<{ actor: string; meta: string }, []>(
        "SELECT actor, meta FROM audit_log WHERE action = 'map.dinner'").all();
      expect(rows).toEqual([{ actor: `user:${userId('Sam')}`, meta: JSON.stringify({ result: result.result }) }]);
      for (const serialized of [JSON.stringify(result), JSON.stringify(rows), messages.join('\n')]) {
        expect(serialized).not.toContain('dinner-private-house');
        expect(serialized).not.toContain(HA_TOKEN);
      }
    } finally { for (const spy of spies) spy.mockRestore(); }
  },
);

test('B1016-ISC-8/10 a repeat within 30 seconds is just called, across parents and agents, and every press is audited', async () => {
  const fake = house();
  expect((await (await request('/dinner')).json()).result).toBe('called');
  advance(29_999);
  expect(await (await request('/dinner', cookie('Alex'))).json())
    .toEqual({ ok: true, result: 'just_called', message: 'Dinner was just called.' });
  expect((await (await request('/dinner', agent('Sam').auth)).json()).result).toBe('just_called');
  expect(fake.calls).toHaveLength(1);
  advance(30_000);
  expect((await (await request('/dinner')).json()).result).toBe('called');
  expect(fake.calls).toHaveLength(2);
  expect(app.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action = 'map.dinner' ORDER BY id").all()
    .map(row => JSON.parse(row.meta).result)).toEqual(['called', 'just_called', 'just_called', 'called']);
});

test('B1016-ISC-8 overlapping presses await one HA acceptance instead of ringing twice', async () => {
  let release!: () => void;
  let arrived!: () => void;
  const called = new Promise<string>(resolve => { arrived = () => resolve('HA called'); });
  const accepted = new Promise<void>(resolve => { release = resolve; });
  const fake = house(async () => { arrived(); await accepted; return Response.json([]); });
  const first = request('/dinner');
  try {
    expect(await Promise.race([called, first.then(() => 'returned early')])).toBe('HA called');
    let secondSettled = false;
    const second = request('/dinner', cookie('Alex')).then(response => { secondSettled = true; return response; });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(secondSettled).toBe(false);
    expect(fake.calls).toHaveLength(1);
    release();
    expect((await (await first).json()).result).toBe('called');
    expect((await (await second).json()).result).toBe('just_called');
    expect(fake.calls).toHaveLength(1);
  } finally { release(); await first; }
});

test('B1016-ISC-9 a failed call does not claim dinner was just called on retry', async () => {
  let fail = true;
  const fake = house(async () => new Response('', { status: fail ? 500 : 200 }));
  expect((await (await request('/dinner')).json()).result).toBe('failed');
  fail = false;
  advance(1_000); // Clear HA's own short entity guard, not the dinner cooldown.
  expect((await (await request('/dinner')).json()).result).toBe('called');
  expect(fake.calls).toHaveLength(2);
});

test('B1016-ISC-7 reads and validates the configured script on every request, ignoring body overrides', async () => {
  const fake = house();
  process.env.BURROW_DINNER_SCRIPT = '  script.dinner_call  ';
  expect((await request('/dinner', cookie('Sam'), 'POST', { entity_id: 'script.not_dinner' })).status).toBe(200);
  delete process.env.BURROW_DINNER_SCRIPT;
  expect((await (await request('/dinner')).json()).result).toBe('not_set_up');
  process.env.BURROW_DINNER_SCRIPT = 'script.fixture_second';
  advance(30_000);
  expect((await (await request('/dinner')).json()).result).toBe('called');
  expect(fake.calls.map(call => call.body)).toEqual([{ entity_id: 'script.dinner_call' }, { entity_id: 'script.fixture_second' }]);
});

test.each(['add', 'edit'])('B1016-ISC-12b refuses %s of the dinner script in the general spell registry', async action => {
  const fake = house();
  await fake.client.start();
  let path = '/spells';
  if (action === 'edit') {
    const row = app.db.query("INSERT INTO map_spells(entity_id,display_name,glyph,sort,cast_by) VALUES(?,?,?,0,'adults')")
      .run('script.dinner_call', 'B1016 dinner fixture', '✦');
    path += `/${row.lastInsertRowid}`;
  }
  const response = await request(path, cookie('Sam'), action === 'add' ? 'POST' : 'PATCH',
    action === 'add' ? { entity_id: 'script.dinner_call', cast_by: 'all' } : { cast_by: 'all' });
  expect(response.status).toBe(400);
  expect(fake.calls.filter(call => call.path.startsWith('/api/services/'))).toEqual([]);
  expect(app.db.query('SELECT cast_by FROM map_spells').all()).toEqual(action === 'add' ? [] : [{ cast_by: 'adults' }]);
});

test('B1016-ISC-12b a previously registered spell cannot become a dinner side door when configuration changes', async () => {
  const fake = house();
  await fake.client.start();
  // A legacy export can contain a row written before dinner had its own guard.
  app.db.query("INSERT INTO map_spells(entity_id,display_name,glyph,sort,cast_by) VALUES(?,?,?,0,'all')")
    .run('script.dinner_call', 'B1016 legacy dinner fixture', '✦');
  process.env.BURROW_DINNER_SCRIPT = 'script.dinner_call';
  const kid = cookie('Nora');
  for (const path of ['/state', '/controls', '/mapping']) {
    const response = await request(path, path === '/mapping' ? cookie('Sam') : kid, 'GET');
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.spells.some((spell: { entity_id: string }) => spell.entity_id === 'script.dinner_call')).toBe(false);
    if (path === '/mapping') expect(payload.spellEntities.some((spell: { entity_id: string }) => spell.entity_id === 'script.dinner_call')).toBe(false);
  }
  expect((await request('/spells/cast', kid, 'POST', { entity_id: 'script.dinner_call', verb: 'script.turn_on' })).status).toBe(403);
  const panel = await app.fetch(new Request('http://burrow.local/api/panel/m/map/spells/cast', {
    method: 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json' },
    body: JSON.stringify({ entity_id: 'script.dinner_call', verb: 'script.turn_on' }),
  }));
  expect(panel.status).toBe(403);
  expect(fake.calls.filter(call => call.path.startsWith('/api/services/'))).toEqual([]);
});

test.each([['canonical while dormant', 'script.dinner_call', undefined],
  ['configured custom entity', 'script.fixture_other', 'script.fixture_other']] as const)(
  'B1016-ISC-12b reserves the dinner entity: %s', async (_label, entity, configured) => {
    const fake = house();
    await fake.client.start();
    if (configured === undefined) delete process.env.BURROW_DINNER_SCRIPT;
    else process.env.BURROW_DINNER_SCRIPT = configured;
    expect((await request('/spells', cookie('Sam'), 'POST', { entity_id: entity, cast_by: 'all' })).status).toBe(400);
    expect(fake.calls.filter(call => call.path.startsWith('/api/services/'))).toEqual([]);
  },
);

test.each(['ready', 'unset', 'invalid', 'no house'])(
  'B1016-ISC-7/11 the Map gives only parents an honest dinner control (%s)', async config => {
    if (config !== 'no house') house();
    if (config === 'unset') delete process.env.BURROW_DINNER_SCRIPT;
    if (config === 'invalid') process.env.BURROW_DINNER_SCRIPT = 'light.starter_kitchen';
    // The full API fixture binds a port; cover its all-eight exact-shape contract here too.
    for (const { name } of FAMILY) {
      const response = await request('/state', cookie(name), 'GET');
      expect(response.status).toBe(200);
      const state = await response.json() as MapState;
      const markup = renderToStaticMarkup(createElement(MapView, { state, problem: '' }));
      if (name === 'Alex' || name === 'Sam') {
        expect(Object.keys(state).sort()).toEqual(['devices', 'dinner', 'dogs', 'floors', 'roomArt', 'spellZones', 'spells']);
        expect(state.dinner).toEqual({ ready: config === 'ready' });
        expect(markup).toContain('Call dinner</button>');
        if (config !== 'ready') expect(markup).toContain('Not set up');
      } else {
        expect(Object.keys(state).sort()).toEqual(['devices', 'dogs', 'floors', 'roomArt', 'spellZones', 'spells']);
        expect(state).not.toHaveProperty('dinner');
        expect(JSON.stringify(state)).not.toContain('dinner');
        expect(markup).not.toContain('Call dinner');
      }
    }
    const guest = createUser(app.db, { name: 'Dinner view fixture', username: 'dinner.view.fixture',
      role: 'guest', auth_kind: 'password', glyph: '🧪' });
    setGrants(app.db, guest.id, ['map']);
    const raw = crypto.randomUUID();
    app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
      .run(sha256(raw), guest.id, new Date(AT).toISOString(), '2099-01-01T00:00:00.000Z');
    const guestView = await request('/state', `${COOKIE}=${raw}`, 'GET');
    expect(guestView.status).toBe(200);
    const guestState = await guestView.json() as MapState;
    expect(JSON.stringify(guestState)).not.toContain('dinner');
    expect(renderToStaticMarkup(createElement(MapView, { state: guestState, problem: '' }))).not.toContain('Call dinner');
    const panel = await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }));
    expect(panel.status).toBe(200);
    expect(JSON.stringify((await panel.json()).blocks.map)).not.toContain('dinner');
  },
);
