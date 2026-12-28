import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { HomeAssistantClient, configureHomeAssistant } from '../server/ha.ts';
import { sha256 } from '../server/lib/ids.ts';
import { referencedMedia } from '../server/media.ts';
import { allMigrations } from '../server/modules/index.ts';
import { roomSpots } from '../server/modules/map/floor-plan.ts';
import { countOf, restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import type { MapLiveState, MapMapping } from '../client/src/api.ts';

const AT = '2026-12-22T12:00:00.000Z';
type App = ReturnType<typeof createApp>;
let app: App;
let tmp: string;
let client: HomeAssistantClient | undefined;

/** A real PNG of one grey, so its bytes differ by size and shade. */
function png(width: number, height: number, shade = 0): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

const STATES = [
  ['light.desk', { friendly_name: 'Desk lamp' }],
  ['light.shelf', { friendly_name: 'Shelf light' }],
  ['light.office_ceiling', { friendly_name: 'Office ceiling' }],
  ['sensor.office_temp', { friendly_name: 'Office temp', device_class: 'temperature' }],
  ['lock.front', { friendly_name: 'Front lock' }],
  ['light.kitchen', { friendly_name: 'Kitchen light' }],
].map(([entity_id, attributes]) => ({ entity_id, state: 'on', attributes, last_changed: AT, last_updated: AT }));

const REGISTRIES: Record<string, unknown> = {
  'config/area_registry/list': [
    { area_id: 'office', name: 'Office' }, { area_id: 'kitchen', name: 'Kitchen' }, { area_id: 'attic', name: 'Attic' },
  ],
  'config/entity_registry/list_for_display': { entities: [
    { ei: 'light.desk', ai: 'office' },
    { ei: 'light.shelf', di: 'hub' },
    { ei: 'light.office_ceiling', di: 'child' },
    { ei: 'sensor.office_temp', ai: 'office' },
    { ei: 'lock.front', ai: 'office' },
    // Its own area outranks its device's.
    { ei: 'light.kitchen', ai: 'kitchen', di: 'hub' },
  ] },
  'config/device_registry/list': [
    { id: 'hub', area_id: 'office' },
    { id: 'child', area_id: null, parent_device_id: 'hub' },
  ],
};

async function connectHouse(answers = true, states: unknown = STATES): Promise<void> {
  class Socket {
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onopen = null; onerror = null; onclose = null;
    constructor() { queueMicrotask(() => this.emit({ type: 'auth_required' })); }
    emit(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
    send(raw: string) {
      const message = JSON.parse(raw);
      queueMicrotask(() => {
        if (message.type === 'auth') this.emit({ type: 'auth_ok' });
        else this.emit({ id: message.id, type: 'result', success: answers || !message.type.startsWith('config/'), result: REGISTRIES[message.type] ?? null });
      });
    }
    close() { this.readyState = 3; }
  }
  client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-only', {
    WebSocket: Socket as unknown as typeof WebSocket,
    setInterval: () => 1, clearInterval: () => {},
    fetch: (async () => Response.json(states)) as unknown as typeof fetch,
  });
  await client.start();
  configureHomeAssistant(client);
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-floor-plan-'));
  app = createApp(join(tmp, 'house.sqlite'));
  seedUsers(app.db);
});

afterEach(() => {
  configureHomeAssistant(null);
  client?.stop();
  client = undefined;
  app.db.close();
  rmSync(tmp, { recursive: true, force: true });
});

function cookie(name = 'Alex'): string {
  const raw = crypto.randomUUID();
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
    .run(sha256(raw), userId(name), AT, '2099-01-01T00:00:00.000Z');
  return `${COOKIE}=${raw}`;
}

function send(path: string, { method = 'GET', body, as = 'Alex' }: { method?: string; body?: unknown; as?: string | null } = {}) {
  const form = body instanceof FormData;
  return app.fetch(new Request(`http://burrow.local${path}`, {
    method,
    headers: {
      host: 'burrow.local', origin: 'http://burrow.local',
      ...(as === null ? {} : { cookie: cookie(as) }),
      ...(body === undefined || form ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  }));
}

async function ok<T>(response: Promise<Response>): Promise<T> {
  const answer = await response;
  const body = await answer.json();
  expect(`${answer.status} ${answer.status === 200 ? '' : JSON.stringify(body)}`).toBe('200 ');
  return body as T;
}

function upload(floor: number, { picture = png(30, 20, 200), ink = png(64, 64, floor), as = 'Alex' }: { picture?: Uint8Array<ArrayBuffer>; ink?: Uint8Array<ArrayBuffer>; as?: string } = {}) {
  const form = new FormData();
  form.append('picture', new File([picture], 'plan.png', { type: 'image/png' }));
  form.append('ink', new File([ink], 'ink.png', { type: 'image/png' }));
  return send(`/api/m/map/plan/pictures/${floor}`, { method: 'POST', body: form, as });
}

type Saved = { room: string; placed: number; kept: number; mapping: MapMapping };
const OFFICE = { floor: 1, label: 'Office', x: 150, y: 150, w: 300, h: 240, ha_area: null as string | null };
const addRoom = (room: Partial<typeof OFFICE> = {}) => ok<Saved>(send('/api/m/map/plan/rooms', { method: 'POST', body: { ...OFFICE, ...room } }));
const liveState = () => ok<MapLiveState>(send('/api/m/map/state'));

function seedDevice(id: string, room: string | null, x: number | null = 20, y: number | null = 20, placedBy: string | null = null) {
  app.db.query(
    `INSERT INTO map_entities (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, room_x, room_y)
     VALUES (?, ?, ?, ?, ?, 'light', ?, 0, ?, ?, 40, 40)`,
  ).run(id, room, room === null ? null : 1, x, y, id, placedBy, AT);
}

describe('uploading a floor plan', () => {
  test('replaces the house pack with the uploaded rooms, and taking it off brings the pack back', async () => {
    await connectHouse();
    seedDevice('light.desk', 'kitchen');
    const before = await liveState();
    expect(before.housePlan).toBeUndefined();
    expect(before.devices.map((device) => device.room)).toEqual(['kitchen']);

    const mapping = await ok<MapMapping>(upload(1));
    expect(mapping.floors.map(({ rooms }) => rooms)).toEqual([[], []]);
    expect(mapping.planPictures).toEqual([{ floor: 1, url: expect.stringMatching(/^\/api\/media\/[0-9a-f]{64}$/) }]);
    expect(mapping.devices[0]).toMatchObject({ room: null, floor: null, x: null, y: null });
    expect((await liveState()).devices).toEqual([]);

    const { room, mapping: withRoom } = await addRoom();
    expect(withRoom.floors[0]!.rooms).toEqual([{ id: room, label: 'Office', cx: expect.closeTo(28.12, 1), cy: expect.closeTo(25.3, 1) }]);
    expect(withRoom.roomArt[room]).toMatchObject({ crop: { x: 150, y: 150, w: 300, h: 240 }, wholeFloor: true });
    const after = await liveState();
    expect(after.housePlan).toEqual({ 1: expect.stringContaining('/api/media/'), 2: null });

    await ok(send('/api/m/map/plan/pictures/1', { method: 'DELETE' }));
    const back = await liveState();
    expect(back.housePlan).toBeUndefined();
    expect(back.floors).toEqual(before.floors);
    expect(back.devices).toEqual(before.devices);

    // The boxes wait for the next picture.
    expect((await ok<MapMapping>(upload(1))).planRooms).toHaveLength(1);
  });

  test('refuses what is not a picture and stores nothing', async () => {
    const media = () => app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM media').get()!.n;
    const text = new TextEncoder().encode('<svg onload="alert(1)"/> not a picture at all');
    for (const files of [{ picture: text }, { ink: text }, { ink: png(64, 40) }]) {
      expect((await upload(1, files)).status).toBe(400);
    }
    expect((await upload(3)).status).toBe(400);
    expect((await send('/api/m/map/plan/pictures/1', { method: 'POST', body: new FormData() })).status).toBe(400);
    expect(media()).toBe(0);
    expect(app.db.query('SELECT * FROM map_plans').all()).toEqual([]);
  });

  test('is a parent job, is audited, and its files are kept by the sweep', async () => {
    expect((await upload(1, { as: 'Nora' })).status).toBe(403);
    await ok(upload(1));
    expect(app.db.query("SELECT action, target FROM audit_log WHERE action = 'map.plan.picture'").all())
      .toEqual([{ action: 'map.plan.picture', target: '1' }]);
    expect(referencedMedia(app.db, [{ id: 'map' }])).toHaveLength(2);
  });

  test('the wall reads the ink without a login, and never the untouched picture', async () => {
    const mapping = await ok<MapMapping>(upload(1));
    const panel = await ok<MapLiveState>(send('/api/panel/m/map/state', { as: null }));
    const ink = panel.housePlan![1]!;
    expect(ink).toMatch(/^\/api\/panel\/m\/map\/plan\/[0-9a-f]{64}$/);
    const picture = await send(ink, { as: null });
    expect([picture.status, picture.headers.get('content-type')]).toEqual([200, 'image/png']);
    const original = mapping.planPictures![0]!.url;
    expect((await send(original.replace('/api/media/', '/api/panel/m/map/plan/'), { as: null })).status).toBe(404);
    expect((await send(original, { as: null })).status).toBe(401);
    expect((await send(original)).status).toBe(200);
  });

  test('the wall shows the house, its plan and its cameras only to the wall\'s own networks', async () => {
    await ok(upload(1));
    const { room } = await addRoom({ label: 'Secret Study' });
    seedDevice('camera.nursery', room);
    app.db.query("UPDATE map_entities SET kind = 'camera' WHERE entity_id = 'camera.nursery'").run();
    const ink = (await ok<MapLiveState>(send('/api/panel/m/map/state', { as: null }))).housePlan![1]!;
    const from = (address: string, path: string) => app.fetch(
      new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), address,
    );
    const status = async (address: string, path: string) => (await from(address, path)).status;
    const before = process.env.BURROW_WALL_NETS;
    try {
      process.env.BURROW_WALL_NETS = '192.168.1.60';
      const wall = '192.168.1.60';
      expect(await status(wall, ink)).toBe(200);
      expect(await (await from(wall, '/api/panel/m/map/state')).text()).toContain('Secret Study');
      expect(await (await from(wall, '/api/panel')).text()).toContain('Secret Study');
      // With no Home Assistant the wall's snapshot fails later than the address check, with its own answer.
      expect(await status(wall, '/api/panel/m/map/snapshot/camera.nursery')).not.toBe(404);
      for (const other of ['192.168.1.61', '203.0.113.9']) {
        expect(await status(other, ink)).toBe(404);
        expect(await status(other, '/api/panel/m/map/snapshot/camera.nursery')).toBe(404);
        const map = await (await from(other, '/api/panel/m/map/state')).json();
        expect(map).toMatchObject({ closed: true, devices: [], spells: [], housePlan: { 1: null, 2: null } });
        const whole = await from(other, '/api/panel');
        expect(whole.status).toBe(200);
        const text = await whole.text();
        for (const secret of ['Secret Study', 'camera.nursery', ink]) {
          expect(JSON.stringify(map)).not.toContain(secret);
          expect(text).not.toContain(secret);
        }
      }
      delete process.env.BURROW_WALL_NETS;
      expect([await status('127.0.0.1', ink), await status(wall, ink)]).toEqual([200, 404]);
      process.env.BURROW_WALL_NETS = '127.0.0.1,::1,private';       // docker-compose.yml's default
      expect([await status('172.17.0.1', ink), await status(wall, ink), await status('203.0.113.9', ink)]).toEqual([200, 200, 404]);
    } finally {
      if (before === undefined) delete process.env.BURROW_WALL_NETS;
      else process.env.BURROW_WALL_NETS = before;
    }
  });

  test('a refused screen still lets the house remember the dogs, and is not told where they are', async () => {
    await connectHouse(true, [...STATES, { entity_id: 'sensor.dining_dog_active_count', state: '2', attributes: {}, last_changed: AT, last_updated: AT }]);
    for (const path of ['/api/panel/m/map/state', '/api/panel']) {
      app.db.query('DELETE FROM map_dog_sightings').run();
      const answer = await app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), '203.0.113.9');
      const body = await answer.json() as { blocks?: { map: MapLiveState } } & MapLiveState;
      expect((body.blocks?.map ?? body).dogs).toEqual({ room: '', at: null, mode: 'den' });
      expect(app.db.query('SELECT room FROM map_dog_sightings').all(), path).toEqual([{ room: 'dining' }]);
    }
  });

  test('a picture replaced or taken away leaves no media row the export would miss', async () => {
    const rows = () => app.db.query<{ id: string }, []>('SELECT id FROM media ORDER BY id').all().map(({ id }) => id);
    const kept = () => referencedMedia(app.db, [{ id: 'map' }]).toSorted();
    await ok(upload(1));
    await ok(upload(2, { ink: png(64, 64, 1) }));                    // shares both files with the first floor
    expect(rows()).toHaveLength(2);
    await ok(upload(1, { picture: png(31, 20, 90), ink: png(65, 65, 7) }));
    expect(rows()).toHaveLength(4);
    expect(rows()).toEqual(kept());
    await ok(send('/api/m/map/plan/pictures/2', { method: 'DELETE' }));
    expect(rows()).toHaveLength(2);
    expect(rows()).toEqual(kept());
  });
});

describe('boxing rooms', () => {
  test('refuses a room that cannot be drawn', async () => {
    expect((await send('/api/m/map/plan/rooms', { method: 'POST', body: OFFICE })).status).toBe(400);
    await ok(upload(1));
    for (const wrong of [{ label: '  ' }, { label: 'x'.repeat(41) }, { w: 5 }, { x: -1 }, { x: 900 }, { y: 'top' }, { floor: 2 }, { ha_area: 7 }, { colour: 'red' }]) {
      const answer = await send('/api/m/map/plan/rooms', { method: 'POST', body: { ...OFFICE, ...wrong } });
      expect(`${JSON.stringify(wrong)} ${answer.status}`).toBe(`${JSON.stringify(wrong)} 400`);
    }
    await addRoom({ ha_area: 'office' });
    expect((await send('/api/m/map/plan/rooms', { method: 'POST', body: { ...OFFICE, label: 'Den', ha_area: 'office' } })).status).toBe(400);
  });

  test('a moved box forgets close-up nudges, and a deleted room frees its devices and spells', async () => {
    await ok(upload(1));
    const { room } = await addRoom();
    seedDevice('light.desk', room, 25, 25, userId('Alex'));
    app.db.query("INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by, zone) VALUES ('scene.work', 'Work', '*', 0, 'all', ?)").run(room);
    expect((await liveState()).spells[0]!.zone).toBe(room);

    const renamed = await ok<Saved>(send(`/api/m/map/plan/rooms/${room}`, { method: 'PATCH', body: { label: 'Study' } }));
    expect(renamed.mapping.devices[0]).toMatchObject({ room, x: 25, room_x: 40 });
    const moved = await ok<Saved>(send(`/api/m/map/plan/rooms/${room}`, { method: 'PATCH', body: { x: 200 } }));
    expect(moved.mapping.devices[0]).toMatchObject({ room, x: 25, room_x: null });

    const gone = await ok<Saved>(send(`/api/m/map/plan/rooms/${room}`, { method: 'DELETE' }));
    expect(gone.mapping.devices[0]).toMatchObject({ room: null, x: null, placed_by: null });
    expect(gone.mapping.spells[0]!.zone).toBeNull();
    expect((await send(`/api/m/map/plan/rooms/${room}`, { method: 'PATCH', body: { label: 'Again' } })).status).toBe(404);
  });

  test('a device from the old house loses its old coordinates when it is given a new room', async () => {
    await connectHouse();
    seedDevice('light.desk', 'kitchen', 10, 90);
    await ok(upload(1));
    const { room } = await addRoom();
    const device = await ok<Record<string, unknown>>(send('/api/m/map/mapping', { method: 'POST', body: { entity_id: 'light.desk', room } }));
    expect(device).toMatchObject({ room, floor: 1, x: null, y: null, room_x: null, room_y: null });
    // The house pack's rooms are off the Map now.
    expect((await send('/api/m/map/mapping', { method: 'POST', body: { entity_id: 'light.desk', room: 'kitchen' } })).status).toBe(400);
  });
});

describe('Home Assistant areas', () => {
  test('are offered with the devices the Map can show, by entity, device or parent device', async () => {
    await connectHouse();
    expect(await ok<unknown>(send('/api/m/map/plan/areas'))).toEqual({ connected: true, areas: [
      { id: 'attic', name: 'Attic', devices: 0 }, { id: 'kitchen', name: 'Kitchen', devices: 1 }, { id: 'office', name: 'Office', devices: 5 },
    ] });
    expect((await send('/api/m/map/plan/areas', { as: 'Nora' })).status).toBe(403);
  });

  test('a room brings its area\'s devices in, and leaves alone what a Keeper settled', async () => {
    await connectHouse();
    seedDevice('light.shelf', null, null, null, userId('Alex'));   // sent to the drawer
    seedDevice('light.office_ceiling', 'kitchen');                 // placed on the old house
    await ok(upload(1));
    const saved = await addRoom({ ha_area: 'office' });
    expect(saved.placed).toBe(4);
    const by = Object.fromEntries(saved.mapping.devices.map((device) => [device.entity_id, device]));
    expect(by['light.shelf']!.room).toBeNull();
    expect(by['light.desk']).toMatchObject({ room: saved.room, floor: 1, hero: 1 });
    expect(by['sensor.office_temp']).toMatchObject({ room: saved.room, hero: 0 });
    expect(by['lock.front']).toMatchObject({ kind: 'lock', room: saved.room, hero: 1 });
    for (const id of ['light.desk', 'light.office_ceiling', 'sensor.office_temp']) {
      const { x, y } = by[id]!;
      expect(x! * 10.67).toBeGreaterThan(150); expect(x! * 10.67).toBeLessThan(450);
      expect(y! * 10.67).toBeGreaterThan(150); expect(y! * 10.67).toBeLessThan(390);
    }

    expect(saved.kept).toBe(0);

    // Asking the house later fills a room that gained devices and moves nothing.
    await addRoom({ label: 'Kitchen', x: 500, ha_area: 'kitchen' });
    const desk = by['light.desk']!;
    await ok(send('/api/m/map/mapping', { method: 'POST', body: { entity_id: 'light.desk', x: 30, y: 30 } }));
    await ok(send('/api/m/map/mapping/refresh', { method: 'POST' }));
    const again = await ok<MapMapping>(send('/api/m/map/mapping'));
    expect(again.devices.find(({ entity_id }) => entity_id === 'light.desk')).toMatchObject({ room: desk.room, x: 30, y: 30 });
    expect(again.devices.find(({ entity_id }) => entity_id === 'light.kitchen')!.room).not.toBeNull();
  });

  test('a device a Keeper placed on the earlier house keeps that spot for when the plan goes', async () => {
    await connectHouse();
    seedDevice('light.office_ceiling', 'kitchen', 41, 42, userId('Alex'));
    await ok(upload(1));
    const saved = await addRoom({ ha_area: 'office' });
    expect([saved.placed, saved.kept]).toEqual([4, 1]);
    const lamp = (mapping: MapMapping) => mapping.devices.find(({ entity_id }) => entity_id === 'light.office_ceiling');
    expect(lamp(saved.mapping)).toMatchObject({ room: null, x: null });
    await ok(send('/api/m/map/mapping/refresh', { method: 'POST' }));
    expect(lamp(await ok<MapMapping>(send('/api/m/map/plan/pictures/1', { method: 'DELETE' })))).toMatchObject({ room: 'kitchen', x: 41, y: 42 });
  });

  test('a house that refuses its areas still saves the room', async () => {
    await connectHouse(false);
    expect(await ok<unknown>(send('/api/m/map/plan/areas'))).toEqual({ connected: false, areas: [] });
    await ok(upload(1));
    expect((await addRoom({ ha_area: 'office' })).placed).toBe(0);
  });

  test('spots stay inside the room and apart', () => {
    const box = { x: 100, y: 100, w: 300, h: 200 };
    const spots = roomSpots(box, [{ x: 130, y: 120 }], 6);
    expect(spots).toHaveLength(6);
    const all = [{ x: 130, y: 120 }, ...spots];
    for (const [i, a] of all.entries()) {
      expect(a.x >= 100 && a.x <= 400 && a.y >= 100 && a.y <= 300).toBe(true);
      for (const b of all.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(40);
    }
  });
});

test('an export carries the plan, its rooms and both pictures', async () => {
  await ok(upload(1));
  const { room } = await addRoom({ ha_area: 'office' });
  seedDevice('light.desk', room, 25, 25, userId('Alex'));
  app.db.query("INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by, zone) VALUES ('scene.work', 'Work', '*', 0, 'all', ?)").run(room);
  const out = join(tmp, 'export');
  writeExport(app.db, out);
  const path = join(tmp, 'restored.sqlite');
  expect(restore(out, path)).toEqual(countOf(app.db));
  const target = openDb(path, allMigrations());
  for (const table of ['map_plans', 'map_rooms', 'map_entities', 'map_spells']) {
    expect(target.query(`SELECT * FROM ${table}`).all()).toEqual(app.db.query(`SELECT * FROM ${table}`).all());
  }
  target.close();
});
