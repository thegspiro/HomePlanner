// Burrow Koin on the kitchen wall, the server's half (run ISA wall-kit
// F9, release G3: ISC-79, ISC-87, ISC-88, ISC-136, ISC-137, ISC-152). Every task, item
// and reason here is made up.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse, DAY } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';
import { KOIN_STORY_PAGE } from '../server/modules/tasks/koin-wall.ts';

afterEach(cleanupTasks);

const GIRLS = ['Maya', 'Leo', 'Nora', 'Eli'];
type BoardList = { id: string; koin?: { balance: number; waiting: number; newest: { seq: number; kind: string; amount: number } | null } | null };

/** A request and its item, by hand SQL as the shop's routes will write them (release G4). */
function ask(h: ReturnType<typeof koinHouse>, name: string, price: number, item = 'A made-up treat') {
  const at = new Date().toISOString(), id = `item_${crypto.randomUUID()}`;
  h.db.query('INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES (?,?,?,?,NULL,?,?)').run(id, item, 'treat', price, at, at);
  return Number(h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,item_id,item_name,request_key,by_person,actor,via,at) VALUES (?,'hold',?,?,?,?,?,?,'wall',?)")
    .run(userId(name), -price, id, item, crypto.randomUUID(), userId(name), `user:${userId(name)}`, at).lastInsertRowid);
}
const board = async (h: ReturnType<typeof koinHouse>) => (await (await h.panel('/today')).json() as { lists: BoardList[] }).lists;
const koinOf = async (h: ReturnType<typeof koinHouse>, name: string) => (await board(h)).find((l) => l.id === userId(name))!.koin;
const give = (h: ReturnType<typeof koinHouse>, name: string, amount: number, reason: string) =>
  h.call('Sam', '/api/m/tasks/koin/hand', 'POST', { user_id: userId(name), amount, reason, request_key: crypto.randomUUID() });

describe('the login-free board carries her balance and her newest row only when it is an earn (ISC-152)', () => {
  test('after a request, an answer, a take-back and an earn, the newest is shown only for the earn', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 6 });
    expect(await koinOf(h, 'Nora')).toEqual({ balance: 0, waiting: 0, newest: null });
    await h.tick('Nora', id);
    const earned = await koinOf(h, 'Nora');
    expect(earned).toMatchObject({ balance: 6, waiting: 0, newest: { kind: 'earn', amount: 6 } });
    const held = ask(h, 'Nora', 4);
    expect(await koinOf(h, 'Nora')).toEqual({ balance: 2, waiting: 1, newest: null });
    h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,reason,by_person,actor,via,at) VALUES (?,'refund',4,?,'refused',?,?,'phone',?)")
      .run(userId('Nora'), held, userId('Sam'), `user:${userId('Sam')}`, new Date().toISOString());
    expect(await koinOf(h, 'Nora')).toEqual({ balance: 6, waiting: 0, newest: null });
    await h.tick('Nora', id, false);
    expect(await koinOf(h, 'Nora')).toEqual({ balance: 0, waiting: 0, newest: null });
    await h.tick('Nora', id);
    const again = await koinOf(h, 'Nora');
    expect(again).toMatchObject({ balance: 6, newest: { kind: 'earn', amount: 6 } });
    expect(again!.newest!.seq).toBeGreaterThan(earned!.newest!.seq);
  });

  test('a girl who does not earn carries null; nothing on the board names a reason, an item, a hand entry or a history', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    expect((await give(h, 'Nora', 5, 'For a made-up kindness')).status).toBe(200);
    ask(h, 'Nora', 2, 'A made-up kite');
    const lists = await board(h);
    expect(lists.find((l) => l.id === userId('Eli'))!.koin).toBeNull();
    const text = JSON.stringify(lists);
    expect(text).toContain('"koin"');
    for (const word of ['made-up kindness', 'made-up kite', '"reason"', '"history"', '"item_name"', '"item_id"', '"rows"', '"by"'])
      expect(text, word).not.toContain(word);
  });

  test('the board is the panel: /api/panel carries the same balances', async () => {
    const h = koinHouse();
    h.switchOn('Leo');
    expect((await give(h, 'Leo', 9, 'For a made-up reason')).status).toBe(200);
    const panel = await (await h.call('Sam', '/api/panel')).json() as { blocks?: Record<string, unknown> } & Record<string, unknown>;
    expect(JSON.stringify(panel)).toContain('"koin":{"balance":9,"waiting":0,"newest":null}');
  });
});

test('balances on the board are in family order, never sorted by amount (ISC-137)', async () => {
  const h = koinHouse();
  const amounts = [21, 7, 42, 14];
  for (const [i, name] of GIRLS.entries()) { h.switchOn(name); expect((await give(h, name, amounts[i]!, 'A made-up reason')).status).toBe(200); }
  const lists = await board(h);
  expect(lists.map((l) => l.id)).toEqual(GIRLS.map(userId));
  expect(lists.map((l) => l.koin!.balance)).toEqual(amounts);
  const sorted = (dir: number) => [...lists].sort((a, b) => dir * (a.koin!.balance - b.koin!.balance)).map((l) => l.id);
  expect(lists.map((l) => l.id)).not.toEqual(sorted(1));
  expect(lists.map((l) => l.id)).not.toEqual(sorted(-1));
});

describe('her own Koin story behind her PIN (ISC-87)', () => {
  test('her PIN shows her rows only, newest first, a page at a time; asking for a sister still shows her own', async () => {
    const h = koinHouse();
    h.switchOn('Nora'); h.switchOn('Eli');
    for (let i = 1; i <= KOIN_STORY_PAGE + 2; i++) expect((await give(h, 'Nora', i, `Made-up reason ${i}`)).status).toBe(200);
    expect((await give(h, 'Eli', 40, 'A made-up reason for Eli')).status).toBe(200);
    const session = await h.wall('Nora');
    const first = await (await h.panel('/koin', 'GET', undefined, session)).json() as any;
    expect(first.user_id).toBe(userId('Nora'));
    expect(first.balance).toBe(36);
    expect(first.rows.map((r: any) => r.amount)).toEqual([8, 7, 6, 5, 4, 3]);
    expect(first.rows[0]).toMatchObject({ kind: 'give', reason: 'Made-up reason 8', by: expect.any(String) });
    expect(first.older).toBe(true);
    const older = await (await h.panel(`/koin?before=${first.rows.at(-1).seq}`, 'GET', undefined, session)).json() as any;
    expect(older.rows.map((r: any) => r.amount)).toEqual([2, 1]);
    expect(older.older).toBe(false);
    // Her PIN pins the page to her: asking for Eli by name still answers Nora's.
    const sister = await (await h.panel(`/koin?user=${userId('Eli')}`, 'GET', undefined, session)).json() as any;
    expect(sister.user_id).toBe(userId('Nora'));
    expect(JSON.stringify(sister)).not.toContain('reason for Eli');
    // A parent's PIN opening Nora's list reads hers; a parent on a phone may ask for any girl's.
    const parentAtWall = await h.wall('Nora', 'Sam');
    expect((await (await h.panel(`/koin?user=${userId('Nora')}`, 'GET', undefined, parentAtWall)).json() as any).balance).toBe(36);
    expect((await (await h.call('Sam', `/api/m/tasks/koin?user=${userId('Eli')}`)).json() as any).balance).toBe(40);
    // Nobody at the wall without a PIN, and no guest.
    expect((await h.panel('/koin')).status).toBe(403);
    expect((await h.call('Nora', `/api/m/tasks/koin?user=${userId('Eli')}`)).status).toBe(403);
    expect((await h.panel('/koin?before=abc', 'GET', undefined, session)).status).toBe(400);
  });

  test('her week since Monday: earned, given, spent and taken back, in her own numbers', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 6 });
    await h.tick('Nora', id);
    expect((await give(h, 'Nora', 5, 'A made-up reason')).status).toBe(200);
    expect((await give(h, 'Nora', -2, 'A made-up rule')).status).toBe(200);
    ask(h, 'Nora', 3);
    const story = await (await h.call('Nora', '/api/m/tasks/koin')).json() as any;
    // 2026-10-24 is a Saturday, so the week began Monday 2026-10-19.
    expect(story.week).toEqual({ since: '2026-10-19', earned: 6, given: 5, spent: -3, taken: -2 });
    expect(story.waiting).toBe(1);
    expect(story.rows[0]).toMatchObject({ kind: 'hold', amount: -3, item_name: 'A made-up treat', day: DAY });
  });

  test('a refund this week of a hold from a previous week never makes spent positive or offsets this week\'s holds', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    expect((await give(h, 'Nora', 20, 'Starting balance')).status).toBe(200);
    // Last week (Sunday 2026-10-18, before Monday 2026-10-19): ask for a 10 Koin treat.
    h.at('2026-10-18T16:00:00Z');
    const lastWeekHold = ask(h, 'Nora', 10, 'Last week prize');
    // This week (Saturday 2026-10-24): Sam refuses last week's hold; Nora also asks for a 4 Koin treat today.
    h.at('2026-10-24T16:00:00Z');
    h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,reason,by_person,actor,via,at) VALUES (?,'refund',10,?,'refused',?,?,'phone',?)")
      .run(userId('Nora'), lastWeekHold, userId('Sam'), `user:${userId('Sam')}`, new Date().toISOString());
    const afterRefundOnly = await (await h.call('Nora', '/api/m/tasks/koin')).json() as any;
    expect(afterRefundOnly.week.spent).toBe(0);
    // A refund THIS week of a hold THIS week cancels that hold, leaving total net spent accurate.
    const sameWeekHold = ask(h, 'Nora', 6, 'This week cancelled prize');
    h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,reason,by_person,actor,via,at) VALUES (?,'refund',6,?,'refused',?,?,'phone',?)")
      .run(userId('Nora'), sameWeekHold, userId('Sam'), `user:${userId('Sam')}`, new Date().toISOString());
    ask(h, 'Nora', 4, 'This week active prize');
    const story = await (await h.call('Nora', '/api/m/tasks/koin')).json() as any;
    expect(story.week).toMatchObject({ since: '2026-10-19', spent: -4 });
  });
});

describe('a take-back the wall explains, only while it is news (the wall review\'s fix 2)', () => {
  test('"your ask came back" is said while that take-back and its refunds are her newest rows or on its own family day, never after', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const zone = await h.task({ name: 'Made-up Kitchen zone', who: [userId('Nora')], worth: 10 });
    await h.tick('Nora', zone);
    ask(h, 'Nora', 5, 'A made-up board game');
    await h.tick('Nora', zone, false);
    const notice = async () => (await (await h.call('Nora', '/api/m/tasks/koin')).json() as any).notice;
    expect(await notice()).toMatchObject({ released: ['A made-up board game'], owes: 0 });
    // Later the same family day, after another row: still today's news.
    expect((await give(h, 'Nora', 2, 'A made-up reason')).status).toBe(200);
    expect(await notice()).toMatchObject({ released: ['A made-up board game'] });
    // The next day, after she earns again: no longer said.
    h.at('2026-10-25T16:00:00Z');
    const piano = await h.task({ name: 'Made-up piano', who: [userId('Nora')], worth: 3 });
    await h.tick('Nora', piano);
    expect(await notice()).toBeNull();
  });

  test('the next day with nothing after it, the take-back and its refunds are still her newest rows, so it is still said', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const zone = await h.task({ name: 'Made-up Kitchen zone', who: [userId('Nora')], worth: 10 });
    await h.tick('Nora', zone);
    ask(h, 'Nora', 5, 'A made-up board game');
    await h.tick('Nora', zone, false);
    h.at('2026-10-26T16:00:00Z');
    expect((await (await h.call('Nora', '/api/m/tasks/koin')).json() as any).notice).toMatchObject({ released: ['A made-up board game'] });
  });

  test('"you owe" is said for as long as she owes, whatever came after; an old given-back part is dropped from it', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const zone = await h.task({ name: 'Made-up Kitchen zone', who: [userId('Nora')], worth: 10 });
    await h.tick('Nora', zone);
    ask(h, 'Nora', 4, 'A made-up kite');
    expect((await give(h, 'Nora', -6, 'A made-up broken rule')).status).toBe(200);
    expect((await h.call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: zone, user_id: userId('Nora'), day: DAY })).status).toBe(200);
    h.at('2026-10-27T16:00:00Z');
    const piano = await h.task({ name: 'Made-up piano', who: [userId('Nora')], worth: 3 });
    await h.tick('Nora', piano);
    const story = await (await h.call('Nora', '/api/m/tasks/koin')).json() as any;
    expect(story.balance).toBe(-3);
    expect(story.notice).toEqual({ task_name: 'Made-up Kitchen zone', amount: 10, by: expect.any(String), sent_back: true, owes: 3, released: [] });
  });
});

describe('a take-back the wall explains (ISC-88, ISC-136)', () => {
  test('sent back after she spent it: she owes, whole, and the page says which task, who and how much', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Made-up Kitchen zone', who: [userId('Nora')], worth: 10 });
    await h.tick('Nora', id);
    expect((await give(h, 'Nora', -5, 'A made-up broken rule')).status).toBe(200);
    expect((await h.call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: id, user_id: userId('Nora'), day: DAY })).status).toBe(200);
    const story = await (await h.panel('/koin', 'GET', undefined, await h.wall('Nora'))).json() as any;
    expect(story.balance).toBe(-5);
    expect(story.notice).toEqual({ task_name: 'Made-up Kitchen zone', amount: 10, by: expect.any(String), sent_back: true, owes: 5, released: [] });
    expect(story.rows[0]).toMatchObject({ kind: 'take_back', amount: -10, sent_back: true, task_name: 'Made-up Kitchen zone' });
    expect((await koinOf(h, 'Nora'))!.balance).toBe(-5);
  });

  test('a take-back that gave her newest request back says so, by the item and the task', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Made-up Kitchen zone', who: [userId('Nora')], worth: 10 });
    await h.tick('Nora', id);
    // A kite already said yes to stays spent; the board game still waits.
    const kite = ask(h, 'Nora', 4, 'A made-up kite');
    h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,by_person,actor,via,at) VALUES (?,'spend',0,?,?,?,'phone',?)")
      .run(userId('Nora'), kite, userId('Sam'), `user:${userId('Sam')}`, new Date().toISOString());
    ask(h, 'Nora', 5, 'A made-up board game');
    await h.tick('Nora', id, false);
    const story = await (await h.call('Nora', '/api/m/tasks/koin')).json() as any;
    expect(story.balance).toBe(-4);
    expect(story.notice).toMatchObject({ task_name: 'Made-up Kitchen zone', amount: 10, sent_back: false, owes: 4, released: ['A made-up board game'] });
    expect(story.rows[0]).toMatchObject({ kind: 'refund', reason: 'released', amount: 5, item_name: 'A made-up board game', because_task: 'Made-up Kitchen zone' });
    // Nothing owed and nothing given back: no notice.
    const clean = koinHouse();
    clean.switchOn('Eli');
    expect((await (await clean.call('Eli', '/api/m/tasks/koin')).json() as any).notice).toBeNull();
  });
});
