// Burrow Koin rides the tick (run ISA wall-kit F9: ISC-77, ISC-78,
// ISC-88, ISC-121, ISC-136, ISC-138, ISC-139, ISC-149). Every task here is made up.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupTasks } from './fixtures/tasks.ts';
import { koinHouse, DAY } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';

afterEach(cleanupTasks);

describe('earn once', () => {
  test('tick, tick again, untick, retick: she earns it once, gives it back exactly, and earns it again', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 4 });
    await h.tick('Nora', id);
    await h.tick('Nora', id);
    expect(h.balance('Nora')).toBe(4);
    await h.tick('Nora', id, false);
    await h.tick('Nora', id, false);
    expect(h.balance('Nora')).toBe(0);
    await h.tick('Nora', id);
    expect(h.balance('Nora')).toBe(4);
    expect(h.rows('Nora').map(r => [r.kind, r.amount, r.round])).toEqual([['earn', 4, 0], ['take_back', -4, 0], ['earn', 4, 1]]);
  });

  test('a tick of something already done writes nothing, even after she was switched on (found by koin-property seed 204)', async () => {
    const h = koinHouse();
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 3 });
    await h.tick('Nora', id);
    h.switchOn('Nora');
    await h.tick('Nora', id);
    expect(h.balance('Nora')).toBe(0);
    expect(h.rows('Nora')).toEqual([]);
    // Undone and done again, she earns it as any tick would.
    await h.tick('Nora', id, false);
    await h.tick('Nora', id);
    expect(h.balance('Nora')).toBe(3);
  });

  test('settling runs only inside the tick\'s own transaction, so an earn never lands without its tick', async () => {
    const { settleKoin } = await import('../server/modules/tasks/koin.ts');
    const { taskById } = await import('../server/modules/tasks/model.ts');
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 4 });
    await h.tick('Nora', id);
    const event = h.db.query<{ seq: number }, [string]>('SELECT seq FROM tasks_events WHERE task_id=? ORDER BY seq DESC LIMIT 1').get(id)!.seq;
    const settle = { task: taskById(h.db, id), user: userId('Nora'), day: DAY, part: 'anytime' as const, eventSeq: event, by: userId('Nora'), actor: `user:${userId('Nora')}`, via: 'phone' as const };
    expect(() => settleKoin(h.db, settle)).toThrow('inside the tick');
    // Inside a transaction it settles as the route does (already paid: nothing more).
    h.db.transaction(() => settleKoin(h.db, settle)).immediate();
    expect(h.balance('Nora')).toBe(4);
  });

  test('the last step makes it done and pays; unticking a step takes it back', async () => {
    const h = koinHouse();
    h.switchOn('Eli');
    const id = await h.task({ name: 'Tidy the made-up shelf', who: [userId('Eli')], worth: 6, steps: ['Books', 'Toys'] });
    const steps = (await (await h.call('Eli', '/api/m/tasks/today')).json() as any).items.find((i: any) => i.id === id).steps;
    const step = (step_id: string, done: boolean) => h.call('Eli', '/api/m/tasks/steps', 'POST', { task_id: id, step_id, done });
    await step(steps[0].id, true);
    expect(h.balance('Eli')).toBe(0);
    await step(steps[1].id, true);
    expect(h.balance('Eli')).toBe(6);
    await step(steps[0].id, false);
    expect(h.balance('Eli')).toBe(0);
  });

  test('a parent sending back a past day takes back exactly what that day paid', async () => {
    const h = koinHouse();
    h.switchOn('Leo');
    const id = await h.task({ name: 'Feed the made-up goldfish', who: [userId('Leo')], worth: 3 });
    await h.tick('Leo', id);
    h.at('2026-10-26T16:00:00Z');
    await h.tick('Leo', id);
    expect(h.balance('Leo')).toBe(6);
    const back = await h.call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: id, user_id: userId('Leo'), day: DAY, note: 'Again please' });
    expect(back.status).toBe(200);
    expect(h.balance('Leo')).toBe(3);
    expect(h.rows('Leo').at(-1)).toMatchObject({ kind: 'take_back', amount: -3, day: DAY, via: 'phone' });
  });

  test('a girl not switched on earns nothing; once on, her next tick pays', async () => {
    const h = koinHouse();
    const id = await h.task({ name: 'Sort the made-up socks', who: [userId('Maya')], worth: 2 });
    await h.tick('Maya', id);
    expect(h.rows('Maya')).toEqual([]);
    h.switchOn('Maya');
    // Restated 2026-11-22 under the design (burrow-koin-design.md Part B, "a tick of something already
    // done writes nothing") and the review's finding 4 (her list's done row says it paid nothing): this
    // once said a tick of the done, unpaid row paid it. Now only a tick that makes it done pays.
    await h.tick('Maya', id);
    expect(h.balance('Maya')).toBe(0);
    await h.tick('Maya', id, false);
    await h.tick('Maya', id);
    await h.tick('Maya', id);
    expect(h.balance('Maya')).toBe(2);
    // Switched off again: nothing new is earned, but what she earned can still be taken back.
    h.switchOn('Maya', false);
    await h.tick('Maya', id, false);
    await h.tick('Maya', id);
    expect(h.balance('Maya')).toBe(0);
  });

  test('a parent never earns, even with a switch row written past the route (ISC-139)', async () => {
    const h = koinHouse();
    h.switchOn('Sam');
    const id = await h.task({ name: 'A made-up grown-up job', who: [userId('Sam')], worth: 9 });
    await h.tick('Sam', id);
    expect(h.rows('Sam')).toEqual([]);
  });

  test('a tick at the wall, by an agent and on a phone each record where it came from', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 1, parts: 7 });
    const session = await h.wall('Nora');
    expect((await h.panel('/marks', 'POST', { task_id: id, part: 'morning', done: true }, session)).status).toBe(200);
    const pat = h.token('A made-up helper', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
    expect((await h.bearer(pat, '/api/m/tasks/marks', 'POST', { task_id: id, user_id: userId('Nora'), part: 'afternoon', done: true })).status).toBe(200);
    await h.tick('Nora', id, true, 'evening');
    expect(h.rows('Nora').map(r => [r.part, r.via])).toEqual([['morning', 'wall'], ['afternoon', 'agent'], ['evening', 'phone']]);
  });
});

describe('pay shown and frozen (ISC-121)', () => {
  test('her list says what a tick pays her now; a change of pay changes only ticks made after it', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora'), userId('Eli')], worth: 5 });
    const pays = async (name: string) => (await (await h.call(name, '/api/m/tasks/today')).json() as any).items.find((i: any) => i.id === id).pays;
    expect(await pays('Nora')).toBe(5);
    expect(await pays('Eli')).toBeNull();
    await h.tick('Nora', id);
    expect((await h.call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { worth: 10 })).status).toBe(200);
    // Restated under the Koin review's finding 4 (2026-11-22, "her list never promises pay the tick
    // will not give"): a done row says what its tick paid, 5, never the new 10 she has not been paid;
    // the open row says what the next tick pays.
    expect(await pays('Nora')).toBe(5);
    expect(h.balance('Nora')).toBe(5);
    await h.tick('Nora', id, false);
    expect(h.balance('Nora')).toBe(0);
    expect(await pays('Nora')).toBe(10);
    await h.tick('Nora', id);
    expect(h.balance('Nora')).toBe(10);
    expect(await pays('Nora')).toBe(10);
    // The login-free board carries no pay at all.
    const board = await (await h.panel('/today')).json() as any;
    expect(JSON.stringify(board)).not.toContain('"pays"');
  });

  describe('her list never promises pay the tick will not give', () => {
    /** Her own list's `pays` for each part of one task today, read the way her phone reads it. */
    const listed = async (h: ReturnType<typeof koinHouse>, name: string, id: string) =>
      Object.fromEntries(((await (await h.call(name, '/api/m/tasks/today')).json() as any).items as any[]).filter((i) => i.id === id).map((i) => [i.part, i.pays]));
    /** Tick one part and say what it paid: the balance's change. */
    const paid = async (h: ReturnType<typeof koinHouse>, name: string, id: string, part = 'anytime') => {
      const before = h.balance(name);
      await h.tick(name, id, true, part);
      return h.balance(name) - before;
    };

    test('a one-off done and paid, run again on a later day: the list and the tick agree', async () => {
      const h = koinHouse();
      h.switchOn('Nora');
      const id = await h.task({ name: 'Build the made-up birdhouse', who: [userId('Nora')], worth: 7, rule: { freq: 'once' } });
      expect(await listed(h, 'Nora', id)).toEqual({ anytime: 7 });
      expect(await paid(h, 'Nora', id)).toBe(7);
      h.at('2026-10-30T16:00:00Z');
      // A parent runs it again: a repeating rule, then once more a one-off, from today.
      for (const rule of [{ freq: 'daily', interval: 1 }, { freq: 'once' }])
        expect((await h.call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { rule })).status).toBe(200);
      const promise = (await listed(h, 'Nora', id)).anytime;
      expect(promise).toBe(7);
      expect(await paid(h, 'Nora', id)).toBe(promise);
    });

    test('a daily task paid, made a one-off the next day: the list and the tick agree', async () => {
      const h = koinHouse();
      h.switchOn('Nora');
      const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 2 });
      expect(await paid(h, 'Nora', id)).toBe(2);
      h.at('2026-10-25T16:00:00Z');
      expect((await h.call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { rule: { freq: 'once' } })).status).toBe(200);
      const promise = (await listed(h, 'Nora', id)).anytime;
      expect(promise).toBe(2);
      expect(await paid(h, 'Nora', id)).toBe(promise);
    });

    test('a task grown from one part to two on the day one was paid: only the part that will pay says so, in either order', async () => {
      for (const order of [['evening', 'morning'], ['morning', 'evening']] as const) {
        const h = koinHouse();
        h.switchOn('Nora');
        const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 4 });
        expect(await paid(h, 'Nora', id)).toBe(4);
        expect((await h.call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { parts: 5 })).status).toBe(200);
        // Two parts now, one already paid today: room for one more, and only one row promises it.
        expect(await listed(h, 'Nora', id), order.join()).toEqual({ morning: 4, evening: null });
        for (const part of order) {
          const promise = (await listed(h, 'Nora', id))[part] ?? 0;
          expect(await paid(h, 'Nora', id, part), `${order.join()} ${part}`).toBe(promise);
        }
        expect(h.balance('Nora'), order.join()).toBe(8);
        // Done rows say what each paid: the morning 4, the evening nothing.
        expect(await listed(h, 'Nora', id), order.join()).toEqual({ morning: 4, evening: null });
      }
    });

    test('a part done while she was not earning holds no room, so the part she can still earn pays (fix round, digest #2)', async () => {
      const h = koinHouse();
      h.switchOn('Nora');
      const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 4 });
      expect(await paid(h, 'Nora', id)).toBe(4);
      // Switched off, the task grown to two parts the same day, and the morning ticked: done, paid nothing.
      h.switchOn('Nora', false);
      expect((await h.call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { parts: 5 })).status).toBe(200);
      expect(await paid(h, 'Nora', id, 'morning')).toBe(0);
      h.switchOn('Nora');
      // One part paid today of two: the evening, the only part a tick can still pay, has the room.
      expect(await listed(h, 'Nora', id)).toEqual({ morning: null, evening: 4 });
      expect(await paid(h, 'Nora', id, 'evening')).toBe(4);
      expect(h.balance('Nora')).toBe(8);
      // Unticked and ticked again, the morning earns only if room is left: two parts paid, none is.
      await h.tick('Nora', id, false, 'morning');
      expect(await listed(h, 'Nora', id)).toEqual({ morning: null, evening: 4 });
      expect(await paid(h, 'Nora', id, 'morning')).toBe(0);
      expect(h.balance('Nora')).toBe(8);
    });
  });

  test('what a task pays is whole Koin from 0 to 500: a fraction, a negative or more is refused', async () => {
    const h = koinHouse();
    for (const worth of [2.5, -1, 501, '5'])
      expect((await h.call('Sam', '/api/m/tasks/tasks', 'POST', { name: 'A made-up job', worth })).status, String(worth)).toBe(400);
    expect((await h.call('Sam', '/api/m/tasks/tasks', 'POST', { name: 'A made-up job', worth: 500 })).status).toBe(200);
  });
});

describe('a pardon pays nothing and takes nothing (ISC-138)', () => {
  test('a pardoned day writes no row, and pardoning a paid day leaves what she earned', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 3, habit: true });
    expect((await h.call('Sam', '/api/m/tasks/pardons', 'POST', { task_id: id, user_id: userId('Nora'), day: DAY })).status).toBe(200);
    expect(h.rows('Nora')).toEqual([]);
    await h.tick('Nora', id);
    expect((await h.call('Sam', '/api/m/tasks/pardons', 'DELETE', { task_id: id, user_id: userId('Nora'), day: DAY })).status).toBe(200);
    expect((await h.call('Sam', '/api/m/tasks/pardons', 'POST', { task_id: id, user_id: userId('Nora'), day: DAY })).status).toBe(200);
    expect(h.rows('Nora').map(r => r.kind)).toEqual(['earn']);
  });
});

describe('a take-back below zero (ISC-88, ISC-136)', () => {
  const item = (h: ReturnType<typeof koinHouse>) => {
    h.db.query("INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES ('item_made_up','A made-up treat','treat',5,NULL,?,?)").run(new Date().toISOString(), new Date().toISOString());
    return (amount: number) => h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,item_id,item_name,request_key,by_person,actor,via,at) VALUES (?,'hold',?,'item_made_up','A made-up treat',?,?,?,'wall',?)")
      .run(userId('Nora'), -amount, crypto.randomUUID(), userId('Nora'), `user:${userId('Nora')}`, new Date().toISOString()).lastInsertRowid;
  };

  test('spent, then sent back: the debt is kept whole, never hidden or rounded', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 5 });
    await h.tick('Nora', id);
    const hold = item(h);
    const asked = hold(5);
    h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,by_person,actor,via,at) VALUES (?,'spend',0,?,?,?,'phone',?)").run(userId('Nora'), Number(asked), userId('Sam'), `user:${userId('Sam')}`, new Date().toISOString());
    await h.tick('Nora', id, false);
    expect(h.balance('Nora')).toBe(-5);
  });

  test('a take-back that would leave her below zero gives her newest waiting request back first', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 5 });
    await h.tick('Nora', id);
    const hold = item(h);
    const older = Number(hold(2)), newer = Number(hold(3));
    await h.tick('Nora', id, false);
    const refunds = h.db.query<{ decides: number; amount: number; reason: string; via: string }, []>("SELECT decides, amount, reason, via FROM tasks_koin WHERE kind='refund'").all();
    expect(refunds).toEqual([{ decides: newer, amount: 3, reason: 'released', via: 'phone' }, { decides: older, amount: 2, reason: 'released', via: 'phone' }]);
    expect(h.balance('Nora')).toBe(0);
  });
});

describe('after a paying task\'s shape changes (ISC-149)', () => {
  test('an earn under the old parts can still be taken back, and the day never pays more parts than the task has', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora')], worth: 4 });
    await h.tick('Nora', id);
    expect((await h.call('Sam', `/api/m/tasks/tasks/${id}`, 'PATCH', { parts: 5 })).status).toBe(200);
    await h.tick('Nora', id, true, 'morning');
    await h.tick('Nora', id, true, 'evening');
    expect(h.balance('Nora')).toBe(8);
    const back = await h.call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: id, user_id: userId('Nora'), day: DAY, part: 'anytime' });
    expect(back.status).toBe(200);
    expect(h.balance('Nora')).toBe(4);
    // A part never paid under any shape is still refused.
    expect((await h.call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id: id, user_id: userId('Nora'), day: DAY, part: 'afternoon' })).status).toBe(400);
  });

  test('a task taking turns, re-rostered the same day, pays one girl for the day, not both', async () => {
    const h = koinHouse();
    h.switchOn('Nora'); h.switchOn('Eli');
    const id = await h.task({ name: 'Empty the made-up bin', who: [userId('Nora'), userId('Eli')], mode: 'turns', start_person: userId('Nora'), worth: 3 });
    await h.tick('Nora', id);
    expect((await h.call('Sam', `/api/m/tasks/tasks/${id}/assign`, 'POST', { who: [userId('Nora'), userId('Eli')], mode: 'turns', start_person: userId('Eli') })).status).toBe(200);
    await h.tick('Eli', id);
    expect([h.balance('Nora'), h.balance('Eli')]).toEqual([3, 0]);
  });

  test('a one-off task with two parts, done a part a day, pays its two parts and no more', async () => {
    const h = koinHouse();
    h.switchOn('Nora');
    const id = await h.task({ name: 'Build the made-up birdhouse', who: [userId('Nora')], worth: 7, parts: 5, rule: { freq: 'once' } });
    await h.tick('Nora', id, true, 'morning');
    h.at('2026-10-25T16:00:00Z');
    await h.tick('Nora', id, true, 'morning');
    h.at('2026-10-26T16:00:00Z');
    await h.tick('Nora', id, true, 'morning');
    expect(h.balance('Nora')).toBe(14);
  });
});
