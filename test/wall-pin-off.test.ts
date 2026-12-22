// The wall's PIN switch (house setting `pin`): off, with kids off too, a tap on the wall ticks or resets a task and nothing else.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse } from './fixtures/koin.ts';
import { createUser } from '../server/auth.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { userId } from '../server/seed.ts';
import type { TasksBoard } from '../client/src/api.ts';

let saved: string | undefined;
beforeEach(() => { saved = process.env.BURROW_WALL_NETS; process.env.BURROW_WALL_NETS = '127.0.0.0/8'; });
afterEach(() => { if (saved === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = saved; cleanupTasks(); });

const DAY = '2026-10-24';
async function adults() {
  const h = koinHouse();
  setHouseSettings(h.db, { kids: 'off', pin: 'off' });
  const id = await h.task({ name: 'Take out the recycling', who: [userId('Sam')], worth: 7 });
  const body = (over: Record<string, unknown> = {}) => ({ task_id: id, user_id: userId('Sam'), day: DAY, part: 'anytime', done: true, ...over });
  const tick = (over: Record<string, unknown> = {}, ip = '127.0.0.1', headers: Record<string, string> = {}) => h.app.fetch(new Request('http://burrow.local/api/panel/m/tasks/tick', {
    method: 'POST', headers: { host: 'burrow.local', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body(over)),
  }), ip);
  const events = () => h.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM tasks_events').get()!.n;
  return { h, id, tick, events };
}
const sams = (board: TasksBoard) => board.lists.find((list) => list.id === userId('Sam'))!.items;

test('a tap ticks and a reset unticks, each answering the board as saved and leaving an audit row that no PIN was asked', async () => {
  const { h, id, tick } = await adults();
  const done = await tick();
  expect(done.status).toBe(200);
  expect(sams(await done.json() as TasksBoard).find((item) => item.id === id)?.done).toBe(true);
  expect(sams(await (await tick({ done: false })).json() as TasksBoard).find((item) => item.id === id)?.done).toBe(false);
  const rows = h.db.query<{ actor: string; meta: string }, [string]>("SELECT actor, meta FROM audit_log WHERE action = 'tasks.mark' AND target = ? ORDER BY rowid").all(id);
  expect(rows.map((row) => JSON.parse(row.meta))).toEqual([true, false].map((state) => ({ for: userId('Sam'), day: DAY, part: 'anytime', done: state, via: 'wall', pin: 'off' })));
  expect(rows.every((row) => row.actor.startsWith('anon'))).toBe(true);
});

test('the points go to the person whose task it is, and a reset takes them back', async () => {
  const { h, tick } = await adults();
  expect((await h.call('Sam', `/api/m/tasks/koin/people/${userId('Sam')}`, 'PUT', { earns: true })).status).toBe(200);
  await tick();
  expect(h.balance('Sam')).toBe(7);
  await tick({ done: false });
  expect(h.balance('Sam')).toBe(0);
});

test('it is refused while the PIN is on, or kids are', async () => {
  const { h, tick, events } = await adults();
  for (const house of [{ pin: 'on', kids: 'off' }, { pin: 'off', kids: 'on' }] as const) {
    setHouseSettings(h.db, house);
    expect((await tick()).status).toBe(403);
  }
  expect(events()).toBe(0);
});

test('only the wall’s own networks reach it, never a proxy', async () => {
  const { tick, events } = await adults();
  expect((await tick({}, '203.0.113.9')).status).toBe(404);
  expect((await tick({}, '127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })).status).toBe(404);
  // A trusted proxy that names its client only in x-forwarded-for reaches the server with a LAN address of its own.
  const trust = process.env.BURROW_TRUST_PROXY;
  process.env.BURROW_TRUST_PROXY = '1';
  try {
    for (const header of ['x-forwarded-for', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'true-client-ip']) expect((await tick({}, '127.0.0.1', { [header]: '203.0.113.9' })).status).toBe(404);
  } finally {
    if (trust === undefined) delete process.env.BURROW_TRUST_PROXY; else process.env.BURROW_TRUST_PROXY = trust;
  }
  delete process.env.BURROW_WALL_NETS;
  expect((await tick()).status).toBe(404);
  expect(events()).toBe(0);
});

test('only today’s own task of someone on the board, with nothing extra sent', async () => {
  const { h, tick, events } = await adults();
  createUser(h.db, { name: 'Visitor', username: 'pat.visitor', role: 'guest', auth_kind: 'password', glyph: '🙂' });
  const guest = h.db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'pat.visitor'").get()!.id;
  for (const bad of [{ user_id: userId('Alex') }, { user_id: guest }, { user_id: 'nobody' }, { day: '2026-10-23' }, { part: 'morning' }, { task_id: 'nothing' }, { done: 'yes' }, { user_id: null }, { step_id: 'x' }]) {
    const status = (await tick(bad)).status;
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
  }
  h.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), userId('Sam'));
  expect((await tick()).status).toBe(400);
  expect(events()).toBe(0);
});

test('nothing else on the wall opens without a PIN', async () => {
  const { h, id } = await adults();
  for (const [path, method, body] of [['/list', 'GET', undefined], ['/marks', 'POST', { task_id: id, done: true }], [`/tasks/${id}`, 'PATCH', { name: 'x' }], ['/koin/shop', 'GET', undefined], ['/zone-mode/start', 'POST', {}]] as const) {
    const res = await h.app.fetch(new Request(`http://burrow.local/api/panel/m/tasks${path}`, { method, headers: { host: 'burrow.local', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), '127.0.0.1');
    expect(res.status).toBe(403);
  }
});

test('the panel says taps only to a wall whose tick would be taken', async () => {
  const { h } = await adults();
  const taps = async (ip: string) => (await (await h.app.fetch(new Request('http://burrow.local/api/panel'), ip)).json() as { taps?: true }).taps;
  expect(await taps('127.0.0.1')).toBe(true);
  expect(await taps('203.0.113.9')).toBeUndefined();
  setHouseSettings(h.db, { pin: 'on' });
  expect(await taps('127.0.0.1')).toBeUndefined();
});
