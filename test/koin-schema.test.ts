// Burrow Koin's own tables refuse what the plan check reproduced, and the rest of
// the ledger's rules, in the database itself (run ISA wall-kit
// F9: ISC-78, ISC-86, ISC-88, ISC-89, ISC-148). Every row below is written by
// hand SQL, past every route, so what refuses it is the table and nothing else,
// and each refusal names the guard that refused it, so a row stopped by some
// other guard than the one under test fails the test.
import { afterEach, describe, expect, test } from 'bun:test';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { userId } from '../server/seed.ts';
import type { DB } from '../server/db.ts';

afterEach(cleanupTasks);

type Row = Partial<Record<'user_id' | 'kind' | 'amount' | 'task_id' | 'day' | 'part' | 'round' | 'event_seq' | 'item_id' | 'item_name' | 'request_key' | 'decides' | 'reason' | 'by_person' | 'actor' | 'via' | 'at', unknown>>;
const COLUMNS = ['user_id', 'kind', 'amount', 'task_id', 'day', 'part', 'round', 'event_seq', 'item_id', 'item_name', 'request_key', 'decides', 'reason', 'by_person', 'actor', 'via', 'at'] as const;
const AT = '2026-10-24T16:00:00.000Z';

function insert(db: DB, row: Row): number {
  const full: Row = { by_person: userId('Sam'), actor: `user:${userId('Sam')}`, via: 'phone', at: AT, ...row };
  return Number(db.query(`INSERT INTO tasks_koin(${COLUMNS.join(',')}) VALUES (${COLUMNS.map(() => '?').join(',')})`)
    .run(...COLUMNS.map((c) => (full[c] ?? null) as never)).lastInsertRowid);
}
const give = (girl: string, amount: number, extra: Row = {}) => ({ user_id: userId(girl), kind: 'give', amount, reason: 'For a made-up kindness', request_key: crypto.randomUUID(), ...extra });

/** A house with one real tick event to point earns at. */
async function ledger() {
  const { app, call } = house();
  const tick = await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: 'task_seed_bed', part: 'morning', done: true });
  expect(tick.status).toBe(200);
  const event = app.db.query<{ seq: number }, []>("SELECT seq FROM tasks_events WHERE task_id='task_seed_bed' ORDER BY seq DESC LIMIT 1").get()!.seq;
  const earn = (extra: Row = {}): Row => ({ user_id: userId('Nora'), kind: 'earn', amount: 3, task_id: 'task_seed_bed', day: '2026-10-24', part: 'morning', round: 0, event_seq: event, via: 'wall', ...extra });
  const item = () => {
    const id = `item_${crypto.randomUUID()}`;
    app.db.query("INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES (?,?,?,?,NULL,?,?)").run(id, 'A made-up treat', 'treat', 4, AT, AT);
    return id;
  };
  const hold = (girl: string, amount: number, extra: Row = {}): Row => ({ user_id: userId(girl), kind: 'hold', amount, item_id: item(), item_name: 'A made-up treat', request_key: crypto.randomUUID(), via: 'wall', ...extra });
  return { db: app.db, call, event, earn, hold };
}

/** Refused by the table, and by the guard named: each refusal matches its own guard's message, never just any error. */
const refused = (db: DB, row: Row, guard: string) => expect(() => insert(db, row)).toThrow(guard);
const all = (db: DB) => db.query('SELECT * FROM tasks_koin ORDER BY seq').all();

describe('the three holes the plan check reproduced are closed by the table (ISC-148)', () => {
  test('a missing reason: a give, a take or a refund with no reason is refused, a reason of spaces too', async () => {
    const { db, hold } = await ledger();
    refused(db, give('Nora', 500, { reason: null }), 'koin_reason');
    refused(db, give('Nora', 5, { reason: '   ' }), 'koin_reason');
    insert(db, give('Nora', 10));
    refused(db, { ...give('Nora', -2), kind: 'take', reason: null }, 'koin_reason');
    const asked = insert(db, hold('Nora', -4));
    // The check's own case: a refund through the wall with a NULL reason walked past "phone only".
    refused(db, { user_id: userId('Nora'), kind: 'refund', amount: 4, decides: asked, reason: null, via: 'wall' }, 'koin_reason');
    refused(db, { user_id: userId('Nora'), kind: 'refund', amount: 4, decides: asked, reason: null, via: 'phone' }, 'koin_reason');
    refused(db, { user_id: userId('Nora'), kind: 'refund', amount: 4, decides: asked, reason: 'because', via: 'phone' }, 'koin_reason');
    // The reason a hand entry keeps is kept as written (ISC-85).
    expect(db.query("SELECT reason FROM tasks_koin WHERE kind='give'").all()).toEqual([{ reason: 'For a made-up kindness' }]);
  });

  test('a fraction: an amount, a round, a price or the earning switch that is not a whole number is refused', async () => {
    const { db, earn } = await ledger();
    refused(db, give('Nora', 2.5), 'koin_amount_whole');
    refused(db, earn({ amount: 2.5 }), 'koin_amount_whole');
    // A fractional round above 0 meets the order guard first (round 0.5 would follow a take-back of
    // round -0.5, which cannot exist); one below 1 that skips the order guard meets its own.
    refused(db, earn({ round: 0.5 }), 'an earn follows the take-back before it');
    refused(db, earn({ round: -0.5 }), 'koin_round_whole');
    refused(db, give('Nora', '5' as never as number, { amount: '5 Koin' }), 'koin_amount_whole');
    expect(() => db.query("INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES ('i1','A made-up toy','toy',7.25,NULL,?,?)").run(AT, AT)).toThrow('koin_item_price_whole');
    expect(() => db.query('INSERT INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,0.5,?,?)').run(userId('Nora'), userId('Sam'), AT)).toThrow('koin_earns_whole');
    insert(db, earn());
    expect(db.query<{ t: string; n: number }, []>("SELECT typeof(SUM(amount)) AS t, SUM(amount) AS n FROM tasks_koin").get()).toEqual({ t: 'integer', n: 3 });
  });

  test('a deleted row: no row is ever removed or changed, by anyone', async () => {
    const { db, earn } = await ledger();
    const seq = insert(db, earn());
    expect(() => db.query('DELETE FROM tasks_koin WHERE seq=?').run(seq)).toThrow('kept forever');
    expect(() => db.query('DELETE FROM tasks_koin').run()).toThrow('kept forever');
    expect(() => db.query('UPDATE tasks_koin SET amount=300 WHERE seq=?').run(seq)).toThrow('kept as written');
    expect(db.query('SELECT seq, amount FROM tasks_koin').all()).toEqual([{ seq, amount: 3 }]);
  });

  test('a replaced row: no replace-style write takes a row\'s place, by any of the four things a row is known by', async () => {
    const { db, earn, hold } = await ledger();
    const gift = give('Nora', 5, { request_key: 'gift-key-0001' });
    const seq = insert(db, gift);
    const paid = insert(db, earn());
    const asked = insert(db, hold('Nora', -4, { request_key: 'ask-key-0001' }));
    insert(db, { user_id: userId('Nora'), kind: 'spend', amount: 0, decides: asked });
    const before = all(db);
    expect(before).toHaveLength(4);
    const columns = COLUMNS.join(',');
    const write = (verb: string, row: Row & { seq?: number }) => {
      const full: Row & { seq?: number } = { by_person: userId('Sam'), actor: `user:${userId('Sam')}`, via: 'phone', at: AT, ...row };
      const names = row.seq === undefined ? columns : `seq,${columns}`;
      const values = [...(row.seq === undefined ? [] : [row.seq]), ...COLUMNS.map((c) => (full[c] ?? null) as never)];
      return () => db.query(`${verb} tasks_koin(${names}) VALUES (${values.map(() => '?').join(',')})`).run(...values);
    };
    // Each of the four, by INSERT OR REPLACE, by REPLACE INTO and by a plain INSERT: the same row
    // number, the same request key, the same decided request, and the same task, girl, day, part and round.
    const replacing: [string, Row & { seq?: number }][] = [
      ['the same row number', { ...give('Nora', 500), seq }],
      ['the same request key', give('Nora', 900, { request_key: 'gift-key-0001' })],
      ['the same decided request', { user_id: userId('Nora'), kind: 'refund', amount: 4, decides: asked, reason: 'refused' }],
      ['the same earn', earn({ amount: 400 })],
    ];
    for (const verb of ['INSERT OR REPLACE INTO', 'REPLACE INTO', 'INSERT INTO'])
      for (const [what, row] of replacing) expect(write(verb, row), `${verb} ${what}`).toThrow('never replaced');
    // An upsert and an UPDATE OR REPLACE are refused too.
    expect(() => db.query(`INSERT INTO tasks_koin(seq,${columns}) SELECT seq,${columns} FROM tasks_koin WHERE seq=? ON CONFLICT(seq) DO UPDATE SET amount=500`).run(seq)).toThrow('never replaced');
    expect(() => db.query('UPDATE OR REPLACE tasks_koin SET amount=500 WHERE seq=?').run(paid)).toThrow('kept as written');
    expect(all(db)).toEqual(before);
  });
});

describe('the ledger\'s other rules, in the table', () => {
  test('only a phone gives, takes, says yes or says no; a wall or an agent may earn, take back, ask and release', async () => {
    const { db, earn, hold } = await ledger();
    // She has Koin, so a take is refused for where it came from, not for making a debt.
    insert(db, give('Nora', 10));
    for (const via of ['wall', 'agent']) {
      refused(db, give('Nora', 5, { via }), 'koin_phone_only');
      refused(db, { ...give('Nora', -1), kind: 'take', via }, 'koin_phone_only');
    }
    insert(db, earn());
    const asked = insert(db, hold('Nora', -2));
    refused(db, { user_id: userId('Nora'), kind: 'spend', amount: 0, decides: asked, via: 'wall' }, 'koin_phone_only');
    refused(db, { user_id: userId('Nora'), kind: 'refund', amount: 2, decides: asked, reason: 'refused', via: 'agent' }, 'koin_phone_only');
    insert(db, { user_id: userId('Nora'), kind: 'refund', amount: 2, decides: asked, reason: 'released', via: 'wall' });
  });

  test('earns and take-backs alternate, a take-back gives back exactly its earn, and each names its own tick', async () => {
    const { db, earn, event } = await ledger();
    refused(db, earn({ round: 1 }), 'an earn follows the take-back before it');
    refused(db, earn({ part: 'evening' }), 'names its own tick');
    refused(db, earn({ event_seq: null }), 'names its own tick');
    // An earn names nothing a request names (asked before any earn, so no other guard answers first).
    refused(db, earn({ request_key: crypto.randomUUID() }), 'koin_carries_key');
    insert(db, earn());
    refused(db, earn(), 'never replaced');
    const back = { ...earn(), kind: 'take_back', amount: -3 };
    refused(db, { ...back, amount: -2 }, 'gives back exactly its earn');
    refused(db, { ...back, round: 1 }, 'gives back exactly its earn');
    insert(db, back);
    refused(db, back, 'never replaced');
    insert(db, earn({ round: 1, amount: 5, event_seq: event }));
    expect(db.query<{ n: number }, []>('SELECT SUM(amount) AS n FROM tasks_koin').get()!.n).toBe(5);
    // A row that is not an earn names no tick.
    refused(db, give('Nora', 5, { task_id: 'task_seed_bed' }), 'koin_names_its_tick');
  });

  test('a take-back may leave her below zero, kept as a debt; a take or a request never makes one', async () => {
    const { db, earn, hold } = await ledger();
    insert(db, give('Nora', 2));
    refused(db, { ...give('Nora', -3), kind: 'take' }, 'below zero');
    refused(db, hold('Nora', -3), 'below zero');
    insert(db, { ...give('Nora', -2), kind: 'take' });
    insert(db, earn());
    insert(db, { ...earn(), kind: 'take_back', amount: -3, via: 'wall' });
    // Paid, then spent elsewhere, then taken back: the table keeps the debt, whole.
    insert(db, earn({ round: 1, amount: 3 }));
    insert(db, hold('Nora', -3));
    insert(db, { ...earn({ round: 1 }), kind: 'take_back', amount: -3 });
    expect(db.query<{ n: number }, [string]>('SELECT SUM(amount) AS n FROM tasks_koin WHERE user_id=?').get(userId('Nora'))!.n).toBe(-3);
  });

  test('a decision answers one of her own waiting requests, once, and a no gives back the whole price', async () => {
    const { db, hold } = await ledger();
    insert(db, give('Nora', 20));
    insert(db, give('Leo', 20));
    const asked = insert(db, hold('Nora', -6));
    refused(db, { user_id: userId('Leo'), kind: 'refund', amount: 6, decides: asked, reason: 'refused' }, 'answers her own request');
    refused(db, { user_id: userId('Nora'), kind: 'refund', amount: 5, decides: asked, reason: 'refused' }, 'answers her own request');
    refused(db, { user_id: userId('Nora'), kind: 'spend', amount: 6, decides: asked }, 'koin_sign');
    insert(db, { user_id: userId('Nora'), kind: 'spend', amount: 0, decides: asked });
    refused(db, { user_id: userId('Nora'), kind: 'refund', amount: 6, decides: asked, reason: 'refused' }, 'never replaced');
    const gift = db.query<{ seq: number }, []>("SELECT seq FROM tasks_koin WHERE kind='give' LIMIT 1").get()!.seq;
    refused(db, { user_id: userId('Nora'), kind: 'spend', amount: 0, decides: gift }, 'answers her own request');
  });

  test('at most three requests wait at once', async () => {
    const { db, hold } = await ledger();
    insert(db, give('Nora', 50));
    const first = insert(db, hold('Nora', -1));
    insert(db, hold('Nora', -1));
    insert(db, hold('Nora', -1));
    refused(db, hold('Nora', -1), 'three requests are already waiting');
    insert(db, { user_id: userId('Nora'), kind: 'spend', amount: 0, decides: first });
    insert(db, hold('Nora', -1));
  });

  test('a retry key is used once', async () => {
    const { db } = await ledger();
    insert(db, give('Nora', 1, { request_key: 'same-key-0001' }));
    refused(db, give('Nora', 1, { request_key: 'same-key-0001' }), 'never replaced');
  });
});

test('no Koin table holds a balance or a total: a girl\'s balance is only the sum of her rows (ISC-78)', async () => {
  const { db } = await ledger();
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'tasks_koin%' ORDER BY name").all().map((t) => t.name);
  expect(tables).toEqual(['tasks_koin', 'tasks_koin_items', 'tasks_koin_people']);
  for (const table of tables) {
    const columns = db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name);
    expect(columns.length, table).toBeGreaterThan(3);
    expect(columns.filter((c) => /balance|total|sum|owed|owes|points/i.test(c)), table).toEqual([]);
  }
});
