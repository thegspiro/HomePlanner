// The house's kids switch (server/lib/kids.ts): with it off everyone in the household takes part in the
// children's features, a guest never does, no one gains a Keeper's rights, and switching back on restores
// the shipped behaviour exactly.
import { afterEach, expect, test } from 'bun:test';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { createUser } from '../server/auth.ts';
import { kidsOff, takesPart } from '../server/lib/kids.ts';
import { calledWord } from '../server/lib/person-words.ts';
import { userId } from '../server/seed.ts';
import type { TasksBoard, TasksFamilyPayload, TasksKeeperPayload } from '../client/src/api.ts';

afterEach(cleanupTasks);
const KIDS = ['Maya', 'Leo', 'Nora', 'Eli'];
const EVERYONE = ['Alex', 'Sam', ...KIDS];
type House = ReturnType<typeof house>;
const board = async (call: House['call']) => await (await call('Sam', '/api/panel/m/tasks/today')).json() as TasksBoard;
const names = (lists: { name: string }[]) => lists.map((p) => p.name);

test('on is the default, and a guest never takes part either way', () => {
  const { app } = house();
  expect(kidsOff(app.db)).toBe(false);
  expect(['admin', 'member', 'guest'].map((role) => takesPart(app.db)({ role }))).toEqual([false, true, false]);
  setHouseSettings(app.db, { kids: 'off' });
  expect(kidsOff(app.db)).toBe(true);
  expect(['admin', 'member', 'guest'].map((role) => takesPart(app.db)({ role }))).toEqual([true, true, false]);
});

test('the wall board shows everyone while kids are off, and only the members again once they are back on', async () => {
  const { app, call } = house();
  const before = await board(call);
  expect(names(before.lists)).toEqual(KIDS);
  createUser(app.db, { name: 'Visitor', username: 'pat.visitor', role: 'guest', auth_kind: 'password', glyph: '🙂' });
  setHouseSettings(app.db, { kids: 'off' });
  expect((await board(call)).kids).toBe('off');
  expect(names((await board(call)).lists)).toEqual(EVERYONE);
  setHouseSettings(app.db, { kids: 'on' });
  expect(await board(call)).toEqual(before);
  expect(before).not.toHaveProperty('kids');
});

test('a house of adults: their own tasks reach the wall board, and a disabled person does not', async () => {
  const { app, call } = house();
  for (const kid of KIDS) app.db.query('UPDATE users SET disabled_at=? WHERE id=?').run(new Date().toISOString(), userId(kid));
  expect((await board(call)).lists).toEqual([]);
  setHouseSettings(app.db, { kids: 'off' });
  const added = await call('Sam', '/api/m/tasks/tasks', 'POST', { name: 'Take out the recycling', who: [userId('Sam')], habit: true });
  expect(added.status).toBeLessThan(300);
  const lists = (await board(call)).lists;
  expect(names(lists)).toEqual(['Alex', 'Sam']);
  expect(lists[1]!.items.map((item) => item.name)).toEqual(['Take out the recycling']);
});

test('a Keeper opens their own wall list with their own PIN', async () => {
  const { app, call } = house();
  setHouseSettings(app.db, { kids: 'off' });
  expect((await call('Sam', `/api/m/tasks/people/${userId('Sam')}/pin`, 'POST', { pin: '8642' })).status).toBe(200);
  const opened = await (await call('Sam', '/api/panel/m/tasks/open', 'POST', { user_id: userId('Sam'), pin: '8642' })).json();
  expect(opened).toMatchObject({ state: 'open', user_id: userId('Sam') });
});

test('the family lists give everyone a card in family order, and the desk opens on the Keeper’s own list', async () => {
  const { app, call } = house();
  setHouseSettings(app.db, { kids: 'off' });
  const family = await (await call('Sam', '/api/m/tasks/family')).json() as TasksFamilyPayload;
  expect(names(family.lists)).toEqual(EVERYONE);
  const keeper = await (await call('Sam', '/api/m/tasks/keeper')).json() as TasksKeeperPayload;
  expect(keeper.user_id).toBe(userId('Sam'));
});

test('a member gains no Keeper’s rights while kids are off, and is refused in words for adults', async () => {
  const { app, call } = house();
  expect(await (await call('Maya', '/api/m/tasks/family')).text()).toContain('for grown-ups');
  setHouseSettings(app.db, { kids: 'off' });
  const refused = await call('Maya', '/api/m/tasks/family');
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain('for Keepers');
  expect((await call('Maya', '/api/admin/house', 'PATCH', { kids: 'on' })).status).toBe(403);
});

test('everyone reads real names while kids are off, and the called word returns with them', () => {
  const { app } = house();
  app.db.query('UPDATE users SET called=? WHERE id=?').run('Daddy', userId('Alex'));
  expect(calledWord(app.db, userId('Alex'), userId('Maya'))).toBe('Daddy');
  setHouseSettings(app.db, { kids: 'off' });
  expect(calledWord(app.db, userId('Alex'), userId('Maya'))).toBeNull();
  setHouseSettings(app.db, { kids: 'on' });
  expect(calledWord(app.db, userId('Alex'), userId('Maya'))).toBe('Daddy');
});

test('the login-free board never carries a send-back note, and the list behind the PIN still does', async () => {
  const { app, call } = house();
  await call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: 'task_seed_bed', user_id: userId('Maya'), part: 'morning', note: 'Private words' });
  for (const kids of ['on', 'off'] as const) {
    setHouseSettings(app.db, { kids });
    const lists = (await board(call)).lists;
    expect(lists.find((p) => p.name === 'Maya')!.items.find((item) => item.id === 'task_seed_bed')).toMatchObject({ state: 'sent_back', note: null });
    expect(JSON.stringify(lists)).not.toContain('Private words');
  }
  expect(await (await call('Maya', '/api/m/tasks/today')).text()).toContain('Private words');
});
