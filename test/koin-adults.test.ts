// Koin while the kids switch is off: adults earn and spend their own, and with it on everything is as shipped.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse } from './fixtures/koin.ts';
import { createUser } from '../server/auth.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { userId } from '../server/seed.ts';

let saved: string | undefined;
beforeEach(() => { saved = process.env.BURROW_WALL_NETS; process.env.BURROW_WALL_NETS = '127.0.0.0/8'; });
afterEach(() => { if (saved === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = saved; cleanupTasks(); });

type House = ReturnType<typeof koinHouse>;
const ITEM = { name: 'A made-up movie night', picture: 'popcorn', price: 20 };
const key = () => crypto.randomUUID();
const post = (h: House, who: string, path: string, body?: unknown, method = 'POST') => h.call(who, `/api/m/tasks${path}`, method, body);
const earns = (h: House, who: string, on = true) => post(h, 'Sam', `/koin/people/${userId(who)}`, { earns: on }, 'PUT');
const give = (h: House, who: string, amount: number) => post(h, 'Sam', '/koin/hand', { user_id: userId(who), amount, reason: 'Made up', request_key: key() });
/** Kids off, Sam and Alex (both Keepers) earning with 50 each, and one thing in the shop. */
async function adults() {
  const h = koinHouse();
  setHouseSettings(h.db, { kids: 'off' });
  for (const who of ['Sam', 'Alex']) { expect((await earns(h, who)).status).toBe(200); expect((await give(h, who, 50)).status).toBe(200); }
  const item = (await (await post(h, 'Sam', '/koin/items', ITEM)).json() as { id: string }).id;
  const redeem = (who: string, over: Record<string, unknown> = {}) => post(h, who, '/koin/mine/redeem', { item_id: item, request_key: key(), price: ITEM.price, name: ITEM.name, ...over });
  const setAside = async (who: string) => {
    const res = await h.panel('/koin/requests', 'POST', { item_id: item, request_key: key(), price: ITEM.price }, await h.wall(who));
    return { status: res.status, body: await res.json() as { state: string; seq: number } };
  };
  return { ...h, h, item, redeem, setAside };
}
const kinds = (h: House, who: string) => h.rows(who).map((r) => `${r.kind} ${r.amount} ${r.via}`);

test('kids on: a Keeper cannot be switched on, given Koin, or spend, and no phone spends', async () => {
  const h = koinHouse();
  expect((await earns(h, 'Sam')).status).toBe(400);
  expect((await give(h, 'Sam', 5)).status).toBe(400);
  for (const who of ['Sam', 'Maya']) expect((await post(h, who, '/koin/mine', undefined, 'GET')).status).toBe(403);
  h.switchOn('Maya'); await give(h, 'Maya', 50);
  expect((await post(h, 'Maya', '/koin/mine/redeem', { item_id: 'x', request_key: key(), price: 1, name: 'x' })).status).toBe(403);
  expect(kinds(h, 'Maya')).toEqual(['give 50 phone']);
});

test('kids off: a Keeper’s tick earns, and an untick gives it back', async () => {
  const { h } = await adults();
  const id = await h.task({ name: 'A made-up job', who: [userId('Sam')], worth: 7 });
  await h.tick('Sam', id);
  expect(h.balance('Sam')).toBe(57);
  await h.tick('Sam', id, false);
  expect(h.balance('Sam')).toBe(50);
});

test('one tap redeems: both rows at once, and a retry with the same key never spends twice', async () => {
  const { h, redeem } = await adults();
  const request_key = key();
  expect(await (await redeem('Alex', { request_key })).json()).toMatchObject({ state: 'redeemed', balance: 30, shop: { balance: 30, waiting: [] } });
  expect(await (await redeem('Alex', { request_key })).json()).toMatchObject({ state: 'already', balance: 30 });
  expect(kinds(h, 'Alex')).toEqual(['give 50 phone', 'hold -20 phone', 'spend 0 phone']);
  expect((await redeem('Sam', { request_key })).status).toBe(409);
  expect(kinds(h, 'Sam')).toEqual(['give 50 phone']);
});

test('nothing is spent at a price or name not seen, or beyond the balance', async () => {
  const { h, item, redeem } = await adults();
  expect(await (await redeem('Sam', { price: 19 })).json()).toMatchObject({ state: 'price_changed', price: 20 });
  expect(await (await redeem('Sam', { name: 'Another' })).json()).toMatchObject({ state: 'name_changed' });
  await post(h, 'Sam', `/koin/items/${item}`, { price: 51 }, 'PATCH');
  expect(await (await redeem('Sam', { price: 51 })).json()).toMatchObject({ state: 'cannot_afford', more: 1 });
  for (const bad of [{ price: 0 }, { price: 1.5 }, { request_key: 'x' }, { user_id: userId('Alex') }]) expect((await redeem('Sam', bad)).status).toBe(400);
  expect(kinds(h, 'Sam')).toEqual(['give 50 phone']);
});

test('the wall only sets aside; the owner finishes or puts it back on a phone, and nobody else can', async () => {
  const { h, setAside } = await adults();
  const first = await setAside('Sam'), second = await setAside('Sam');
  expect([first.status, first.body.state, h.balance('Sam')]).toEqual([200, 'asked', 10]);
  for (const path of [`/koin/mine/${first.body.seq}/finish`, `/koin/mine/${first.body.seq}/put-back`]) expect((await post(h, 'Alex', path)).status).toBe(404);
  for (const path of [`/koin/requests/${first.body.seq}/yes`, `/koin/requests/${first.body.seq}/no`]) expect((await post(h, 'Alex', path)).status).toBe(403);
  const asks = async (who: string) => (await (await post(h, who, '/koin/family', undefined, 'GET')).json() as { asks: { waiting: unknown[] } }).asks.waiting.length;
  expect([await asks('Sam'), await asks('Alex')]).toEqual([2, 0]);
  expect(await (await post(h, 'Sam', `/koin/mine/${first.body.seq}/finish`)).json()).toMatchObject({ state: 'done', outcome: 'yes' });
  expect(await (await post(h, 'Sam', `/koin/mine/${first.body.seq}/put-back`)).json()).toMatchObject({ state: 'already', outcome: 'yes' });
  expect(await (await post(h, 'Sam', `/koin/mine/${second.body.seq}/put-back`)).json()).toMatchObject({ state: 'done', outcome: 'no' });
  expect(h.balance('Sam')).toBe(30);
});

test('a Keeper’s PIN on someone else’s list, the wall, an agent and a guest never spend', async () => {
  const { h, db, item, redeem } = await adults();
  const own = async (list: string, pin: string) => (await (await h.panel('/koin/shop', 'GET', undefined, await h.wall(list, pin))).json() as { own?: boolean }).own;
  expect([await own('Sam', 'Sam'), await own('Alex', 'Sam')]).toEqual([true, false]);
  const other = await h.panel('/koin/requests', 'POST', { item_id: item, request_key: key(), price: 20 }, await h.wall('Alex', 'Sam'));
  expect(other.status).toBe(403);
  expect((await h.panel('/koin/mine', 'GET', undefined, await h.wall('Sam'))).status).toBe(404);
  const token = h.token('A made-up helper', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
  expect((await h.bearer(token, '/api/m/tasks/koin/mine')).status).toBe(403);
  expect((await h.bearer(token, '/api/m/tasks/koin/mine/redeem', 'POST', { item_id: item, request_key: key(), price: 20, name: ITEM.name })).status).toBe(403);
  const guest = createUser(db, { name: 'Visitor', username: 'pat.visitor', role: 'guest', auth_kind: 'password', glyph: '🙂' });
  expect((await post(h, 'Sam', `/koin/people/${guest.id}`, { earns: true }, 'PUT')).status).toBe(400);
  expect((await redeem('Maya')).status).toBe(200);
  expect(kinds(h, 'Maya')).toEqual([]);
});

test('kids back on: the balance and history stay, earning stops, and a parent answers what was left waiting', async () => {
  const { h, db, setAside } = await adults();
  const id = await h.task({ name: 'A made-up job', who: [userId('Sam')], worth: 7 });
  const left = await setAside('Sam');
  setHouseSettings(db, { kids: 'on' });
  await h.tick('Sam', id);
  expect(h.balance('Sam')).toBe(30);
  expect((await post(h, 'Alex', `/koin/requests/${left.body.seq}/no`)).status).toBe(200);
  expect(h.balance('Sam')).toBe(50);
  const people = async () => (await (await post(h, 'Sam', '/koin/family', undefined, 'GET')).json() as { people: { name: string }[] }).people.map((p) => p.name);
  expect(await people()).toEqual(['Maya', 'Leo', 'Nora', 'Eli']);
  setHouseSettings(db, { kids: 'off' });
  expect(await people()).toEqual(['Alex', 'Sam', 'Maya', 'Leo', 'Nora', 'Eli']);
});
