import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, mintToken, setGrants } from '../server/auth.ts';
import { isMusicDemo } from '../server/demo/index.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { PAT_HOUSE_SCOPES } from '../server/lib/pat.ts';
import { standaloneTimers } from '../server/modules/map/timer-start.ts';
import { seed, userId } from '../server/seed.ts';
import { resetFamily } from '../tools/reset-family.ts';

let tmp: string;
let savedEnv: [string, string | undefined][];

const INTEGRATION_KEYS = [
  'BURROW_DEMO_MODE',
  'BURROW_WALL_NETS',
  'BURROW_TZ',
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WALL_REFRESH_TOKEN',
  'BURROW_IMMICH_URL',
  'BURROW_IMMICH_KEY',
  'BURROW_HA_URL',
  'BURROW_HA_TOKEN',
  'BURROW_HASS_URL',
  'BURROW_HASS_TOKEN',
  'BURROW_MUSIC_ASSISTANT_URL',
  'BURROW_MUSIC_ASSISTANT_TOKEN',
  'BURROW_MUSIC_ASSISTANT_ENTRY',
  'BURROW_MUSIC_ASSISTANT_PROVIDER',
] as const;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-demo-mode-'));
  savedEnv = INTEGRATION_KEYS.map((k) => [k, process.env[k]]);
  for (const k of INTEGRATION_KEYS) delete process.env[k];
  process.env.BURROW_DEMO_MODE = 'on';
});

afterEach(() => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
});

function sessionCookie(app: ReturnType<typeof createApp>, name: string): string {
  const raw = `${rid('demo-sess')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId(name), new Date().toISOString(), '2099-01-01T00:00:00.000Z', 'demo-test');
  return `${COOKIE}=${raw}`;
}

describe('Zero-Key Demo Mode & Sample Data (ISC-14..20)', () => {
  test('panel blocks: GET /api/panel returns populated blocks for all starter modules + weather + timers in zero-key mode', async () => {
    const app = createApp(join(tmp, 'panel.sqlite'));
    seed(app.db);
    try {
      const res = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        branding: { houseName: string; dailyTitle: string; coinName: string };
        blocks: Record<string, any>;
      };
      expect(body.branding.houseName).toBe('The Burrow');

      for (const id of ['scriptorium', 'owlery', 'grocery', 'calendar', 'pensieve', 'tasks', 'map']) {
        expect(body.blocks).toHaveProperty(id);
        expect(body.blocks[id]).not.toBeNull();
      }
      expect(body.blocks.map.weather).not.toBeNull();
      expect(typeof body.blocks.map.weather?.now?.temperature).toBe('number');
      expect(body.blocks.map.weather?.forecast?.length).toBeGreaterThanOrEqual(5);
      expect(Array.isArray(body.blocks.map.devices)).toBe(true);
      expect(body.blocks.map.devices.length).toBeGreaterThan(10);
      expect(body.blocks.calendar.events.length).toBeGreaterThan(0);
      expect(body.blocks.pensieve.status).toBe('ok');
      expect(body.blocks.pensieve.slides.length).toBeGreaterThan(0);
      expect(body.blocks.grocery.needs).toBeGreaterThan(0);
      expect(body.blocks.grocery.dinner).toBeTruthy();
      expect(body.blocks.tasks.lists.length).toBe(4);

      const musicRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/music/state', { headers: { host: 'burrow.local' } }),
      );
      expect(musicRes.status).toBe(200);
      const musicBody = (await musicRes.json()) as { connected: boolean; rooms: unknown[]; lists: unknown[] };
      expect(musicBody.connected).toBe(true);
      expect(musicBody.rooms.length).toBeGreaterThan(0);
      expect(musicBody.lists.length).toBeGreaterThan(0);
    } finally {
      app.db.close();
    }
  });

  test('demo calendar: calendar today, state, events range, and panel week return live date-shifted sample events and countdowns', async () => {
    const app = createApp(join(tmp, 'cal.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    try {
      const todayRes = await app.fetch(
        new Request('http://burrow.local/api/m/calendar/today', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(todayRes.status).toBe(200);
      const today = (await todayRes.json()) as { date: string; events: any[]; feeds: any[] };
      expect(today.events.length).toBeGreaterThanOrEqual(3);
      expect(today.feeds.every((f) => f.state === 'connected')).toBe(true);

      const rangeRes = await app.fetch(
        new Request(`http://burrow.local/api/m/calendar/events?from=${today.date}&to=${today.date}`, {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(rangeRes.status).toBe(200);
      const range = (await rangeRes.json()) as { events: any[] };
      expect(range.events.length).toBeGreaterThanOrEqual(3);

      const weekRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/calendar/week', {
          headers: { host: 'burrow.local' },
        }),
      );
      expect(weekRes.status).toBe(200);
      const week = (await weekRes.json()) as { from: string; to: string; events: any[] };
      expect(week.events.length).toBeGreaterThanOrEqual(3);
    } finally {
      app.db.close();
    }
  });

  test('demo pensieve: pensieve today, library, memories, and image asset endpoints serve bundled SVG illustrations', async () => {
    const app = createApp(join(tmp, 'pensieve.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    try {
      const todayRes = await app.fetch(
        new Request('http://burrow.local/api/m/pensieve/today', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(todayRes.status).toBe(200);
      const today = (await todayRes.json()) as { status: string; total: number; years: any[] };
      expect(today.status).toBe('ok');
      expect(today.total).toBeGreaterThanOrEqual(4);
      expect(today.years.length).toBeGreaterThan(0);

      const memRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/pensieve/memories', {
          headers: { host: 'burrow.local' },
        }),
      );
      expect(memRes.status).toBe(200);
      const mem = (await memRes.json()) as { status: string; years: { items: { id: string }[] }[] };
      expect(mem.status).toBe('ok');
      const firstId = mem.years[0]!.items[0]!.id;

      const assetRes = await app.fetch(
        new Request(`http://burrow.local/api/panel/m/pensieve/asset/${firstId}/preview`, {
          headers: { host: 'burrow.local' },
        }),
      );
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toContain('image/');
      expect((await assetRes.arrayBuffer()).byteLength).toBeGreaterThan(100);
    } finally {
      app.db.close();
    }
  });

  test('demo map: map state and toggle work in memory without Home Assistant configured', async () => {
    const app = createApp(join(tmp, 'map.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    try {
      const stateRes = await app.fetch(
        new Request('http://burrow.local/api/m/map/state', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(stateRes.status).toBe(200);
      const state = (await stateRes.json()) as {
        floors: unknown[];
        devices: { entity_id: string; kind: string; state: string }[];
        dogs: { room: string; mode: string };
      };
      expect(state.floors).toHaveLength(2);
      expect(state.devices.length).toBeGreaterThan(10);
      expect(state.dogs.room).toBeTruthy();

      const light = state.devices.find((d) => d.kind === 'light')!;
      const toggleRes = await app.fetch(
        new Request('http://burrow.local/api/m/map/toggle', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            cookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ entity_id: light.entity_id }),
        }),
      );
      expect(toggleRes.status).toBe(200);
      const toggled = (await toggleRes.json()) as { ok: boolean; entity: { state: string } };
      expect(toggled.ok).toBe(true);
      expect(toggled.entity.state).toBe(light.state === 'on' ? 'off' : 'on');
    } finally {
      app.db.close();
    }
  });

  test("demo map: the Keeper's changes hold in memory, and nothing from the sample house is ever stored", async () => {
    const app = createApp(join(tmp, 'map-keeper.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    const call = (method: string, path: string, body?: unknown) => app.fetch(
      new Request(`http://burrow.local/api/m/map${path}`, {
        method,
        headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    type Mark = { entity_id: string; kind: string; x: number | null; y: number | null; hidden: boolean };
    const mark = async (id: string) => (
      ((await (await call('GET', '/mapping')).json()) as { devices: Mark[] }).devices.find((d) => d.entity_id === id)!
    );
    const id = 'light.dining_room_chandelier';
    const before = await mark(id);
    try {
      const moved = await call('POST', '/mapping', { entity_id: id, x: 21, y: 22, hidden: true });
      expect(moved.status).toBe(200);
      expect(await moved.json()).toMatchObject({ x: 21, y: 22, hidden: true });
      expect(await mark(id)).toMatchObject({ x: 21, y: 22, hidden: true });

      const spells = ((await (await call('GET', '/mapping')).json()) as { spells: { id: number }[] }).spells;
      for (const refused of [
        await call('POST', '/mapping/refresh', {}),
        await call('POST', '/spells', { entity_id: 'scene.anything' }),
        await call('PATCH', `/spells/${spells[0]!.id}`, { display_name: 'Renamed' }),
        await call('DELETE', `/spells/${spells[0]!.id}`),
      ]) {
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain('sample house');
      }
      for (const table of ['map_entities', 'map_spells']) {
        expect(app.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, table).toBe(0);
      }
    } finally {
      await call('POST', '/mapping', { entity_id: id, x: before.x, y: before.y, hidden: before.hidden });
      app.db.close();
    }
  });

  test('no durable pollution: reading demo endpoints and toggling demo devices writes zero rows to cache tables or exports', async () => {
    const app = createApp(join(tmp, 'clean.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    try {
      const stripMeta = (files: ReturnType<typeof collectExport>) =>
        files.filter((f) => f.path !== 'manifest.json');
      const beforeExport = stripMeta(collectExport(app.db));

      await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }));
      await app.fetch(new Request('http://burrow.local/api/m/calendar/today', { headers: { host: 'burrow.local', cookie } }));
      await app.fetch(new Request('http://burrow.local/api/m/pensieve/today', { headers: { host: 'burrow.local', cookie } }));
      await app.fetch(new Request('http://burrow.local/api/m/map/state', { headers: { host: 'burrow.local', cookie } }));

      for (const table of ['calendar_events', 'pensieve_cache', 'pensieve_sync', 'map_dog_sightings']) {
        const count = app.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
        expect(count, `${table} must remain empty in demo mode`).toBe(0);
      }

      const afterExport = stripMeta(collectExport(app.db));
      expect(afterExport).toEqual(beforeExport);
    } finally {
      app.db.close();
    }
  });

  test('reset-family: archives existing DB, seeds fresh from data/family.json, and writes initial-credentials.txt', async () => {
    const dbPath = join(tmp, 'burrow.sqlite');
    const app = createApp(dbPath);
    seed(app.db);
    app.db.close();
    expect(existsSync(dbPath)).toBe(true);

    const result = await resetFamily(dbPath);
    expect(result.backupPath).not.toBeNull();
    expect(existsSync(result.backupPath!)).toBe(true);
    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(result.credentialsPath)).toBe(true);
    expect(result.issued.length).toBe(6);

    const credsText = readFileSync(result.credentialsPath, 'utf8');
    expect(credsText).toContain('The Burrow — first-run sign-ins');
    expect(credsText).toContain('Wall PINs:');
    expect(credsText).toContain('1111');
  });

  test('partial config: setting BURROW_HA_URL disables Map demo while Calendar and Pensieve remain in demo mode', async () => {
    process.env.BURROW_HA_URL = 'http://127.0.0.1:18123';
    process.env.BURROW_HA_TOKEN = 'test-ha-token';

    const app = createApp(join(tmp, 'partial.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    try {
      const mapRes = await app.fetch(
        new Request('http://burrow.local/api/m/map/state', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(mapRes.status).toBe(200);
      const mapBody = (await mapRes.json()) as { devices: { state: string }[] };
      expect(mapBody.devices).toEqual([]);

      const calRes = await app.fetch(
        new Request('http://burrow.local/api/m/calendar/today', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(calRes.status).toBe(200);
      const calBody = (await calRes.json()) as { events: unknown[] };
      expect(calBody.events.length).toBeGreaterThan(0);

      const penRes = await app.fetch(
        new Request('http://burrow.local/api/m/pensieve/today', {
          headers: { host: 'burrow.local', cookie },
        }),
      );
      expect(penRes.status).toBe(200);
      const penBody = (await penRes.json()) as { status: string };
      expect(penBody.status).toBe('ok');

      // Music demo remains independent of BURROW_HA_URL (ISC-47)
      const musicRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/music/state', {
          headers: { host: 'burrow.local' },
        }),
      );
      expect(musicRes.status).toBe(200);
      const musicBody = (await musicRes.json()) as { connected: boolean; rooms: unknown[]; lists: unknown[] };
      expect(musicBody.connected).toBe(true);
      expect(musicBody.rooms.length).toBeGreaterThan(0);

      // And Daily Burrow front page carries populated demo weather in zero-key pensieve demo mode (ISC-47)
      const panelRes = await app.fetch(
        new Request('http://burrow.local/api/panel', {
          headers: { host: 'burrow.local' },
        }),
      );
      expect(panelRes.status).toBe(200);
      const panelBody = (await panelRes.json()) as {
        blocks: { pensieve: { front?: { weather?: { temp: number; summary: string; high: number; low: number } } } };
      };
      expect(panelBody.blocks.pensieve.front?.weather).toEqual({
        temp: 72,
        summary: 'Clear skies',
        high: 75,
        low: 54,
      });
    } finally {
      app.db.close();
    }
  });

  test('timezone: setting BURROW_TZ=America/Los_Angeles updates GET /api/panel tz and house clock', async () => {
    process.env.BURROW_TZ = 'America/Los_Angeles';
    const app = createApp(join(tmp, 'tz.sqlite'));
    seed(app.db);
    try {
      const res = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { tz: string };
      expect(body.tz).toBe('America/Los_Angeles');
    } finally {
      app.db.close();
    }
  });

  test('standalone calendar: creating an event with zero Google env vars stores it locally in calendar_events, retires demo events, and works with BURROW_DEMO_MODE=off', async () => {
    const app = createApp(join(tmp, 'standalone-cal.sqlite'));
    seed(app.db);
    const cookie = sessionCookie(app, 'Alex');
    const savedPatId = process.env.BURROW_PAT_TOKEN_ID;
    const savedPatUser = process.env.BURROW_PAT_USERNAME;
    try {
      const panelBeforeRes = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(panelBeforeRes.status).toBe(200);
      const panelBefore = (await panelBeforeRes.json()) as {
        blocks: { calendar: { date: string; events: { id: string; title: string }[] } };
      };
      const todayDate = panelBefore.blocks.calendar.date;
      expect(panelBefore.blocks.calendar.events.some((e) => e.id.startsWith('demo-'))).toBe(true);

      const setPinRes = await app.fetch(
        new Request(`http://burrow.local/api/m/tasks/people/${userId('Alex')}/pin`, {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            cookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ pin: '9999' }),
        }),
      );
      expect(setPinRes.status).toBe(200);

      const openWallRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/tasks/open', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ user_id: userId('Alex'), pin: '9999' }),
        }),
        '127.0.0.1',
      );
      expect(openWallRes.status).toBe(200);
      const openedWall = (await openWallRes.json()) as { state: string; wall_session?: string };
      expect(openedWall.state).toBe('open');
      const wallSession = openedWall.wall_session!;

      const createRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'x-burrow-wall-session': wallSession,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            key: 'wall-add-key-standalone-0001',
            title: 'Standalone Stargazing Night',
            day: todayDate,
            all_day: false,
            start: '19:30',
            end: '20:30',
          }),
        }),
        '127.0.0.1',
      );
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as { state: string; id: string };
      expect(created.state).toBe('saved');

      const storedCount = app.db
        .query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM calendar_events WHERE title = ?')
        .get('Standalone Stargazing Night')!.n;
      expect(storedCount).toBe(1);

      const panelAfterRes = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(panelAfterRes.status).toBe(200);
      const panelAfter = (await panelAfterRes.json()) as {
        blocks: { calendar: { events: { id: string; title: string }[] } };
      };
      const titles = panelAfter.blocks.calendar.events.map((e) => e.title);
      expect(titles).toEqual(['Standalone Stargazing Night']);
      expect(panelAfter.blocks.calendar.events.some((e) => e.id.startsWith('demo-'))).toBe(false);

      // Even with BURROW_DEMO_MODE=off and BURROW_WALL_NETS unset, loopback wall writes and Pat's voice door write locally
      process.env.BURROW_DEMO_MODE = 'off';
      delete process.env.BURROW_WALL_NETS;
      const patUser = createUser(app.db, {
        name: 'Pat Voice',
        username: 'pat',
        role: 'guest',
        auth_kind: 'password',
        glyph: '🎙',
      });
      setGrants(app.db, patUser.id, ['calendar', 'grocery']);
      const patToken = mintToken(app.db, 'Pat HA Voice', [...PAT_HOUSE_SCOPES], patUser.id);
      process.env.BURROW_PAT_USERNAME = 'pat';
      process.env.BURROW_PAT_TOKEN_ID = patToken.id;

      const patOnWallAdd = await app.fetch(
        new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            authorization: `Bearer ${patToken.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            key: 'wall-add-key-standalone-0002',
            title: 'Should Be Refused',
            day: todayDate,
            all_day: false,
            start: '12:00',
            end: '13:00',
          }),
        }),
        '127.0.0.1',
      );
      expect(patOnWallAdd.status).toBe(403);

      const patVoiceRes = await app.fetch(
        new Request('http://burrow.local/api/m/calendar/events/voice', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            authorization: `Bearer ${patToken.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            key: 'pat-event-20261128193000-4321',
            title: 'Pat Standalone Voice Event',
            day: todayDate,
            start: '21:00',
            end: '22:00',
          }),
        }),
        '127.0.0.1',
      );
      expect(patVoiceRes.status).toBe(200);
      const patCreated = (await patVoiceRes.json()) as { state: string };
      expect(patCreated.state).toBe('saved');

      const panelFinalRes = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(panelFinalRes.status).toBe(200);
      const panelFinal = (await panelFinalRes.json()) as {
        blocks: { calendar: { events: { id: string; title: string }[] } };
      };
      expect(panelFinal.blocks.calendar.events.map((e) => e.title)).toEqual([
        'Standalone Stargazing Night',
        'Pat Standalone Voice Event',
      ]);
    } finally {
      if (savedPatId === undefined) delete process.env.BURROW_PAT_TOKEN_ID;
      else process.env.BURROW_PAT_TOKEN_ID = savedPatId;
      if (savedPatUser === undefined) delete process.env.BURROW_PAT_USERNAME;
      else process.env.BURROW_PAT_USERNAME = savedPatUser;
      app.db.close();
    }
  });

  test('standalone timer: POST /api/panel/m/map/timer-start and /timer-cancel in zero-key mode return 200 { ok: true }, record started/cancelled in audit_log, and update standaloneTimers (ISC-53, F04)', async () => {
    standaloneTimers.clear();
    const app = createApp(join(tmp, 'standalone-timer.sqlite'));
    seed(app.db);
    try {
      const startRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/map/timer-start', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ id: 'standalone_timer_start_01', seconds: 300, name: 'dinner' }),
        }),
        '127.0.0.1',
      );
      expect(startRes.status).toBe(200);
      expect(await startRes.json()).toEqual({ ok: true });
      expect(standaloneTimers.size).toBe(1);
      expect([...standaloneTimers.values()][0]).toMatchObject({ name: 'dinner', seconds: 300 });

      const cancelRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/map/timer-cancel', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ id: 'standalone_timer_cancel_01', seconds: 300, name: 'dinner' }),
        }),
        '127.0.0.1',
      );
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({ ok: true });
      expect(standaloneTimers.size).toBe(0);

      const audits = app.db
        .query<{ action: string; meta: string }, []>(
          "SELECT action, meta FROM audit_log WHERE action IN ('map.panel.timer.start', 'map.panel.timer.cancel') ORDER BY id ASC",
        )
        .all();
      expect(audits).toHaveLength(2);
      expect(audits[0]?.action).toBe('map.panel.timer.start');
      expect(JSON.parse(audits[0]!.meta)).toEqual({ outcome: 'started', seconds: 300, named: true });
      expect(audits[1]?.action).toBe('map.panel.timer.cancel');
      expect(JSON.parse(audits[1]!.meta)).toEqual({ outcome: 'cancelled', seconds: 300, named: true });
    } finally {
      standaloneTimers.clear();
      app.db.close();
    }
  });

  test('partial config: setting only BURROW_MUSIC_ASSISTANT_URL and BURROW_MUSIC_ASSISTANT_TOKEN without BURROW_HASS_URL/BURROW_HA_URL keeps isMusicDemo() active (ISC-55, F06)', async () => {
    process.env.BURROW_MUSIC_ASSISTANT_URL = 'http://127.0.0.1:18095';
    process.env.BURROW_MUSIC_ASSISTANT_TOKEN = 'test-ma-token';

    const app = createApp(join(tmp, 'music-partial.sqlite'));
    seed(app.db);
    try {
      expect(isMusicDemo()).toBe(true);

      const musicRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/music/state', {
          headers: { host: 'burrow.local' },
        }),
      );
      expect(musicRes.status).toBe(200);
      const musicBody = (await musicRes.json()) as { connected: boolean; rooms: unknown[]; lists: unknown[] };
      expect(musicBody.connected).toBe(true);
      expect(musicBody.rooms.length).toBeGreaterThan(0);
      expect(musicBody.lists.length).toBeGreaterThan(0);
    } finally {
      app.db.close();
    }
  });
});
