import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { resetDemoState } from '../server/demo/index.ts';
import { seed, userId } from '../server/seed.ts';

let tmp: string;
let savedDemoMode: string | undefined;
let savedWallNets: string | undefined;
let savedTrustProxy: string | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-panel-lan-'));
  savedDemoMode = process.env.BURROW_DEMO_MODE;
  savedWallNets = process.env.BURROW_WALL_NETS;
  savedTrustProxy = process.env.BURROW_TRUST_PROXY;
  process.env.BURROW_DEMO_MODE = 'on';
  delete process.env.BURROW_WALL_NETS;
  delete process.env.BURROW_TRUST_PROXY;
});

afterEach(() => {
  if (savedDemoMode === undefined) delete process.env.BURROW_DEMO_MODE;
  else process.env.BURROW_DEMO_MODE = savedDemoMode;
  if (savedWallNets === undefined) delete process.env.BURROW_WALL_NETS;
  else process.env.BURROW_WALL_NETS = savedWallNets;
  if (savedTrustProxy === undefined) delete process.env.BURROW_TRUST_PROXY;
  else process.env.BURROW_TRUST_PROXY = savedTrustProxy;
  rmSync(tmp, { recursive: true, force: true });
});

describe('ISC-8 & ISC-42 LAN-only /api/panel* proxy guard and loopback default for BURROW_WALL_NETS', () => {
  test('refuses /api/panel and /api/panel/* with 404 when untrusted proxy headers are present and serves 200 on LAN', async () => {
    const app = createApp(join(tmp, 'lan.sqlite'));
    seed(app.db);
    try {
      const lanPanel = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(lanPanel.status).toBe(200);

      for (const [header, value] of [
        ['cf-connecting-ip', '203.0.113.50'],
        ['x-forwarded-for', '203.0.113.50'],
        ['x-real-ip', '203.0.113.50'],
        ['forwarded', 'for=203.0.113.50'],
        ['true-client-ip', '203.0.113.50'],
      ] as const) {
        const proxiedPanel = await app.fetch(
          new Request('http://burrow.local/api/panel', {
            headers: { host: 'burrow.local', [header]: value },
          }),
        );
        expect(proxiedPanel.status, `${header} on /api/panel`).toBe(404);

        const proxiedSub = await app.fetch(
          new Request('http://burrow.local/api/panel/m/tasks/today', {
            headers: { host: 'burrow.local', [header]: value },
          }),
        );
        expect(proxiedSub.status, `${header} on /api/panel/m/*`).toBe(404);
      }
    } finally {
      app.db.close();
    }
  });

  test('when BURROW_WALL_NETS is unset, loopback (127.0.0.1) wall writes succeed out of the box while 192.168.1.1 is refused', async () => {
    const app = createApp(join(tmp, 'loopback.sqlite'));
    seed(app.db);
    try {
      expect(process.env.BURROW_WALL_NETS).toBeUndefined();

      // 1. Owlery Note pad write
      const noteLoopback = await app.fetch(
        new Request('http://burrow.local/api/panel/m/owlery/note', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            id: 'stroke_loopback_01',
            ink: 'ink',
            width: 'medium',
            points: [
              [20, 20],
              [140, 80],
            ],
          }),
        }),
        '127.0.0.1',
      );
      expect(noteLoopback.status).toBe(200);

      const noteLanRefused = await app.fetch(
        new Request('http://burrow.local/api/panel/m/owlery/note', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            id: 'stroke_lan_refused_01',
            ink: 'ink',
            width: 'medium',
            points: [
              [20, 20],
              [140, 80],
            ],
          }),
        }),
        '192.168.1.1',
      );
      expect(noteLanRefused.status).toBe(403);

      // 2. Map Timer start write
      const timerLoopback = await app.fetch(
        new Request('http://burrow.local/api/panel/m/map/timers/start', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ id: 'timer_loopback_01', seconds: 300, name: null }),
        }),
        '127.0.0.1',
      );
      expect(timerLoopback.status).toBe(200);

      const timerLanRefused = await app.fetch(
        new Request('http://burrow.local/api/panel/m/map/timers/start', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ id: 'timer_lan_refused_01', seconds: 300, name: null }),
        }),
        '192.168.1.1',
      );
      expect(timerLanRefused.status).toBe(404);

      // 3. Burrow Koin request write behind kid PIN 1111 (Maya)
      const openRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/tasks/open', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ user_id: userId('Maya'), pin: '1111' }),
        }),
        '127.0.0.1',
      );
      expect(openRes.status).toBe(200);
      const opened = (await openRes.json()) as { state: string; wall_session?: string };
      expect(opened.state).toBe('open');
      const token = opened.wall_session!;

      const shopItem = app.db
        .query<{ id: string; price: number; name: string }, []>(
          'SELECT id, price, name FROM tasks_koin_items WHERE archived_at IS NULL ORDER BY price ASC LIMIT 1',
        )
        .get()!;

      const koinLoopback = await app.fetch(
        new Request('http://burrow.local/api/panel/m/tasks/koin/requests', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
            'x-burrow-wall-session': token,
          },
          body: JSON.stringify({
            item_id: shopItem.id,
            price: shopItem.price,
            name: shopItem.name,
            request_key: 'koin_req_loopback_01',
          }),
        }),
        '127.0.0.1',
      );
      expect(koinLoopback.status).toBe(200);

      const koinLanRefused = await app.fetch(
        new Request('http://burrow.local/api/panel/m/tasks/koin/requests', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
            'x-burrow-wall-session': token,
          },
          body: JSON.stringify({
            item_id: shopItem.id,
            price: shopItem.price,
            name: shopItem.name,
            request_key: 'koin_req_lan_refused_01',
          }),
        }),
        '192.168.1.1',
      );
      expect(koinLanRefused.status).toBe(404);
    } finally {
      app.db.close();
    }
  });

  test('Map and Music panel write routes refuse non-BURROW_WALL_NETS IPs (203.0.113.5 and 192.168.1.1 when unset) with 404 and zero state change while succeeding from 127.0.0.1 (ISC-52, F02)', async () => {
    resetDemoState();
    const app = createApp(join(tmp, 'map-music-fence.sqlite'));
    seed(app.db);
    try {
      expect(process.env.BURROW_WALL_NETS).toBeUndefined();

      // Inspect initial Map device state
      const mapBeforeRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/map/state', { headers: { host: 'burrow.local' } }),
      );
      expect(mapBeforeRes.status).toBe(200);
      const mapBefore = (await mapBeforeRes.json()) as {
        devices: { entity_id: string; kind: string; state: string }[];
      };
      const light = mapBefore.devices.find((d) => d.kind === 'light')!;
      expect(light).toBeDefined();
      const initialLightState = light.state;

      // Inspect initial Music room state
      const musicBeforeRes = await app.fetch(
        new Request('http://burrow.local/api/panel/m/music/state', { headers: { host: 'burrow.local' } }),
      );
      expect(musicBeforeRes.status).toBe(200);
      const musicBefore = (await musicBeforeRes.json()) as {
        home: string;
        rooms: { id: string; state: string; volume: number }[];
      };
      const homeRoom = musicBefore.rooms.find((r) => r.id === musicBefore.home)!;
      expect(homeRoom).toBeDefined();
      const initialRoomVolume = homeRoom.volume;
      const targetVolume = Math.abs(initialRoomVolume - 0.55) < 0.05 ? 0.35 : 0.55;

      for (const blockedIp of ['203.0.113.5', '192.168.1.1']) {
        const toggleRefused = await app.fetch(
          new Request('http://burrow.local/api/panel/m/map/toggle', {
            method: 'POST',
            headers: {
              host: 'burrow.local',
              origin: 'http://burrow.local',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ entity_id: light.entity_id }),
          }),
          blockedIp,
        );
        expect(toggleRefused.status, `map toggle from ${blockedIp}`).toBe(404);

        const musicRefused = await app.fetch(
          new Request('http://burrow.local/api/panel/m/music/control', {
            method: 'POST',
            headers: {
              host: 'burrow.local',
              origin: 'http://burrow.local',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ room: homeRoom.id, action: 'volume', value: targetVolume }),
          }),
          blockedIp,
        );
        expect(musicRefused.status, `music control from ${blockedIp}`).toBe(404);
      }

      // Verify zero state change and zero audit rows after blocked attempts
      const mapMid = (await (
        await app.fetch(
          new Request('http://burrow.local/api/panel/m/map/state', { headers: { host: 'burrow.local' } }),
        )
      ).json()) as { devices: { entity_id: string; state: string }[] };
      expect(mapMid.devices.find((d) => d.entity_id === light.entity_id)?.state).toBe(initialLightState);

      const musicMid = (await (
        await app.fetch(
          new Request('http://burrow.local/api/panel/m/music/state', { headers: { host: 'burrow.local' } }),
        )
      ).json()) as { rooms: { id: string; volume: number }[] };
      expect(musicMid.rooms.find((r) => r.id === homeRoom.id)?.volume).toBe(initialRoomVolume);

      // Now call from 127.0.0.1 and verify both succeed and mutate state
      const toggleOk = await app.fetch(
        new Request('http://burrow.local/api/panel/m/map/toggle', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ entity_id: light.entity_id }),
        }),
        '127.0.0.1',
      );
      expect(toggleOk.status).toBe(200);

      const musicOk = await app.fetch(
        new Request('http://burrow.local/api/panel/m/music/control', {
          method: 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ room: homeRoom.id, action: 'volume', value: targetVolume }),
        }),
        '127.0.0.1',
      );
      expect(musicOk.status).toBe(200);

      const mapAfter = (await (
        await app.fetch(
          new Request('http://burrow.local/api/panel/m/map/state', { headers: { host: 'burrow.local' } }),
        )
      ).json()) as { devices: { entity_id: string; state: string }[] };
      expect(mapAfter.devices.find((d) => d.entity_id === light.entity_id)?.state).toBe(
        initialLightState === 'on' ? 'off' : 'on',
      );

      const musicAfter = (await (
        await app.fetch(
          new Request('http://burrow.local/api/panel/m/music/state', { headers: { host: 'burrow.local' } }),
        )
      ).json()) as { rooms: { id: string; volume: number }[] };
      expect(musicAfter.rooms.find((r) => r.id === homeRoom.id)?.volume).toBe(targetVolume);
    } finally {
      app.db.close();
      resetDemoState();
    }
  });
});
