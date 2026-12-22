// Tasks from each adult's Vikunja, kept in step both ways (server/modules/tasks/vikunja/sync.ts and links.ts), against a
// stand-in Vikunja. Every test ends with a round that changes nothing on either side: a pair that agreed stays agreed.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { aheadFor } from '../server/modules/tasks/ahead.ts';
import { balanceOf } from '../server/modules/tasks/koin.ts';
import { listFor, tasksIn, todayKey } from '../server/modules/tasks/model.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { chooseProjects, connectVikunja, removeVikunja, vikunjaRow } from '../server/modules/tasks/vikunja/connection.ts';
import { dueInstant, nameFrom, waitingFor } from '../server/modules/tasks/vikunja/links.ts';
import { syncStatus, syncVikunja } from '../server/modules/tasks/vikunja/sync.ts';
import { contentDifferences } from '../server/restore-drill.ts';
import { seedContent, seedUsers, userId } from '../server/seed.ts';
import { fakeVikunja, type FakeTask } from './fixtures/vikunja.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const ALEX_TOKEN = `tk_${'a'.repeat(40)}`;
const SAM_TOKEN = `tk_${'b'.repeat(40)}`;
const HOME = 3, WORK = 4, RECIPES = 5;
const savedKey = process.env.BURROW_SECRET_KEY;
let tmp: string;
let fake: ReturnType<typeof fakeVikunja>;
let app: ReturnType<typeof createApp>;
let quiet: { mockRestore: () => void }[];
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'vikunja-sync-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
beforeEach(async () => {
  process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
  quiet = [spyOn(console, 'error').mockImplementation(() => {}), spyOn(console, 'log').mockImplementation(() => {})];
  fake = fakeVikunja({
    accounts: [{ id: 1, username: 'alex', token: ALEX_TOKEN }, { id: 2, username: 'sam', token: SAM_TOKEN }],
    projects: [{ id: HOME, title: 'Home', members: { alex: 2, sam: 1 } }, { id: WORK, title: 'Work', members: { alex: 2 } }, { id: RECIPES, title: 'Recipes', members: { alex: 0, sam: 2 } }],
  });
  app = createApp(join(tmp, `${rid('sync')}.sqlite`));
  seedUsers(app.db);
});
afterEach(() => {
  fake.stop();
  for (const spy of quiet) spy.mockRestore();
  if (savedKey === undefined) delete process.env.BURROW_SECRET_KEY; else process.env.BURROW_SECRET_KEY = savedKey;
});

const connect = async (who: string, token: string, projects: number[], target: number | null = projects[0]!) => {
  expect(await connectVikunja(app.db, who, { url: fake.url, token }, ALEX)).toMatchObject({ ok: true });
  expect(await chooseProjects(app.db, who, { projects, new_project: target }, ALEX)).toMatchObject({ ok: true });
};
const alone = () => connect(ALEX, ALEX_TOKEN, [HOME, WORK]);
const both = async () => { await alone(); await connect(SAM, SAM_TOKEN, [HOME]); };
const sync = () => syncVikunja(app.db);
const today = () => todayKey();
const noon = (day: string) => `${day}T17:00:00Z`;
const names = (who: string) => listFor(app.db, who).filter((i) => 'from' in i && i.from !== undefined).map((i) => `${i.name}${i.done ? ' ✓' : ''}`);
const ahead = (who: string) => { const a = aheadFor(app.db, who, today()); return { tomorrow: a.tomorrow.map((i) => i.name), later: a.later.map((i) => i.name), no_date: a.no_date.map((i) => i.name) }; };
const byName = (name: string) => tasksIn(app.db).find((t) => t.name === name)!;
async function act(who: string, method: string, path: string, body?: unknown) {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(raw), who, new Date().toISOString(), '2099-01-01T00:00:00Z');
  const res = await app.fetch(new Request(`http://burrow.local/api/m/tasks${path}`, { method, headers: { origin: 'http://burrow.local', host: 'burrow.local', cookie: `${COOKIE}=${raw}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), '127.0.0.1');
  expect(res.status, await res.clone().text()).toBe(200);
}
const tick = (who: string, name: string, done = true) => act(who, 'POST', '/marks', { task_id: byName(name).id, done });
/** One more round: nothing is written on either side. */
async function settled() {
  const remote = JSON.stringify(fake.state.tasks);
  const here = () => JSON.stringify(['tasks_versions', 'tasks_events', 'tasks_vikunja_links'].map((t) => app.db.query(`SELECT * FROM ${t}`).all()));
  const before = here();
  const from = fake.state.seen.length;
  await sync();
  expect(fake.state.seen.slice(from).filter((s) => s.method !== 'GET')).toEqual([]);
  expect(JSON.stringify(fake.state.tasks)).toBe(remote);
  expect(here()).toBe(before);
}

describe('from Vikunja', () => {
  test('each task lands in its group, once, and only open tasks of ticked projects come', async () => {
    fake.add(HOME, 'Pay the bill', { due_date: noon(today()) });
    fake.add(HOME, 'Overdue', { due_date: noon(shiftDay(today(), -3)) });
    fake.add(WORK, 'Report', { due_date: noon(shiftDay(today(), 1)) });
    fake.add(HOME, 'Passport', { due_date: noon(shiftDay(today(), 40)) });
    fake.add(HOME, '  Repaint\n the   hallway ');
    fake.add(HOME, 'Finished', { done: true });
    fake.add(RECIPES, 'Not ticked');
    await alone();
    await sync();
    expect(names(ALEX).sort()).toEqual(['Overdue', 'Pay the bill']);
    expect(ahead(ALEX)).toEqual({ tomorrow: ['Report'], later: ['Passport'], no_date: ['Repaint the hallway'] });
    expect(listFor(app.db, ALEX).find((i) => i.name === 'Pay the bill')).toMatchObject({ from: 'Vikunja, Home' });
    expect(names(SAM)).toEqual([]);
    expect(tasksIn(app.db).some((t) => /Finished|Not ticked/.test(t.name))).toBe(false);
    // The name was tidied here only: Vikunja keeps its own.
    expect(fake.state.tasks[4]!.title).toBe('  Repaint\n the   hallway ');
    await settled();
  });

  test('a shared project: assigned shows for that person, unassigned for both, and it is one task', async () => {
    fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    fake.add(HOME, 'For Sam', { due_date: noon(today()), assignees: [{ id: 2 }] });
    fake.add(HOME, 'For someone else', { due_date: noon(today()), assignees: [{ id: 77 }] });
    fake.add(WORK, 'Private to Alex', { due_date: noon(today()) });
    await both();
    await sync();
    expect(names(ALEX).sort()).toEqual(['Anyone', 'Private to Alex']);
    expect(names(SAM).sort()).toEqual(['Anyone', 'For Sam']);
    expect(tasksIn(app.db).filter((t) => t.name === 'Anyone')).toHaveLength(1);
    // Given to the other person in Vikunja, it changes hands here.
    fake.change(fake.state.tasks[1]!, { assignees: [{ id: 1 }] });
    await sync();
    expect([names(ALEX).includes('For Sam'), names(SAM).includes('For Sam')]).toEqual([true, false]);
    await settled();
  });

  test('a rename, a new date, a date taken off and a tick there arrive here', async () => {
    const task = fake.add(HOME, 'Library books', { due_date: noon(today()) });
    await alone();
    await sync();
    fake.change(task, { title: 'Return library books', due_date: noon(shiftDay(today(), 1)) });
    await sync();
    expect(ahead(ALEX).tomorrow).toEqual(['Return library books']);
    fake.change(task, { due_date: '0001-01-01T00:00:00Z' });
    await sync();
    expect(ahead(ALEX).no_date).toEqual(['Return library books']);
    fake.change(task, { due_date: noon(today()), done: true });
    await sync();
    expect(names(ALEX)).toEqual(['Return library books ✓']);
    await settled();
    fake.change(task, { done: false });
    await sync();
    expect(names(ALEX)).toEqual(['Return library books']);
    await settled();
  });

  test('a shared task finished there leaves both lists with nobody\'s tick; opened again it comes back to both', async () => {
    const task = fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    await both();
    await sync();
    fake.change(task, { done: true });
    await sync();
    expect([names(ALEX), names(SAM)]).toEqual([[], []]);
    expect(app.db.query('SELECT COUNT(*) AS n FROM tasks_events').get()).toEqual({ n: 0 });
    await settled();
    fake.change(task, { done: false });
    await sync();
    expect([names(ALEX), names(SAM)]).toEqual([['Anyone'], ['Anyone']]);
    expect(task.trashed).toBeUndefined();
    await settled();
  });

  test('deleted there is archived here, and restored there comes back as the same task', async () => {
    const task = fake.add(HOME, 'Old idea', { due_date: noon(today()) });
    await alone();
    await sync();
    const { id } = byName('Old idea');
    task.trashed = true;
    await sync();
    expect(byName('Old idea').archived_at).not.toBeNull();
    await settled();
    task.trashed = false;
    await sync();
    expect(byName('Old idea')).toMatchObject({ id, archived_at: null });
    expect(names(ALEX)).toEqual(['Old idea']);
    await settled();
  });

  test('a finish there pays what it would pay here', async () => {
    const task = fake.add(HOME, 'Gutters', { due_date: noon(today()) });
    await alone();
    await sync();
    setHouseSettings(app.db, { kids: 'off' });
    app.db.query('INSERT INTO tasks_koin_people (user_id, earns, set_by, set_at) VALUES (?, 1, ?, ?)').run(ALEX, ALEX, new Date().toISOString());
    await act(ALEX, 'PATCH', `/tasks/${byName('Gutters').id}`, { worth: 5 });
    fake.change(task, { done: true });
    await sync();
    const paid = balanceOf(app.db, ALEX);
    fake.change(task, { done: false });
    await sync();
    expect([paid, balanceOf(app.db, ALEX)]).toEqual([5, 0]);
    await settled();
  });
});

describe('to Vikunja', () => {
  test('a tick, an untick, a rename and a new date here arrive there, and the rest of the task is untouched', async () => {
    const task = fake.add(HOME, 'Library books', { due_date: noon(today()) });
    await alone();
    await sync();
    await tick(ALEX, 'Library books');
    expect(waitingFor(app.db, vikunjaRow(app.db, ALEX)!)).toBe(1);
    await sync();
    expect(task.done).toBe(true);
    expect(waitingFor(app.db, vikunjaRow(app.db, ALEX)!)).toBe(0);
    expect(names(ALEX)).toEqual(['Library books ✓']);
    await settled();
    await tick(ALEX, 'Library books', false);
    await sync();
    expect(task.done).toBe(false);
    await settled();
    await act(ALEX, 'PATCH', `/tasks/${byName('Library books').id}`, { name: 'Return the books' });
    await act(ALEX, 'POST', `/tasks/${byName('Return the books').id}/when`, { date: shiftDay(today(), 2) });
    await sync();
    expect(task).toMatchObject({ title: 'Return the books', description: 'kept', done: false });
    // The time of day it had is kept.
    expect(Date.parse(task.due_date)).toBe(Date.parse(dueInstant(shiftDay(today(), 2), noon(today()))!));
    await act(ALEX, 'POST', `/tasks/${byName('Return the books').id}/when`, { date: null });
    await sync();
    expect(task.due_date).toBe('0001-01-01T00:00:00Z');
    await settled();
  });

  test('either person finishing a shared task finishes it, and it leaves the other\'s list', async () => {
    const task = fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    await both();
    await sync();
    await tick(SAM, 'Anyone');
    await sync();
    expect(task.done).toBe(true);
    expect([names(ALEX), names(SAM)]).toEqual([[], ['Anyone ✓']]);
    await settled();
    await tick(SAM, 'Anyone', false);
    await sync();
    expect(task.done).toBe(false);
    expect([names(ALEX), names(SAM)]).toEqual([['Anyone'], ['Anyone']]);
    await settled();
  });

  test('archived here goes to Vikunja\'s trash, but a finished one stays finished', async () => {
    const open = fake.add(HOME, 'Drop this');
    const finished = fake.add(HOME, 'Keep this', { due_date: noon(today()) });
    await alone();
    await sync();
    await tick(ALEX, 'Keep this');
    await sync();
    for (const name of ['Drop this', 'Keep this']) await act(ALEX, 'POST', `/tasks/${byName(name).id}/archive`);
    await sync();
    expect([open.trashed, finished.trashed, finished.done]).toEqual([true, undefined, true]);
    await settled();
  });

  test('a task Vikunja repeats moves to its next date when ticked here, dated or not', async () => {
    const bins = fake.add(HOME, 'Bins', { due_date: noon(today()), repeat_after: 7 * 86_400 });
    const plants = fake.add(HOME, 'Plants', { repeat_after: 86_400 });
    await alone();
    await sync();
    await tick(ALEX, 'Bins');
    await tick(ALEX, 'Plants');
    await sync();
    expect([bins.done, plants.done]).toEqual([false, false]);
    expect(names(ALEX)).toContain('Bins ✓');
    expect(ahead(ALEX)).toEqual({ tomorrow: [], later: ['Bins'], no_date: ['Plants'] });
    expect(byName('Bins').rule).toEqual({ freq: 'once', date: shiftDay(today(), 7) });
    await settled();
  });

  test('made repeating here, it follows the schedule here: finished there, it opens again on the next day', async () => {
    const task = fake.add(HOME, 'Stretch', { due_date: noon(today()) });
    await alone();
    await sync();
    await act(ALEX, 'PATCH', `/tasks/${byName('Stretch').id}`, { rule: 'every day', habit: true });
    await sync();
    await settled();
    fake.change(task, { done: true });
    await sync();
    expect(names(ALEX)).toEqual(['Stretch ✓']);
    expect(task.done).toBe(false);
    expect(Date.parse(task.due_date)).toBe(Date.parse(dueInstant(shiftDay(today(), 1), noon(today()))!));
    await settled();
  });
});

describe('both at once', () => {
  test('different fields both stand; the same field goes to the newer change', async () => {
    const task = fake.add(HOME, 'A', { due_date: noon(today()) });
    await alone();
    await sync();
    const id = byName('A').id;
    await act(ALEX, 'PATCH', `/tasks/${id}`, { name: 'Here' });
    fake.change(task, { due_date: noon(shiftDay(today(), 1)) });
    await sync();
    expect([task.title, byName('Here').rule]).toEqual(['Here', { freq: 'once', date: shiftDay(today(), 1) }]);
    await settled();
    // Older there, newer here.
    fake.change(task, { title: 'There, earlier' }, Date.now() - 60_000);
    await act(ALEX, 'PATCH', `/tasks/${id}`, { name: 'Here, later' });
    await sync();
    expect([task.title, tasksIn(app.db).find((t) => t.id === id)!.name]).toEqual(['Here, later', 'Here, later']);
    // Newer there.
    await act(ALEX, 'PATCH', `/tasks/${id}`, { name: 'Here, earlier' });
    fake.change(task, { title: 'There, later' }, Date.now() + 60_000);
    await sync();
    expect([task.title, tasksIn(app.db).find((t) => t.id === id)!.name]).toEqual(['There, later', 'There, later']);
    await settled();
  });

  test('a change made while Vikunja was being told is sent next, not lost', async () => {
    const task = fake.add(HOME, 'A', { due_date: noon(today()) });
    await alone();
    await sync();
    const id = byName('A').id;
    await act(ALEX, 'PATCH', `/tasks/${id}`, { name: 'First' });
    const running = sync();
    while (task.title === 'A') await Bun.sleep(1);
    await act(ALEX, 'PATCH', `/tasks/${id}`, { name: 'Second' });
    await running;
    await sync();
    expect([task.title, tasksIn(app.db).find((t) => t.id === id)!.name]).toEqual(['Second', 'Second']);
    await settled();
  });
});

describe('when something is wrong', () => {
  test('offline: nothing is lost, changes wait, and they go when it is back', async () => {
    const task = fake.add(HOME, 'A', { due_date: noon(today()) });
    await alone();
    await sync();
    for (const down of [500, 503]) {
      fake.state.down = down;
      if (down === 500) await tick(ALEX, 'A');
      await sync();
      expect(names(ALEX)).toEqual(['A ✓']);
      expect(syncStatus(app.db, ALEX)).toMatchObject({ trouble: 'other' });
    }
    expect(waitingFor(app.db, vikunjaRow(app.db, ALEX)!)).toBe(1);
    fake.state.down = null;
    await sync();
    expect(task.done).toBe(true);
    expect(syncStatus(app.db, ALEX)).toMatchObject({ trouble: null, problem: null });
    await settled();
  });

  test('one refused token stops that person only; the other keeps a shared project going', async () => {
    const shared = fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    const private_ = fake.add(WORK, 'Report', { due_date: noon(today()) });
    await both();
    await sync();
    fake.accounts[0]!.token = 'tk_gone';
    fake.change(shared, { title: 'Anyone at all' });
    fake.change(private_, { title: 'Report, late' });
    await tick(ALEX, 'Report');
    await sync();
    expect(names(SAM)).toEqual(['Anyone at all']);
    expect(names(ALEX).sort()).toEqual(['Anyone at all', 'Report ✓']);
    expect([syncStatus(app.db, ALEX)!.trouble, syncStatus(app.db, SAM)!.trouble]).toEqual(['refused', null]);
    // It is not asked again until a new token is entered.
    const from = fake.state.seen.length;
    await sync();
    expect(fake.state.seen.slice(from).some((s) => s.token === ALEX_TOKEN)).toBe(false);
    expect(byName('Report').archived_at).toBeNull();
    fake.accounts[0]!.token = `tk_${'n'.repeat(40)}`;
    await connectVikunja(app.db, ALEX, { url: fake.url, token: `tk_${'n'.repeat(40)}` }, ALEX);
    await sync();
    expect([private_.done, byName('Report, late').archived_at]).toEqual([true, null]);
    await settled();
  });

  test('a project no longer shared keeps its tasks here and says so', async () => {
    fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    await connect(SAM, SAM_TOKEN, [HOME]);
    await sync();
    delete fake.state.projects[0]!.members.sam;
    await sync();
    expect(names(SAM)).toEqual(['Anyone']);
    expect(syncStatus(app.db, SAM)!.problem).toContain('Home can no longer be read in Vikunja. Its tasks are kept here.');
    await settled();
  });

  test('a read-only project: finished here stays finished here, and nothing is forced on Vikunja', async () => {
    const task = fake.add(RECIPES, 'Try the soup', { due_date: noon(today()) });
    await connect(ALEX, ALEX_TOKEN, [RECIPES], null);
    await sync();
    await tick(ALEX, 'Try the soup');
    await sync();
    expect([task.done, listFor(app.db, ALEX).find((i) => i.name === 'Try the soup')!.done]).toEqual([false, true]);
    await settled();
  });

  test('unticking a project takes its tasks off the list and ticking it again brings the same ones back', async () => {
    const task = fake.add(WORK, 'Report', { due_date: noon(today()) });
    await alone();
    await sync();
    const { id } = byName('Report');
    await chooseProjects(app.db, ALEX, { projects: [HOME], new_project: HOME }, ALEX);
    await sync();
    expect([names(ALEX), task.trashed]).toEqual([[], undefined]);
    await settled();
    await chooseProjects(app.db, ALEX, { projects: [HOME, WORK], new_project: HOME }, ALEX);
    await sync();
    expect([names(ALEX), byName('Report').id]).toEqual([['Report'], id]);
    await settled();
  });

  test('removing a connection deletes nothing on either side, for them or for the other person', async () => {
    fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    const mine = fake.add(HOME, 'For Sam', { due_date: noon(today()), assignees: [{ id: 2 }] });
    await both();
    await sync();
    removeVikunja(app.db, SAM);
    await sync();
    expect(names(SAM).sort()).toEqual(['Anyone', 'For Sam']);
    expect(mine.trashed).toBeUndefined();
    await settled();
    // Connected again, the same tasks go on; none comes in twice.
    await connect(SAM, SAM_TOKEN, [HOME]);
    await sync();
    expect(tasksIn(app.db).filter((t) => t.name === 'For Sam')).toHaveLength(1);
    await settled();
  });
});

describe('what is kept', () => {
  test('a restore keeps the pairs, so nothing comes in twice', async () => {
    seedContent(app.db);
    fake.add(HOME, 'Anyone', { due_date: noon(today()) });
    await both();
    await sync();
    const files = exportTasks(app.db);
    const back = createApp(join(tmp, `${rid('back')}.sqlite`));
    seedUsers(back.db);
    restoreTasks(back.db, files, peopleInDb(back.db), new TextNormalization());
    expect(contentDifferences(app.db, back.db).filter((d) => d.includes('vikunja'))).toEqual([]);
    await connectVikunja(back.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, ALEX);
    await syncVikunja(back.db);
    expect(tasksIn(back.db).filter((t) => t.name === 'Anyone')).toHaveLength(1);
    const file = files.find((f) => f.path === 'tasks/vikunja.json')!;
    const data = JSON.parse(file.content!);
    for (const change of [{ task_id: 'task_none' }, { state: 'odd' }, { vikunja_id: 0 }, { agreed: {} }, { agreed: { ...data.links[0].agreed, who: ['Nobody'] } }]) {
      const bad = files.map((f) => (f === file ? { ...f, content: JSON.stringify({ ...data, links: [{ ...data.links[0], ...change }] }) } : f));
      expect(() => restoreTasks(back.db, bad, peopleInDb(back.db), new TextNormalization())).toThrow('tasks/vikunja.json');
    }
  });

  test('names are one line and fit; a day is due at the end of the day unless it had a time', () => {
    expect(nameFrom('\t ')).toBe('Untitled task');
    expect(nameFrom('é'.repeat(300))).toHaveLength(120);
    expect(nameFrom('🧹'.repeat(100)).length).toBeLessThanOrEqual(120);
    expect(dueInstant(null, noon('2026-12-22'))).toBeNull();
    // Across the clock change the time on the wall stays.
    const zone = process.env.TZ ?? 'house';
    expect([zone, Date.parse(dueInstant('2026-12-23', '2026-12-22T17:00:00Z')!)]).toEqual([zone, Date.parse('2026-12-23T17:00:00Z')]);
  });

  test('no two rounds run at once, and no log line names a task, a project or an address', async () => {
    const task: FakeTask = fake.add(HOME, 'Secret surprise', { due_date: noon(today()) });
    await alone();
    await Promise.all([sync(), sync(), sync()]);
    expect(tasksIn(app.db).filter((t) => t.name === task.title)).toHaveLength(1);
    fake.state.down = 500;
    await sync();
    const said = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(said).toContain('has a problem');
    for (const word of ['Secret', 'Home', '127.0.0.1', 'tk_']) expect(said).not.toContain(word);
  });
});
