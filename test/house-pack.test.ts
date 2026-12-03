// The house pack (server/modules/map/house.ts + plan.ts + plan-ink.ts + client/public/map): the
// shipped sample house checks clean; a pack naming a room, furniture or opening the plan does not
// have is refused by name (the Docker build runs this check on a household's local/overlay); and
// the overlay itself can never be committed.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHIPPED_HOUSE_PACK, verifyHousePack, type HousePackData } from '../tools/verify-custom.ts';
import { HOUSE_CAMERA_PLACEMENTS, HOUSE_DEN_ROOM, HOUSE_KIDS_ROOMS } from '../server/modules/map/house.ts';
import { ROOMS } from '../server/modules/map/rooms.ts';

const ROOT = join(import.meta.dir, '..');
const messages = (pack: HousePackData) => verifyHousePack(pack).map((issue) => issue.message);

describe('the shipped house pack', () => {
  test('checks clean against the shipped plan', () => {
    expect(verifyHousePack()).toEqual([]);
  });

  test('its rooms are the Map\'s rooms, in order', () => {
    expect(ROOMS.map((room) => room.id)).toEqual(SHIPPED_HOUSE_PACK.rooms.map(([id]) => id));
    expect(ROOMS.some((room) => room.id === HOUSE_DEN_ROOM)).toBe(true);
    for (const id of HOUSE_KIDS_ROOMS) expect(ROOMS.some((room) => room.id === id)).toBe(true);
  });

  test('camera rules are tried in order and match exact ids or prefixes', () => {
    const match = (objectId: string) => HOUSE_CAMERA_PLACEMENTS.find((rule) =>
      (rule.exact ?? []).includes(objectId) || (rule.prefix ?? []).some((p) => objectId.startsWith(p)))?.at.room;
    expect(match('starter_porch')).toBe('porch');
    expect(match('starter_porch_2')).toBe('porch');
    expect(match('starter_porchlight')).toBeUndefined();
    expect(match('dining_room_cam')).toBe('dining');
    expect(match('study')).toBe('playroom');
    expect(match('garage')).toBeUndefined();
  });
});

describe('a broken pack is refused by name', () => {
  const broken = (patch: Partial<HousePackData>) => messages({ ...SHIPPED_HOUSE_PACK, ...patch });

  test('a room nobody listed', () => {
    expect(broken({ denRoom: 'den' })).toEqual([
      'server/modules/map/house.ts: HOUSE_DEN_ROOM names room "den", which is not in HOUSE_ROOM_LABELS',
    ]);
    expect(broken({ haAreaRooms: { attic: 'attic' } })[0]).toContain('HOUSE_HA_AREA_ROOMS.attic names room "attic"');
    expect(broken({ kidsRooms: ['nursery'] })[0]).toContain('HOUSE_KIDS_ROOMS names room "nursery"');
  });

  test('a duplicate room, an empty label, and an area sharing a room id', () => {
    const rooms = [...SHIPPED_HOUSE_PACK.rooms, ['kitchen', 'Kitchen again'] as const, ['nook', ' '] as const];
    const issues = broken({ rooms, areas: [{ id: 'kitchen', label: 'Kitchen zone' }] });
    expect(issues).toContain('server/modules/map/house.ts: room "kitchen" is listed twice');
    expect(issues).toContain('server/modules/map/house.ts: room "nook" has an empty label');
    expect(issues).toContain('server/modules/map/house.ts: area "kitchen" has the same id as a room');
  });

  test('a camera on the wrong floor, and furniture or openings the plan lacks', () => {
    const issues = broken({
      cameraPlacements: [{ at: { room: 'kitchen', floor: 2 } }],
      scribbles: {
        1: [{ text: 'piano', at: { floor: 1, furniture: 'grand-piano' } }],
        2: [{ text: 'skylight', at: { floor: 2, opening: 'skylight' } }],
      },
    });
    expect(issues).toContain('server/modules/map/house.ts: HOUSE_CAMERA_PLACEMENTS[0] puts room "kitchen" on floor 2, but the plan has it on floor 1');
    expect(issues).toContain('server/modules/map/house.ts: HOUSE_SCRIBBLES[1][0] "piano" names furniture "grand-piano", which is not on floor 1 of MAP_PLAN');
    expect(issues).toContain('server/modules/map/house.ts: HOUSE_SCRIBBLES[2][0] "skylight" names opening "skylight", which is not on floor 2 of MAP_PLAN');
  });
});

describe('the private overlay', () => {
  test('local/ is gitignored, so a real floorplan cannot be committed', () => {
    for (const path of ['local/overlay/server/modules/map/plan.ts', 'local/overlay/client/public/map/flat-f1.webp']) {
      const run = Bun.spawnSync(['git', 'check-ignore', '--no-index', path], { cwd: ROOT });
      expect(run.exitCode, path).toBe(0);
    }
  });

  test('local/ reaches the Docker build, where the overlay is laid over the repo and checked before building', () => {
    expect(readFileSync(join(ROOT, '.dockerignore'), 'utf8').split('\n').map((l) => l.trim())).not.toContain('local');
    const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
    const overlay = dockerfile.indexOf("cp -R local/overlay/. ./ && bun tools/verify-custom.ts --no-tsc");
    expect(overlay).toBeGreaterThan(dockerfile.indexOf('COPY . .'));
    expect(overlay).toBeLessThan(dockerfile.indexOf('bun run build'));
  });
});
