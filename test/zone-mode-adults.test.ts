// Zone Mode while the kids switch is off: everyone but a guest takes part, with lines that name no kids; with it on, all is as shipped.
import { afterEach, expect, test } from 'bun:test';
import { createUser } from '../server/auth.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { DEFAULT_ZONE_LINES } from '../server/modules/tasks/zone.ts';
import { userId } from '../server/seed.ts';
import { cleanupZone, GIRLS, MIN, T0, zoneHouse } from './fixtures/zone.ts';

afterEach(cleanupZone);

type House = ReturnType<typeof zoneHouse>;
const START = 'Zone mode is starting. Get your zones done. 30 minutes.';
const kids = (h: House, value: 'on' | 'off') => setHouseSettings(h.app.db, { kids: value });
const names = (v: any) => (v.session.girls as { name: string }[]).map(g => g.name).sort();
const settings = async (h: House, body?: unknown) => (await h.call('Sam', '/api/m/tasks/zone-mode/settings', body ? 'PATCH' : 'GET', body)).json() as Promise<any>;
const storedLines = (h: House) => JSON.parse(h.app.db.query<{ lines: string }, []>('SELECT lines FROM tasks_zone_settings').get()!.lines);
const giveZone = async (h: House, ...who: string[]) => {
  const res = await h.call('Sam', '/api/m/tasks/tasks', 'POST', { name: 'Garage zone', who });
  expect(res.status).toBe(200);
};

test('kids off: a Keeper with a zone takes part, a Keeper without one and a guest do not; kids on: only the children', async () => {
  const h = zoneHouse();
  createUser(h.app.db, { name: 'Gus', username: 'gus', role: 'guest', auth_kind: 'password', glyph: 'G' });
  await giveZone(h, userId('Sam'));
  await h.control('start');
  expect(names(await h.view())).toEqual([...GIRLS].sort());
  await h.control('stop');
  kids(h, 'off');
  await h.control('start');
  expect(names(await h.view())).toEqual([...GIRLS, 'Sam'].sort());
});

test('a house of Keepers alone runs start to sweep on their own ticks', async () => {
  const h = zoneHouse();
  kids(h, 'off');
  h.app.db.query("UPDATE users SET disabled_at='2026-01-01' WHERE role='member'").run();
  await giveZone(h, userId('Sam'), userId('Alex'));
  expect((await (await h.control('start')).json() as any).ok).toBe(true);
  expect(names(await h.view())).toEqual(['Alex', 'Sam']);
  for (const who of ['Sam', 'Alex']) {
    const today = await (await h.call(who, '/api/m/tasks/today')).json() as any;
    const zone = today.items.find((i: any) => i.name === 'Garage zone');
    expect((await h.call(who, '/api/m/tasks/marks', 'POST', { task_id: zone.id, part: zone.part, done: true })).status).toBe(200);
  }
  expect((await h.view()).last).toMatchObject({ outcome: 'swept' });
});

test('switching kids back on mid-session keeps the people it started with, and the next one is the children', async () => {
  const h = zoneHouse();
  kids(h, 'off');
  await giveZone(h, userId('Sam'));
  await h.control('start');
  kids(h, 'on');
  await h.advance(T0 + 16 * MIN);
  expect(names(await h.view())).toContain('Sam');
  await h.control('stop');
  await h.control('start');
  expect(names(await h.view())).toEqual([...GIRLS].sort());
});

test('the built-in lines name no kids while the switch is off, and come back with it', async () => {
  const h = zoneHouse();
  kids(h, 'off');
  await h.control('start');
  expect(h.cues().at(-1).variables.message).toBe(START);
  await h.control('restart');
  expect(h.cues().at(-1).variables.message).toBe('Zone mode is starting over. Get your zones done. 30 minutes.');
  expect(JSON.stringify((await settings(h)).lines)).not.toMatch(/kids/i);
  // Saving something else stores the shipped lines, never the adults' words, so the switch still decides.
  expect((await settings(h, { minutes: 25 })).lines.start).not.toContain('Kids');
  expect(storedLines(h)).toEqual(DEFAULT_ZONE_LINES);
  expect((await settings(h, { lines: { start: 'Zone mode is starting. Get your zones done. {minutes} minutes.' } })).lines.start).not.toContain('Kids');
  expect(storedLines(h).start).toBe(DEFAULT_ZONE_LINES.start);
  kids(h, 'on');
  expect((await settings(h)).lines).toEqual(DEFAULT_ZONE_LINES);
});

test('a line the house rewrote is kept either way', async () => {
  const h = zoneHouse();
  const mine = 'Kids and grown-ups, go!';
  await settings(h, { lines: { start: mine } });
  kids(h, 'off');
  const off = (await settings(h)).lines;
  expect(off.start).toBe(mine);
  expect(off.restart).not.toContain('Kids');
  await settings(h, { lines: { restart: 'Again!' } });
  kids(h, 'on');
  expect((await settings(h)).lines).toMatchObject({ start: mine, restart: 'Again!' });
});

test('the wall board marks its Keepers only while the switch is off', async () => {
  const h = zoneHouse();
  const board = async () => (await h.panel('/today')).json() as Promise<any>;
  expect(JSON.stringify(await board())).not.toContain('keeper');
  kids(h, 'off');
  const lists = (await board()).lists as { name: string; keeper?: true }[];
  expect(lists.filter(l => l.keeper).map(l => l.name).sort()).toEqual(['Alex', 'Sam']);
  expect(lists.filter(l => 'keeper' in l)).toHaveLength(2);
});

test("a Keeper's own PIN works the controls on the wall, and another adult's does not", async () => {
  const h = zoneHouse();
  kids(h, 'off');
  await giveZone(h, userId('Sam'));
  for (const [who, pin] of [['Sam', '9876'], ['Maya', '4321']] as const) {
    expect((await h.call('Sam', `/api/m/tasks/people/${userId(who)}/pin`, 'POST', { pin })).status).toBe(200);
    const opened = await (await h.panel('/open', 'POST', { user_id: userId(who), pin })).json() as any;
    const res = await h.panel('/zone-mode/start', 'POST', {}, { 'x-burrow-wall-session': opened.wall_session });
    expect([who, opened.parent, res.status]).toEqual(who === 'Sam' ? ['Sam', true, 200] : ['Maya', false, 403]);
    if (who === 'Maya') expect(await res.text()).toContain('a Keeper opens zone mode');
  }
});
