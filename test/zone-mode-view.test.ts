/**
 * Zone Mode's view, the three gaps the mockups found (ISA D9) plus the
 * session's length the screens need to place the calls (client lane).
 * All additive: every field the server lane shipped is unchanged.
 */
import { afterEach, expect, test } from 'bun:test';
import { cleanupZone, MIN, T0, zoneHouse } from './fixtures/zone.ts';

afterEach(cleanupZone);

test('C27 (D9): last.girls carries her glyph and her still-open zones; last carries ends_at', async () => {
  const h = zoneHouse();
  await h.control('start');
  await h.finish('Leo');
  const maya = await h.zones('Maya');
  await h.check('Maya', maya[0]!);
  await h.advance(T0 + 31 * MIN);
  const v = await h.view();
  expect(v.active).toBe(false);
  expect(v.last.outcome).toBe('buzzer');
  expect(v.last.ends_at).toBe(new Date(T0 + 30 * MIN).toISOString());
  expect(v.last.girls.map((g: any) => g.name)).toEqual(['Maya', 'Leo', 'Nora', 'Eli']);
  for (const g of v.last.girls) {
    expect(typeof g.glyph).toBe('string');
    expect(g.glyph.length).toBeGreaterThan(0);
    expect(Object.keys(g).sort()).toEqual(['finished_at', 'glyph', 'name', 'open', 'user_id']);
    for (const z of g.open) {
      expect(Object.keys(z).sort()).toEqual(['name', 'task_id']);
      expect(z.name).toMatch(/ zone$/);
    }
  }
  const byName = Object.fromEntries(v.last.girls.map((g: any) => [g.name, g]));
  expect(byName.Leo.open).toEqual([]);
  expect(byName.Leo.finished_at).not.toBeNull();
  // Maya ticked one zone: it is no longer open, the rest still are.
  expect(byName.Maya.open.map((z: any) => z.task_id)).toEqual(maya.slice(1));
  expect(byName.Nora.open.length).toBeGreaterThan(0);
});

test('C27 (D9): a swept session says how early through ends_at; the glyphs match the people', async () => {
  const h = zoneHouse();
  await h.control('start');
  h.setNow(T0 + 12 * MIN);
  for (const girl of ['Maya', 'Leo', 'Nora', 'Eli']) await h.finish(girl);
  const v = await h.view();
  expect(v.last).toMatchObject({ outcome: 'swept', ended_at: new Date(T0 + 12 * MIN).toISOString(), ends_at: new Date(T0 + 30 * MIN).toISOString() });
  expect(Date.parse(v.last.ends_at) - Date.parse(v.last.ended_at)).toBe(18 * MIN);
  const glyphs = new Map(h.app.db.query<{ name: string; glyph: string }, []>('SELECT name,glyph FROM users').all().map(u => [u.name, u.glyph]));
  for (const g of v.last.girls) {
    expect(g.glyph).toBe(glyphs.get(g.name)!);
    expect(g.open).toEqual([]);
  }
});

test('C28: a running session carries its configured minutes, which an extend does not change', async () => {
  const h = zoneHouse();
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { minutes: 20 });
  const started = await (await h.control('start')).json() as any;
  expect(started.view.session.minutes).toBe(20);
  const extended = await (await h.control('extend')).json() as any;
  expect(extended.view.session.minutes).toBe(20);
  expect(Date.parse(extended.view.session.ends_at) - Date.parse(extended.view.session.started_at)).toBe(25 * MIN);
  // A girl's view and the login-free wall carry the same fields.
  const girl = await h.view('Nora');
  expect(girl.session.minutes).toBe(20);
  expect(girl.can_control).toBe(false);
  const wall = await (await h.panel('/zone-mode')).json() as any;
  expect(wall.session.minutes).toBe(20);
  expect(wall.can_control).toBe(false);
});
