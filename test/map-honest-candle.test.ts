import { afterEach, describe, expect, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { sha256 } from '../server/lib/ids.ts';
import {
  HomeAssistantClient,
  type HAState,
} from '../server/modules/map/ha.ts';
import { configureMapHomeAssistant } from '../server/modules/map/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

const ENTITY_ID = 'light.honest_candle';
const SWITCH_ID = 'switch.confirmation_failure';
const MEDIA_ID = 'media_player.honest_harp';
const TOKEN = 'honest-candle-fixture-token';
const offlineWebSocket = class {
  constructor() {
    throw new Error('websocket intentionally unavailable in honest candle fixture');
  }
} as unknown as new (url: string | URL, protocols?: string | string[]) => WebSocket;

let client: HomeAssistantClient | undefined;

function candleState(state: 'on' | 'off'): HAState {
  return {
    entity_id: ENTITY_ID,
    state,
    attributes: { friendly_name: 'Honest candle' },
    last_changed: '2026-08-05T12:00:00.000Z',
  };
}

function mediaState(state: 'playing' | 'paused'): HAState {
  return {
    entity_id: MEDIA_ID,
    state,
    attributes: state === 'playing'
      ? {
          friendly_name: 'Honest harp',
          media_title: 'Concerning Hobbits',
          media_artist: 'Howard Shore',
        }
      : { friendly_name: 'Honest harp' },
    last_changed: '2026-08-05T12:00:00.000Z',
  };
}

function switchState(state: 'on' | 'off'): HAState {
  return {
    entity_id: SWITCH_ID,
    state,
    attributes: { friendly_name: 'Confirmation failure switch' },
    last_changed: '2026-08-05T12:00:00.000Z',
  };
}

function appWithDevices(): App {
  const app = createApp(':memory:');
  seedUsers(app.db);
  const insert = app.db.query(
    `INSERT INTO map_entities
       (entity_id, room, floor, x, y, kind, display_name, hidden, updated_at)
     VALUES (?, 'kitchen', 1, ?, 25, ?, ?, 0, ?)`,
  );
  for (const [entityId, x, kind, displayName] of [
    [ENTITY_ID, 18, 'light', 'Honest candle'],
    [SWITCH_ID, 20, 'switch', 'Confirmation failure switch'],
    [MEDIA_ID, 22, 'media', 'Honest harp'],
  ] as const) {
    insert.run(
      entityId,
      x,
      kind,
      displayName,
      '2026-08-05T12:00:00.000Z',
    );
  }
  return app;
}

function cookieFor(app: App): string {
  const raw = `honest_candle_${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db.query(
    `INSERT INTO sessions
       (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    sha256(raw),
    userId('Alex'),
    at.toISOString(),
    new Date(at.getTime() + 60_000).toISOString(),
    'map-honest-candle-test',
  );
  return `${COOKIE}=${raw}`;
}

function request(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers: Record<string, string> = {
    host: 'burrow.local',
    origin: 'http://burrow.local',
  };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function deviceState(payload: {
  devices: Array<{ entity_id: string; state: string }>;
}, entityId = ENTITY_ID): string | undefined {
  return payload.devices.find((device) => device.entity_id === entityId)?.state;
}

afterEach(() => {
  configureMapHomeAssistant(null);
  client?.stop();
  client = undefined;
});

describe("Marauder's Map honest candle", () => {
  test('returns and caches the Home Assistant-confirmed state after a user toggle', async () => {
    let homeAssistantState = candleState('on');
    const requests: string[] = [];
    client = new HomeAssistantClient('http://ha.fixture', TOKEN, {
      fetch: (async (input, init) => {
        const outbound = input instanceof Request ? input : new Request(input, init);
        const url = new URL(outbound.url);
        requests.push(`${outbound.method} ${url.pathname}`);
        if (outbound.headers.get('authorization') !== `Bearer ${TOKEN}`) {
          return new Response('unauthorized', { status: 401 });
        }
        if (url.pathname === '/api/states' && outbound.method === 'GET') {
          return Response.json([homeAssistantState]);
        }
        if (
          url.pathname === `/api/states/${ENTITY_ID}`
          && outbound.method === 'GET'
        ) {
          return Response.json(homeAssistantState);
        }
        if (
          url.pathname === '/api/services/light/toggle'
          && outbound.method === 'POST'
        ) {
          homeAssistantState = candleState('off');
          return Response.json({ accepted: true });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
      WebSocket: offlineWebSocket,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 2,
      clearInterval: () => {},
    });
    await client.start();
    configureMapHomeAssistant(client);

    const app = appWithDevices();
    const cookie = cookieFor(app);
    const initialUser = await app.fetch(request('/api/m/map/state', { cookie }));
    const initialPanel = await app.fetch(request('/api/panel/m/map/state'));
    expect(initialUser.status).toBe(200);
    expect(initialPanel.status).toBe(200);
    expect(deviceState(await initialUser.json())).toBe('on');
    expect(deviceState(await initialPanel.json())).toBe('on');

    const toggle = await app.fetch(request('/api/m/map/toggle', {
      method: 'POST',
      cookie,
      body: { entity_id: ENTITY_ID },
    }));
    expect(toggle.status).toBe(200);
    expect(await toggle.json()).toMatchObject({
      ok: true,
      entity: { entity_id: ENTITY_ID, state: 'off' },
    });

    const immediateUser = await app.fetch(request('/api/m/map/state', { cookie }));
    const immediatePanel = await app.fetch(request('/api/panel/m/map/state'));
    expect(deviceState(await immediateUser.json())).toBe('off');
    expect(deviceState(await immediatePanel.json())).toBe('off');
    expect(requests).toContain(`GET /api/states/${ENTITY_ID}`);
  });

  test('returns the shared serialized entity shape for panel toggle and user/panel media', async () => {
    let nowMs = Date.parse('2026-08-05T12:00:00.000Z');
    const states = new Map<string, HAState>([
      [ENTITY_ID, candleState('on')],
      [SWITCH_ID, switchState('off')],
      [MEDIA_ID, mediaState('paused')],
    ]);
    client = new HomeAssistantClient('http://ha.fixture', TOKEN, {
      fetch: (async (input, init) => {
        const outbound = input instanceof Request ? input : new Request(input, init);
        const url = new URL(outbound.url);
        if (url.pathname === '/api/states' && outbound.method === 'GET') {
          return Response.json([...states.values()]);
        }
        if (url.pathname.startsWith('/api/states/') && outbound.method === 'GET') {
          const confirmed = states.get(url.pathname.slice('/api/states/'.length));
          return confirmed
            ? Response.json(confirmed)
            : new Response('not found', { status: 404 });
        }
        if (url.pathname === '/api/services/light/toggle') {
          states.set(ENTITY_ID, candleState('off'));
          return Response.json({ accepted: true });
        }
        if (url.pathname === '/api/services/media_player/media_play') {
          states.set(MEDIA_ID, mediaState('playing'));
          return Response.json({ accepted: true });
        }
        if (url.pathname === '/api/services/media_player/media_pause') {
          states.set(MEDIA_ID, mediaState('paused'));
          return Response.json({ accepted: true });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
      WebSocket: offlineWebSocket,
      now: () => nowMs,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 2,
      clearInterval: () => {},
    });
    await client.start();
    configureMapHomeAssistant(client);

    const app = appWithDevices();
    const cookie = cookieFor(app);
    const panelToggle = await app.fetch(request('/api/panel/m/map/toggle', {
      method: 'POST',
      body: { entity_id: ENTITY_ID },
    }));
    expect(await panelToggle.json()).toMatchObject({
      ok: true,
      entity: {
        entity_id: ENTITY_ID,
        kind: 'light',
        display_name: 'Honest candle',
        state: 'off',
      },
    });

    const userMedia = await app.fetch(request('/api/m/map/media', {
      method: 'POST',
      cookie,
      body: { entity_id: MEDIA_ID, action: 'play' },
    }));
    expect(await userMedia.json()).toMatchObject({
      ok: true,
      entity: {
        entity_id: MEDIA_ID,
        kind: 'media',
        state: 'playing',
        extra: { title: 'Concerning Hobbits', artist: 'Howard Shore' },
      },
    });

    nowMs += 1_501;
    const panelMedia = await app.fetch(request('/api/panel/m/map/media', {
      method: 'POST',
      body: { entity_id: MEDIA_ID, action: 'pause' },
    }));
    expect(await panelMedia.json()).toMatchObject({
      ok: true,
      entity: { entity_id: MEDIA_ID, kind: 'media', state: 'paused' },
    });
  });

  test('keeps successful commands successful when confirmation fails or is malformed', async () => {
    const staleStates = [candleState('on'), switchState('off')];
    client = new HomeAssistantClient('http://ha.fixture', TOKEN, {
      fetch: (async (input, init) => {
        const outbound = input instanceof Request ? input : new Request(input, init);
        const url = new URL(outbound.url);
        if (url.pathname === '/api/states' && outbound.method === 'GET') {
          return Response.json(staleStates);
        }
        if (url.pathname.startsWith('/api/services/') && outbound.method === 'POST') {
          return Response.json({ accepted: true });
        }
        if (url.pathname === `/api/states/${ENTITY_ID}`) {
          return new Response('confirmation unavailable', { status: 500 });
        }
        if (url.pathname === `/api/states/${SWITCH_ID}`) {
          return Response.json({
            entity_id: SWITCH_ID,
            state: 'on',
            attributes: [],
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
      WebSocket: offlineWebSocket,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 2,
      clearInterval: () => {},
    });
    await client.start();
    configureMapHomeAssistant(client);

    const app = appWithDevices();
    const cookie = cookieFor(app);
    const failedConfirmation = await app.fetch(request('/api/m/map/toggle', {
      method: 'POST',
      cookie,
      body: { entity_id: ENTITY_ID },
    }));
    const malformedConfirmation = await app.fetch(request('/api/panel/m/map/toggle', {
      method: 'POST',
      body: { entity_id: SWITCH_ID },
    }));
    expect(await failedConfirmation.json()).toEqual({ ok: true });
    expect(await malformedConfirmation.json()).toEqual({ ok: true });

    const immediate = await app.fetch(request('/api/m/map/state', { cookie }));
    const payload = await immediate.json();
    expect(deviceState(payload, ENTITY_ID)).toBe('on');
    expect(deviceState(payload, SWITCH_ID)).toBe('off');
  });

  test('confirmation waits out a slow bulb — the settle loop (measured live 2026-08-05)', async () => {
    let reads = 0;
    let physical = candleState('on');
    let reported = candleState('on');
    client = new HomeAssistantClient('http://ha.fixture', TOKEN, {
      fetch: (async (input, init) => {
        const outbound = input instanceof Request ? input : new Request(input, init);
        const url = new URL(outbound.url);
        if (outbound.headers.get('authorization') !== `Bearer ${TOKEN}`) {
          return new Response('unauthorized', { status: 401 });
        }
        if (url.pathname === '/api/states' && outbound.method === 'GET') {
          return Response.json([reported]);
        }
        if (url.pathname === `/api/states/${ENTITY_ID}` && outbound.method === 'GET') {
          reads += 1;
          if (reads >= 3) reported = physical;
          return Response.json(reported);
        }
        if (url.pathname === '/api/services/light/toggle' && outbound.method === 'POST') {
          // The real house answers the service call BEFORE the bulb reports:
          // the device flips late, and the immediate read still says the old state.
          physical = candleState('off');
          return Response.json([]);
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
      WebSocket: offlineWebSocket,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 2,
      clearInterval: () => {},
    });
    await client.start();

    const result = await client.callService('user:test', ENTITY_ID, 'light', 'toggle');
    expect(result).toMatchObject({
      ok: true,
      state: { entity_id: ENTITY_ID, state: 'off' },
    });
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(client.getState(ENTITY_ID)?.state).toBe('off');
  });
});
