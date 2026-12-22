// The sample house's rooms while the kids switch is off, and a household's own house pack left alone.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { HOUSE_ROOM_LABELS } from '../server/modules/map/house.ts';
import { adultName, isSampleHouse } from '../server/modules/map/sample-rooms.ts';
import { seedUsers } from '../server/seed.ts';
import { floorGeometry, roomLabels } from '../client/src/wall/map/marks.ts';
import { setKids } from '../client/src/words.ts';

let demo: string | undefined;
beforeEach(() => { demo = process.env.BURROW_DEMO_MODE; process.env.BURROW_DEMO_MODE = 'on'; });
afterEach(() => { if (demo === undefined) delete process.env.BURROW_DEMO_MODE; else process.env.BURROW_DEMO_MODE = demo; setKids('on'); });

type Shown = { floors: { rooms: { id: string; label: string; cx: number; cy: number }[] }[]; spellZones: { id: string; label: string; kind: string }[]; devices: { entity_id: string; room: string; display_name: string }[] };
async function shown(kids: 'on' | 'off'): Promise<Shown> {
  const app = createApp(':memory:');
  try {
    seedUsers(app.db);
    setHouseSettings(app.db, { kids });
    const res = await app.fetch(new Request('http://burrow.local/api/panel/m/map/state', { headers: { host: 'burrow.local' } }));
    expect(res.status).toBe(200);
    return await res.json() as Shown;
  } finally { app.db.close(); }
}
const names = (s: Shown) => Object.fromEntries(s.floors.flatMap(f => f.rooms.map(r => [r.id, r.label])));

test('kids off: the three rooms are renamed on the Map, in the spell zones and on the sample devices', async () => {
  const off = await shown('off');
  expect(names(off)).toMatchObject({ 'kids-1': 'Guest Room', 'kids-2': 'Office', playroom: 'Hobby Room', study: 'Study', 'guest-bath': 'Guest Bath' });
  expect(off.spellZones.filter(z => ['kids-1', 'kids-2', 'playroom'].includes(z.id)).map(z => z.label).sort()).toEqual(['Guest Room', 'Hobby Room', 'Office']);
  const upstairs = off.spellZones.filter(z => z.kind === 'room').slice(-9).map(z => z.label);
  expect(upstairs).toEqual([...upstairs].sort((a, b) => a.localeCompare(b)));
  expect(off.devices.length).toBeGreaterThan(10);
  expect(off.devices.some(d => d.display_name.startsWith('Guest Room '))).toBe(true);
  expect(JSON.stringify([off.floors, off.spellZones, off.devices.map(d => d.display_name)])).not.toMatch(/Kids Room|Playroom/);
});

test('kids on is as shipped, and only names differ between the two', async () => {
  const on = await shown('on'), off = await shown('off');
  expect(names(on)).toEqual(Object.fromEntries(HOUSE_ROOM_LABELS));
  const places = (s: Shown) => s.floors.map(f => f.rooms.map(({ id, cx, cy }) => ({ id, cx, cy })));
  expect(places(off)).toEqual(places(on));
  const devices = (s: Shown) => s.devices.map(d => `${d.entity_id}@${d.room}`).sort();
  expect(devices(off)).toEqual(devices(on));
});

test('the sample list is the shipped house; any change to it is a household’s own and is left alone', () => {
  expect(isSampleHouse()).toBe(true);
  expect(isSampleHouse(HOUSE_ROOM_LABELS.map(([id, label]) => [id, id === 'study' ? 'Den' : label] as const))).toBe(false);
  expect(isSampleHouse([['playroom', 'Playroom']])).toBe(false);
  expect([adultName('Playroom Camera'), adultName('Kids Room 12'), adultName('Study')]).toEqual(['Hobby Room Camera', 'Kids Room 12', 'Study']);
});

test('the wall writes no room in the children’s hand while kids are off', () => {
  const rooms = [{ id: 'kids-2', label: 'Office', cx: 0, cy: 0 }] as unknown as Parameters<typeof roomLabels>[0];
  const g = floorGeometry(660, 820);
  expect(roomLabels(rooms, g, [])[0]!.hand).toBe(true);
  setKids('off');
  expect(roomLabels(rooms, g, [])[0]).toMatchObject({ hand: false, lines: ['OFFICE'] });
});
