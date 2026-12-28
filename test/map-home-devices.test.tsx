// Locks, garage doors, fans and thermostats on the Map (server/modules/map/home-devices.ts): brought in from Home
// Assistant, kept through the migration and the export, and worked from the phone and the wall. Opening a lock or a
// garage door takes an adult signed in as themselves and a yes; the server holds both rules.
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapDevice, MapHomeCommand, MapHomeControls, MapLiveState } from '../client/src/api.ts';
import { isMapPinInteractive, isMapTopDevice, MapDeviceControl } from '../client/src/screens/Map.tsx';
import { MapHomeControlsView, MapHomeModalView } from '../client/src/screens/MapHomeDevice.tsx';
import { fanSpeed, fanSpeeds, homeSays, homeWord } from '../client/src/screens/map-home-device.ts';
import { createApp } from '../server/app.ts';
import { COOKIE, mintToken } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { HomeAssistantClient, configureHomeAssistant, type HAState } from '../server/ha.ts';
import { sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { homeCommand } from '../server/modules/map/home-devices.ts';
import { map } from '../server/modules/map/index.ts';
import { deriveMapKind } from '../server/modules/map/seed.ts';
import { restoreModuleFrom } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { installTinyDom, TinyElement, type TinyNode } from './fixtures/tiny-dom.ts';

const AT = '2026-12-23T12:00:00.000Z';
const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}): HAState => ({
  entity_id, state: value, attributes: { friendly_name: entity_id, ...attributes }, last_changed: AT, last_updated: AT,
});
const HALL = { current_temperature: 69, temperature: 70, target_temp_low: null, target_temp_high: null, min_temp: 45, max_temp: 90, hvac_modes: ['off', 'heat', 'cool', 'sauna'], supported_features: 1 };
const HOUSE = () => [
  state('lock.front', 'locked', { supported_features: 0 }),
  state('cover.garage', 'closed', { device_class: 'garage', supported_features: 11 }),
  state('cover.kitchen_blind', 'closed', { device_class: 'blind', supported_features: 15 }),
  state('fan.bedroom', 'on', { percentage: 66, percentage_step: 100 / 3, supported_features: 49 }),
  state('climate.hall', 'heat', HALL),
  state('light.desk', 'off'),
];

let tmp: string;
let app: ReturnType<typeof createApp>;
let client: HomeAssistantClient | undefined;
let states: Map<string, HAState>;
let calls: { service: string; body: Record<string, unknown> }[];
let clock: number;
let failing = false;

async function connect(list = HOUSE()): Promise<void> {
  states = new Map(list.map((s) => [s.entity_id, s]));
  class Socket {
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onopen = null; onerror = null; onclose = null;
    constructor() { queueMicrotask(() => this.emit({ type: 'auth_required' })); }
    emit(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
    send(raw: string) {
      const message = JSON.parse(raw);
      queueMicrotask(() => this.emit(message.type === 'auth' ? { type: 'auth_ok' } : { id: message.id, type: 'result', success: true, result: null }));
    }
    close() { this.readyState = 3; }
  }
  client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-only', {
    WebSocket: Socket as unknown as typeof WebSocket,
    setInterval: () => 1, clearInterval: () => {},
    now: () => clock,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      const service = /^\/api\/services\/(.+)$/.exec(pathname)?.[1];
      if (service) {
        const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
        calls.push({ service, body });
        if (failing) return new Response('no', { status: 500 });
        const held = states.get(String(body.entity_id))!;
        const next: Record<string, string> = { 'lock/unlock': 'unlocked', 'lock/lock': 'locked', 'cover/open_cover': 'opening', 'cover/close_cover': 'closing', 'fan/turn_off': 'off' };
        states.set(held.entity_id, { ...held, state: next[service] ?? held.state, attributes: { ...held.attributes, touched: calls.length } });
        return Response.json([]);
      }
      const one = /^\/api\/states\/(.+)$/.exec(pathname)?.[1];
      return Response.json(one ? states.get(decodeURIComponent(one)) : [...states.values()]);
    }) as unknown as typeof fetch,
  });
  await client.start();
  configureHomeAssistant(client);
}

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-home-devices-'));
  app = createApp(join(tmp, 'house.sqlite'));
  seedUsers(app.db);
  calls = [];
  clock = 1_000_000;
  failing = false;
  await connect();
  expect((await send('/api/m/map/mapping/refresh', {})).status).toBe(200);
  app.db.query("UPDATE map_entities SET room = 'study', floor = 1, x = 20, y = 20").run();
});
afterEach(() => {
  configureHomeAssistant(null);
  client?.stop();
  app.db.close();
  rmSync(tmp, { recursive: true, force: true });
});

function send(path: string, body?: unknown, { as = 'Alex', token }: { as?: string; token?: string } = {}) {
  const raw = crypto.randomUUID();
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha256(raw), userId(as), AT, '2099-01-01T00:00:00.000Z');
  return app.fetch(new Request(`http://burrow.local${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : { cookie: `${COOKIE}=${raw}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), '127.0.0.1');
}
const wall = (body: unknown, ip = '127.0.0.1') => app.fetch(new Request('http://burrow.local/api/panel/m/map/device', {
  method: 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json' }, body: JSON.stringify(body),
}), ip);
/** One request, past the pause a device is given after the last. */
const ask = (body: Record<string, unknown>, options?: Parameters<typeof send>[2]) => { clock += 1_600; return send('/api/m/map/device', body, options); };
const UNLOCK = { entity_id: 'lock.front', action: 'unlock', confirmed: true };
const OPEN = { entity_id: 'cover.garage', action: 'open', confirmed: true };

describe('Ask the house', () => {
  test('brings in the four kinds, and of the covers only a garage door', () => {
    const kinds = Object.fromEntries(app.db.query<{ entity_id: string; kind: string }, []>('SELECT entity_id, kind FROM map_entities').all().map((r) => [r.entity_id, r.kind]));
    expect(kinds).toEqual({ 'lock.front': 'lock', 'cover.garage': 'garage', 'fan.bedroom': 'fan', 'climate.hall': 'climate', 'light.desk': 'light' });
    expect(deriveMapKind(state('cover.gate', 'closed', { device_class: 'gate' }))).toBeUndefined();
    expect(deriveMapKind(state('cover.plain', 'closed'))).toBeUndefined();
  });

  test('the migration keeps every device and its settings, and an export of the new kinds comes back whole', () => {
    const migrations = allMigrations();
    const old = openDb(join(tmp, 'old.sqlite'), migrations.filter((m) => m.name !== 'map/014_home_devices.sql'));
    old.query(`INSERT INTO map_entities (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, hero, room_x, room_y, named_by, drive_by)
      VALUES ('media_player.den', 'study', 1, 12.5, 30, 'media', 'Den TV', 1, 'user_alex', ?, 1, 40, 41, 'user_alex', 'all')`).run(AT);
    expect(() => old.query("INSERT INTO map_entities (entity_id, kind, display_name, updated_at) VALUES ('lock.a', 'lock', 'A', '')").run()).toThrow();
    const before = old.query('SELECT * FROM map_entities').all();
    old.close();
    const updated = openDb(join(tmp, 'old.sqlite'), migrations);
    expect(updated.query('SELECT * FROM map_entities').all()).toEqual(before);
    updated.close();

    const copy = openDb(join(tmp, 'copy.sqlite'), migrations);
    seedUsers(copy);
    for (const file of map.exportContent(app.db)) {
      mkdirSync(dirname(join(tmp, 'export', file.path)), { recursive: true });
      writeFileSync(join(tmp, 'export', file.path), file.content!);
    }
    restoreModuleFrom(copy, join(tmp, 'export'), 'map');
    const rows = 'SELECT * FROM map_entities ORDER BY entity_id';
    expect(copy.query(rows).all()).toEqual(app.db.query(rows).all());
    copy.close();
  });
});

describe('opening a lock or a garage door', () => {
  test('takes a yes: without it nothing is sent', async () => {
    for (const body of [{ ...UNLOCK, confirmed: undefined }, { ...UNLOCK, confirmed: 'true' }, { ...OPEN, confirmed: false }]) {
      expect((await ask(body)).status).toBe(400);
    }
    expect(calls).toEqual([]);
    expect(await (await ask(UNLOCK)).json()).toMatchObject({ ok: true, entity: { state: 'unlocked', extra: { home: { may_open: true } } } });
    expect(await (await ask(OPEN)).json()).toMatchObject({ ok: true, entity: { state: 'opening' } });
    expect(calls).toEqual([
      { service: 'lock/unlock', body: { entity_id: 'lock.front' } },
      { service: 'cover/open_cover', body: { entity_id: 'cover.garage' } },
    ]);
    const log = app.db.query<{ target: string; meta: string }, []>("SELECT target, meta FROM audit_log WHERE action = 'map.device' ORDER BY id").all();
    expect(log.map(({ target, meta }) => [target, JSON.parse(meta).action, JSON.parse(meta).ok])).toEqual([['lock.front', 'unlock', true], ['cover.garage', 'open', true]]);
  });

  test('is refused to a child, to an adult\'s agent and to the wall, which may all still lock and close', async () => {
    const { token } = mintToken(app.db, 'Helper', ['map:read', 'map:write'], userId('Alex'));
    for (const options of [{ as: 'Maya' }, { token }]) {
      for (const body of [UNLOCK, OPEN]) expect((await ask(body, options)).status).toBe(403);
      expect((await ask({ entity_id: 'lock.front', action: 'lock' }, options)).status).toBe(200);
    }
    clock += 1_600;
    for (const body of [UNLOCK, OPEN]) expect((await wall(body)).status).toBe(403);
    expect((await wall({ entity_id: 'cover.garage', action: 'close' })).status).toBe(200);
    expect(calls.map(({ service }) => service)).toEqual(['lock/lock', 'lock/lock', 'cover/close_cover']);
    expect(app.db.query<{ n: number }, []>("SELECT COUNT(*) n FROM audit_log WHERE action = 'map.panel.device'").get()!.n).toBe(1);
  });

  test('each screen is told whether it may', async () => {
    const may = (live: MapLiveState) => live.devices.filter((d) => d.kind === 'lock' || d.kind === 'garage').map((d) => (d.extra!.home as { may_open: boolean }).may_open);
    expect(may(await (await send('/api/m/map/state')).json() as MapLiveState)).toEqual([true, true]);
    expect(may(await (await send('/api/m/map/state', undefined, { as: 'Maya' })).json() as MapLiveState)).toEqual([false, false]);
    const panel = await app.fetch(new Request('http://burrow.local/api/panel/m/map/state', { headers: { host: 'burrow.local' } }), '127.0.0.1');
    expect(may(await panel.json() as MapLiveState)).toEqual([false, false]);
  });

  test('a garage door can be stopped at once', async () => {
    expect((await ask({ entity_id: 'cover.garage', action: 'close' })).status).toBe(200);
    clock += 300;
    expect(await (await send('/api/m/map/device', { entity_id: 'cover.garage', action: 'stop' })).json()).toMatchObject({ ok: true });
    expect(calls.map(({ service }) => service)).toEqual(['cover/close_cover', 'cover/stop_cover']);
  });

  test('stopping a shut door, which opens it on a one-button opener, is for those who may open', async () => {
    clock += 1_600;
    expect((await wall({ entity_id: 'cover.garage', action: 'stop' })).status).toBe(403);
    expect((await ask({ entity_id: 'cover.garage', action: 'stop' }, { as: 'Maya' })).status).toBe(403);
    expect(calls).toEqual([]);
    expect((await ask({ entity_id: 'cover.garage', action: 'stop' })).status).toBe(400);
    expect(calls).toEqual([]);
    expect((await ask({ entity_id: 'cover.garage', action: 'stop', confirmed: true })).status).toBe(200);
  });

  test('when the house drops off, no screen goes on saying the door is locked', async () => {
    clock += 60_000;
    expect(client!.getSync().fresh).toBe(false);
    expect(client!.getState('lock.front')!.state).toBe('locked');
    const signedIn = await (await send('/api/m/map/state')).json() as MapLiveState;
    const panel = await (await app.fetch(new Request('http://burrow.local/api/panel/m/map/state', { headers: { host: 'burrow.local' } }), '127.0.0.1')).json() as MapLiveState;
    for (const { devices } of [signedIn, panel]) {
      expect(devices.filter((d) => ['lock', 'garage', 'fan', 'climate'].includes(d.kind)).map((d) => d.state)).toEqual(Array(4).fill('unavailable'));
    }
  });

  test('an address off the wall\'s networks reaches nothing', async () => {
    expect((await wall({ entity_id: 'lock.front', action: 'lock' }, '203.0.113.5')).status).toBe(404);
    expect(calls).toEqual([]);
  });

  test('no answer is said as no answer, and the try is in the log; a lock that wants a code says so', async () => {
    failing = true;
    const plain = await ask(UNLOCK);
    expect(plain.status).toBe(502);
    expect(await plain.text()).toContain('did not say it worked');
    expect(app.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action = 'map.device'").all().map(({ meta }) => JSON.parse(meta)))
      .toEqual([{ action: 'unlock', confirmed: true, ok: false, reason: 'no_answer' }]);
    client!.stop();
    await connect([state('lock.front', 'locked', { code_format: '^\\d{4}$' })]);
    expect(await (await ask(UNLOCK)).text()).toContain('default code');
  });

  test('a device out of reach is not commanded', async () => {
    client!.stop();
    await connect([state('lock.front', 'unavailable')]);
    expect((await ask(UNLOCK)).status).toBe(503);
    expect(calls).toEqual([]);
  });
});

describe('fans and thermostats', () => {
  test('send what was asked, checked against what the device can do', async () => {
    expect((await ask({ entity_id: 'fan.bedroom', action: 'speed', percentage: 33 })).status).toBe(200);
    expect((await ask({ entity_id: 'fan.bedroom', action: 'off' })).status).toBe(200);
    expect((await ask({ entity_id: 'climate.hall', action: 'temperature', temperature: 71 }, { as: 'Maya' })).status).toBe(200);
    expect((await ask({ entity_id: 'climate.hall', action: 'mode', mode: 'cool' })).status).toBe(200);
    expect(calls).toEqual([
      { service: 'fan/set_percentage', body: { percentage: 33, entity_id: 'fan.bedroom' } },
      { service: 'fan/turn_off', body: { entity_id: 'fan.bedroom' } },
      { service: 'climate/set_temperature', body: { temperature: 71, entity_id: 'climate.hall' } },
      { service: 'climate/set_hvac_mode', body: { hvac_mode: 'cool', entity_id: 'climate.hall' } },
    ]);
  }, 15_000);

  test('refuse the rest before the house hears it', async () => {
    for (const body of [
      { entity_id: 'fan.bedroom', action: 'speed', percentage: 0 }, { entity_id: 'fan.bedroom', action: 'speed', percentage: '50' },
      { entity_id: 'climate.hall', action: 'temperature', temperature: 91 }, { entity_id: 'climate.hall', action: 'temperature', temperature: '70' },
      { entity_id: 'climate.hall', action: 'temperature', low: 60, high: 70 }, { entity_id: 'climate.hall', action: 'mode', mode: 'sauna' },
      { entity_id: 'lock.front', action: 'open', confirmed: true }, { entity_id: 'lock.front', action: 'lock', code: '1234' },
      { entity_id: 'light.desk', action: 'on' }, { entity_id: 'lock.front' }, {}, null,
    ]) expect((await send('/api/m/map/device', body)).status, JSON.stringify(body)).toBe(400);
    expect((await send('/api/m/map/device', { entity_id: 'lock.nowhere', action: 'lock' })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  test('a fan that is off is turned on at the speed asked for', () => {
    const off = (supported_features: number) => state('fan.bedroom', 'off', { percentage: 0, supported_features });
    expect(homeCommand('fan', off(49), { action: 'speed', percentage: 66 }, false)).toMatchObject({ service: 'turn_on', data: { percentage: 66 }, desiredState: 'on' });
    expect(homeCommand('fan', off(1), { action: 'speed', percentage: 66 }, false)).toMatchObject({ service: 'set_percentage' });
  });

  test('a thermostat keeping a range is set by a range', () => {
    const range = state('climate.hall', 'heat_cool', { ...HALL, temperature: null, target_temp_low: 66, target_temp_high: 74 });
    expect(homeCommand('climate', range, { action: 'temperature', low: 65, high: 75 }, false)).toMatchObject({ service: 'set_temperature', data: { target_temp_low: 65, target_temp_high: 75 } });
    expect(() => homeCommand('climate', range, { action: 'temperature', low: 76, high: 75 }, false)).toThrow();
    expect(() => homeCommand('climate', range, { action: 'temperature', temperature: 70 }, false)).toThrow();
  });
});

describe('the marks and the card', () => {
  const device = (kind: MapDevice['kind'], value: string, home: MapHomeControls): MapDevice => ({
    entity_id: `${kind}.a`, kind, room: 'study', floor: 1, x: 10, y: 10, hero: 0, room_x: null, room_y: null, display_name: 'Front <door>', state: value, extra: { home },
  });
  const lock = (value = 'locked', may_open = true) => device('lock', value, { kind: 'lock', may_open });
  const garage = (value: string, may_open = true) => device('garage', value, { kind: 'garage', may_open, can_open: true, can_close: true, can_stop: true });
  const card = (shown: MapDevice, extra: object = {}) => renderToStaticMarkup(createElement(MapHomeControlsView, { device: shown, busy: false, onCommand() {}, ...extra }));
  const keys = (html: string) => [...html.matchAll(/data-map-home="([a-z]+)"/g)].map((m) => m[1]);

  test('locks and garage doors always show on the floor, with their state in a word; a press only opens the card', () => {
    expect(isMapTopDevice(lock())).toBe(true);
    expect(isMapPinInteractive(lock())).toBe(true);
    const html = renderToStaticMarkup(createElement(MapDeviceControl, { device: lock() }));
    expect(html).toContain('>locked</span>');
    expect(html).toContain('Front &lt;door&gt;: locked. Open its controls');
  });

  test('opening asks first, and only the yes carries the command', () => {
    expect(keys(card(lock()))).toEqual(['ask']);
    expect(keys(card(lock(), { asking: true }))).toEqual(['unlock', 'keep']);
    expect(keys(card(lock('unlocked')))).toEqual(['lock']);
    expect(keys(card(lock('jammed')))).toEqual(['lock', 'ask']);
    // Stop is there whether or not the door says it is moving, and while a command is out; a shut door has none.
    expect(keys(card(garage('open')))).toEqual(['close', 'stop']);
    expect(card(garage('open'), { busy: true })).toMatch(/<button(?![^>]*disabled)[^>]*data-map-home="stop"/);
    expect(card(garage('open'), { busy: true })).toMatch(/disabled=""[^>]*data-map-home="close"/);
    expect(keys(card(garage('closed')))).toEqual(['ask']);
    expect(keys(card(garage('closing')))).toEqual(['stop', 'ask']);
  });

  test('one card, opened and closed: Stop is offered while the door starts, and not once it is shut again', async () => {
    const dom = installTinyDom();
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const sent: MapHomeCommand[] = [];
    const show = (value: string) => act(async () => { root.render(createElement(MapHomeControlsView, { device: garage(value), busy: false, onCommand: (command) => { sent.push(command); } })); });
    const buttons = (node: TinyNode = dom.container): TinyElement[] => node.childNodes.flatMap((child) => [
      ...(child instanceof TinyElement && child.getAttribute('data-map-home') ? [child] : []), ...buttons(child),
    ]);
    const offered = () => buttons().map((button) => button.getAttribute('data-map-home'));
    const press = (key: string) => act(async () => {
      const button = buttons().find((el) => el.getAttribute('data-map-home') === key)! as unknown as Record<string, { onClick: (event: unknown) => void }>;
      button[Object.keys(button).find((name) => name.startsWith('__reactProps$'))!]!.onClick({ currentTarget: { closest: () => null } });
    });
    jest.useFakeTimers();
    const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    try {
      await show('closed');
      expect(offered()).toEqual(['ask']);
      await press('ask');
      await press('open');
      expect(offered()).toEqual(['stop', 'ask']);
      await press('stop');
      // Opened again before the first try's time is up: Stop keeps the second try's own time, and no longer.
      await wait(25_000);
      await press('ask');
      await press('open');
      await wait(25_000);
      expect(offered()).toEqual(['stop', 'ask']);
      await wait(6_000);
      expect(offered()).toEqual(['ask']);
      await show('open');
      expect(offered()).toEqual(['close', 'stop']);
      await press('close');
      await show('closed');
      expect(offered()).toEqual(['ask']);
      expect(sent).toEqual([{ action: 'open', confirmed: true }, { action: 'stop', confirmed: true }, { action: 'open', confirmed: true }, { action: 'close' }]);
    } finally {
      await act(async () => { root.unmount(); });
      jest.useRealTimers();
      dom.restore();
    }
  });

  test('a screen that may not open says who can, and never offers it', () => {
    for (const shown of [lock('locked', false), garage('closed', false)]) {
      expect(keys(card(shown, { asking: true, wall: true }))).toEqual([]);
      expect(card(shown, { wall: true })).toContain('needs an adult, signed in');
    }
  });

  test('a fan offers every speed it has', () => {
    const offered = (count: number | null) => fanSpeeds(count).map(({ word, percentage }) => `${word} ${percentage}`);
    expect(offered(4)).toEqual(['Low 25', 'Medium 50', 'Medium high 75', 'High 100']);
    expect(offered(6)).toEqual(['1 16', '2 33', '3 50', '4 66', '5 83', '6 100']);
    for (const count of [null, 100]) expect(offered(count)).toEqual(['Low 33', 'Medium 66', 'High 100']);
    const fan = device('fan', 'on', { kind: 'fan', can_set_speed: true, percentage: 25, speeds: 4 });
    expect(homeSays(fan)).toBe('The fan is on low.');
    expect(card(fan)).toMatch(/aria-pressed="true"[^>]*>Low</);
  });

  test('out of reach offers nothing', () => {
    expect(card(lock('unavailable'))).toBe('');
    expect(renderToStaticMarkup(createElement(MapHomeModalView, { device: lock('unavailable'), busy: false, onCommand() {}, onClose() {} }))).toContain('It is out of reach.');
  });

  test('the words', () => {
    const climate = (over: object) => device('climate', 'heat', { kind: 'climate', current: 69.04, target: 70, low: null, high: null, min: 45, max: 90, step: 1, modes: [], ...over });
    expect(homeWord(climate({}))).toBe('69\u00b0');
    expect(homeSays(climate({}))).toBe('It is 69\u00b0 now. Set to heat, 70\u00b0.');
    expect(homeSays({ ...climate({}), state: 'off' })).toBe('It is 69\u00b0 now. The thermostat is off.');
    expect([null, 0, 25, 33, 34, 66, 67, 100].map((p) => fanSpeed(p, null)?.word ?? null)).toEqual([null, null, 'Low', 'Low', 'Low', 'Medium', 'Medium', 'High']);
  });
});
