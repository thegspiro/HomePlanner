import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { HomeAssistantClient, type HAState } from '../server/modules/map/ha.ts';
import { configureMapHomeAssistant } from '../server/modules/map/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { seasonForDay } from '../shared/christmas.ts';
import { dayOf } from '../server/modules/calendar/time.ts';

type App = ReturnType<typeof createApp>;

const MAP_ENTITY = 'light.guest_candle';
const TOKEN = 'guest-rbac-fixture-token';
const offlineWebSocket = class {
  constructor() {
    throw new Error('websocket intentionally unavailable in guest RBAC fixture');
  }
} as unknown as new (url: string | URL, protocols?: string | string[]) => WebSocket;

const MEMBER_NAV = [
  { label: 'Home', glyph: '🏠', href: '/', order: 10 },
  { label: 'The Calendar', glyph: '🗓', href: '/calendar', order: 18 },
  { label: 'Remembrall', glyph: '📖', href: '/remembrall', order: 20 },
  { label: 'The Owlery', glyph: '✉', href: '/owlery', order: 40 },
  { label: "Marauder's Map", glyph: '🗺', href: '/map', order: 60 },
  { label: 'Music', glyph: '♫', href: '/music', order: 61 },
  { label: 'Tasks', glyph: '✅', href: '/tasks', order: 72 },
  { label: 'Groceries', glyph: '🧺', href: '/grocery', order: 74 },
  { label: 'Pensieve', glyph: '🌀', href: '/pensieve', order: 77 },
  { label: 'Family', glyph: '🃏', href: '/family', order: 90 },
];

// With no module answering a season, the house day decides it (shared/christmas.ts seasonForDay).
const EVERYDAY_SEASON = seasonForDay(dayOf(Date.now()));
const BRANDING = {
  houseName: 'The Burrow',
  dailyTitle: 'The Daily Burrow',
  coinName: 'Burrow Koin',
};

const MEMBER_WIDGETS = {
  scriptorium: {
    due: 0,
    mastered: 0,
    studied_today: { reviews: 0, minutes: 0 },
    decks: [],
    verses: 0,
  },
  owlery: { sealed: 0 },
  map: { candles: 0, quiet: true },
  music: { room: null },
  pensieve: { status: 'not_connected', asOf: null, total: 0, dayYears: [], years: [] },
  tasks: { day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), current_part: expect.stringMatching(/^(morning|afternoon|evening)$/), user_id: userId('Nora'), read_aloud: false, items: expect.any(Array) },
  grocery: { needs: 0 },
  calendar: {
    date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    events: [],
    pill: {
      kind: 'unknown',
      label: 'Daddy',
      until: null,
      until_label: null,
      text: 'Not sure about Daddy — not connected',
    },
    synced_at: null,
    stale: true,
    feeds: [
      {
        id: 'family',
        label: 'Family',
        person: null,
        kind: 'house',
        color: null,
        people: [],
        state: 'not_connected',
        account_email: null,
        last_synced_at: null,
        last_error: null,
        stale: true,
      },
      {
        id: 'work',
        label: 'Daddy · work',
        person: { id: '', name: 'Daddy' },
        kind: 'work',
        color: null,
        people: [{ id: '', name: 'Daddy' }],
        state: 'not_connected',
        account_email: null,
        last_synced_at: null,
        last_error: null,
        stale: true,
      },
    ],
  },
};

let tmp: string;
let client: HomeAssistantClient | undefined;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('guest-rbac')}.sqlite`));
  seedUsers(app.db);
  return app;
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

function sessionFor(app: App, id: string, label: string): string {
  const raw = `${rid(label)}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      id,
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'guest-rbac-test',
    );
  return `${COOKIE}=${raw}`;
}

function adminCall(
  app: App,
  cookie: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  return app.fetch(request(`/api/admin${path}`, { ...init, cookie }));
}

function guestState(state: 'on' | 'off'): HAState {
  return {
    entity_id: MAP_ENTITY,
    state,
    attributes: { friendly_name: 'Guest candle' },
    last_changed: '2026-08-05T12:00:00.000Z',
  };
}

async function connectMap(app: App): Promise<void> {
  let state = guestState('on');
  client = new HomeAssistantClient('http://ha.fixture', TOKEN, {
    fetch: (async (input, init) => {
      const outbound = input instanceof Request ? input : new Request(input, init);
      const url = new URL(outbound.url);
      if (url.pathname === '/api/states' && outbound.method === 'GET') {
        return Response.json([state]);
      }
      if (url.pathname === `/api/states/${MAP_ENTITY}` && outbound.method === 'GET') {
        return Response.json(state);
      }
      if (url.pathname === '/api/services/light/toggle' && outbound.method === 'POST') {
        state = guestState(state.state === 'on' ? 'off' : 'on');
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
  app.db.query(
    `INSERT INTO map_entities
       (entity_id, room, floor, x, y, kind, display_name, hidden, updated_at)
     VALUES (?, 'kitchen', 1, 18, 25, 'light', 'Guest candle', 0, ?)`,
  ).run(MAP_ENTITY, '2026-08-05T12:00:00.000Z');
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-guests-rbac-test-'));
});

afterEach(() => {
  configureMapHomeAssistant(null);
  client?.stop();
  client = undefined;
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('guest RBAC and Keeper API', () => {
  test('a map grant is the guest\'s whole visible and callable module surface', async () => {
    const app = freshApp();
    await connectMap(app);
    const keeper = sessionFor(app, userId('Alex'), 'keeper');
    const secret = 'candle-window-42';

    const created = await adminCall(app, keeper, '/people', {
      method: 'POST',
      body: {
        name: 'Nana',
        username: 'nana.guest',
        role: 'guest',
        auth_kind: 'password',
        glyph: '🕯',
        secret,
      },
    });
    expect(created.status).toBe(200);
    const guest = await created.json() as {
      id: string;
      disabled_at: string | null;
      grants: string[];
    };
    expect(guest).toMatchObject({ disabled_at: null, grants: [] });
    expect(JSON.stringify(guest)).not.toContain(secret);

    const granted = await adminCall(app, keeper, `/people/${guest.id}/grants`, {
      method: 'PUT',
      body: { grants: ['map'] },
    });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toMatchObject({ id: guest.id, grants: ['map'] });

    const guestCookie = sessionFor(app, guest.id, 'guest');
    const guestSession = await app.fetch(request('/api/session', { cookie: guestCookie }));
    expect(await guestSession.json()).toEqual({
      user: {
        id: guest.id,
        name: 'Nana',
        glyph: '🕯',
        role: 'guest',
        slug: 'nana',
      },
      nav: [
        { label: 'Home', glyph: '🏠', href: '/', order: 10 },
        { label: "Marauder's Map", glyph: '🗺', href: '/map', order: 60 },
      ],
      season: EVERYDAY_SEASON,
      branding: BRANDING,
      house: { theme: 'wizarding', kids: 'on', pin: 'on' },
    });

    const home = await app.fetch(request('/api/home', { cookie: guestCookie }));
    expect(home.status).toBe(200);
    expect(await home.json()).toEqual({
      nav: [
        { label: 'Home', glyph: '🏠', href: '/', order: 10 },
        { label: "Marauder's Map", glyph: '🗺', href: '/map', order: 60 },
      ],
      widgets: { map: { candles: 0, quiet: true } },
    });

    for (let visit = 0; visit < 2; visit++) {
      const response = await app.fetch(request('/api/m/map/state', { cookie: guestCookie }));
      expect(response.status).toBe(200);
      const state = await response.json() as Record<string, unknown>;
      expect(state).not.toHaveProperty('oathSworn');
      expect((state.floors as unknown[]).length).toBe(2);
      expect((state.devices as unknown[]).length).toBeGreaterThan(0);
    }
    const toggle = await app.fetch(request('/api/m/map/toggle', {
      method: 'POST',
      cookie: guestCookie,
      body: { entity_id: MAP_ENTITY },
    }));
    expect(toggle.status).toBe(200);
    expect(await toggle.json()).toMatchObject({
      ok: true,
      entity: { entity_id: MAP_ENTITY, state: 'off' },
    });

    for (const path of [
      '/api/m/owlery/mailbox',
      '/api/m/scriptorium/queue',
      '/api/admin/people',
    ]) {
      expect((await app.fetch(request(path, { cookie: guestCookie }))).status).toBe(403);
    }

    const people = await app.fetch(request('/api/people', { cookie: guestCookie }));
    expect(people.status).toBe(200);
    const family = await people.json() as { id: string; role: string }[];
    expect(family).toHaveLength(6);
    expect(family.some((person) => person.id === guest.id || person.role === 'guest')).toBe(false);

    const disabled = await adminCall(app, keeper, `/people/${guest.id}/disable`, {
      method: 'POST',
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({
      id: guest.id,
      disabled_at: expect.any(String),
      grants: ['map'],
    });
    expect(await (await app.fetch(request('/api/session', { cookie: guestCookie }))).json()).toEqual({
      user: null,
    });

    const enabled = await adminCall(app, keeper, `/people/${guest.id}/enable`, {
      method: 'POST',
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toMatchObject({
      id: guest.id,
      disabled_at: null,
      grants: ['map'],
    });

    const auditRows = app.db
      .query<{ action: string; target: string; meta: string }, [string]>(
        `SELECT action, target, meta FROM audit_log
          WHERE action LIKE 'admin.%' AND target = ? ORDER BY id`,
      )
      .all(guest.id);
    expect(auditRows).toEqual([
      { action: 'admin.person.create', target: guest.id, meta: expect.any(String) },
      { action: 'admin.grants.set', target: guest.id, meta: '{"grants":["map"]}' },
      { action: 'admin.person.disable', target: guest.id, meta: '{}' },
      { action: 'admin.person.enable', target: guest.id, meta: '{}' },
    ]);
  });

  test('zero grants deny every module and the last active keeper remains reachable', async () => {
    const app = freshApp();
    const keeper = sessionFor(app, userId('Alex'), 'keeper');
    const guest = createUser(app.db, {
      name: 'Zero Guest',
      username: 'zero.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
    });
    const guestCookie = sessionFor(app, guest.id, 'zero-guest');
    expect((await app.fetch(request('/api/m/map/state', { cookie: guestCookie }))).status).toBe(403);

    app.db.query("UPDATE users SET role = 'member' WHERE id = ?").run(userId('Sam'));
    const demote = await adminCall(app, keeper, `/people/${userId('Alex')}`, {
      method: 'PATCH',
      body: { role: 'guest' },
    });
    expect(demote.status).toBe(400);
    const disable = await adminCall(app, keeper, `/people/${userId('Alex')}/disable`, {
      method: 'POST',
    });
    expect(disable.status).toBe(400);
    expect(
      app.db.query<{ role: string; disabled_at: string | null }, [string]>(
        'SELECT role, disabled_at FROM users WHERE id = ?',
      ).get(userId('Alex')),
    ).toEqual({ role: 'admin', disabled_at: null });
  });

  test('a member\'s session and home payloads retain the captured pre-guest shape', async () => {
    const app = freshApp();
    const member = sessionFor(app, userId('Nora'), 'member');

    expect(await (await app.fetch(request('/api/session', { cookie: member }))).json()).toEqual({
      user: {
        id: userId('Nora'),
        name: 'Nora',
        glyph: '🐈',
        role: 'member',
        slug: 'nora',
      },
      nav: MEMBER_NAV,
      season: EVERYDAY_SEASON,
      branding: BRANDING,
      house: { theme: 'wizarding', kids: 'on', pin: 'on' },
    });
    expect(await (await app.fetch(request('/api/home', { cookie: member }))).json()).toEqual({
      nav: MEMBER_NAV,
      widgets: MEMBER_WIDGETS,
    });
    app.db.close();
  });
});
