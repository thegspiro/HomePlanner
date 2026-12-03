// Burrow Koin's phone routes and their gate (run ISA wall-kit F9:
// ISC-76, ISC-85, ISC-89, ISC-134, ISC-135, ISC-139, ISC-147). Names of tasks
// and reasons are made up.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';
import { COOKIE } from '../server/auth.ts';
import { sha256 } from '../server/lib/ids.ts';

afterEach(cleanupTasks);

const key = () => crypto.randomUUID();

/** Every Koin write a parent makes on a phone, each with a body that would succeed for her. */
function writes(task: string) {
  return [
    ['PUT', `/koin/pay/${task}`, { koin: 9 }],
    ['POST', '/koin/hand', { user_id: userId('Nora'), amount: 3, reason: 'For a made-up kindness', request_key: key() }],
    ['PUT', `/koin/people/${userId('Nora')}`, { earns: false }],
  ] as const;
}

/** A cookie session for a person by id, optionally viewing as someone else. */
function session(h: ReturnType<typeof koinHouse>, user: string, actingAs: string | null = null): string {
  const raw = crypto.randomUUID();
  h.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES (?,?,?,'2099-01-01',?)").run(sha256(raw), user, new Date().toISOString(), actingAs);
  return `${COOKIE}=${raw}`;
}
const send = (h: ReturnType<typeof koinHouse>, path: string, method: string, headers: Record<string, string>, body?: unknown) =>
  h.app.fetch(new Request(`http://burrow.local${path}`, { method, headers: { host: 'burrow.local', 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));

async function koinTask(h: ReturnType<typeof koinHouse>) {
  h.switchOn('Nora');
  const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 5 });
  await h.tick('Nora', id);
  return id;
}
const ledger = (h: ReturnType<typeof koinHouse>) => h.db.query('SELECT * FROM tasks_koin ORDER BY seq').all();
const people = (h: ReturnType<typeof koinHouse>) => h.db.query('SELECT * FROM tasks_koin_people ORDER BY user_id').all();
const worth = (h: ReturnType<typeof koinHouse>, id: string) => h.db.query<{ worth: number }, [string]>('SELECT worth FROM tasks_tasks WHERE id=?').get(id)!.worth;

describe('parents only', () => {
  test('a parent signed in on a phone does each write with one tap', async () => {
    const h = koinHouse();
    const id = await koinTask(h);
    for (const [method, path, body] of writes(id)) {
      const res = await h.call('Sam', `/api/m/tasks${path}`, method, body);
      expect(res.status, `${method} ${path} ${await res.clone().text()}`).toBe(200);
    }
    expect(worth(h, id)).toBe(9);
  });

  test('every other caller is refused every write, and nothing is written', async () => {
    const h = koinHouse();
    const id = await koinTask(h);
    const guest = crypto.randomUUID();
    h.db.query(`INSERT INTO users (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at)
      VALUES (?, ?, ?, ?, 'guest', 'password', NULL, 'G', NULL, NULL, 99, ?)`).run(guest, 'made-up-guest', 'made.up.guest', 'A Made-up Guest', new Date().toISOString());
    const keeper = h.token('A made-up helper', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
    const voice = h.token('A made-up voice', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
    const girlsHelper = h.token('A made-up girl helper', ['tasks:read', 'tasks:write'], 'Nora');
    const parentAtWall = await h.wall('Nora', 'Sam');
    const girlAtWall = await h.wall('Nora');
    const before = { ledger: ledger(h), people: people(h), worth: worth(h, id) };
    const callers: [string, (method: string, path: string, body: unknown) => Promise<Response>, number[]][] = [
      ['a girl signed in', (m, p, b) => h.call('Nora', `/api/m/tasks${p}`, m, b), [403]],
      ['a guest signed in', (m, p, b) => send(h, `/api/m/tasks${p}`, m, { cookie: session(h, guest) }, b), [403, 404]],
      ['nobody signed in', (m, p, b) => send(h, `/api/m/tasks${p}`, m, {}, b), [401]],
      ['a parent\'s keeper agent', (m, p, b) => h.bearer(keeper, `/api/m/tasks${p}`, m, b), [403]],
      ['a Pat-shaped token (tasks read, write and keeper, tied to a parent)', (m, p, b) => h.bearer(voice, `/api/m/tasks${p}`, m, b), [403]],
      ['a girl\'s agent', (m, p, b) => h.bearer(girlsHelper, `/api/m/tasks${p}`, m, b), [403]],
      ['a parent viewing as a girl', (m, p, b) => send(h, `/api/m/tasks${p}`, m, { cookie: session(h, userId('Alex'), userId('Nora')) }, b), [403]],
      ['a parent signed in, carrying a wall session', (m, p, b) => h.call('Sam', `/api/m/tasks${p}`, m, b, { 'x-burrow-wall-session': parentAtWall }), [403]],
      ['a parent\'s PIN at the wall', (m, p, b) => h.panel(p, m, b, parentAtWall), [404]],
      ['a girl\'s PIN at the wall', (m, p, b) => h.panel(p, m, b, girlAtWall), [404]],
      ['the wall with no PIN', (m, p, b) => h.panel(p, m, b), [404]],
    ];
    let tried = 0;
    for (const [who, call, statuses] of callers) {
      for (const [method, path, body] of writes(id)) {
        const res = await call(method, path, body);
        expect(statuses, `${who}: ${method} ${path} answered ${res.status} ${await res.clone().text()}`).toContain(res.status);
        tried++;
      }
    }
    expect(tried).toBe(callers.length * 3);
    expect({ ledger: ledger(h), people: people(h), worth: worth(h, id) }).toEqual(before);
  });

  test('the parents\' read: a parent and her keeper agent read it; a girl, an agent without keeper and the wall cannot', async () => {
    const h = koinHouse();
    await koinTask(h);
    expect((await h.call('Sam', '/api/m/tasks/koin/family')).status).toBe(200);
    expect((await h.bearer(h.token('A made-up helper', ['tasks:read', 'tasks:keeper'], 'Sam'), '/api/m/tasks/koin/family')).status).toBe(200);
    expect((await h.bearer(h.token('A made-up reader', ['tasks:read'], 'Sam'), '/api/m/tasks/koin/family')).status).toBe(403);
    expect((await h.call('Nora', '/api/m/tasks/koin/family')).status).toBe(403);
    expect((await h.panel('/koin/family', 'GET', undefined, await h.wall('Nora', 'Sam'))).status).toBe(404);
  });

  test('even past every route, a give, a spend or a refused refund written as from the wall is refused by the table', async () => {
    const h = koinHouse();
    await koinTask(h);
    const at = new Date().toISOString();
    // A real waiting request to decide, asked at the wall as the shop will ask it, so the yes and the no
    // below are refused for where they came from and not for answering something that is not a request.
    h.db.query("INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES ('item_made_up','A made-up treat','treat',3,NULL,?,?)").run(at, at);
    const asked = Number(h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,item_id,item_name,request_key,by_person,actor,via,at) VALUES (?,'hold',-3,'item_made_up','A made-up treat','wall-ask-0001',?,?,'wall',?)")
      .run(userId('Nora'), userId('Nora'), `user:${userId('Nora')}`, at).lastInsertRowid);
    const insert = (sql: string) => () => h.db.query(sql).run(userId('Nora'), userId('Sam'), `user:${userId('Sam')}`, at);
    expect(insert("INSERT INTO tasks_koin(user_id,kind,amount,request_key,reason,by_person,actor,via,at) VALUES (?,'give',5,'wall-key-0001','A made-up reason',?,?,'wall',?)")).toThrow('koin_phone_only');
    expect(insert(`INSERT INTO tasks_koin(user_id,kind,amount,decides,by_person,actor,via,at) VALUES (?,'spend',0,${asked},?,?,'wall',?)`)).toThrow('koin_phone_only');
    expect(insert(`INSERT INTO tasks_koin(user_id,kind,amount,decides,reason,by_person,actor,via,at) VALUES (?,'refund',3,${asked},'refused',?,?,'wall',?)`)).toThrow('koin_phone_only');
    // The same yes from a phone is let through, so the three refusals above were the via guard's.
    expect(insert(`INSERT INTO tasks_koin(user_id,kind,amount,decides,by_person,actor,via,at) VALUES (?,'spend',0,${asked},?,?,'phone',?)`)).not.toThrow();
  });
});

describe('the wall and agents on the task routes that already exist', () => {
  test('a parent\'s PIN at the wall keeps every power: what a task pays, its shape, and setting a PIN (ISC-134)', async () => {
    const h = koinHouse();
    const id = await koinTask(h);
    const parentAtWall = await h.wall('Nora', 'Sam');
    expect((await h.panel(`/tasks/${id}`, 'PATCH', { worth: 7 }, parentAtWall)).status).toBe(200);
    expect(worth(h, id)).toBe(7);
    expect((await h.panel(`/tasks/${id}`, 'PATCH', { parts: 7 }, parentAtWall)).status).toBe(200);
    expect((await h.panel(`/tasks/${id}/assign`, 'POST', { who: [userId('Nora'), userId('Eli')] }, parentAtWall)).status).toBe(200);
    expect((await h.panel(`/people/${userId('Eli')}/pin`, 'POST', { pin: '8642' }, parentAtWall)).status).toBe(200);
    // And a tick at the wall still moves Koin, as Alex accepted. The morning: with the anytime part
    // paid earlier today the grown task has room for two more parts, and that room goes to the
    // morning and the afternoon (the day's order), which is what her list says (the Koin review's finding 4).
    expect((await h.panel('/marks', 'POST', { task_id: id, user_id: userId('Nora'), part: 'morning', done: true }, parentAtWall)).status).toBe(200);
    expect(h.rows('Nora').at(-1)).toMatchObject({ kind: 'earn', amount: 7, via: 'wall' });
    // And it still archives a task that pays.
    expect((await h.panel(`/tasks/${id}/archive`, 'POST', {}, parentAtWall)).status).toBe(200);
  });

  test('no agent token sets what a task pays, changes the shape of one that pays, archives one, or sets a PIN (ISC-135, ISC-147)', async () => {
    const h = koinHouse();
    const id = await koinTask(h);
    const free = await h.task({ name: 'A made-up job that pays nothing', who: [userId('Nora')] });
    const pat = h.token('A made-up voice', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
    const refused: [string, string, unknown][] = [
      ['POST', '/tasks', { name: 'A made-up new job', worth: 4 }],
      ['PATCH', `/tasks/${free}`, { worth: 4 }],
      ['PATCH', `/tasks/${id}`, { worth: null }],
      ['PATCH', `/tasks/${id}`, { parts: 7 }],
      ['PATCH', `/tasks/${id}`, { rule: 'every Monday' }],
      ['PATCH', `/tasks/${id}`, { steps: ['A made-up step'] }],
      ['POST', `/tasks/${id}/assign`, { who: [userId('Nora'), userId('Eli')] }],
      ['POST', `/tasks/${id}/assign`, { who: [userId('Nora'), userId('Eli')], mode: 'turns' }],
      ['POST', `/people/${userId('Eli')}/pin`, { pin: '8642' }],
      // Archiving a paying task ends its schedule and who does it, for good (the keeper's call on the
      // Koin review's finding 2, 2026-11-22, matching Alex's rule that an agent never changes either).
      ['POST', `/tasks/${id}/archive`, {}],
    ];
    const before = h.db.query('SELECT * FROM tasks_versions ORDER BY seq').all();
    for (const [method, path, body] of refused) {
      const res = await h.bearer(pat, `/api/m/tasks${path}`, method, body);
      expect(res.status, `${method} ${path} ${JSON.stringify(body)} ${await res.clone().text()}`).toBe(403);
    }
    expect(h.db.query('SELECT * FROM tasks_versions ORDER BY seq').all()).toEqual(before);
    expect(h.db.query('SELECT 1 FROM tasks_pins WHERE user_id=?').get(userId('Eli'))).toBeNull();
    expect(h.db.query<{ archived_at: string | null }, [string]>('SELECT archived_at FROM tasks_tasks WHERE id=?').get(id)!.archived_at).toBeNull();
    // What an agent could do before and still can: rename a paying task, reshape or archive one that pays nothing, tick.
    expect((await h.bearer(pat, `/api/m/tasks/tasks/${id}`, 'PATCH', { name: 'Water the made-up ferns' })).status).toBe(200);
    expect((await h.bearer(pat, `/api/m/tasks/tasks/${free}`, 'PATCH', { parts: 7 })).status).toBe(200);
    expect((await h.bearer(pat, '/api/m/tasks/send-backs', 'POST', { task_id: id, user_id: userId('Nora') })).status).toBe(200);
    expect(h.balance('Nora')).toBe(0);
    expect((await h.bearer(pat, `/api/m/tasks/tasks/${free}/archive`, 'POST', {})).status).toBe(200);
    // A parent on a phone still archives a task that pays (the wall's PIN: the ISC-134 test).
    expect((await h.call('Sam', `/api/m/tasks/tasks/${id}/archive`, 'POST', {})).status).toBe(200);
  });
});

describe('pay', () => {
  test('a parent sets what a task pays in whole Koin; 0 pays nothing; a fraction or more than 500 is refused', async () => {
    const h = koinHouse();
    const id = await koinTask(h);
    const pay = (koin: unknown) => h.call('Sam', `/api/m/tasks/koin/pay/${id}`, 'PUT', { koin });
    for (const koin of [2.5, -1, 501, '5', undefined]) expect((await pay(koin)).status, String(koin)).toBe(400);
    expect(await (await pay(12)).json()).toEqual({ id, pays: 12 });
    expect(await (await pay(0)).json()).toEqual({ id, pays: null });
    expect(await (await pay(null)).json()).toEqual({ id, pays: null });
    expect((await h.call('Sam', '/api/m/tasks/koin/pay/remembrall', 'PUT', { koin: 3 })).status).toBeGreaterThanOrEqual(400);
    const audits = h.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action='tasks.koin.pay'").all().map(r => JSON.parse(r.meta));
    expect(audits).toEqual([{ koin: 12, changed: true }, { koin: null, changed: true }, { koin: null, changed: false }]);
  });
});

describe('who earns', () => {
  test('a parent switches a girl on and off; a parent or a guest is never switched on (ISC-139)', async () => {
    const h = koinHouse();
    const earns = (id: string, value: unknown) => h.call('Sam', `/api/m/tasks/koin/people/${id}`, 'PUT', { earns: value });
    expect((await earns(userId('Eli'), true)).status).toBe(200);
    expect((await earns(userId('Eli'), 'yes')).status).toBe(400);
    expect((await earns(userId('Alex'), true)).status).toBe(400);
    expect((await earns(userId('Sam'), true)).status).toBe(400);
    expect(h.db.query('SELECT user_id, earns, set_by FROM tasks_koin_people').all()).toEqual([{ user_id: userId('Eli'), earns: 1, set_by: userId('Sam') }]);
    expect((await earns(userId('Eli'), false)).status).toBe(200);
    const family = await (await h.call('Sam', '/api/m/tasks/koin/family')).json() as any;
    expect(family.people.find((p: any) => p.id === userId('Eli')).earns).toBe(false);
    expect(family.people.map((p: any) => p.id)).not.toContain(userId('Sam'));
  });
});

describe('by hand', () => {
  test('a parent gives and takes with a reason that is kept; a take never puts her below zero', async () => {
    const h = koinHouse();
    await koinTask(h);
    const hand = (amount: unknown, reason: unknown = 'For a made-up kindness', request_key = key(), user_id = userId('Nora')) =>
      h.call('Sam', '/api/m/tasks/koin/hand', 'POST', { user_id, amount, reason, request_key });
    expect(await (await hand(4)).json()).toMatchObject({ state: 'done', balance: 9 });
    expect(await (await hand(-9, 'A made-up broken rule')).json()).toMatchObject({ state: 'done', balance: 0 });
    expect(await (await hand(-1, 'A made-up broken rule')).json()).toEqual({ state: 'cannot_afford', balance: 0 });
    for (const [amount, reason] of [[2.5, 'x'], [0, 'x'], [1001, 'x'], [3, ''], [3, '   '], [3, null], [3, 'x'.repeat(141)]] as const)
      expect((await hand(amount, reason)).status, `${amount} ${reason}`).toBe(400);
    expect((await hand(3, 'x', key(), userId('Sam'))).status).toBe(400);
    const family = await (await h.call('Sam', '/api/m/tasks/koin/family')).json() as any;
    const nora = family.people.find((p: any) => p.id === userId('Nora'));
    expect(nora.balance).toBe(0);
    expect(nora.history.slice(0, 2).map((e: any) => [e.kind, e.amount, e.reason])).toEqual([['take', -9, 'A made-up broken rule'], ['give', 4, 'For a made-up kindness']]);
    // The audit rows carry the girl, the amount, the row and the result: never the reason, a balance or a key.
    const metas = h.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action='tasks.koin.hand' ORDER BY id").all().map(r => JSON.parse(r.meta));
    expect(metas.map(m => m.result)).toEqual(['ok', 'ok', 'cannot_afford']);
    for (const meta of metas) expect(Object.keys(meta).every(k => ['for', 'amount', 'seq', 'result'].includes(k))).toBe(true);
    expect(JSON.stringify(metas)).not.toMatch(/kindness|broken|balance|request_key/);
  });

  test('a retry of the same entry returns the first answer and writes nothing more; the same key with other words is refused', async () => {
    const h = koinHouse();
    await koinTask(h);
    const body = { user_id: userId('Nora'), amount: 2, reason: 'For a made-up kindness', request_key: 'retry-key-0001' };
    const first = await (await h.call('Sam', '/api/m/tasks/koin/hand', 'POST', body)).json() as any;
    const again = await (await h.call('Sam', '/api/m/tasks/koin/hand', 'POST', body)).json() as any;
    expect(again).toEqual({ state: 'already', seq: first.seq, balance: 7 });
    expect((await h.call('Sam', '/api/m/tasks/koin/hand', 'POST', { ...body, amount: 3 })).status).toBe(409);
    expect(h.rows('Nora').filter(r => r.kind === 'give')).toHaveLength(1);
  });

  test('a give needs her switched on', async () => {
    const h = koinHouse();
    expect((await h.call('Sam', '/api/m/tasks/koin/hand', 'POST', { user_id: userId('Eli'), amount: 2, reason: 'For a made-up kindness', request_key: key() })).status).toBe(400);
  });
});

describe('the phone gate itself', () => {
  test('it refuses a parent viewing as someone, a wall path, a wall session, an agent and a demoted parent', async () => {
    const { phoneParent } = await import('../server/modules/tasks/koin.ts');
    const { getUser } = await import('../server/actor.ts');
    const h = koinHouse();
    const sam = getUser(h.db, userId('Sam'))!;
    const req = (path: string, headers: Record<string, string> = {}) => new Request(`http://burrow.local${path}`, { method: 'POST', headers });
    const gate = (actor: unknown, request = req('/api/m/tasks/koin/hand')) => () => phoneParent({ db: h.db, actor: actor as never, req: request });
    expect(gate({ kind: 'user', user: sam, scopes: [] })()).toBe(sam.id);
    expect(gate({ kind: 'user', user: sam, scopes: [], via: { id: userId('Alex'), name: 'Alex' } })).toThrow('viewing as someone else');
    expect(gate({ kind: 'user', user: sam, scopes: [] }, req('/api/panel/m/tasks/koin/hand'))).toThrow('on a phone');
    expect(gate({ kind: 'user', user: sam, scopes: [] }, req('/api/m/tasks/koin/hand', { 'x-burrow-wall-session': 'x' }))).toThrow('on a phone');
    expect(gate({ kind: 'agent', id: 'a', name: 'A made-up helper', scopes: ['*'], user_id: sam.id })).toThrow('on a phone');
    expect(gate({ kind: 'anon', scopes: [] })).toThrow('on a phone');
    h.db.query("UPDATE users SET role='member' WHERE id=?").run(sam.id);
    expect(gate({ kind: 'user', user: sam, scopes: [] })).toThrow('grown-ups');
  });
});
