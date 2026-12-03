// Burrow Koin's shop and requests, the server's half (run ISA wall-kit
// F9, release G4: ISC-81, ISC-82, ISC-83, ISC-84, ISC-89, ISC-122, ISC-126, ISC-135,
// ISC-140). Every item, price and reason here is made up.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';
import { COOKIE } from '../server/auth.ts';
import { sha256 } from '../server/lib/ids.ts';

const HOUSE = '192.0.2.150', STUDIO = '198.51.100.204';
let saved: string | undefined;
beforeEach(() => { saved = process.env.BURROW_WALL_NETS; process.env.BURROW_WALL_NETS = '192.0.2.0/24'; });
afterEach(() => { if (saved === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = saved; cleanupTasks(); });

type House = ReturnType<typeof koinHouse>;
const key = () => crypto.randomUUID();
/** A request to the wall's Tasks door from one address, with a wall session if given. */
const wallFrom = (h: House, ip: string, path: string, method = 'GET', body?: unknown, session?: string, headers: Record<string, string> = {}) =>
  h.app.fetch(new Request(`http://burrow.local/api/panel/m/tasks${path}`, { method, headers: { host: 'burrow.local', 'content-type': 'application/json', ...(session ? { 'x-burrow-wall-session': session } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), ip);
/** The price a thing has now, as her shop showed it to her the moment before she tapped. */
const priceNow = (h: House, item_id: string) => h.db.query<{ price: number }, [string]>('SELECT price FROM tasks_koin_items WHERE id=?').get(item_id)?.price ?? 1;
/** She taps Ask for it on a thing, carrying the price she saw (by default the price it has now). */
const ask = (h: House, session: string, item_id: string, request_key = key(), ip = HOUSE, price = priceNow(h, item_id)) => wallFrom(h, ip, '/koin/requests', 'POST', { item_id, request_key, price }, session);
const phone = (h: House, path: string, method = 'GET', body?: unknown, who = 'Sam') => h.call(who, `/api/m/tasks${path}`, method, body);
const item = async (h: House, name: string, price: number, picture = 'cupcake') => {
  const res = await phone(h, '/koin/items', 'POST', { name, picture, price });
  if (res.status !== 200) throw new Error(`item ${res.status} ${await res.text()}`);
  return (await res.json() as { id: string }).id;
};
const give = async (h: House, name: string, amount: number) => {
  const res = await phone(h, '/koin/hand', 'POST', { user_id: userId(name), amount, reason: 'A made-up reason', request_key: key() });
  if (res.status !== 200) throw new Error(`give ${res.status}`);
};
/** A girl switched on with `amount` to spend, her PIN session open at the wall. */
async function girlWith(h: House, name: string, amount: number) {
  h.switchOn(name);
  if (amount) await give(h, name, amount);
  return h.wall(name);
}
const holds = (h: House, name: string) => h.db.query<{ kind: string; amount: number; item_name: string | null }, [string]>("SELECT kind, amount, item_name FROM tasks_koin WHERE user_id=? AND kind IN ('hold','spend','refund') ORDER BY seq").all(userId(name));

describe('price list', () => {
  test('nothing is preset; a parent on a phone adds, changes and takes out a thing, each with a picture and a whole price (ISC-81)', async () => {
    const h = koinHouse();
    expect((await (await phone(h, '/koin/family')).json() as any).shop).toEqual([]);
    const id = await item(h, 'A made-up campfire', 80, 'campfire');
    expect((await phone(h, `/koin/items/${id}`, 'PATCH', { price: 75, name: 'A made-up backyard campfire' })).status).toBe(200);
    expect((await (await phone(h, '/koin/family')).json() as any).shop).toEqual([{ id, name: 'A made-up backyard campfire', picture: 'campfire', price: 75 }]);
    // Only the picture kit's eleven shop keys: its fallback 'any' and the names it does not hold are refused.
    for (const picture of ['any', 'icecream', 'latenight']) expect((await phone(h, '/koin/items', 'POST', { name: 'X', picture, price: 5 })).status, picture).toBe(400);
    const iceCream = await item(h, 'A made-up ice cream trip', 25, 'ice-cream');
    expect((await phone(h, `/koin/items/${id}`, 'PATCH', { picture: 'any' })).status).toBe(400);
    expect((await phone(h, `/koin/items/${iceCream}/archive`, 'POST')).status).toBe(200);
    for (const bad of [{ name: 'X', picture: 'rocket', price: 5 }, { name: 'X', picture: 'kite', price: 2.5 }, { name: 'X', picture: 'kite', price: 0 }, { name: '', picture: 'kite', price: 5 }, { name: 'X', picture: 'kite' }])
      expect((await phone(h, '/koin/items', 'POST', bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await phone(h, `/koin/items/${id}/archive`, 'POST')).status).toBe(200);
    expect((await (await phone(h, '/koin/family')).json() as any).shop).toEqual([]);
    expect(h.db.query('SELECT archived_at FROM tasks_koin_items WHERE id=?').get(id)).not.toEqual({ archived_at: null });
  });

  test('parents only: no girl, agent token, wall session or parent viewing as someone sets the price list, says yes or says no; nothing is written (ISC-89, ISC-135)', async () => {
    const h = koinHouse();
    const id = await item(h, 'A made-up kite', 4, 'kite');
    const session = await girlWith(h, 'Nora', 10);
    const asked = await (await ask(h, session, id)).json() as { seq: number };
    const before = { items: h.db.query('SELECT * FROM tasks_koin_items').all(), ledger: h.db.query('SELECT * FROM tasks_koin').all() };
    const writes: [string, string, unknown][] = [['POST', '/koin/items', { name: 'A made-up toy', picture: 'gift', price: 3 }], ['PATCH', `/koin/items/${id}`, { price: 1 }], ['POST', `/koin/items/${id}/archive`, undefined], ['POST', `/koin/requests/${asked.seq}/yes`, undefined], ['POST', `/koin/requests/${asked.seq}/no`, undefined]];
    const pat = h.token('A made-up voice', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
    const raw = crypto.randomUUID();
    h.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES (?,?,?,'2099-01-01',?)").run(sha256(raw), userId('Sam'), new Date().toISOString(), userId('Eli'));
    const parentAtWall = await h.wall('Nora', 'Sam');
    for (const [method, path, body] of writes) {
      expect((await h.call('Nora', `/api/m/tasks${path}`, method, body)).status, `girl ${path}`).toBe(403);
      expect((await h.bearer(pat, `/api/m/tasks${path}`, method, body)).status, `agent ${path}`).toBe(403);
      expect((await h.app.fetch(new Request(`http://burrow.local/api/m/tasks${path}`, { method, headers: { host: 'burrow.local', 'content-type': 'application/json', cookie: `${COOKIE}=${raw}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))).status, `viewing as ${path}`).toBe(403);
      // At the wall, a parent's PIN included, every one of them is no route at all.
      expect((await wallFrom(h, HOUSE, path, method, body, parentAtWall)).status, `wall ${path}`).toBe(404);
      expect((await h.app.fetch(new Request(`http://burrow.local/api/m/tasks${path}`, { method, headers: { host: 'burrow.local', 'content-type': 'application/json', 'x-burrow-wall-session': parentAtWall, cookie: '' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))).status, `wall header ${path}`).toBeGreaterThanOrEqual(401);
    }
    expect({ items: h.db.query('SELECT * FROM tasks_koin_items').all(), ledger: h.db.query('SELECT * FROM tasks_koin').all() }).toEqual(before);
  });
});

describe('shop', () => {
  test('behind her PIN she sees each thing, its price, whether she can get it and how many more she needs (ISC-82)', async () => {
    const h = koinHouse();
    const cheap = await item(h, 'A made-up treat', 6), dear = await item(h, 'A made-up fort night', 45, 'fort');
    const session = await girlWith(h, 'Nora', 20);
    const shop = await (await wallFrom(h, HOUSE, '/koin/shop', 'GET', undefined, session)).json() as any;
    expect(shop).toMatchObject({ user_id: userId('Nora'), balance: 20, waiting: [], answered: [], most_waiting: 3 });
    expect(shop.items).toEqual([
      { id: cheap, name: 'A made-up treat', picture: 'cupcake', price: 6, can: true, more: 0, asked: false },
      { id: dear, name: 'A made-up fort night', picture: 'fort', price: 45, can: false, more: 25, asked: false },
    ]);
    expect((await wallFrom(h, HOUSE, '/koin/shop')).status).toBe(403);
  });
});

describe('request', () => {
  test('a request holds its Koin at once; a parent\'s yes spends it, a no gives it all back, and both show at the wall (ISC-83)', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6), kite = await item(h, 'A made-up kite', 4, 'kite');
    const session = await girlWith(h, 'Nora', 20);
    const first = await (await ask(h, session, treat)).json() as any;
    expect(first).toMatchObject({ state: 'asked', balance: 14 });
    expect(first.shop.waiting).toEqual([expect.objectContaining({ item_name: 'A made-up treat', price: 6 })]);
    expect(first.shop.items.find((i: any) => i.id === treat).asked).toBe(true);
    const second = await (await ask(h, session, kite)).json() as any;
    expect(second.balance).toBe(10);
    expect((await (await phone(h, `/koin/requests/${first.seq}/yes`, 'POST')).json() as any)).toMatchObject({ state: 'done', outcome: 'yes' });
    expect((await (await phone(h, `/koin/requests/${second.seq}/no`, 'POST', undefined, 'Alex')).json() as any)).toMatchObject({ state: 'done', outcome: 'no' });
    expect(h.balance('Nora')).toBe(14);
    expect(holds(h, 'Nora')).toEqual([
      { kind: 'hold', amount: -6, item_name: 'A made-up treat' }, { kind: 'hold', amount: -4, item_name: 'A made-up kite' },
      { kind: 'spend', amount: 0, item_name: null }, { kind: 'refund', amount: 4, item_name: null },
    ]);
    const shop = await (await wallFrom(h, HOUSE, '/koin/shop', 'GET', undefined, session)).json() as any;
    expect(shop.waiting).toEqual([]);
    expect(shop.answered.map((a: any) => [a.item_name, a.outcome, typeof a.by])).toEqual([['A made-up kite', 'no', 'string'], ['A made-up treat', 'yes', 'string']]);
    // The parents' page: nothing waiting, both answered today, by name.
    const asks = (await (await phone(h, '/koin/family')).json() as any).asks;
    expect(asks.waiting).toEqual([]);
    expect(asks.answered_today.map((a: any) => [a.name, a.item_name, a.outcome, a.by])).toEqual([['Nora', 'A made-up kite', 'no', 'Alex'], ['Nora', 'A made-up treat', 'yes', 'Sam']]);
  });

  test('cannot afford: a request for more than she has is not made, and says how many more (ISC-84)', async () => {
    const h = koinHouse();
    const fort = await item(h, 'A made-up fort night', 45, 'fort');
    const session = await girlWith(h, 'Nora', 20);
    expect(await (await ask(h, session, fort)).json()).toMatchObject({ state: 'cannot_afford', balance: 20, more: 25 });
    expect(holds(h, 'Nora')).toEqual([]);
  });

  test('holds add up: her waiting requests together never hold more than she has (ISC-122)', async () => {
    const h = koinHouse();
    const twelve = await item(h, 'A made-up movie pick', 12, 'popcorn');
    const session = await girlWith(h, 'Nora', 20);
    expect((await (await ask(h, session, twelve)).json() as any).state).toBe('asked');
    expect(await (await ask(h, session, twelve)).json()).toMatchObject({ state: 'cannot_afford', balance: 8, more: 4 });
    expect(holds(h, 'Nora').reduce((s, r) => s - r.amount, 0)).toBe(12);
  });

  test('at most three wait at once: the fourth is refused until one is answered (ISC-126)', async () => {
    const h = koinHouse();
    const one = await item(h, 'A made-up sticker', 1, 'gift');
    const session = await girlWith(h, 'Nora', 20);
    const seqs: number[] = [];
    for (let i = 0; i < 3; i++) seqs.push((await (await ask(h, session, one)).json() as any).seq);
    expect(await (await ask(h, session, one)).json()).toMatchObject({ state: 'three_waiting', balance: 17 });
    expect((await phone(h, `/koin/requests/${seqs[0]}/yes`, 'POST')).status).toBe(200);
    expect((await (await ask(h, session, one)).json() as any).state).toBe('asked');
  });

  test('a retry with the same key answers the first request and writes nothing; the same key for another thing is refused', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6), kite = await item(h, 'A made-up kite', 4, 'kite');
    const session = await girlWith(h, 'Nora', 20);
    const k = key();
    const first = await (await ask(h, session, treat, k)).json() as any;
    expect(await (await ask(h, session, treat, k)).json()).toMatchObject({ state: 'already', seq: first.seq, balance: 14 });
    expect((await ask(h, session, kite, k)).status).toBe(409);
    expect(holds(h, 'Nora')).toHaveLength(1);
  });

  test('a thing renamed at the same price between her look and her tap is never held (fix round, digest #3)', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6);
    const session = await girlWith(h, 'Nora', 100);
    const askAs = (name: string) => wallFrom(h, HOUSE, '/koin/requests', 'POST', { item_id: treat, request_key: key(), price: 6, name }, session);
    // She sees "A made-up treat" at 6; a parent renames it, same price, before her tap lands.
    expect((await phone(h, `/koin/items/${treat}`, 'PATCH', { name: 'A made-up kite' })).status).toBe(200);
    const renamed = await (await askAs('A made-up treat')).json() as any;
    expect(renamed).toMatchObject({ state: 'name_changed', balance: 100, name: 'A made-up kite' });
    expect(renamed.shop.items.find((i: any) => i.id === treat)).toMatchObject({ name: 'A made-up kite', asked: false });
    expect(holds(h, 'Nora')).toEqual([]);
    // Asked again by the name she now sees, it is held under that name.
    expect(await (await askAs('A made-up kite')).json()).toMatchObject({ state: 'asked', balance: 94 });
    expect(holds(h, 'Nora')).toEqual([{ kind: 'hold', amount: -6, item_name: 'A made-up kite' }]);
    expect((await wallFrom(h, HOUSE, '/koin/requests', 'POST', { item_id: treat, request_key: key(), price: 6, name: 7 }, session)).status).toBe(400);
  });

  test('a price changed between her look and her tap is never held: nothing is set aside, and the answer says so with the fresh shop', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6);
    const session = await girlWith(h, 'Nora', 100);
    // She sees the treat at 6; a parent re-prices it to 60 before her tap lands.
    expect((await phone(h, `/koin/items/${treat}`, 'PATCH', { price: 60 })).status).toBe(200);
    const raised = await (await ask(h, session, treat, key(), HOUSE, 6)).json() as any;
    expect(raised).toMatchObject({ state: 'price_changed', balance: 100, price: 60 });
    expect(raised.shop.items.find((i: any) => i.id === treat)).toMatchObject({ price: 60, asked: false });
    expect(holds(h, 'Nora')).toEqual([]);
    // Lowered under her tap: also not held at a price she did not read.
    expect((await phone(h, `/koin/items/${treat}`, 'PATCH', { price: 3 })).status).toBe(200);
    expect(await (await ask(h, session, treat, key(), HOUSE, 60)).json()).toMatchObject({ state: 'price_changed', price: 3 });
    expect(holds(h, 'Nora')).toEqual([]);
    // Asked again at the price she now sees, it is held at that price; an ask with no price is refused.
    expect(await (await ask(h, session, treat, key(), HOUSE, 3)).json()).toMatchObject({ state: 'asked', balance: 97 });
    expect((await wallFrom(h, HOUSE, '/koin/requests', 'POST', { item_id: treat, request_key: key() }, session)).status).toBe(400);
    expect(holds(h, 'Nora')).toEqual([{ kind: 'hold', amount: -3, item_name: 'A made-up treat' }]);
  });

  test('only her own PIN asks; a thing taken out of the shop cannot be asked for', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6);
    await girlWith(h, 'Nora', 20);
    expect((await ask(h, await h.wall('Nora', 'Sam'), treat)).status).toBe(403);
    expect((await wallFrom(h, HOUSE, '/koin/requests', 'POST', { item_id: treat, request_key: key() })).status).toBe(403);
    expect((await phone(h, `/koin/items/${treat}/archive`, 'POST')).status).toBe(200);
    expect(await (await ask(h, await h.wall('Nora'), treat)).json()).toMatchObject({ state: 'not_in_shop' });
    expect(holds(h, 'Nora')).toEqual([]);
  });

  test('asking answers only the wall\'s own networks: refused from another network, while the setting is unset, and through the public door', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6);
    const session = await girlWith(h, 'Nora', 20);
    expect((await ask(h, session, treat, key(), STUDIO)).status).toBe(404);
    expect((await wallFrom(h, HOUSE, '/koin/requests', 'POST', { item_id: treat, request_key: key() }, session, { 'cf-connecting-ip': HOUSE })).status).toBe(404);
    delete process.env.BURROW_WALL_NETS;
    expect((await ask(h, session, treat)).status).toBe(404);
    expect(holds(h, 'Nora')).toEqual([]);
    process.env.BURROW_WALL_NETS = '192.0.2.0/24';
    expect((await ask(h, session, treat)).status).toBe(200);
  });
});

describe('decided once', () => {
  test('two parents answer the same request: the first stands, the other is told who answered and how (ISC-140)', async () => {
    const h = koinHouse();
    const treat = await item(h, 'A made-up treat', 6);
    const session = await girlWith(h, 'Nora', 20);
    const asked = await (await ask(h, session, treat)).json() as any;
    expect(await (await phone(h, `/koin/requests/${asked.seq}/yes`, 'POST')).json()).toMatchObject({ state: 'done', outcome: 'yes' });
    expect(await (await phone(h, `/koin/requests/${asked.seq}/no`, 'POST', undefined, 'Alex')).json()).toEqual({ state: 'already', outcome: 'yes', by: 'Sam', user_id: userId('Nora') });
    expect(await (await phone(h, `/koin/requests/${asked.seq}/yes`, 'POST')).json()).toMatchObject({ state: 'already', outcome: 'yes', by: 'Sam' });
    expect(h.db.query('SELECT kind FROM tasks_koin WHERE decides=?').all(asked.seq)).toEqual([{ kind: 'spend' }]);
    expect(h.balance('Nora')).toBe(14);
    // A number that is no request is no request.
    expect((await phone(h, '/koin/requests/999999/yes', 'POST')).status).toBe(404);
  });
});
