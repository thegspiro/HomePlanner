/**
 * The kitchen wall's TV remote, server side (run ISA burrow-wall-map ISC-24, ISC-25). The login-free
 * panel route sends the phone's remote commands at kid level: a screen a parent kept for grown-ups is
 * refused 403, a device the Map hides is 404, a screen with no remote is 400, an unknown command is
 * 400, and none of them reaches the house. An accepted command writes one `map.panel.remote` audit
 * row as the panel actor. Made-up Home Assistant only; nothing here reaches a real house.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { HomeAssistantClient, type HAClientOptions, type HAState } from '../server/modules/map/ha';
import { configureMapHomeAssistant } from '../server/modules/map/index.ts';
import { seedUsers } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;
type Sent = { path: string; body?: unknown };

const REMOTE = 'remote.starter_living_tv';
const TV = 'media_player.starter_living_tv';
const BARE = 'media_player.screen_without_remote';
const HIDDEN = 'media_player.pantry_tv';
const HIDDEN_REMOTE = 'remote.pantry_tv';

class RefusingWebSocket {
  constructor() {
    throw new Error('fixture websocket is intentionally unavailable');
  }
}

const STATES: HAState[] = [
  { entity_id: TV, state: 'playing', attributes: { friendly_name: 'Living Room Apple TV', media_title: 'Bluey' } },
  { entity_id: REMOTE, state: 'on', attributes: { friendly_name: 'Living Room Apple TV' } },
  { entity_id: BARE, state: 'off', attributes: { friendly_name: 'Screen without remote' } },
  { entity_id: HIDDEN, state: 'off', attributes: { friendly_name: 'Pantry TV' } },
  { entity_id: HIDDEN_REMOTE, state: 'on', attributes: { friendly_name: 'Pantry TV' } },
];

async function fakeHouse() {
  let now = 0;
  const sent: Sent[] = [];
  const inert: Pick<HAClientOptions, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'> = {
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    setInterval: () => 2,
    clearInterval: () => undefined,
  };
  const client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-token-not-a-secret', {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url.pathname === '/api/states') return Response.json(STATES);
      if (method === 'POST' && url.pathname.startsWith('/api/services/')) {
        sent.push({ path: url.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
        return Response.json([]);
      }
      if (method === 'GET' && url.pathname.startsWith('/api/states/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/states/'.length));
        return Response.json(STATES.find((s) => s.entity_id === id) ?? { entity_id: id, state: 'unknown', attributes: {} });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
    WebSocket: RefusingWebSocket as unknown as typeof WebSocket,
    now: () => now,
    ...inert,
  });
  await client.start();
  configureMapHomeAssistant(client);
  return { client, sent, later() { now += 10_000; } };
}

function wallApp(): App {
  const app = createApp(':memory:');
  seedUsers(app.db);
  const insert = app.db.query(
    `INSERT INTO map_entities (entity_id, room, floor, x, y, kind, display_name, hidden, updated_at, drive_by)
     VALUES (?, 'living', 1, ?, 30, 'media', ?, ?, '2026-11-24T12:00:00.000Z', ?)`,
  );
  insert.run(TV, 76, 'Living Room Apple TV', 0, 'all');
  insert.run(BARE, 60, 'Screen without remote', 0, 'all');
  insert.run(HIDDEN, 40, 'Pantry TV', 1, 'all');
  return app;
}

function press(app: App, body: Record<string, unknown>): Promise<Response> {
  return app.fetch(new Request('http://burrow.local/api/panel/m/map/remote', {
    method: 'POST',
    headers: { origin: 'http://burrow.local', host: 'burrow.local', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

const audits = (app: App) => app.db.query<{ actor: string; action: string; target: string; meta: string }, []>(
  "SELECT actor, action, target, meta FROM audit_log WHERE action = 'map.panel.remote' ORDER BY rowid",
).all();

let stop: (() => void) | null = null;
// The fake house is configured process-wide: put it back to none, or every later file in the suite
// reads this stopped client (the clean check of 424ef89f saw music routes answer 503 from it).
afterEach(() => {
  stop?.();
  stop = null;
  configureMapHomeAssistant(null);
});

describe('the wall TV remote route', () => {
  test('remote: every key reaches the house, and each writes one map.panel.remote row as the panel', async () => {
    const house = await fakeHouse();
    stop = () => house.client.stop();
    const app = wallApp();
    const keys = ['up', 'down', 'left', 'right', 'select', 'menu', 'home'] as const;
    for (const command of keys) {
      const res = await press(app, { entity_id: TV, command });
      expect(res.status).toBe(200);
      expect((await res.json() as { ok: boolean }).ok).toBe(true);
      house.later();
    }
    const playPause = await press(app, { entity_id: TV, command: 'play_pause' });
    expect(playPause.status).toBe(200);
    expect((await playPause.json() as { ok: boolean }).ok).toBe(true);

    expect(house.sent).toEqual([
      ...keys.map((command) => ({ path: '/api/services/remote/send_command', body: { entity_id: REMOTE, command } })),
      { path: '/api/services/media_player/media_play_pause', body: { entity_id: TV } },
    ]);
    const rows = audits(app);
    expect(rows).toHaveLength(8);
    for (const [i, row] of rows.entries()) {
      expect(row.action).toBe('map.panel.remote');
      expect(row.target).toBe(REMOTE);
      expect(JSON.parse(row.meta).command).toBe([...keys, 'play_pause'][i]);
    }
    const actors = new Set(rows.map((row) => row.actor));
    expect(actors.size).toBe(1);
    expect([...actors][0]).toContain('panel');
  });

  test('remote: grown-ups only is 403, hidden is 404, no remote is 400, a made-up key is 400, and the house hears none', async () => {
    const house = await fakeHouse();
    stop = () => house.client.stop();
    const app = wallApp();
    app.db.query("UPDATE map_entities SET drive_by = 'adults' WHERE entity_id = ?").run(TV);

    const adults = await press(app, { entity_id: TV, command: 'up' });
    expect(adults.status).toBe(403);
    expect(await adults.text()).toContain('that remote is for grown-ups');
    expect((await press(app, { entity_id: HIDDEN, command: 'up' })).status).toBe(404);
    const bare = await press(app, { entity_id: BARE, command: 'up' });
    expect(bare.status).toBe(400);
    expect(await bare.text()).toContain('that screen has no remote');
    expect((await press(app, { entity_id: TV, command: 'turn_off' })).status).toBe(400);

    expect(house.sent).toEqual([]);
    expect(audits(app)).toEqual([]);
  });

  test('remote: the wall state carries the remote at kid level, locked for a grown-ups screen', async () => {
    const house = await fakeHouse();
    stop = () => house.client.stop();
    const app = wallApp();
    const read = async () => (await (await app.fetch(new Request('http://burrow.local/api/panel/m/map/state', {
      headers: { origin: 'http://burrow.local', host: 'burrow.local' },
    }))).json()) as { devices: Array<{ entity_id: string; extra?: { remote?: { may_drive: boolean } } }> };
    expect((await read()).devices.find((d) => d.entity_id === TV)?.extra?.remote?.may_drive).toBe(true);
    expect((await read()).devices.find((d) => d.entity_id === BARE)?.extra?.remote).toBeUndefined();
    app.db.query("UPDATE map_entities SET drive_by = 'adults' WHERE entity_id = ?").run(TV);
    expect((await read()).devices.find((d) => d.entity_id === TV)?.extra?.remote?.may_drive).toBe(false);
  });
});
