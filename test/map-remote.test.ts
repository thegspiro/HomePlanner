import { describe, expect, test } from 'bun:test';
import {
  Children,
  createElement,
  isValidElement,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  HA_ACTOR_LIMIT,
  HA_ACTOR_WINDOW_MS,
  HA_ENTITY_COOLDOWN_MS,
  HA_MOMENTARY_ACTOR_LIMIT,
  HA_MOMENTARY_COOLDOWN_MS,
  HomeAssistantClient,
  type HAClientOptions,
  type HAState,
} from '../server/modules/map/ha';
import {
  configureMapHomeAssistant,
  map,
} from '../server/modules/map/index.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import {
  api,
  type MapLiveState,
  type MapMapping,
  type MapMappingDevice,
  type MapRemote,
  type MapRemoteCommand,
} from '../client/src/api.ts';
import {
  KeeperMapEditor,
  applyMapMappingPatch,
} from '../client/src/screens/KeeperMap.tsx';
import { MapRemoteCard, MapRoomFlap } from '../client/src/screens/Map.tsx';

type RequestEntry = {
  method: string;
  path: string;
  body?: unknown;
};

const TOKEN = 'fixture-token-not-a-secret';
const REMOTE_ENTITY = 'remote.starter_living_tv';
const MEDIA_ENTITY = 'media_player.starter_living_tv';
const REMOTE_COMMANDS = [
  'up',
  'down',
  'left',
  'right',
  'select',
  'menu',
  'home',
  'play_pause',
] as const;
const REMOTE_STATE: HAState = {
  entity_id: REMOTE_ENTITY,
  state: 'on',
  attributes: { friendly_name: 'Living Room Apple TV' },
};
const MEDIA_STATE: HAState = {
  entity_id: MEDIA_ENTITY,
  state: 'playing',
  attributes: {
    friendly_name: 'Living Room Apple TV',
    media_title: 'The Fellowship of the Ring',
    media_artist: 'Howard Shore',
  },
};

class RefusingWebSocket {
  constructor() {
    throw new Error('fixture websocket is intentionally unavailable');
  }
}

function fixtureClient(states: HAState[] = []) {
  let nowMs = 0;
  const requests: RequestEntry[] = [];
  const fetchFixture = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    requests.push({ method, path: url.pathname, ...(body === undefined ? {} : { body }) });

    if (method === 'GET' && url.pathname === '/api/states') return Response.json(states);
    if (method === 'POST' && url.pathname.startsWith('/api/services/')) {
      return Response.json({ accepted: true });
    }
    if (method === 'GET' && url.pathname.startsWith('/api/states/')) {
      const entityId = decodeURIComponent(url.pathname.slice('/api/states/'.length));
      return Response.json({
        entity_id: entityId,
        state: 'fixture-confirmed',
        attributes: {},
      } satisfies HAState);
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const inertTimers: Pick<HAClientOptions, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'> = {
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    setInterval: () => 2,
    clearInterval: () => undefined,
  };
  const client = new HomeAssistantClient('http://ha.fixture.invalid', TOKEN, {
    fetch: fetchFixture,
    WebSocket: RefusingWebSocket as unknown as typeof WebSocket,
    now: () => nowMs,
    ...inertTimers,
  });

  return {
    client,
    requests,
    setNow(value: number) {
      nowMs = value;
    },
  };
}

describe('HomeAssistantClient remote commands', () => {
  test('posts merged command data and returns cached pre-command state without a re-read', async () => {
    const fixture = fixtureClient([REMOTE_STATE]);
    await fixture.client.start();
    fixture.requests.length = 0;

    expect(await fixture.client.callService(
      'user:alex',
      REMOTE_ENTITY,
      'remote',
      'send_command',
      { data: { command: 'up' }, momentary: true },
    )).toEqual({ ok: true, state: REMOTE_STATE });
    expect(fixture.requests).toEqual([{
      method: 'POST',
      path: '/api/services/remote/send_command',
      body: { entity_id: REMOTE_ENTITY, command: 'up' },
    }]);

    fixture.client.stop();
  });

  test('uses a 250ms momentary cooldown with exact refusal and boundary behavior', async () => {
    const fixture = fixtureClient();
    expect(HA_MOMENTARY_COOLDOWN_MS).toBe(250);
    const press = () => fixture.client.callService(
      'user:sam',
      REMOTE_ENTITY,
      'remote',
      'send_command',
      { data: { command: 'right' }, momentary: true },
    );

    expect(await press()).toEqual({ ok: true, state: undefined });
    fixture.setNow(100);
    expect(await press()).toEqual({
      ok: false,
      reason: 'entity_cooldown',
      message: 'That device needs a moment.',
      retryAfterMs: 150,
    });
    fixture.setNow(249);
    expect(await press()).toEqual({
      ok: false,
      reason: 'entity_cooldown',
      message: 'That device needs a moment.',
      retryAfterMs: 1,
    });
    fixture.setNow(250);
    expect(await press()).toEqual({ ok: true, state: undefined });
    fixture.setNow(550);
    expect(await press()).toEqual({ ok: true, state: undefined });
    expect(fixture.requests).toHaveLength(3);
  });

  test('keeps a separate 40-per-10s momentary budget and preserves the normal budget', async () => {
    const fixture = fixtureClient();
    expect(HA_MOMENTARY_ACTOR_LIMIT).toBe(40);

    for (let index = 0; index < 40; index += 1) {
      expect(await fixture.client.callService(
        'user:maya',
        `remote.actor_budget_${index}`,
        'remote',
        'send_command',
        { data: { command: 'down' }, momentary: true },
      )).toEqual({ ok: true, state: undefined });
    }
    expect(await fixture.client.callService(
      'user:maya',
      'remote.too_many',
      'remote',
      'send_command',
      { data: { command: 'down' }, momentary: true },
    )).toEqual({
      ok: false,
      reason: 'actor_budget',
      message: 'Let’s give the house a moment.',
      retryAfterMs: HA_ACTOR_WINDOW_MS,
    });

    for (let index = 0; index < HA_ACTOR_LIMIT; index += 1) {
      expect(await fixture.client.callService(
        'user:maya',
        `light.normal_budget_${index}`,
        'light',
        'toggle',
      )).toEqual({
        ok: true,
        state: {
          entity_id: `light.normal_budget_${index}`,
          state: 'fixture-confirmed',
          attributes: {},
        },
      });
    }
    expect(await fixture.client.callService(
      'user:maya',
      'light.normal_too_many',
      'light',
      'toggle',
    )).toEqual({
      ok: false,
      reason: 'actor_budget',
      message: 'Let’s give the house a moment.',
      retryAfterMs: HA_ACTOR_WINDOW_MS,
    });

    fixture.setNow(HA_ACTOR_WINDOW_MS - 1);
    expect(await fixture.client.callService(
      'user:maya',
      'remote.still_too_many',
      'remote',
      'send_command',
      { data: { command: 'down' }, momentary: true },
    )).toEqual({
      ok: false,
      reason: 'actor_budget',
      message: 'Let’s give the house a moment.',
      retryAfterMs: 1,
    });
    expect(await fixture.client.callService(
      'user:maya',
      'light.normal_still_too_many',
      'light',
      'toggle',
    )).toEqual({
      ok: false,
      reason: 'actor_budget',
      message: 'Let’s give the house a moment.',
      retryAfterMs: 1,
    });

    fixture.setNow(HA_ACTOR_WINDOW_MS);
    expect((await fixture.client.callService(
      'user:maya',
      'remote.allowed_again',
      'remote',
      'send_command',
      { data: { command: 'down' }, momentary: true },
    )).ok).toBe(true);
    expect((await fixture.client.callService(
      'user:maya',
      'light.normal_allowed_again',
      'light',
      'toggle',
    )).ok).toBe(true);

    expect(HA_ENTITY_COOLDOWN_MS).toBe(1_500);
    expect(fixture.requests).toHaveLength(67);
  });

  test('still refuses non-allowlisted media and remote services before HTTP', async () => {
    const fixture = fixtureClient();

    expect(await fixture.client.callService(
      'user:nora',
      'media_player.living_room',
      'media_player',
      'toggle',
    )).toEqual({
      ok: false,
      reason: 'not_allowed',
      message: 'That command is not available.',
    });
    expect(await fixture.client.callService(
      'user:nora',
      REMOTE_ENTITY,
      'remote',
      'turn_off',
    )).toEqual({
      ok: false,
      reason: 'not_allowed',
      message: 'That command is not available.',
    });
    expect(fixture.requests).toHaveLength(0);
  });
});

type App = ReturnType<typeof createApp>;

function remoteApp(): App {
  const app = createApp(':memory:');
  seedUsers(app.db);
  const insert = app.db.query(
    `INSERT INTO map_entities
       (entity_id, room, floor, x, y, kind, display_name, hidden, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const at = '2026-08-23T12:00:00.000Z';
  insert.run(
    MEDIA_ENTITY,
    'living',
    1,
    76,
    30,
    'media',
    'Living Room Apple TV',
    0,
    at,
  );
  insert.run(
    'media_player.screen_without_remote',
    'living',
    1,
    70,
    35,
    'media',
    'Screen without remote',
    0,
    at,
  );
  insert.run(
    'light.remote_edit_guard',
    'living',
    1,
    72,
    38,
    'light',
    'Remote edit guard',
    0,
    at,
  );
  return app;
}

function cookieFor(app: App, name: string): string {
  const raw = `map_remote_${name.toLowerCase()}_${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db.query(
    `INSERT INTO sessions
       (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    sha256(raw),
    userId(name),
    at.toISOString(),
    new Date(at.getTime() + 60_000).toISOString(),
    'map-remote-test',
  );
  return `${COOKIE}=${raw}`;
}

function request(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  return app.fetch(new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }));
}

const mapRequest = (
  app: App,
  path: string,
  init: Parameters<typeof request>[2] = {},
) => request(app, `/api/m/map${path}`, init);

function postRequests(requests: RequestEntry[]): RequestEntry[] {
  return requests.filter((entry) => (
    entry.method === 'POST' && entry.path.startsWith('/api/services/')
  ));
}

describe("Marauder's Map remote server contract", () => {
  test('migration is registered exactly and export/restore preserve drive_by with a legacy default', () => {
    const migration = map.migrations.find(({ name }) => name === 'map/007_remote.sql');
    expect(migration?.sql.trim()).toBe(
      "ALTER TABLE map_entities ADD COLUMN drive_by TEXT NOT NULL DEFAULT 'adults' CHECK (drive_by IN ('adults','all'));",
    );

    const tmp = mkdtempSync(join(tmpdir(), 'burrow-map-remote-restore-'));
    const app = remoteApp();
    try {
      app.db.query(
        'UPDATE map_entities SET drive_by = ? WHERE entity_id = ?',
      ).run('all', MEDIA_ENTITY);

      const exportDir = join(tmp, 'current');
      writeExport(app.db, exportDir);
      const entitiesPath = join(exportDir, 'map', 'entities.json');
      const rows = JSON.parse(readFileSync(entitiesPath, 'utf8')).entities as Array<
        Record<string, unknown>
      >;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.find((row) => row.entity_id === MEDIA_ENTITY)?.drive_by).toBe('all');

      const restoredPath = join(tmp, 'restored.sqlite');
      restore(exportDir, restoredPath);
      const restored = openDb(restoredPath, allMigrations());
      expect(restored.query<{ drive_by: string }, [string]>(
        'SELECT drive_by FROM map_entities WHERE entity_id = ?',
      ).get(MEDIA_ENTITY)?.drive_by).toBe('all');
      restored.close();

      const legacyDir = join(tmp, 'legacy');
      writeExport(app.db, legacyDir);
      const legacyPath = join(legacyDir, 'map', 'entities.json');
      const legacyEnvelope = JSON.parse(readFileSync(legacyPath, 'utf8'));
      const legacyRows = legacyEnvelope.entities as Array<
        Record<string, unknown>
      >;
      expect(legacyRows.length).toBeGreaterThan(0);
      for (const row of legacyRows) delete row.drive_by;
      writeFileSync(legacyPath, JSON.stringify(legacyRows, null, 2) + '\n');
      writeFileSync(join(legacyDir, 'map', 'layout.json'),
        JSON.stringify({ coordinate_system: legacyEnvelope.coordinate_system }) + '\n');
      const legacyRestoredPath = join(tmp, 'legacy-restored.sqlite');
      restore(legacyDir, legacyRestoredPath);
      const legacyRestored = openDb(legacyRestoredPath, allMigrations());
      expect(legacyRestored.query<{ drive_by: string }, [string]>(
        'SELECT drive_by FROM map_entities WHERE entity_id = ?',
      ).get(MEDIA_ENTITY)?.drive_by).toBe('adults');
      legacyRestored.close();

      const invalidDir = join(tmp, 'invalid');
      writeExport(app.db, invalidDir);
      const invalidPath = join(invalidDir, 'map', 'entities.json');
      const invalidEnvelope = JSON.parse(readFileSync(invalidPath, 'utf8'));
      const invalidRows = invalidEnvelope.entities as Array<
        Record<string, unknown>
      >;
      expect(invalidRows.length).toBeGreaterThan(0);
      invalidRows[0]!.drive_by = 'children';
      writeFileSync(invalidPath, JSON.stringify(invalidEnvelope, null, 2) + '\n');
      expect(() => restore(invalidDir, join(tmp, 'invalid-restored.sqlite'))).toThrow(
        'map/entities.json row 0 is malformed',
      );
    } finally {
      app.db.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('state nests the sibling remote payload and derives may_drive from viewer and drive_by', async () => {
    const fixture = fixtureClient([MEDIA_STATE, REMOTE_STATE]);
    await fixture.client.start();
    configureMapHomeAssistant(fixture.client);
    const app = remoteApp();
    const member = cookieFor(app, 'Nora');
    const admin = cookieFor(app, 'Alex');
    try {
      const memberState = await (await mapRequest(app, '/state', {
        cookie: member,
      })).json() as Record<string, unknown> & { devices: Array<Record<string, unknown>> };
      expect(Object.keys(memberState).sort()).toEqual([
        'devices',
        'dogs',
        'floors',
        'roomArt',
        'spellZones',
        'spells',
      ]);
      expect(memberState.devices.find(
        (device) => device.entity_id === MEDIA_ENTITY,
      )?.extra).toEqual({
        title: 'The Fellowship of the Ring',
        artist: 'Howard Shore',
        remote: {
          entity_id: REMOTE_ENTITY,
          drive_by: 'adults',
          may_drive: false,
          now_playing: {
            title: 'The Fellowship of the Ring',
            artist: 'Howard Shore',
            state: 'playing',
          },
        },
      });
      expect(memberState.devices.some(
        (device) => device.entity_id === REMOTE_ENTITY,
      )).toBe(false);

      const adminState = await (await mapRequest(app, '/state', {
        cookie: admin,
      })).json() as { devices: Array<Record<string, unknown>> };
      expect((adminState.devices.find(
        (device) => device.entity_id === MEDIA_ENTITY,
      )?.extra as { remote: { may_drive: boolean } }).remote.may_drive).toBe(true);
    } finally {
      app.db.close();
      configureMapHomeAssistant(null);
      fixture.client.stop();
    }
  });

  test('all eight commands dispatch to the exact service and return only the map command shape', async () => {
    const fixture = fixtureClient([MEDIA_STATE, REMOTE_STATE]);
    await fixture.client.start();
    configureMapHomeAssistant(fixture.client);
    fixture.requests.length = 0;
    const app = remoteApp();
    const member = cookieFor(app, 'Nora');
    app.db.query(
      'UPDATE map_entities SET drive_by = ? WHERE entity_id = ?',
    ).run('all', MEDIA_ENTITY);
    try {
      for (const [index, command] of REMOTE_COMMANDS.entries()) {
        fixture.setNow(index * 300);
        const response = await mapRequest(app, '/remote', {
          method: 'POST',
          cookie: member,
          body: { entity_id: MEDIA_ENTITY, command },
        });
        expect(response.status).toBe(200);
        const body = await response.json();
        if (command === 'play_pause') {
          expect(body).toEqual({
            ok: true,
            entity: {
              entity_id: MEDIA_ENTITY,
              kind: 'media',
              room: 'living',
              floor: 1,
              x: 76,
              y: 30,
              display_name: 'Living Room Apple TV',
              hero: 0,
              room_x: null,
              room_y: null,
              state: 'fixture-confirmed',
            },
          });
        } else {
          expect(body).toEqual({ ok: true });
        }
      }

      expect(postRequests(fixture.requests)).toEqual(
        REMOTE_COMMANDS.map((command) => command === 'play_pause'
          ? {
              method: 'POST',
              path: '/api/services/media_player/media_play_pause',
              body: { entity_id: MEDIA_ENTITY },
            }
          : {
              method: 'POST',
              path: '/api/services/remote/send_command',
              body: { entity_id: REMOTE_ENTITY, command },
            }),
      );
    } finally {
      app.db.close();
      configureMapHomeAssistant(null);
      fixture.client.stop();
    }
  });

  test('grown-up gate, Keeper edit, command dispatch, validation, panel closure, and audit all hold', async () => {
    const fixture = fixtureClient([MEDIA_STATE, REMOTE_STATE]);
    await fixture.client.start();
    configureMapHomeAssistant(fixture.client);
    fixture.requests.length = 0;
    const app = remoteApp();
    const member = cookieFor(app, 'Nora');
    const admin = cookieFor(app, 'Alex');
    try {
      const denied = await mapRequest(app, '/remote', {
        method: 'POST',
        cookie: member,
        body: { entity_id: MEDIA_ENTITY, command: 'up' },
      });
      expect(denied.status).toBe(403);
      expect((await denied.json()).message).toBe('that remote is for grown-ups');
      expect(postRequests(fixture.requests)).toHaveLength(0);

      const invalidAudience = await mapRequest(app, '/mapping', {
        method: 'POST',
        cookie: admin,
        body: { entity_id: MEDIA_ENTITY, drive_by: 'children' },
      });
      expect(invalidAudience.status).toBe(400);
      expect((await invalidAudience.json()).message).toBe(
        'drive_by must be adults or all',
      );
      const nonMedia = await mapRequest(app, '/mapping', {
        method: 'POST',
        cookie: admin,
        body: { entity_id: 'light.remote_edit_guard', drive_by: 'all' },
      });
      expect(nonMedia.status).toBe(400);

      const opened = await mapRequest(app, '/mapping', {
        method: 'POST',
        cookie: admin,
        body: { entity_id: MEDIA_ENTITY, drive_by: 'all' },
      });
      expect(opened.status).toBe(200);
      expect(await opened.json()).toMatchObject({ drive_by: 'all' });
      const keeperAudit = app.db.query<{
        actor: string;
        target: string;
        meta: string;
      }, []>(
        `SELECT actor, target, meta FROM audit_log
          WHERE action = 'map.mapping'
          ORDER BY id DESC
          LIMIT 1`,
      ).get();
      expect({
        actor: keeperAudit?.actor,
        target: keeperAudit?.target,
        meta: JSON.parse(keeperAudit?.meta ?? 'null'),
      }).toEqual({
        actor: `user:${userId('Alex')}`,
        target: MEDIA_ENTITY,
        meta: { drive_by: 'all' },
      });

      const memberState = await (await mapRequest(app, '/state', {
        cookie: member,
      })).json() as { devices: Array<Record<string, unknown>> };
      expect((memberState.devices.find(
        (device) => device.entity_id === MEDIA_ENTITY,
      )?.extra as { remote: { drive_by: string; may_drive: boolean } }).remote).toMatchObject({
        drive_by: 'all',
        may_drive: true,
      });

      const up = await mapRequest(app, '/remote', {
        method: 'POST',
        cookie: member,
        body: { entity_id: MEDIA_ENTITY, command: 'up' },
      });
      expect(up.status).toBe(200);
      expect((await up.json()).ok).toBe(true);

      const playPause = await mapRequest(app, '/remote', {
        method: 'POST',
        cookie: member,
        body: { entity_id: MEDIA_ENTITY, command: 'play_pause' },
      });
      expect(playPause.status).toBe(200);
      expect((await playPause.json()).ok).toBe(true);
      expect(postRequests(fixture.requests)).toEqual([
        {
          method: 'POST',
          path: '/api/services/remote/send_command',
          body: { entity_id: REMOTE_ENTITY, command: 'up' },
        },
        {
          method: 'POST',
          path: '/api/services/media_player/media_play_pause',
          body: { entity_id: MEDIA_ENTITY },
        },
      ]);

      for (const [entityId, command, message] of [
        [MEDIA_ENTITY, 'volume_up', 'command is not available'],
        ['media_player.screen_without_remote', 'up', 'that screen has no remote'],
      ] as const) {
        const refused = await mapRequest(app, '/remote', {
          method: 'POST',
          cookie: member,
          body: { entity_id: entityId, command },
        });
        expect(refused.status).toBe(400);
        expect((await refused.json()).message).toContain(message);
      }
      expect(postRequests(fixture.requests)).toHaveLength(2);

      // The login-free panel drives the remote since 2026-11-24, at kid level only (Alex: TV control on the
      // wall's Map like the phone's; run ISA burrow-wall-map ISC-24, test/wall-map-remote.test.ts). It was
      // closed (404) while the remote was phone-only. What stays closed: a screen kept for grown-ups is refused
      // from the wall and the house hears nothing.
      const driveBy = app.db.query<{ drive_by: string }, [string]>(
        'SELECT drive_by FROM map_entities WHERE entity_id = ?',
      ).get(MEDIA_ENTITY)!.drive_by;
      app.db.query("UPDATE map_entities SET drive_by = 'adults' WHERE entity_id = ?").run(MEDIA_ENTITY);
      const beforePanel = postRequests(fixture.requests).length;
      const panel = await request(app, '/api/panel/m/map/remote', {
        method: 'POST',
        body: { entity_id: MEDIA_ENTITY, command: 'up' },
      });
      expect(panel.status).toBe(403);
      expect(postRequests(fixture.requests)).toHaveLength(beforePanel);
      app.db.query('UPDATE map_entities SET drive_by = ? WHERE entity_id = ?').run(driveBy, MEDIA_ENTITY);

      const audits = app.db.query<{
        target: string;
        meta: string;
      }, []>(
        `SELECT target, meta FROM audit_log
          WHERE action = 'map.remote'
          ORDER BY id`,
      ).all().map(({ target, meta }) => ({ target, meta: JSON.parse(meta) }));
      expect(audits).toHaveLength(2);
      expect(audits.map(({ target, meta }) => ({
        target,
        command: (meta as { command: string }).command,
      }))).toEqual([
        { target: REMOTE_ENTITY, command: 'up' },
        { target: REMOTE_ENTITY, command: 'play_pause' },
      ]);
    } finally {
      app.db.close();
      configureMapHomeAssistant(null);
      fixture.client.stop();
    }
  });

  test('mapping refresh never inserts remote entities from Home Assistant', async () => {
    const fixture = fixtureClient([MEDIA_STATE, REMOTE_STATE]);
    await fixture.client.start();
    configureMapHomeAssistant(fixture.client);
    const app = remoteApp();
    const admin = cookieFor(app, 'Alex');
    try {
      const countRemote = () => app.db.query<{ n: number }, []>(
        "SELECT COUNT(*) AS n FROM map_entities WHERE entity_id LIKE 'remote.%'",
      ).get()!.n;
      const before = countRemote();
      expect(before).toBe(0);
      const refresh = await mapRequest(app, '/mapping/refresh', {
        method: 'POST',
        cookie: admin,
      });
      expect(refresh.status).toBe(200);
      expect(countRemote()).toBe(before);
    } finally {
      app.db.close();
      configureMapHomeAssistant(null);
      fixture.client.stop();
    }
  });
});

describe("Marauder's Map remote client contract", () => {
  const remote: MapRemote = {
    entity_id: REMOTE_ENTITY,
    drive_by: 'all',
    may_drive: true,
    now_playing: {
      title: 'The Fellowship of the Ring',
      artist: 'Howard Shore',
      state: 'playing',
    },
  };

  test('remote card renders a nine-cell d-pad, transport row, and now-playing details', () => {
    const html = renderToStaticMarkup(createElement(MapRemoteCard, {
      remote,
      busy: false,
      onCommand: () => undefined,
    }));
    const pad = html.slice(
      html.indexOf('class="map-remote-pad"'),
      html.indexOf('class="map-remote-actions"'),
    );

    expect(pad.match(/data-map-remote-cell=/g)).toHaveLength(9);
    expect(pad.match(/<button/g)).toHaveLength(5);
    expect(html).toContain('>Menu</button>');
    expect(html).toContain('>Home</button>');
    expect(html).toContain('>⏯</button>');
    expect(html).toContain('The Fellowship of the Ring');
    expect(html).toContain('Howard Shore');
    expect(html).toContain('map-remote-state');
    expect(html).toContain('>playing</span>');
  });

  test('remote card disables every control and explains the Keeper gate', () => {
    const html = renderToStaticMarkup(createElement(MapRemoteCard, {
      remote: { ...remote, may_drive: false },
      busy: false,
      onCommand: () => undefined,
    }));

    expect(html.match(/<button/g)).toHaveLength(8);
    expect(html.match(/disabled=""/g)).toHaveLength(8);
    expect(html.match(/aria-describedby="map-remote-permission-note"/g)).toHaveLength(8);
    expect(html).toContain('id="map-remote-permission-note"');
    expect(html).toContain('Ask the Keeper to let you drive the TV');
  });

  test('remote card surfaces command refusals inside the open flap', () => {
    const html = renderToStaticMarkup(createElement(MapRemoteCard, {
      remote,
      busy: false,
      problem: 'Let’s give the house a moment.',
      onCommand: () => undefined,
    }));

    expect(html).toContain('class="map-remote-problem"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Let’s give the house a moment.');
  });

  test('remote card also locks every control while a command is in flight', () => {
    const html = renderToStaticMarkup(createElement(MapRemoteCard, {
      remote,
      busy: true,
      onCommand: () => undefined,
    }));

    expect(html.match(/<button/g)).toHaveLength(8);
    expect(html.match(/disabled=""/g)).toHaveLength(8);
    expect(html).not.toContain('Ask the Keeper to let you drive the TV');
  });

  test('remote card names the empty now-playing state honestly', () => {
    const html = renderToStaticMarkup(createElement(MapRemoteCard, {
      remote: { ...remote, now_playing: null },
      busy: false,
      onCommand: () => undefined,
    }));

    expect(html).toContain('Nothing named is playing');
    expect(html).not.toContain('Howard Shore');
  });

  test('the remote transport replaces, rather than duplicates, the legacy media action', () => {
    const mediaDevice: MapLiveState['devices'][number] = {
      entity_id: MEDIA_ENTITY,
      kind: 'media',
      room: 'living',
      floor: 1,
      x: 50,
      y: 50,
      hero: 0,
      room_x: 50,
      room_y: 50,
      display_name: 'Living Room Apple TV',
      state: 'playing',
      extra: {
        title: 'The Fellowship of the Ring',
        artist: 'Howard Shore',
        remote,
      },
    };
    const state: MapLiveState = {
      floors: [{
        floor: 1,
        rooms: [{ id: 'living', label: 'Living Room', cx: 50, cy: 50 }],
      }],
      roomArt: {
        living: {
          art: '/map/rooms/living.webp',
          crop: { x: 0, y: 0, w: 100, h: 100 },
        },
      },
      devices: [mediaDevice],
      dogs: { room: 'living', at: null, mode: 'den' },
      spells: [],
      spellZones: [],
    };
    const renderFlap = (
      nextState: MapLiveState,
      onRemoteOpen?: () => void,
    ) => renderToStaticMarkup(createElement(
      MapRoomFlap,
      {
        state: nextState,
        roomId: 'living',
        still: true,
        activeMediaId: MEDIA_ENTITY,
        snapshotCard: null,
        busyDevices: new Set<string>(),
        onRemoteOpen,
        onClose: () => undefined,
      },
    ));

    const remoteHtml = renderFlap(state, () => undefined);
    expect(remoteHtml).toContain('class="map-media-action map-room-flap-remote"');
    expect(remoteHtml).not.toContain('class="map-remote"');
    expect(remoteHtml).not.toContain('Pause the music');

    const panelStyleHtml = renderFlap(state);
    expect(panelStyleHtml).not.toContain('class="map-remote"');
    expect(panelStyleHtml).toContain('Pause the music');

    const { remote: _remote, ...plainExtra } = mediaDevice.extra!;
    const legacyHtml = renderFlap({
      ...state,
      devices: [{ ...mediaDevice, extra: plainExtra }],
    });
    expect(legacyHtml).not.toContain('class="map-remote"');
    expect(legacyHtml).toContain('Pause the music');
  });

  test('the room flap forwards every remote command with its media mark', () => {
    const mediaDevice: MapLiveState['devices'][number] = {
      entity_id: MEDIA_ENTITY,
      kind: 'media',
      room: 'living',
      floor: 1,
      x: 50,
      y: 50,
      hero: 0,
      room_x: 50,
      room_y: 50,
      display_name: 'Living Room Apple TV',
      state: 'playing',
      extra: { remote },
    };
    const state: MapLiveState = {
      floors: [{
        floor: 1,
        rooms: [{ id: 'living', label: 'Living Room', cx: 50, cy: 50 }],
      }],
      roomArt: {
        living: {
          art: '/map/rooms/living.webp',
          crop: { x: 0, y: 0, w: 100, h: 100 },
        },
      },
      devices: [mediaDevice],
      dogs: { room: 'living', at: null, mode: 'den' },
      spells: [],
      spellZones: [],
    };
    const received: MapLiveState['devices'] = [];
    const flap = MapRoomFlap({
      state,
      roomId: 'living',
      still: true,
      activeMediaId: MEDIA_ENTITY,
      snapshotCard: null,
      busyDevices: new Set<string>(),
      onRemoteOpen: (device) => received.push(device),
      onClose: () => undefined,
    }) as ReactElement<{ children?: ReactNode }>;
    const pending: ReactNode[] = [flap];
    let remoteButton: ReactElement<{ className?: string; onClick: () => void }> | null = null;
    while (pending.length && !remoteButton) {
      const candidate = pending.shift();
      if (!isValidElement<{ children?: ReactNode; className?: string; onClick?: unknown }>(candidate)) continue;
      if (
        candidate.type === 'button'
        && candidate.props.className?.split(' ').includes('map-room-flap-remote')
      ) {
        remoteButton = candidate as ReactElement<{
          className: string;
          onClick: () => void;
        }>;
        break;
      }
      pending.push(...Children.toArray(candidate.props.children));
    }

    expect(remoteButton).not.toBeNull();
    remoteButton!.props.onClick();
    expect(received).toEqual([mediaDevice]);
  });

  test('remote API posts the exact media id and command', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ path: string; method: string; body: unknown }> = [];
    globalThis.fetch = (async (input, init) => {
      requests.push({
        path: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return Response.json({ ok: true });
    }) as typeof fetch;

    try {
      expect(await api.controlMapRemote(MEDIA_ENTITY, 'home')).toEqual({ ok: true });
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(requests).toEqual([{
      path: '/api/m/map/remote',
      method: 'POST',
      body: { entity_id: MEDIA_ENTITY, command: 'home' },
    }]);
  });

  test('Keeper offers drive access only for remote-capable media and locks it while saving', () => {
    const media: MapMappingDevice = {
      entity_id: MEDIA_ENTITY,
      kind: 'media',
      room: 'living',
      floor: 1,
      x: 50,
      y: 50,
      hero: 0,
      room_x: 50,
      room_y: 50,
      display_name: 'Living Room Apple TV',
      hidden: false,
      drive_by: 'adults',
      placed_by: null,
      named_by: null,
      updated_at: '2026-08-23T12:00:00.000Z',
    };
    const light: MapMappingDevice = {
      ...media,
      entity_id: 'light.starter_living_room',
      kind: 'light',
      display_name: 'Living Room Light',
    };
    const mapping: MapMapping = {
      floors: [{
        floor: 1,
        rooms: [{ id: 'living', label: 'Living Room', cx: 50, cy: 50 }],
      }],
      roomArt: {
        living: {
          art: '/map/rooms/living.webp',
          crop: { x: 0, y: 0, w: 100, h: 100 },
        },
      },
      devices: [media, light],
      spells: [],
      spellZones: [],
      spellEntities: [],
    };
    const noop = () => undefined;
    const noopPointer = (
      _event: PointerEvent<HTMLButtonElement>,
      _device: MapMappingDevice,
    ) => undefined;
    const noopKey = (
      _event: KeyboardEvent<HTMLButtonElement>,
      _device: MapMappingDevice,
    ) => undefined;
    const editor = (busyEntity: string | null, remoteCapableEntityIds: ReadonlySet<string>) => (
      renderToStaticMarkup(createElement(KeeperMapEditor, {
        mapping,
        selectedFloor: 1,
        roomChoices: {},
        rename: null,
        previewPositions: {},
        busyEntity,
        notice: '',
        remoteCapableEntityIds,
        onFloorChange: noop,
        onRoomChoice: noop,
        onBeginPlace: noop,
        onPlanActivate: (_event: MouseEvent<HTMLButtonElement>) => undefined,
        onMarkerPointerDown: noopPointer,
        onMarkerPointerMove: noopPointer,
        onMarkerPointerUp: noopPointer,
        onMarkerPointerCancel: noopPointer,
        onMarkerLostPointerCapture: noopPointer,
        onMarkerKeyDown: noopKey,
        onToggleHidden: noop,
        onBeginRename: noop,
        onRenameChange: noop,
        onSaveRename: noop,
        onCancelRename: noop,
      }))
    );

    const eligible = editor(null, new Set([MEDIA_ENTITY, light.entity_id]));
    const driveField = eligible.slice(
      eligible.indexOf('Who can control it'),
      eligible.indexOf('</label>', eligible.indexOf('Who can control it')),
    );
    expect(eligible.match(/Who can control it/g)).toHaveLength(1);
    expect(driveField).toContain('<option value="adults" selected="">Adults only</option>');
    expect(driveField).toContain('<option value="all">Everyone</option>');
    expect(driveField).not.toContain('<select disabled=""');
    expect(editor('another-write', new Set([MEDIA_ENTITY]))).toMatch(
      /Who can control it<\/span><select disabled=""/,
    );
    expect(editor(null, new Set())).not.toContain('Who can control it');

    const opened = applyMapMappingPatch(mapping, {
      entity_id: MEDIA_ENTITY,
      drive_by: 'all',
    });
    expect(opened.devices[0]?.drive_by).toBe('all');
    expect(opened.devices[1]).toBe(mapping.devices[1]);
  });

  test('client wiring keeps one-shot map state, remote calls, and Keeper permission editing', () => {
    const apiSource = readFileSync(
      new URL('../client/src/api.ts', import.meta.url),
      'utf8',
    );
    const mapSource = readFileSync(
      new URL('../client/src/screens/Map.tsx', import.meta.url),
      'utf8',
    );
    const keeperSource = readFileSync(
      new URL('../client/src/screens/KeeperMap.tsx', import.meta.url),
      'utf8',
    );
    const remoteHandler = mapSource.slice(
      mapSource.indexOf('async function controlRemote'),
      mapSource.indexOf('async function castMapSpell'),
    );

    expect(apiSource).toContain("call<MapCommandResult>('/api/m/map/remote'");
    expect(mapSource.match(/api\.mapState\(\)/g)).toHaveLength(1);
    expect(mapSource).not.toContain('setInterval');
    expect(remoteHandler.length).toBeGreaterThan(200);
    expect(remoteHandler).toContain('await api.controlMapRemote(entityId, command)');
    expect(remoteHandler).toContain('setRemoteProblem');
    expect(remoteHandler).not.toContain('optimisticMapToggle');
    expect(remoteHandler.indexOf('await api.controlMapRemote')).toBeLessThan(
      remoteHandler.indexOf('setState'),
    );
    expect(keeperSource).toContain('Who can control it');
    expect(keeperSource).toContain('remoteCapableEntityIds.has(device.entity_id)');
    expect(keeperSource).toContain(
      "if (device.kind !== 'media' || !remoteCapable) return null",
    );
    expect(keeperSource).toContain(
      '{ entity_id: device.entity_id, drive_by: driveBy }',
    );
    expect(keeperSource.match(/api\.mapState\(\)/g)).toHaveLength(1);
  });

  test('remote CSS stays token-only, transition-safe, and gives every control a 44px floor', () => {
    const css = readFileSync(
      new URL('../client/src/app.css', import.meta.url),
      'utf8',
    );
    const marker = "/* ---------------- the Marauder's Map ---------------- */";
    const mapCss = css.slice(css.indexOf(marker));

    expect(mapCss.length).toBeGreaterThan(2_000);
    expect(mapCss).toContain('.map-remote');
    expect(mapCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(mapCss).not.toMatch(/\brgba?\(/i);
    expect(mapCss).not.toMatch(/\bhsla?\(/i);
    expect(mapCss).not.toMatch(/transition:[^;]*background/);
    expect(mapCss).toMatch(
      /\.map-remote \.map-media-action\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px[^}]*color:\s*var\(--surface\)/s,
    );
    expect(mapCss).not.toMatch(
      /\.map-remote \.map-media-action\s*\{[^}]*color:\s*var\(--on-accent\)/s,
    );
    expect(mapCss).toMatch(
      /\.map-remote-locked \.map-media-action:disabled\s*\{[^}]*cursor:\s*not-allowed/s,
    );
    expect(mapCss).toMatch(
      /\.map-remote-busy \.map-media-action:disabled\s*\{[^}]*cursor:\s*wait/s,
    );
    expect(mapCss).toMatch(
      /@media \(max-width: 640px\)\s*\{[\s\S]*?\.map-room-flap-card\s*\{[^}]*display:\s*grid/s,
    );
  });
});
