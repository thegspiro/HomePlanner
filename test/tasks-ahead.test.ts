// An adult's day and what waits behind it: Tomorrow, Later and No date (server/modules/tasks/ahead.ts).
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { userId } from '../server/seed.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { dailySheet, gatherSheet, type SheetData } from '../server/printer/sheet.ts';
import { receiptText, RECEIPT_COLUMNS } from '../server/printer/receipt.ts';
import { parseRule, ruleSignature, ruleWords, validateRule } from '../shared/tasks-words.ts';
import { dueDayCount, isDue } from '../server/modules/tasks/rules.ts';
import { taskWhenWords } from '../client/src/tasks-client.ts';
import { TasksAheadView } from '../client/src/screens/TasksAhead.tsx';
import { house, cleanupTasks } from './fixtures/tasks.ts';
afterEach(cleanupTasks);

// The fixture's clock is Saturday 2026-10-24, 11 AM in the house.
const TODAY = '2026-10-24', TOMORROW = '2026-10-25';
type Call = ReturnType<typeof house>['call'];
const body = async (res: Response | Promise<Response>) => { const r = await res; expect(r.status).toBe(200); return r.json() as Promise<any>; };
const add = (call: Call, name: string, rule: unknown, who = [userId('Sam')], rest = {}) => body(call('Sam', '/api/m/tasks/tasks', 'POST', { name, rule, who, ...rest }));
const mine = (call: Call, name = 'Sam') => body(call(name, '/api/m/tasks/today'));
const names = (items: { name: string }[]) => items.map((item) => item.name);

describe('no date', () => {
  test('is a one-time rule that is never due, and reads back as its own words', () => {
    const rule = parseRule('no date');
    expect(rule).toEqual({ freq: 'once', someday: true });
    expect(ruleWords(rule)).toBe('no date');
    expect(isDue(rule, TODAY, '2030-01-01')).toBe(false);
    expect(dueDayCount(rule, TODAY, TODAY, '2030-01-01')).toBe(0);
    expect(ruleSignature(rule)).not.toBe(ruleSignature({ freq: 'once' }));
    expect(ruleSignature({ freq: 'once' })).toBe('["once",null]');
  });
  test('refuses a date beside it, and anything but true', () => {
    for (const bad of [{ freq: 'once', someday: true, date: TODAY }, { freq: 'once', someday: false }, { freq: 'daily', interval: 1, someday: true }])
      expect(() => validateRule(bad)).toThrow();
  });
});

test('each task is in one place: today, tomorrow, later or no date', async () => {
  const { call } = house();
  await add(call, 'Plain once', 'once');
  await add(call, 'Due today', `once on ${TODAY}`);
  await add(call, 'Books', `once on ${TOMORROW}`);
  await add(call, 'Passport', 'once on 2027-01-04');
  await add(call, 'Dentist', 'once on 2026-11-02');
  await add(call, 'Hallway', 'no date');
  await add(call, 'Every day', 'every day');
  await add(call, 'Sunday bins', 'every Sunday');
  const today = await mine(call);
  for (const name of ['Plain once', 'Due today', 'Every day']) expect(names(today.items)).toContain(name);
  for (const name of ['Books', 'Passport', 'Dentist', 'Hallway', 'Sunday bins']) expect(names(today.items)).not.toContain(name);
  // The clock is still, so tasks made together have no order of their own.
  const tomorrow = today.ahead.tomorrow.toSorted((a: any, b: any) => a.name.localeCompare(b.name));
  expect(names(tomorrow)).toEqual(['Books', 'Sunday bins']);
  expect(names(today.ahead.later)).toEqual(['Dentist', 'Passport']);
  expect(names(today.ahead.no_date)).toEqual(['Hallway']);
  expect(tomorrow.map((i: any) => [i.once, i.part])).toEqual([[true, 'anytime'], [false, null]]);
});

test('an overdue one-time task stays on today and says which day it was for; the wall board does not', async () => {
  const { call } = house();
  const task = await add(call, 'Water bill', `once on ${TODAY}`);
  expect((await mine(call)).items.find((i: any) => i.id === task.id)).not.toHaveProperty('overdue_since');
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  expect((await mine(call)).items.find((i: any) => i.id === task.id).overdue_since).toBe(TODAY);
  expect(await (await call('Sam', '/api/panel/m/tasks/today')).text()).not.toContain('overdue_since');
  expect(taskWhenWords({ part: 'anytime', overdue_since: TODAY }, '2026-10-26')).toBe('From Saturday');
  expect(taskWhenWords({ part: 'morning', overdue_since: '2026-10-01' }, '2026-10-26')).toBe('From October 1 · Morning');
  expect(taskWhenWords({ part: 'anytime' }, '2026-10-26')).toBe('Any time today');
});

test('a no-date task ticked early is done today, comes back when unticked, and is gone tomorrow once done', async () => {
  const { call } = house();
  const task = await add(call, 'Hallway', 'no date');
  const tick = (done: boolean) => body(call('Sam', '/api/m/tasks/marks', 'POST', { task_id: task.id, done }));
  let today = await tick(true);
  expect(today.items.find((i: any) => i.id === task.id).done).toBe(true);
  expect(today.ahead.no_date).toEqual([]);
  today = await tick(false);
  expect(names(today.items)).not.toContain('Hallway');
  expect(names(today.ahead.no_date)).toEqual(['Hallway']);
  await tick(true);
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  today = await mine(call);
  expect(names(today.items)).not.toContain('Hallway');
  expect(today.ahead.no_date).toEqual([]);
});

test('a task dated tomorrow and finished today does not come back tomorrow', async () => {
  const { call } = house();
  const task = await add(call, 'Books', `once on ${TOMORROW}`);
  await body(call('Sam', '/api/m/tasks/marks', 'POST', { task_id: task.id, done: true }));
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  const today = await mine(call);
  expect(names(today.items)).not.toContain('Books');
  expect(today.ahead).toEqual({ tomorrow: [], later: [], no_date: [] });
});

test('one person finishing a shared one early leaves it for the other', async () => {
  const { call } = house();
  const task = await add(call, 'Hallway', 'no date', [userId('Sam'), userId('Alex')]);
  await body(call('Sam', '/api/m/tasks/marks', 'POST', { task_id: task.id, done: true }));
  expect((await mine(call, 'Sam')).ahead.no_date).toEqual([]);
  expect(names((await mine(call, 'Alex')).ahead.no_date)).toEqual(['Hallway']);
});

test('one person moving a shared one leaves it finished for whoever finished it, on the day they did', async () => {
  const { app, call } = house();
  const task = await add(call, 'Hallway', 'no date', [userId('Sam'), userId('Alex')]);
  const when = (date: unknown) => body(call('Alex', `/api/m/tasks/tasks/${task.id}/when`, 'POST', { date }));
  const pay = () => app.db.query('SELECT * FROM tasks_koin').all().length;
  await body(call('Sam', '/api/m/tasks/marks', 'POST', { task_id: task.id, done: true }));
  const paid = pay();
  expect(names((await when(TOMORROW)).ahead.tomorrow)).toEqual(['Hallway']);
  const sam = await mine(call, 'Sam');
  expect(sam.ahead).toEqual({ tomorrow: [], later: [], no_date: [] });
  expect(sam.items.find((i: any) => i.id === task.id).done).toBe(true);
  expect(pay()).toBe(paid);
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  expect(names((await mine(call, 'Sam')).items)).not.toContain('Hallway');
  expect(names((await mine(call, 'Alex')).items)).toContain('Hallway');
  // Moved again on a later day, it is still finished for them, and the record still says which day.
  await when('2026-10-26');
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  expect(names((await mine(call, 'Sam')).items)).not.toContain('Hallway');
  expect(names((await mine(call, 'Alex')).items)).toContain('Hallway');
  const record = await body(call('Alex', `/api/m/tasks/record?user=${userId('Sam')}`));
  const cells = record.tasks.find((t: any) => t.id === task.id).cells;
  expect(cells.filter((c: any) => c.state !== 'not_due').map((c: any) => [c.day, c.state])).toEqual([[TODAY, 'done']]);
});

test('finished today and then given a new day in the editor, it is under Done and in its new group', async () => {
  const { call } = house();
  const task = await add(call, 'Hallway', 'no date');
  await body(call('Sam', '/api/m/tasks/marks', 'POST', { task_id: task.id, done: true }));
  await body(call('Sam', `/api/m/tasks/tasks/${task.id}`, 'PATCH', { rule: 'once on 2026-11-02' }));
  const today = await mine(call);
  expect(today.items.find((i: any) => i.id === task.id).done).toBe(true);
  expect(names(today.ahead.later)).toEqual(['Hallway']);
});

test('an early one sent back stays on today with its note, and can be ticked again', async () => {
  const { call } = house();
  const task = await add(call, 'Return the books', 'no date');
  const tick = (done: boolean) => body(call('Sam', '/api/m/tasks/marks', 'POST', { task_id: task.id, done }));
  await tick(true);
  await body(call('Alex', '/api/m/tasks/send-backs', 'POST', { task_id: task.id, user_id: userId('Sam'), note: 'One is on the desk' }));
  const today = await mine(call);
  expect(today.items.find((i: any) => i.id === task.id)).toMatchObject({ done: false, state: 'sent_back', note: 'One is on the desk' });
  expect(today.ahead.no_date).toEqual([]);
  const record = await body(call('Alex', `/api/m/tasks/record?user=${userId('Sam')}`));
  expect(record.tasks.find((t: any) => t.id === task.id).cells.at(-1)).toMatchObject({ day: TODAY, state: 'sent_back' });
  expect((await tick(true)).items.find((i: any) => i.id === task.id).done).toBe(true);
  // A plain untick puts it back in its group.
  expect(names((await tick(false)).ahead.no_date)).toEqual(['Return the books']);
});

test('moving a one-time task puts it on that day, or back to no date, and is written down', async () => {
  const { app, call } = house();
  const task = await add(call, 'Hallway', 'no date');
  const when = (date: unknown) => call('Sam', `/api/m/tasks/tasks/${task.id}/when`, 'POST', { date });
  expect(names((await body(when(TODAY))).items)).toContain('Hallway');
  expect(names((await body(when(TOMORROW))).ahead.tomorrow)).toEqual(['Hallway']);
  expect(names((await body(when('2026-12-01'))).ahead.later)).toEqual(['Hallway']);
  expect(names((await body(when(null))).ahead.no_date)).toEqual(['Hallway']);
  expect(app.db.query("SELECT count(*) AS n FROM audit_log WHERE action='tasks.when'").get()).toEqual({ n: 4 });
});

test('moving refuses a past or false day, a repeating task, an archived one, and a child', async () => {
  const { call } = house();
  const once = await add(call, 'Hallway', 'no date'), daily = await add(call, 'Every day', 'every day');
  const when = (id: string, body: unknown, who = 'Sam') => call(who, `/api/m/tasks/tasks/${id}/when`, 'POST', body).then((r) => r.status);
  for (const bad of [{ date: '2026-10-23' }, { date: '2026-02-30' }, { date: 5 }, {}, { date: null, name: 'x' }]) expect(await when(once.id, bad)).toBe(400);
  expect(await when(daily.id, { date: TODAY })).toBe(400);
  expect(await when(once.id, { date: TODAY }, 'Nora')).toBe(403);
  await body(call('Sam', `/api/m/tasks/tasks/${once.id}/archive`, 'POST'));
  expect(await when(once.id, { date: TODAY })).toBe(400);
});

test('a child\'s list is as it was: no groups, and nothing ticked before its day', async () => {
  const { call } = house();
  const task = await add(call, 'Books', `once on ${TOMORROW}`, [userId('Nora')]);
  expect(await mine(call, 'Nora')).not.toHaveProperty('ahead');
  expect((await call('Nora', '/api/m/tasks/marks', 'POST', { task_id: task.id, done: true })).status).toBe(400);
});

test('a no-date task survives export and restore', async () => {
  const { app, call } = house();
  await add(call, 'Hallway', 'no date');
  const files = exportTasks(app.db);
  const people = app.db.query<{ id: string; name: string }, []>('SELECT id,name FROM users').all();
  restoreTasks(app.db, files, { byName: (name: unknown) => people.find((p) => p.name === name)?.id, hasId: (id: unknown) => people.some((p) => p.id === id) } as never, new TextNormalization());
  expect(exportTasks(app.db)).toEqual(files);
  expect(names((await mine(call)).ahead.no_date)).toEqual(['Hallway']);
});

describe('the printed slip', () => {
  const SHEET: SheetData = { house: 'The Burrow', person: 'Sam', dateLine: 'Saturday', weather: [], unit: 'F', events: [], tasks: [{ name: 'Sweep', done: false }] };
  test('prints tomorrow last, five names and then a count, inside the paper', () => {
    const tomorrow = ['Return the library books to the front desk', 'Bins', 'C', 'D', 'E', 'F', 'G'];
    const lines = receiptText(dailySheet({ ...SHEET, tomorrow }, ['tasks', 'calendar'])).trimEnd().split('\n');
    expect(lines.slice(lines.indexOf('TOMORROW') - 1)).toEqual(['-'.repeat(32), 'TOMORROW', ' - Return the library books to', '   the front desk', ' - Bins', ' - C', ' - D', ' - E', ' +2 more', '='.repeat(32)]);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(RECEIPT_COLUMNS);
  });
  test('is as it was with nothing tomorrow, or with Tasks left off', () => {
    expect(dailySheet({ ...SHEET, tomorrow: [] })).toEqual(dailySheet(SHEET));
    expect(receiptText(dailySheet({ ...SHEET, tomorrow: ['Bins'] }, ['calendar']))).not.toContain('TOMORROW');
  });
  test('reads an adult\'s tomorrow, and nothing for a child', async () => {
    const { app, call } = house();
    await add(call, 'Books', `once on ${TOMORROW}`, [userId('Sam'), userId('Nora')]);
    const at = new Date('2026-10-24T16:00:00Z');
    expect(gatherSheet(app.db, userId('Sam'), TODAY, at).tomorrow).toEqual(['Books']);
    expect(gatherSheet(app.db, userId('Nora'), TODAY, at)).not.toHaveProperty('tomorrow');
  });
});

test('the groups draw their counts, fold all but tomorrow, and leave out an empty one', () => {
  const item = { id: 'a', name: 'Books', picture: 'book', date: TOMORROW, repeat: 'once', once: true, part: 'anytime' as const };
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(TasksAheadView, { day: TODAY, onFinish: noop, onMove: noop,
    ahead: { tomorrow: [item, { ...item, id: 'b', name: 'Bins', once: false, part: null, repeat: 'every Sunday' }], later: [], no_date: [{ ...item, id: 'c', name: 'Hallway', date: null }] } }));
  expect(html).toContain('data-ahead="tomorrow" open=""');
  expect(html).not.toContain('data-ahead="later"');
  expect(html).toContain('Repeats every Sunday');
  expect(html).not.toContain('Do Bins today');
  expect(html).toContain('Do Hallway tomorrow');
});
