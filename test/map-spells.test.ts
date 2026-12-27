import {
  afterEach,
  describe,
  expect,
  test,
} from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { sha256 } from '../server/lib/ids.ts';
import {
  HomeAssistantClient,
  type HAState,
} from '../server/modules/map/ha.ts';
import { configureMapHomeAssistant } from '../server/modules/map/index.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import type {
  MapPanelBlock,
  MapSpell,
  MapSpellCandidate,
  MapSpellZone,
  MapState,
} from '../client/src/api.ts';
import { api } from '../client/src/api.ts';
import { KeeperSpellsManager } from '../client/src/screens/KeeperMap.tsx';
import {
  groupMapSpells,
  MapSpellsStrip,
  MapView,
} from '../client/src/screens/Map.tsx';
import { PanelMapView } from '../client/src/screens/PanelMap.tsx';

type App = ReturnType<typeof createApp>;

const SPELL_MIGRATION = 'map/004_spells.sql';
const HOUSE_SPELLS: HAState[] = [
  {
    entity_id: 'scene.kitchen_bright',
    state: 'scening',
    attributes: { friendly_name: 'Kitchen Bright' },
  },
  {
    entity_id: 'script.bedtime',
    state: 'off',
    attributes: { friendly_name: 'Bedtime' },
  },
  {
    entity_id: 'automation.porch_sunset',
    state: 'on',
    attributes: { friendly_name: 'Porch at Sunset' },
  },
  {
    entity_id: 'light.starter_kitchen',
    state: 'on',
    attributes: { friendly_name: 'Kitchen light' },
  },
];

const offlineWebSocket = class {
  constructor() {
    throw new Error('websocket intentionally unavailable in spells fixture');
  }
} as unknown as new (url: string | URL, protocols?: string | string[]) => WebSocket;

function appWithPeople(): App {
  const app = createApp(':memory:');
  seedUsers(app.db);
  return app;
}

function cookieFor(app: App, name: string): string {
  const raw = `map_spells_${name.toLowerCase()}_${crypto.randomUUID().replaceAll('-', '')}`;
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
    'map-spells-test',
  );
  return `${COOKIE}=${raw}`;
}

function mapRequest(
  app: App,
  cookie: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return app.fetch(new Request(`http://burrow.local/api/m/map${path}`, {
    method: init.method ?? 'GET',
    headers: {
      cookie,
      host: 'burrow.local',
      origin: 'http://burrow.local',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }));
}

async function fixtureClient(
  serviceCalls: Array<{ path: string; entity_id: string }> = [],
): Promise<HomeAssistantClient> {
  const client = new HomeAssistantClient('http://ha.fixture', 'spell-token', {
    fetch: (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/states') return Response.json(HOUSE_SPELLS);
      if (url.pathname.startsWith('/api/services/') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entity_id: string };
        serviceCalls.push({ path: url.pathname, entity_id: body.entity_id });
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
  return client;
}

function panelRequest(
  app: App,
  path: string,
  body?: unknown,
): Promise<Response> {
  return app.fetch(new Request(`http://burrow.local/api/panel/m/map${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      host: 'burrow.local',
      origin: 'http://burrow.local',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

function insertSpell(
  app: App,
  entityId: string,
  displayName: string,
  sort: number,
  castBy: 'adults' | 'all',
  zone: string | null = null,
): void {
  app.db.query(
    `INSERT INTO map_spells
       (entity_id, display_name, glyph, sort, cast_by, zone)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(entityId, displayName, '✦', sort, castBy, zone);
}

afterEach(() => configureMapHomeAssistant(null));

describe("Marauder's Map spells registry", () => {
  test('migration 004 upgrades a 003 database to an empty constrained registry', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'burrow-map-spells-migration-'));
    const path = join(tmp, 'slice.sqlite');
    const all = allMigrations();
    const spellMigrationIndex = all.findIndex(({ name }) => name === SPELL_MIGRATION);
    expect(spellMigrationIndex).toBeGreaterThan(0);
    expect(all[spellMigrationIndex - 1]?.name).toBe('map/003_named_by.sql');
    const before004 = all.slice(0, spellMigrationIndex);
    const through004 = all.slice(0, spellMigrationIndex + 1);

    const old = openDb(path, before004);
    expect(
      old.query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'map_spells'",
      ).get(),
    ).toBeNull();
    old.close();

    const migrated = openDb(path, through004);
    try {
      expect(
        migrated.query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'map_spells'",
        ).get(),
      ).toEqual({ name: 'map_spells' });
      expect(
        migrated.query<{ name: string }, []>('PRAGMA table_info(map_spells)')
          .all().map(({ name }) => name),
      ).toEqual(['id', 'entity_id', 'display_name', 'glyph', 'sort', 'cast_by']);
      expect(
        migrated.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM map_spells').get()?.n,
      ).toBe(0);
      expect(() => migrated.query(
        `INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by)
         VALUES (?, ?, ?, ?, ?)`,
      ).run('light.nope', 'Nope', '✦', 0, 'all')).toThrow();
      expect(() => migrated.query(
        `INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by)
         VALUES (?, ?, ?, ?, ?)`,
      ).run('scene.valid_but_bad_gate', 'Nope', '✦', 0, 'children')).toThrow();
    } finally {
      migrated.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('admin mapping browses only spell domains and CRUD curates ordered audited rows', async () => {
    const client = await fixtureClient();
    configureMapHomeAssistant(client);
    const app = appWithPeople();
    const alex = cookieFor(app, 'Alex');
    const nora = cookieFor(app, 'Nora');

    try {
      expect((await mapRequest(app, nora, '/mapping')).status).toBe(403);
      const initial = await mapRequest(app, alex, '/mapping');
      expect(initial.status).toBe(200);
      const initialBody = await initial.json();
      expect(initialBody.spells).toEqual([]);
      expect(initialBody.spellEntities).toEqual([
        {
          entity_id: 'automation.porch_sunset',
          display_name: 'Porch at Sunset',
          domain: 'automation',
        },
        {
          entity_id: 'scene.kitchen_bright',
          display_name: 'Kitchen Bright',
          domain: 'scene',
        },
        {
          entity_id: 'script.bedtime',
          display_name: 'Bedtime',
          domain: 'script',
        },
      ]);

      expect((await mapRequest(app, nora, '/spells', {
        method: 'POST',
        body: { entity_id: 'scene.kitchen_bright' },
      })).status).toBe(403);
      expect((await mapRequest(app, alex, '/spells', {
        method: 'POST',
        body: { entity_id: 'light.starter_kitchen' },
      })).status).toBe(400);
      expect((await mapRequest(app, alex, '/spells', {
        method: 'POST',
        body: { entity_id: 'scene.not_in_the_house' },
      })).status).toBe(400);

      const addedScene = await mapRequest(app, alex, '/spells', {
        method: 'POST',
        body: { entity_id: 'scene.kitchen_bright' },
      });
      expect(addedScene.status).toBe(200);
      expect(await addedScene.json()).toMatchObject({
        entity_id: 'scene.kitchen_bright',
        display_name: 'Kitchen Bright',
        glyph: '✦',
        sort: 0,
        cast_by: 'adults',
      });
      const addedScript = await mapRequest(app, alex, '/spells', {
        method: 'POST',
        body: {
          entity_id: 'script.bedtime',
          display_name: 'Sleep now',
          glyph: '🌙',
          cast_by: 'all',
        },
      });
      expect(addedScript.status).toBe(200);
      const script = await addedScript.json() as MapSpell;
      expect(script).toMatchObject({ sort: 1, cast_by: 'all' });

      const renamed = await mapRequest(app, alex, `/spells/${script.id}`, {
        method: 'PATCH',
        body: {
          display_name: 'House to sleep',
          glyph: '💤',
          cast_by: 'adults',
          sort: 0,
        },
      });
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toMatchObject({
        id: script.id,
        display_name: 'House to sleep',
        glyph: '💤',
        cast_by: 'adults',
        sort: 0,
      });

      const afterEdit = await (await mapRequest(app, alex, '/mapping')).json();
      expect(afterEdit.spells.map((spell: MapSpell) => ({
        entity_id: spell.entity_id,
        sort: spell.sort,
      }))).toEqual([
        { entity_id: 'script.bedtime', sort: 0 },
        { entity_id: 'scene.kitchen_bright', sort: 1 },
      ]);

      const removed = await mapRequest(app, alex, `/spells/${script.id}`, {
        method: 'DELETE',
      });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ ok: true });
      expect(
        app.db.query<{ entity_id: string }, []>(
          'SELECT entity_id FROM map_spells ORDER BY sort, id',
        ).all(),
      ).toEqual([{ entity_id: 'scene.kitchen_bright' }]);
      expect(
        app.db.query<{ entity_id: string }, []>(
          "SELECT entity_id FROM map_entities WHERE entity_id LIKE 'scene.%' OR entity_id LIKE 'script.%' OR entity_id LIKE 'automation.%'",
        ).all(),
      ).toEqual([]);

      expect(
        app.db.query<{ action: string; target: string }, []>(
          `SELECT action, target FROM audit_log
            WHERE action LIKE 'map.spell.%'
            ORDER BY id`,
        ).all(),
      ).toEqual([
        { action: 'map.spell.add', target: 'scene.kitchen_bright' },
        { action: 'map.spell.add', target: 'script.bedtime' },
        { action: 'map.spell.edit', target: 'script.bedtime' },
        { action: 'map.spell.remove', target: 'script.bedtime' },
      ]);
    } finally {
      client.stop();
      app.db.close();
    }
  });

  test('Keeper spells manager exposes browse, add, edit, reorder, audience, and remove controls', () => {
    const spells: MapSpell[] = [
      {
        id: 7,
        entity_id: 'scene.kitchen_bright',
        display_name: 'Kitchen Bright',
        glyph: '✦',
        sort: 0,
        cast_by: 'adults',
        zone: 'kitchen',
      },
      {
        id: 8,
        entity_id: 'script.bedtime',
        display_name: 'Bedtime',
        glyph: '🌙',
        sort: 1,
        cast_by: 'all',
        zone: null,
      },
    ];
    const candidates: MapSpellCandidate[] = [
      ...spells.map(({ entity_id, display_name }) => ({
        entity_id,
        display_name,
        domain: entity_id.split('.')[0] as MapSpellCandidate['domain'],
      })),
      {
        entity_id: 'automation.porch_sunset',
        display_name: 'Porch at Sunset',
        domain: 'automation',
      },
    ];
    const html = renderToStaticMarkup(createElement(KeeperSpellsManager, {
      spells,
      zones: [
        { id: 'downstairs', label: 'Downstairs', kind: 'area' },
        { id: 'kitchen', label: 'Kitchen', kind: 'room' },
      ] satisfies MapSpellZone[],
      candidates,
      query: '',
      busySpell: null,
      onQueryChange: () => undefined,
      onAdd: () => undefined,
      onEdit: () => undefined,
      onRemove: () => undefined,
    }));

    expect(html).toContain('Choose the spells on the Map');
    expect(html).toContain('Where it applies');
    expect(html).toContain('<option value="">The whole house</option>');
    expect(html).toContain('<optgroup label="Areas">');
    expect(html).toContain('<optgroup label="Rooms">');
    expect(html).toContain('<option value="kitchen" selected="">Kitchen</option>');
    expect(html).toContain('Porch at Sunset');
    expect(html).toContain('Add Porch at Sunset');
    expect(html).toContain('value="Kitchen Bright"');
    expect(html).toContain('value="✦"');
    expect(html).toContain('<option value="adults" selected="">Adults only</option>');
    expect(html).toContain('<option value="all">Everyone</option>');
    expect(html).toContain('Move Kitchen Bright down');
    expect(html).toContain('Move Bedtime up');
    expect(html).toContain('Remove Bedtime');
    expect(html).not.toContain('Add Kitchen Bright');
    expect(html).not.toContain('Add Bedtime');
  });

  test('the Keeper client calls the exact add, edit/reorder, and remove routes', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ path: string; method: string; body: unknown }> = [];
    const spell: MapSpell = {
      id: 4,
      entity_id: 'scene.kitchen_bright',
      display_name: 'Kitchen Bright',
      glyph: '✦',
      sort: 0,
      cast_by: 'adults',
      zone: null,
    };
    globalThis.fetch = (async (input, init) => {
      requests.push({
        path: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return Response.json(init?.method === 'DELETE' ? { ok: true } : spell);
    }) as typeof fetch;

    try {
      expect(await api.addMapSpell({
        entity_id: spell.entity_id,
      })).toEqual(spell);
      expect(await api.updateMapSpell(spell.id, {
        display_name: 'Morning light',
        glyph: '☀',
        cast_by: 'all',
        sort: 2,
        zone: 'kitchen',
      })).toEqual(spell);
      expect(await api.removeMapSpell(spell.id)).toEqual({ ok: true });
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(requests).toEqual([
      {
        path: '/api/m/map/spells',
        method: 'POST',
        body: { entity_id: 'scene.kitchen_bright' },
      },
      {
        path: '/api/m/map/spells/4',
        method: 'PATCH',
        body: {
          display_name: 'Morning light',
          glyph: '☀',
          cast_by: 'all',
          sort: 2,
          zone: 'kitchen',
        },
      },
      {
        path: '/api/m/map/spells/4',
        method: 'DELETE',
        body: null,
      },
    ]);
  });

  test('state filters spells by viewer and the cast APIs enforce registry, verb, audience, and audit', async () => {
    const serviceCalls: Array<{ path: string; entity_id: string }> = [];
    const client = await fixtureClient(serviceCalls);
    configureMapHomeAssistant(client);
    const app = appWithPeople();
    const alex = cookieFor(app, 'Alex');
    const nora = cookieFor(app, 'Nora');
    insertSpell(app, 'scene.kitchen_bright', 'Kitchen Bright', 0, 'adults');
    insertSpell(app, 'script.bedtime', 'Bedtime', 1, 'adults');
    insertSpell(app, 'automation.porch_sunset', 'Porch Sunset', 2, 'adults');
    insertSpell(app, 'scene.family_movie', 'Family Movie', 3, 'all');
    insertSpell(app, 'automation.family_home', 'Family Home', 4, 'all');

    try {
      const adminState = await (await mapRequest(app, alex, '/state')).json();
      expect(adminState.spells.map((spell: MapSpell) => spell.entity_id)).toEqual([
        'scene.kitchen_bright',
        'script.bedtime',
        'automation.porch_sunset',
        'scene.family_movie',
        'automation.family_home',
      ]);
      const memberState = await (await mapRequest(app, nora, '/state')).json();
      expect(memberState.spells.map((spell: MapSpell) => spell.entity_id)).toEqual([
        'scene.family_movie',
        'automation.family_home',
      ]);
      const panelState = await (await panelRequest(app, '/state')).json();
      expect(panelState.spells).toEqual(memberState.spells);
      const panelBlock = (await (await app.fetch(new Request(
        'http://burrow.local/api/panel',
        { headers: { host: 'burrow.local' } },
      ))).json()).blocks.map;
      expect(panelBlock.spells).toEqual(memberState.spells);

      for (const [entity_id, verb] of [
        ['scene.kitchen_bright', 'scene.turn_on'],
        ['script.bedtime', 'script.turn_on'],
        ['automation.porch_sunset', 'automation.trigger'],
      ] as const) {
        const response = await mapRequest(app, alex, '/spells/cast', {
          method: 'POST',
          body: { entity_id, verb },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
      }

      const memberCast = await mapRequest(app, nora, '/spells/cast', {
        method: 'POST',
        body: { entity_id: 'scene.family_movie', verb: 'scene.turn_on' },
      });
      expect(memberCast.status).toBe(200);
      expect(await memberCast.json()).toEqual({ ok: true });

      const panelCast = await panelRequest(app, '/spells/cast', {
        entity_id: 'automation.family_home',
        verb: 'automation.trigger',
      });
      expect(panelCast.status).toBe(200);
      expect(await panelCast.json()).toEqual({ ok: true });

      expect(serviceCalls).toEqual([
        { path: '/api/services/scene/turn_on', entity_id: 'scene.kitchen_bright' },
        { path: '/api/services/script/turn_on', entity_id: 'script.bedtime' },
        { path: '/api/services/automation/trigger', entity_id: 'automation.porch_sunset' },
        { path: '/api/services/scene/turn_on', entity_id: 'scene.family_movie' },
        { path: '/api/services/automation/trigger', entity_id: 'automation.family_home' },
      ]);

      const beforeRefusals = serviceCalls.length;
      for (const [cookie, body, status] of [
        [nora, { entity_id: 'scene.kitchen_bright', verb: 'scene.turn_on' }, 403],
        [alex, { entity_id: 'scene.not_registered', verb: 'scene.turn_on' }, 404],
        [alex, { entity_id: 'script.bedtime', verb: 'scene.turn_on' }, 400],
        [alex, { entity_id: 'script.bedtime', verb: 'script.turn_on', extra: true }, 400],
      ] as const) {
        expect((await mapRequest(app, cookie, '/spells/cast', {
          method: 'POST',
          body,
        })).status).toBe(status);
      }
      expect((await panelRequest(app, '/spells/cast', {
        entity_id: 'script.bedtime',
        verb: 'script.turn_on',
      })).status).toBe(403);
      for (const body of [
        ['script.bedtime', 'script.turn_on'],
        { entity_id: 'script.bedtime' },
        null,
      ]) {
        expect((await mapRequest(app, alex, '/spells/cast', {
          method: 'POST',
          body,
        })).status).toBe(400);
      }
      expect(serviceCalls).toHaveLength(beforeRefusals);

      const rows = app.db.query<{
        actor: string;
        action: string;
        target: string;
        meta: string;
      }, []>(
        `SELECT actor, action, target, meta
           FROM audit_log
          WHERE action IN ('map.spell.cast', 'map.panel.spell.cast')
          ORDER BY id`,
      ).all();
      expect(rows.map(({ actor, action, target, meta }) => ({
        actor,
        action,
        target,
        meta: JSON.parse(meta),
      }))).toEqual([
        {
          actor: `user:${userId('Alex')}`,
          action: 'map.spell.cast',
          target: 'scene.kitchen_bright',
          meta: { verb: 'scene.turn_on', ok: true },
        },
        {
          actor: `user:${userId('Alex')}`,
          action: 'map.spell.cast',
          target: 'script.bedtime',
          meta: { verb: 'script.turn_on', ok: true },
        },
        {
          actor: `user:${userId('Alex')}`,
          action: 'map.spell.cast',
          target: 'automation.porch_sunset',
          meta: { verb: 'automation.trigger', ok: true },
        },
        {
          actor: `user:${userId('Nora')}`,
          action: 'map.spell.cast',
          target: 'scene.family_movie',
          meta: { verb: 'scene.turn_on', ok: true },
        },
        {
          actor: 'agent:panel',
          action: 'map.panel.spell.cast',
          target: 'automation.family_home',
          meta: { verb: 'automation.trigger', ok: true },
        },
      ]);
    } finally {
      client.stop();
      app.db.close();
    }
  });

  test('family and panel spell strips render below their maps and client casts use exact bodies', async () => {
    const spells: MapSpell[] = [
      {
        id: 1,
        entity_id: 'scene.family_movie',
        display_name: 'Family Movie',
        glyph: '🎬',
        sort: 0,
        cast_by: 'all',
        zone: null,
      },
      {
        id: 2,
        entity_id: 'script.bedtime',
        display_name: 'Bedtime',
        glyph: '🌙',
        sort: 1,
        cast_by: 'adults',
        zone: null,
      },
    ];
    const liveState = {
      floors: [
        { floor: 1 as const, rooms: [] },
        { floor: 2 as const, rooms: [] },
      ],
      roomArt: {},
      devices: [],
      dogs: { room: 'living', at: null, mode: 'den' as const },
      spells,
      spellZones: [] as MapSpellZone[],
    };
    const familyState: MapState = { ...liveState };
    const stripHtml = renderToStaticMarkup(createElement(MapSpellsStrip, {
      spells,
      busyEntityId: 'scene.family_movie',
      problem: 'The spell fizzled.',
      onCast: () => undefined,
    }));
    expect(stripHtml).toContain('aria-label="House spells"');
    expect(stripHtml).toContain('Cast Family Movie');
    expect(stripHtml).toContain('Family Movie');
    expect(stripHtml).toContain('Bedtime');
    expect(stripHtml).toContain('disabled=""');
    expect(stripHtml).toContain('role="alert"');

    const familyHtml = renderToStaticMarkup(createElement(MapView, {
      state: familyState,
      problem: '',
      spellProblem: '',
      busySpell: null,
      onSpellCast: () => undefined,
    }));
    expect(familyHtml.indexOf('class="map-floors"')).toBeLessThan(
      familyHtml.indexOf('aria-label="House spells"'),
    );
    expect(familyHtml).toContain('Family Movie');
    expect(familyHtml).toContain('Bedtime');

    const panelState: MapPanelBlock = {
      ...liveState,
      spells: spells.filter((spell) => spell.cast_by === 'all'),
    };
    for (const expanded of [false, true]) {
      const html = renderToStaticMarkup(createElement(PanelMapView, {
        state: panelState,
        expanded,
        busyDevices: new Set<string>(),
        problem: '',
        onExpand: () => undefined,
        onCollapse: () => undefined,
        onToggle: () => undefined,
      }));
      expect(html).toContain('Family Movie');
      expect(html).not.toContain('Bedtime');
    }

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
      await api.castMapSpell('scene.family_movie', 'scene.turn_on');
      await api.panelCastMapSpell('automation.family_home', 'automation.trigger');
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(requests).toEqual([
      {
        path: '/api/m/map/spells/cast',
        method: 'POST',
        body: { entity_id: 'scene.family_movie', verb: 'scene.turn_on' },
      },
      {
        path: '/api/panel/m/map/spells/cast',
        method: 'POST',
        body: { entity_id: 'automation.family_home', verb: 'automation.trigger' },
      },
    ]);
  });

  test('migration 006 adds a nullable zone and older spell rows survive it', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'burrow-map-zones-migration-'));
    const path = join(tmp, 'slice.sqlite');
    const all = allMigrations();
    const zoneIndex = all.findIndex(({ name }) => name === 'map/006_zones.sql');
    expect(zoneIndex).toBeGreaterThan(0);
    expect(all[zoneIndex - 1]?.name).toBe('map/005_dogs.sql');
    const before006 = all.slice(0, zoneIndex);
    const through006 = all.slice(0, zoneIndex + 1);

    const old = openDb(path, before006);
    old.query(
      `INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('script.bedtime', 'Bedtime', '🌙', 0, 'all');
    expect(
      old.query<{ name: string }, []>('PRAGMA table_info(map_spells)')
        .all().map(({ name }) => name),
    ).not.toContain('zone');
    old.close();

    const migrated = openDb(path, through006);
    try {
      expect(
        migrated.query<{ name: string }, []>('PRAGMA table_info(map_spells)')
          .all().map(({ name }) => name),
      ).toEqual(['id', 'entity_id', 'display_name', 'glyph', 'sort', 'cast_by', 'zone']);
      expect(
        migrated.query<{ entity_id: string; zone: string | null }, []>(
          'SELECT entity_id, zone FROM map_spells',
        ).all(),
      ).toEqual([{ entity_id: 'script.bedtime', zone: null }]);
    } finally {
      migrated.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('zone survives add and edit, refuses foreign values, and rides every payload', async () => {
    const client = await fixtureClient();
    configureMapHomeAssistant(client);
    const app = appWithPeople();
    const alex = cookieFor(app, 'Alex');

    const added = await mapRequest(app, alex, '/spells', {
      method: 'POST',
      body: { entity_id: 'scene.kitchen_bright', zone: 'kitchen' },
    });
    expect(added.status).toBe(200);
    const spell = await added.json() as MapSpell;
    expect(spell.zone).toBe('kitchen');

    const toArea = await mapRequest(app, alex, `/spells/${spell.id}`, {
      method: 'PATCH',
      body: { zone: 'downstairs' },
    });
    expect(toArea.status).toBe(200);
    expect(((await toArea.json()) as MapSpell).zone).toBe('downstairs');

    expect((await mapRequest(app, alex, `/spells/${spell.id}`, {
      method: 'PATCH',
      body: { zone: 'narnia' },
    })).status).toBe(400);

    const cleared = await mapRequest(app, alex, `/spells/${spell.id}`, {
      method: 'PATCH',
      body: { zone: null },
    });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as MapSpell).zone).toBeNull();

    expect(
      app.db.query<{ action: string; meta: string }, []>(
        `SELECT action, meta FROM audit_log
          WHERE action = 'map.spell.edit'
          ORDER BY id`,
      ).all().map(({ action, meta }) => ({ action, meta: JSON.parse(meta) })),
    ).toEqual([
      { action: 'map.spell.edit', meta: { zone: 'downstairs' } },
      { action: 'map.spell.edit', meta: { zone: null } },
    ]);

    const state = await (await mapRequest(app, alex, '/state')).json();
    expect(state.spellZones).toHaveLength(22);
    expect(state.spellZones[0]).toEqual(
      { id: 'downstairs', label: 'Downstairs', kind: 'area' },
    );
    expect(
      state.spellZones.filter((zone: MapSpellZone) => zone.kind === 'area')
        .map((zone: MapSpellZone) => zone.id),
    ).toEqual(['downstairs', 'upstairs', 'outside']);
    expect(
      state.spellZones.filter((zone: MapSpellZone) => zone.kind === 'room'),
    ).toHaveLength(19);
    const panelState = await (await panelRequest(app, '/state')).json();
    expect(panelState.spellZones).toEqual(state.spellZones);
    const mapping = await (await mapRequest(app, alex, '/mapping')).json();
    expect(mapping.spellZones).toEqual(state.spellZones);
  });

  test('groupMapSpells pins the whole house first, follows the registry order, and never hides a spell', () => {
    const zones: MapSpellZone[] = [
      { id: 'downstairs', label: 'Downstairs', kind: 'area' },
      { id: 'kitchen', label: 'Kitchen', kind: 'room' },
      { id: 'master', label: 'Master Bedroom', kind: 'room' },
    ];
    const spell = (id: number, entityId: string, zone: string | null): MapSpell => ({
      id,
      entity_id: entityId,
      display_name: entityId,
      glyph: '✦',
      sort: id,
      cast_by: 'all',
      zone,
    });
    const spells = [
      spell(1, 'scene.a', 'master'),
      spell(2, 'scene.b', null),
      spell(3, 'scene.c', 'ghost_room'),
      spell(4, 'scene.d', 'downstairs'),
    ];
    const groups = groupMapSpells(spells, zones);
    expect(groups.map((group) => group.id)).toEqual(['house', 'downstairs', 'master']);
    expect(groups[0]!.house).toBe(true);
    expect(groups[0]!.label).toBe('The whole house');
    expect(groups[0]!.spells.map((s) => s.id)).toEqual([2, 3]);
    expect(groups.some((group) => group.id === 'kitchen')).toBe(false);
    expect(
      groups.flatMap((group) => group.spells).map((s) => s.id).sort((a, b) => a - b),
    ).toEqual([1, 2, 3, 4]);
    expect(groupMapSpells([], zones)).toEqual([]);
  });

  test('the strip renders its groups and the panel subset never shows an adults-only zone header', () => {
    const zones: MapSpellZone[] = [
      { id: 'kitchen', label: 'Kitchen', kind: 'room' },
      { id: 'master', label: 'Master Bedroom', kind: 'room' },
    ];
    const spells: MapSpell[] = [
      {
        id: 1,
        entity_id: 'scene.family_movie',
        display_name: 'Family Movie',
        glyph: '🎬',
        sort: 0,
        cast_by: 'all',
        zone: null,
      },
      {
        id: 2,
        entity_id: 'scene.kitchen_bright',
        display_name: 'Kitchen Bright',
        glyph: '✦',
        sort: 1,
        cast_by: 'all',
        zone: 'kitchen',
      },
      {
        id: 3,
        entity_id: 'script.wind_down',
        display_name: 'Wind Down',
        glyph: '🌙',
        sort: 2,
        cast_by: 'adults',
        zone: 'master',
      },
    ];
    const familyHtml = renderToStaticMarkup(createElement(MapSpellsStrip, {
      spells,
      zones,
      onCast: () => undefined,
    }));
    expect(familyHtml).toContain('The whole house');
    expect(familyHtml).toContain('map-spell-group-house');
    expect(familyHtml).toContain('>Kitchen</p>');
    expect(familyHtml).toContain('Master Bedroom');
    expect(familyHtml.indexOf('The whole house'))
      .toBeLessThan(familyHtml.indexOf('>Kitchen</p>'));

    const panelHtml = renderToStaticMarkup(createElement(MapSpellsStrip, {
      spells: spells.filter((s) => s.cast_by === 'all'),
      zones,
      onCast: () => undefined,
    }));
    expect(panelHtml).toContain('Kitchen');
    expect(panelHtml).not.toContain('Master Bedroom');
    expect(panelHtml).not.toContain('Wind Down');
  });
});
