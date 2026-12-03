// The shop door on her card at the wall (run ISA wall-kit F9; the approved mockup beats-6-tasks,
// "4 things you can get"). Her list's own read, behind her PIN, carries how many things in the shop she can get now,
// by the shop's own rule; the login-free board never does. People are found by role at run time; every task, item
// and reason here is made up.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';
import { wallShop } from '../server/modules/tasks/koin-shop.ts';
import { shopCanGet } from '../client/src/screens/TasksWall.tsx';
import { shopDoorWords } from '../client/src/screens/TasksWallList.tsx';
import type { TasksToday } from '../client/src/api.ts';

afterEach(cleanupTasks);

function people(h: ReturnType<typeof koinHouse>) {
  const names = (role: string) => h.db.query<{ name: string }, [string]>('SELECT name FROM users WHERE role = ? AND disabled_at IS NULL ORDER BY name').all(role).map((r) => r.name);
  const [girl, other] = names('member'), [parent] = names('admin');
  if (!girl || !other || !parent) throw new Error('the seeded house has no girls or no parent');
  return { girl, other, parent };
}
function item(h: ReturnType<typeof koinHouse>, name: string, price: number) {
  const at = new Date().toISOString();
  h.db.query('INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES (?,?,?,?,NULL,?,?)').run(`item_${crypto.randomUUID()}`, name, 'dice', price, at, at);
}

describe('her list\'s read carries what the shop says she can get', () => {
  test('a girl who earns: the count is the shop\'s own, it follows her balance, and the board never carries it', async () => {
    const h = koinHouse();
    const { girl, other, parent } = people(h);
    h.switchOn(girl);
    for (const [name, price] of [['A made-up game', 3], ['A made-up movie', 8], ['A made-up trip', 50]] as const) item(h, name, price);
    const give = async (amount: number) => expect((await h.call(parent, '/api/m/tasks/koin/hand', 'POST', { user_id: userId(girl), amount, reason: 'A made-up reason', request_key: crypto.randomUUID() })).status).toBe(200);
    await give(10);
    const session = await h.wall(girl);
    const list = async () => await (await h.panel('/list', 'GET', undefined, session)).json() as TasksToday & { shop_can_get?: number };
    const first = await list();
    expect(first.shop_can_get).toBe(2);
    expect(first.shop_can_get).toBe(wallShop(h.db, userId(girl)).items.filter((entry) => entry.can).length);
    await give(45);
    expect((await list()).shop_can_get).toBe(3);
    // A girl who does not earn: her list says nothing about the shop.
    const hers = await (await h.panel('/list', 'GET', undefined, await h.wall(other))).json() as Record<string, unknown>;
    expect('shop_can_get' in hers).toBe(false);
    // The login-free board and the panel carry no count, for anyone.
    expect(JSON.stringify(await (await h.panel('/today')).json())).not.toContain('shop_can_get');
    expect(JSON.stringify(await (await h.call(parent, '/api/panel')).json())).not.toContain('shop_can_get');
  });
});

describe('the door\'s words', () => {
  test('the count in words, and the plain door when the read gave none', () => {
    expect(shopDoorWords(4)).toEqual({ big: '4 things you can get', small: 'in the shop' });
    expect(shopDoorWords(1)).toEqual({ big: '1 thing you can get', small: 'in the shop' });
    expect(shopDoorWords(0)).toEqual({ big: 'Nothing you can get yet', small: 'in the shop' });
    expect(shopDoorWords(null)).toEqual({ big: 'The shop', small: 'see what you can get' });
    expect(shopDoorWords(undefined)).toEqual({ big: 'The shop', small: 'see what you can get' });
  });

  test('only a whole, non-negative count from her list\'s read is taken; a tick\'s answer carries none', () => {
    const day: TasksToday = { day: '2026-11-22', current_part: 'afternoon', user_id: 'p-cora', read_aloud: false, items: [] };
    expect(shopCanGet({ ...day, shop_can_get: 4 } as TasksToday)).toBe(4);
    expect(shopCanGet({ ...day, shop_can_get: 0 } as TasksToday)).toBe(0);
    expect(shopCanGet(day)).toBeNull();
    expect(shopCanGet(null)).toBeNull();
    for (const odd of [-1, 2.5, '4', Number.NaN]) expect(shopCanGet({ ...day, shop_can_get: odd } as unknown as TasksToday)).toBeNull();
  });
});
