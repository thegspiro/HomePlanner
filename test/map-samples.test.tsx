// Clearing the sample house's devices that an earlier version saved on the Map as real ones
// (server/modules/map/samples.ts; the Home Assistant card in the Keeper's Desk Connections).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminConnections } from '../client/src/api.ts';
import { SampleDevicesView } from '../client/src/screens/ConnectionsKeeper.tsx';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { demoHomeAssistant } from '../server/demo/index.ts';
import { configureHomeAssistant, type HAState, type HomeAssistantClient } from '../server/ha.ts';
import { sha256 } from '../server/lib/ids.ts';
import { clearSampleDevices, savedSampleDevices } from '../server/modules/map/samples.ts';
import { deriveMapKind, seedMapEntities } from '../server/modules/map/seed.ts';
import { seedUsers, userId } from '../server/seed.ts';

const AT = '2026-12-22T12:00:00.000Z';
const state = (entity_id: string, friendly_name: string): HAState => ({ entity_id, state: 'on', attributes: { friendly_name }, last_changed: AT, last_updated: AT });
const house = (states: HAState[], fresh = true) => ({
  getSync: () => ({ mode: fresh ? 'push' as const : 'offline' as const, fresh, last_success: AT }),
  getStates: () => states,
  getState: (id: string) => states.find((s) => s.entity_id === id),
  stop: () => {},
}) as unknown as HomeAssistantClient;
/** Your own lamp, and one whose id is also the sample house's. */
const REAL = [state('light.office_desk', 'Desk lamp'), state('light.kitchen_main', 'Kitchen Main Lights')];
const SAMPLES = demoHomeAssistant().getStates().filter((s) => deriveMapKind(s));

let app: ReturnType<typeof createApp>;
const env = { url: process.env.BURROW_HASS_URL, token: process.env.BURROW_HASS_TOKEN };
beforeEach(() => {
  process.env.BURROW_HASS_URL = 'http://ha.fixture.invalid';
  process.env.BURROW_HASS_TOKEN = 'fixture-only';
  app = createApp(':memory:');
  seedUsers(app.db);
  seedMapEntities(app.db, SAMPLES, {});
  seedMapEntities(app.db, REAL, {});
});
afterEach(() => {
  configureHomeAssistant(null);
  app.db.close();
  for (const [name, value] of [['BURROW_HASS_URL', env.url], ['BURROW_HASS_TOKEN', env.token]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

const ids = () => app.db.query<{ entity_id: string }, []>('SELECT entity_id FROM map_entities ORDER BY entity_id').all().map((r) => r.entity_id);
function send(path: string, as: string, body?: unknown) {
  const raw = crypto.randomUUID();
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha256(raw), userId(as), AT, '2099-01-01T00:00:00.000Z');
  return app.fetch(new Request(`http://burrow.local${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: `${COOKIE}=${raw}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), '127.0.0.1');
}

describe('which devices are samples', () => {
  test('every saved sample but the one Home Assistant knows, and never a device of your own', () => {
    const found = savedSampleDevices(app.db, house(REAL)).map((s) => s.entity_id);
    expect(found).toHaveLength(SAMPLES.length - 1);
    expect(found).not.toContain('light.kitchen_main');
    expect(found).not.toContain('light.office_desk');
  });

  test('a sample renamed here still counts; one under another name of the house is a real device that left', () => {
    app.db.query("UPDATE map_entities SET display_name = 'Big lamp', named_by = 'user_alex' WHERE entity_id = 'light.kitchen_island'").run();
    app.db.query("UPDATE map_entities SET display_name = 'Our old lamp' WHERE entity_id = 'light.living_room_lamp'").run();
    const found = savedSampleDevices(app.db, house(REAL)).map((s) => s.entity_id);
    expect(found).toContain('light.kitchen_island');
    expect(found).not.toContain('light.living_room_lamp');
  });

  test('none while the house is not answering or reports nothing', () => {
    expect(savedSampleDevices(app.db, undefined)).toEqual([]);
    expect(savedSampleDevices(app.db, house(REAL, false))).toEqual([]);
    expect(savedSampleDevices(app.db, house([]))).toEqual([]);
  });

  test('clearing takes only the samples named', () => {
    const before = ids().length;
    const gone = clearSampleDevices(app.db, house(REAL), ['light.kitchen_island', 'light.kitchen_main', 'light.office_desk', 'light.nowhere']);
    expect(gone.map((s) => s.entity_id)).toEqual(['light.kitchen_island']);
    expect(ids()).toHaveLength(before - 1);
  });
});

describe('the desk', () => {
  test('the card lists them, clearing leaves your own devices and their places, and the card stops offering', async () => {
    configureHomeAssistant(house(REAL));
    app.db.query("UPDATE map_entities SET room = 'study', floor = 1, x = 12.5, y = 30 WHERE entity_id = 'light.office_desk'").run();
    const mine = app.db.query("SELECT * FROM map_entities WHERE entity_id = 'light.office_desk'").get();
    const card = async () => (await (await send('/api/admin/connections', 'Alex')).json() as AdminConnections).connections.find((c) => c.id === 'home-assistant')!;
    const samples = (await card()).samples!;
    expect(samples).toHaveLength(SAMPLES.length - 1);
    const answer = await send('/api/m/map/samples/clear', 'Alex', { entity_ids: samples.map((s) => s.entity_id) });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ cleared: SAMPLES.length - 1 });
    expect(ids()).toEqual(['light.kitchen_main', 'light.office_desk']);
    expect(app.db.query("SELECT * FROM map_entities WHERE entity_id = 'light.office_desk'").get()).toEqual(mine);
    expect((await card()).samples).toBeUndefined();
    expect(app.db.query<{ n: number }, []>("SELECT COUNT(*) n FROM audit_log WHERE action = 'map.samples.clear'").get()!.n).toBe(1);
  });

  test('refused for anyone but a Keeper, for a malformed list, and while the house is quiet', async () => {
    configureHomeAssistant(house(REAL));
    const before = ids();
    const one = { entity_ids: ['light.kitchen_island'] };
    expect((await send('/api/m/map/samples/clear', 'Maya', one)).status).toBe(403);
    for (const body of [null, {}, { entity_ids: [] }, { entity_ids: [1] }, { entity_ids: 'light.kitchen_island' }]) {
      expect((await send('/api/m/map/samples/clear', 'Alex', body)).status).toBe(400);
    }
    configureHomeAssistant(house(REAL, false));
    expect((await send('/api/m/map/samples/clear', 'Alex', one)).status).toBe(503);
    expect(ids()).toEqual(before);
  });
});

describe('the card', () => {
  const view = (over: object) => renderToStaticMarkup(createElement(SampleDevicesView, {
    samples: [{ entity_id: 'light.a', name: 'Lamp <A>' }, { entity_id: 'light.b', name: 'Lamp B' }],
    confirming: false, busy: false, note: null, onAsk() {}, onClear() {}, onKeep() {}, ...over,
  }));
  test('asks first, names each device, and says when it is done', () => {
    expect(view({})).toContain('Clear the sample devices');
    expect(view({})).not.toContain('data-samples="clear"');
    const asking = view({ confirming: true });
    expect(asking).toContain('Clear 2 sample devices?');
    expect(asking).toContain('Lamp &lt;A&gt;, Lamp B');
    expect(asking).toContain('Keep them');
    expect(view({ samples: [], note: '2 sample devices cleared from the Map.' })).toBe('<p class="cn-sent" role="status">2 sample devices cleared from the Map.</p>');
  });
});
