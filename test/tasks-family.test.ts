import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { userId } from '../server/seed.ts';
import { COOKIE, createUser, mintToken } from '../server/auth.ts';
import { sha256 } from '../server/lib/ids.ts';
import { getUser } from '../server/actor.ts';
import { tasks } from '../server/modules/tasks/index.ts';
import { streakFor, taskById } from '../server/modules/tasks/model.ts';
import { instantOf } from '../server/modules/calendar/time.ts';
import { TasksFamilyView } from '../client/src/screens/TasksFamily.tsx';
import { TaskParent } from '../client/src/screens/TaskParent.tsx';
import type { TasksFamilyPayload, TasksKeeperPayload } from '../client/src/api.ts';

afterEach(cleanupTasks);
const path = '/api/m/tasks/family';
const payload = async (call: ReturnType<typeof house>['call']) => {
  const response = await call('Sam', path);
  expect(response.status).toBe(200);
  return await response.json() as TasksFamilyPayload;
};

test('family is today on the house clock, in wall order, with counts matching the wall', async () => {
  const { call } = house();
  await call('Maya', '/api/m/tasks/marks', 'POST', { task_id: 'task_seed_bed', part: 'morning', done: true });
  const family = await payload(call);
  const board = await (await call('Sam', '/api/panel/m/tasks/today')).json();
  expect(family.day).toBe('2026-10-24');
  expect(family.current_part).toBe('morning');
  expect(family.lists.map(p => p.name)).toEqual(['Maya', 'Leo', 'Nora', 'Eli']);
  expect(family.lists.map(p => p.id)).toEqual(board.lists.map((p: { id: string }) => p.id));
  for (const girl of family.lists) {
    const wall = board.lists.find((p: { id: string }) => p.id === girl.id);
    expect(girl.total).toBe(wall.items.length);
    expect(girl.done).toBe(wall.items.filter((item: { done: boolean }) => item.done).length);
  }
  for (const [clock, day, part] of [
    ['2026-10-24T22:00:00Z', '2026-10-24', 'evening'],
    ['2026-10-25T04:59:00Z', '2026-10-24', 'evening'],
    ['2026-10-25T05:00:00Z', '2026-10-25', 'morning'],
  ]) {
    setSystemTime(new Date(clock));
    expect(await payload(call)).toMatchObject({ day, current_part: part });
  }
});

test('habits carry real streaks and ordered due parts; zones and open work are grouped on the server', async () => {
  const { app, call } = house(), girl = userId('Nora');
  for (const part of ['morning', 'evening']) {
    await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: 'task_seed_teeth', part, done: true });
  }
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: 'task_seed_teeth', part: 'morning', done: true });
  const add = async (name: string, parts = 0, habit = false) => {
    const response = await call('Sam', '/api/m/tasks/tasks', 'POST', { name, parts, habit, who: [girl], worth: 99 });
    expect(response.status).toBe(200);
    return await response.json();
  };
  const zone = await add('Living Room zone', 7), ordinary = await add('Feed the dog', 4), done = await add('Pack a bag');
  const dual = await add('Backyard ZONE', 5, true);
  await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: zone.id, part: 'morning', done: true });
  await call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: zone.id, user_id: girl, part: 'evening' });
  await call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: ordinary.id, user_id: girl, part: 'evening' });
  await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: done.id, done: true });
  const value = await payload(call), nora = value.lists.find(p => p.id === girl)!;
  const teeth = nora.habits.find(h => h.id === 'task_seed_teeth')!;
  expect(teeth.streak).toBe(1);
  expect(teeth.streak).toBe(streakFor(app.db, taskById(app.db, teeth.id), girl, value.day));
  expect(teeth.parts).toEqual([{ part: 'morning', state: 'done' }, { part: 'evening', state: 'to_do' }]);
  expect(nora.habits.find(h => h.id === dual.id)).toBeDefined();
  expect(nora.zones.find(z => z.id === dual.id)).toBeDefined();
  expect(nora.zones.find(z => z.id === zone.id)?.parts).toEqual([
    { part: 'morning', state: 'done' }, { part: 'afternoon', state: 'to_do' }, { part: 'evening', state: 'sent_back' },
  ]);
  expect(nora.open.find(t => t.id === ordinary.id)).toMatchObject({ part: 'evening', sent_back: true });
  expect(nora.open.some(t => [zone.id, dual.id, done.id, teeth.id].includes(t.id))).toBe(false);
  const text = JSON.stringify(value);
  expect(text.length).toBeGreaterThan(1000);
  expect(text).not.toMatch(/worth|pin_hash|wall_session|audio|narration|token|secret|password/i);
  // A read neither writes the ledger nor audits a family decision.
  const before = app.db.serialize();
  await payload(call);
  expect(app.db.serialize()).toEqual(before);
});

test('family returns an empty list honestly when nothing is assigned', async () => {
  const { call } = house(), girl = userId('Eli');
  const today = await (await call('Eli', '/api/m/tasks/today')).json();
  for (const id of new Set<string>(today.items.map((i: { id: string }) => i.id))) {
    const task = await (await call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { who: [] })).json();
    expect(task.id).toBe(id);
  }
  expect((await payload(call)).lists.find(p => p.id === girl)).toMatchObject({ done: 0, total: 0, habits: [], zones: [], open: [] });
});

test('family follows recurrence, turns, completed one-offs, archives and disabled family members', async () => {
  const { app, call } = house(), nora = userId('Nora'), leo = userId('Leo');
  const add = async (input: Record<string, unknown>) => {
    const response = await call('Sam', '/api/m/tasks/tasks', 'POST', input);
    expect(response.status).toBe(200); return response.json();
  };
  const turns = await add({ name: 'Feed the dog', who: [nora, leo], mode: 'turns', start_person: nora, rule: 'every other day' });
  const once = await add({ name: 'Pack the box', who: [nora], rule: 'once' });
  const archived = await add({ name: 'Retired chore', who: [nora] });
  await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: once.id, done: true });
  await call('Sam', `/api/m/tasks/tasks/${archived.id}/archive`, 'POST');
  let family = await payload(call);
  expect(family.lists.find(p => p.id === nora)!.open.some(i => i.id === turns.id)).toBe(true);
  expect(family.lists.flatMap(p => p.open).some(i => [once.id, archived.id].includes(i.id))).toBe(false);
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  family = await payload(call);
  expect(family.lists.flatMap(p => p.open).some(i => [turns.id, once.id, archived.id].includes(i.id))).toBe(false);
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  family = await payload(call);
  expect(family.lists.find(p => p.id === leo)!.open.some(i => i.id === turns.id)).toBe(true);
  expect(family.lists.find(p => p.id === nora)!.open.some(i => i.id === turns.id)).toBe(false);
  app.db.query('UPDATE users SET disabled_at=? WHERE id=?').run(new Date().toISOString(), userId('Eli'));
  expect((await payload(call)).lists.map(p => p.name)).toEqual(['Maya', 'Leo', 'Nora']);
});

test('family refuses children, guests, tokens without keeper scope, and a demoted parent immediately', async () => {
  const { app, call } = house();
  const guest = createUser(app.db, { name: 'Family Guest', username: 'family.guest', role: 'guest', auth_kind: 'password', glyph: '🧪' });
  const tokenCall = (token: string) => app.fetch(new Request(`http://burrow.local${path}`, { headers: { authorization: `Bearer ${token}` } }));
  expect((await call('Nora', path)).status).toBe(403);
  const raw = crypto.randomUUID();
  app.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES (?,?,?,'2099-01-01')").run(sha256(raw), guest.id, new Date().toISOString());
  expect((await app.fetch(new Request(`http://burrow.local${path}`, { headers: { cookie: `${COOKIE}=${raw}` } }))).status).toBe(403);
  for (const [name, scopes] of [
    ['Sam', ['tasks:read']], ['Nora', ['tasks:read']],
  ] as const) {
    const token = mintToken(app.db, name, [...scopes], userId(name)).token;
    expect((await tokenCall(token)).status).toBe(403);
  }
  expect(guest.role).toBe('guest');
  expect(() => mintToken(app.db, 'Child cannot obtain keeper scope', ['tasks:read', 'tasks:keeper'], userId('Nora'))).toThrow();
  const keeper = mintToken(app.db, 'Parent family view', ['tasks:read', 'tasks:keeper'], userId('Sam')).token;
  expect((await tokenCall(keeper)).status).toBe(200);
  const staleActor = { kind: 'user' as const, user: getUser(app.db, userId('Sam'))!, scopes: ['*'] };
  app.db.query("UPDATE users SET role='member' WHERE id=?").run(userId('Sam'));
  expect((await call('Sam', path)).status).toBe(403);
  expect((await tokenCall(keeper)).status).toBe(403);
  const route = tasks.routes.find(r => r.method === 'GET' && r.path === '/family')!;
  expect(() => route.handler({ db: app.db, actor: staleActor, req: new Request(`http://burrow.local${path}`), url: new URL(`http://burrow.local${path}`), ip: '127.0.0.1', params: {}, body: async <T>() => ({} as T) })).toThrow();
});

test('family cards render names, labelled part states, streaks, open work and honest finished/empty states', async () => {
  const { call } = house();
  const leo = await (await call('Leo', '/api/m/tasks/today')).json();
  for (const item of leo.items) await call('Leo', '/api/m/tasks/marks', 'POST', { task_id: item.id, part: item.part, done: true });
  const family = await payload(call);
  const eli = family.lists.find(p => p.name === 'Eli')!;
  Object.assign(eli, { done: 0, total: 0, habits: [], zones: [], open: [] });
  const render = () => renderToStaticMarkup(createElement(TasksFamilyView, { family, go: () => {} }));
  let html = render();
  expect(html.match(/class="card tasks-family-card"/g)).toHaveLength(4);
  for (const girl of family.lists) expect(html).toContain(girl.name);
  expect(html).toContain('Habits'); expect(html).toContain('Zones'); expect(html).toContain('Open');
  expect(html).toContain('Morning'); expect(html).toContain('Evening');
  expect(html).toContain('day streak'); expect(html).toContain('□'); expect(html).toContain('✓');
  expect(html).toContain('✓ All done today'); expect(html).toContain('Nothing due today');
  expect(html).toContain(`/tasks/keeper?user=${userId('Nora')}`);
  expect(html).not.toMatch(/type="checkbox"|Send back|Pardon|Add a task/);
  setSystemTime(new Date(instantOf('2026-10-24', '18:00:00')));
  await call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: 'task_seed_bed', user_id: userId('Maya'), part: 'morning' });
  Object.assign(family, await payload(call)); html = render();
  expect(html).toContain('↩'); expect(html).toContain('sent back');
});

test('family lists include a parent when they have tasks due today, after the four kids, and TaskParent ticks today items', async () => {
  const { app, call } = house(), alex = userId('Alex');
  const helper = mintToken(app.db, 'Helper', ['tasks:read', 'tasks:write', 'tasks:keeper'], userId('Sam')).token;
  const created = await app.fetch(new Request('http://burrow.local/api/m/tasks/tasks', {
    method: 'POST',
    headers: { host: 'burrow.local', authorization: `Bearer ${helper}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Review house budget', who: [alex], rule: 'once' }),
  }));
  expect(created.status).toBe(200);
  const value = await payload(call);
  expect(value.lists.map(p => p.name)).toEqual(['Maya', 'Leo', 'Nora', 'Eli', 'Alex']);
  const alexList = value.lists.find(p => p.id === alex)!;
  expect(alexList.open.map(i => i.name)).toEqual(['Review house budget']);
  const familyHtml = renderToStaticMarkup(createElement(TasksFamilyView, { family: value, go: () => {} }));
  expect(familyHtml).toContain(`/tasks/keeper?user=${alex}`);

  const keeper: TasksKeeperPayload = await (await call('Alex', `/api/m/tasks/keeper?user=${alex}`)).json();
  const marked: string[] = [];
  const parentHtml = renderToStaticMarkup(createElement(TaskParent, {
    payload: keeper, selectedDay: keeper.today.day, busy: false,
    onPick: () => {}, onDay: () => {}, onEdit: () => {}, onAdd: () => {}, onRecord: () => {}, onSendBack: () => {},
    onPin: async () => {}, onRead: () => {}, onMark: (item) => marked.push(item.id),
  }));
  expect(parentHtml).toContain('aria-label="Tick Review house budget · Any time today"');
  expect(marked).toEqual([]);
});

test('a household with no children lists every grown-up and opens the Keeper’s own list to add a task', async () => {
  const { app, call } = house();
  const at = new Date().toISOString();
  for (const kid of ['Maya', 'Leo', 'Nora', 'Eli']) app.db.query('UPDATE users SET disabled_at=? WHERE id=?').run(at, userId(kid));
  // Before: grown-ups with nothing due today had no card, so there was no name to tap.
  const family = await payload(call);
  expect(family.lists.map(p => p.name).sort()).toEqual(['Alex', 'Sam']);
  for (const card of family.lists) expect(card).toMatchObject({ habits: expect.any(Array), zones: expect.any(Array), open: expect.any(Array) });
  // Before: the person page defaulted to the first child and refused with "choose someone in the family".
  const keeper = await call('Sam', '/api/m/tasks/keeper');
  expect(keeper.status).toBe(200);
  expect((await keeper.json() as TasksKeeperPayload).user_id).toBe(userId('Sam'));
  // A task added from there lands on the grown-up's own list.
  const added = await call('Sam', '/api/m/tasks/tasks', 'POST', { name: 'Take out the recycling', who: [userId('Sam')], habit: true });
  expect(added.status).toBeLessThan(300);
  expect((await payload(call)).lists.find(p => p.name === 'Sam')!.total).toBeGreaterThan(0);
});

test('a household with children keeps grown-ups off the family lists until they have something due', async () => {
  const { call } = house();
  const names = (await payload(call)).lists.map(p => p.name);
  expect(names.slice(0, 4)).toEqual(['Maya', 'Leo', 'Nora', 'Eli']);
  expect(names).not.toContain('Sam');
});
