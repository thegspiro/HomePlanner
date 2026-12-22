// Tasks made here, copied to each adult's Vikunja and kept in step both ways (server/modules/tasks/vikunja/links.ts and
// sync.ts), against a stand-in Vikunja. As in vikunja-sync.test.ts, a round after both sides agree changes nothing.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { dayOf, shiftDay } from '../server/modules/calendar/time.ts';
import { aheadFor } from '../server/modules/tasks/ahead.ts';
import { editedTask, listFor, saveTask, taskById, todayKey } from '../server/modules/tasks/model.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { chooseProjects, connectVikunja, removeVikunja, vikunjaRow } from '../server/modules/tasks/vikunja/connection.ts';
import { waitingFor } from '../server/modules/tasks/vikunja/links.ts';
import { syncStatus, syncVikunja } from '../server/modules/tasks/vikunja/sync.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { fakeVikunja, type FakeTask } from './fixtures/vikunja.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const ALEX_TOKEN = `tk_${'a'.repeat(40)}`;
const SAM_TOKEN = `tk_${'b'.repeat(40)}`;
const HOME = 3, WORK = 4, RECIPES = 5;
const NEVER = '0001-01-01T00:00:00Z';
const savedKey = process.env.BURROW_SECRET_KEY;
let tmp: string;
let fake: ReturnType<typeof fakeVikunja>;
let app: ReturnType<typeof createApp>;
let quiet: { mockRestore: () => void }[];
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'vikunja-copies-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
  quiet = [spyOn(console, 'error').mockImplementation(() => {}), spyOn(console, 'log').mockImplementation(() => {})];
  fake = fakeVikunja({
    accounts: [{ id: 1, username: 'alex', token: ALEX_TOKEN }, { id: 2, username: 'sam', token: SAM_TOKEN }],
    projects: [{ id: HOME, title: 'Home', members: { alex: 2, sam: 1 } }, { id: WORK, title: 'Work', members: { alex: 2 } }, { id: RECIPES, title: 'Recipes', members: { alex: 0, sam: 2 } }],
  });
  app = createApp(join(tmp, `${rid('copies')}.sqlite`));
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
const make = (name: string, over: Record<string, unknown> = {}): string => {
  const task = editedTask(app.db, { name, rule: { freq: 'once', date: today() }, who: [ALEX], ...over });
  saveTask(app.db, task);
  return task.id;
};
const alter = (id: string, change: Record<string, unknown>) => saveTask(app.db, editedTask(app.db, change, taskById(app.db, id)));
const archive = (id: string) => saveTask(app.db, { ...taskById(app.db, id), archived_at: new Date().toISOString() });
/** What Vikunja holds, trash left out: title, whose, day, done. */
const there = () => fake.state.tasks.filter((t) => !t.trashed).map((t) => [t.title, t.assignees.map((a) => a.id).join(), t.due_date === NEVER ? null : dayOf(Date.parse(t.due_date)), t.done]);
const copyOf = (account: number, title: string): FakeTask => fake.state.tasks.find((t) => !t.trashed && t.title === title && t.assignees[0]?.id === account)!;
const names = (who: string) => listFor(app.db, who).map((i) => `${i.name}${i.done ? ' ✓' : ''}`).filter((n) => !/remembrall|review/i.test(n));
async function tick(who: string, id: string, done = true, part?: string) {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(raw), who, new Date().toISOString(), '2099-01-01T00:00:00Z');
  const res = await app.fetch(new Request('http://burrow.local/api/m/tasks/marks', { method: 'POST', headers: { origin: 'http://burrow.local', host: 'burrow.local', cookie: `${COOKIE}=${raw}`, 'content-type': 'application/json' }, body: JSON.stringify({ task_id: id, done, ...(part ? { part } : {}) }) }), '127.0.0.1');
  expect(res.status, await res.clone().text()).toBe(200);
}
async function settled() {
  const remote = JSON.stringify(fake.state.tasks);
  const here = () => JSON.stringify(['tasks_tasks', 'tasks_versions', 'tasks_events', 'tasks_vikunja_links'].map((t) => app.db.query(`SELECT * FROM ${t}`).all()));
  const before = here();
  const from = fake.state.seen.length;
  await sync();
  expect(fake.state.seen.slice(from).filter((s) => s.method !== 'GET')).toEqual([]);
  expect(JSON.stringify(fake.state.tasks)).toBe(remote);
  expect(here()).toBe(before);
}

describe('a task made here', () => {
  test('goes to the project its person chose, given to them, and is not brought back as a second task', async () => {
    make('Buy  stamps');
    make('Paint shed', { rule: { freq: 'once', someday: true } });
    make('Passport', { rule: { freq: 'once', date: shiftDay(today(), 30) } });
    await alone();
    expect(waitingFor(app.db, vikunjaRow(app.db, ALEX)!)).toBe(3);
    await sync();
    // Made in the same instant, they may go in any order.
    expect(there().sort()).toEqual([['Buy stamps', '1', today(), false], ['Paint shed', '1', null, false], ['Passport', '1', shiftDay(today(), 30), false]]);
    expect(fake.state.tasks.every((t) => t.project_id === HOME)).toBe(true);
    expect(names(ALEX)).toEqual(['Buy  stamps']);
    expect(listFor(app.db, ALEX).some((i) => 'from' in i)).toBe(false);
    expect(waitingFor(app.db, vikunjaRow(app.db, ALEX)!)).toBe(0);
    await settled();
  });

  test('already finished, archived, or nobody\'s who is connected: it is not sent', async () => {
    const done = make('Done');
    await tick(ALEX, done);
    archive(make('Archived'));
    make('For Sam', { who: [SAM] });
    make('Over', { rule: { freq: 'daily', interval: 1, until: shiftDay(today(), 1) } });
    await alone();
    await sync();
    expect(there().map((t) => t[0])).toEqual(['Over']);
    await settled();
  });

  test('ticked, unticked, renamed, moved and archived here, its copy follows', async () => {
    const id = make('Stamps');
    await alone();
    await sync();
    alter(id, { name: 'Buy stamps', rule: { freq: 'once', date: shiftDay(today(), 1) } });
    await sync();
    expect(there()).toEqual([['Buy stamps', '1', shiftDay(today(), 1), false]]);
    alter(id, { rule: { freq: 'once', date: today() } });
    await tick(ALEX, id);
    await sync();
    expect(there()).toEqual([['Buy stamps', '1', today(), true]]);
    await settled();
    await tick(ALEX, id, false);
    await sync();
    expect(there()).toEqual([['Buy stamps', '1', today(), false]]);
    archive(id);
    await sync();
    expect(there()).toEqual([]);
    await settled();
    // Back from the archive, it is copied again.
    saveTask(app.db, { ...taskById(app.db, id), archived_at: null });
    await sync();
    expect(there()).toEqual([['Buy stamps', '1', today(), false]]);
    await settled();
  });

  test('finished, renamed, moved or deleted in Vikunja, it follows here', async () => {
    const id = make('Stamps');
    await alone();
    await sync();
    fake.change(copyOf(1, 'Stamps'), { title: 'Buy stamps', due_date: `${shiftDay(today(), 1)}T17:00:00Z` });
    await sync();
    expect(aheadFor(app.db, ALEX, today()).tomorrow.map((i) => i.name)).toEqual(['Buy stamps']);
    fake.change(copyOf(1, 'Buy stamps'), { due_date: `${today()}T17:00:00Z`, done: true });
    await sync();
    expect(names(ALEX)).toEqual(['Buy stamps ✓']);
    await settled();
    fake.change(copyOf(1, 'Buy stamps'), { done: false });
    await sync();
    expect(names(ALEX)).toEqual(['Buy stamps']);
    copyOf(1, 'Buy stamps').trashed = true;
    await sync();
    expect(taskById(app.db, id).archived_at).not.toBeNull();
    expect(there()).toEqual([]);
    await settled();
  });
});

describe('two people', () => {
  test('one copy each, finished by each alone; a rename reaches both', async () => {
    const id = make('Vote', { who: [ALEX, SAM] });
    await both();
    await sync();
    expect(there()).toEqual([['Vote', '1', today(), false], ['Vote', '2', today(), false]]);
    fake.change(copyOf(2, 'Vote'), { done: true });
    await sync();
    expect([names(ALEX), names(SAM)]).toEqual([['Vote'], ['Vote ✓']]);
    fake.change(copyOf(1, 'Vote'), { title: 'Vote early' });
    await sync();
    await sync();
    expect(there()).toEqual([['Vote early', '1', today(), false], ['Vote early', '2', today(), true]]);
    expect(taskById(app.db, id).who.sort()).toEqual([ALEX, SAM].sort());
    await settled();
    // Moved by the one who still has it, it stays finished for the one who does not.
    fake.change(copyOf(1, 'Vote early'), { due_date: `${shiftDay(today(), 1)}T17:00:00Z` });
    await sync();
    await sync();
    expect(there()).toEqual([['Vote early', '1', shiftDay(today(), 1), false], ['Vote early', '2', shiftDay(today(), 1), true]]);
    await settled();
  });

  test('deleted by one of them, it stays with the other; taken off someone here, only their copy goes', async () => {
    const vote = make('Vote', { who: [ALEX, SAM] });
    const plants = make('Plants', { who: [ALEX, SAM] });
    await both();
    await sync();
    copyOf(2, 'Vote').trashed = true;
    alter(plants, { who: [SAM] });
    await sync();
    expect(taskById(app.db, vote)).toMatchObject({ who: [ALEX], archived_at: null });
    expect(there().sort()).toEqual([['Plants', '2', today(), false], ['Vote', '1', today(), false]]);
    await settled();
  });

  test('turns: each copy is dated its person\'s own next turn, and finishing one moves only that one', async () => {
    const id = make('Bins', { who: [ALEX, SAM], mode: 'turns', start_person: ALEX, rule: { freq: 'daily', interval: 1 } });
    await both();
    await sync();
    expect(there()).toEqual([['Bins', '1', today(), false], ['Bins', '2', shiftDay(today(), 1), false]]);
    fake.change(copyOf(1, 'Bins'), { done: true });
    await sync();
    expect(there()).toEqual([['Bins', '1', shiftDay(today(), 2), false], ['Bins', '2', shiftDay(today(), 1), false]]);
    expect(names(ALEX)).toEqual(['Bins ✓']);
    await settled();
    await tick(ALEX, id, false);
    await sync();
    expect(there()[0]).toEqual(['Bins', '1', today(), false]);
    await settled();
  });

  test('one refused token leaves that person\'s copies alone and the other\'s going', async () => {
    make('Mine');
    make('Sam\'s', { who: [SAM] });
    await both();
    await sync();
    fake.state.accounts[0]!.token = 'tk_other';
    make('Mine too');
    make('Sam\'s too', { who: [SAM] });
    fake.change(copyOf(1, 'Mine'), { title: 'Renamed' });
    await sync();
    expect(names(ALEX).sort()).toEqual(['Mine', 'Mine too']);
    expect(there().map((t) => t[0]).sort()).toEqual(['Renamed', 'Sam\'s', 'Sam\'s too']);
    expect(syncStatus(app.db, ALEX)?.trouble).toBe('refused');
    fake.state.accounts[0]!.token = ALEX_TOKEN;
    await connect(ALEX, ALEX_TOKEN, [HOME]);
    await sync();
    expect(names(ALEX).sort()).toEqual(['Mine too', 'Renamed']);
    await settled();
  });
});

describe('repeating', () => {
  test('is one task whose date moves on, whichever side finishes it, parts and all', async () => {
    const id = make('Medicine', { parts: 5, rule: { freq: 'daily', interval: 1 } });
    await alone();
    await sync();
    expect(there()).toEqual([['Medicine', '1', today(), false]]);
    await tick(ALEX, id, true, 'morning');
    await sync();
    expect(there()).toEqual([['Medicine', '1', today(), false]]);
    fake.change(copyOf(1, 'Medicine'), { done: true });
    await sync();
    expect(names(ALEX)).toEqual(['Medicine ✓', 'Medicine ✓']);
    expect(there()).toEqual([['Medicine', '1', shiftDay(today(), 1), false]]);
    await settled();
    // Finished a day ahead, it counts for that day and moves on again.
    fake.change(copyOf(1, 'Medicine'), { done: true });
    await sync();
    expect(there()).toEqual([['Medicine', '1', shiftDay(today(), 2), false]]);
    await settled();
  });

  test('a schedule that ends is finished there on its last day', async () => {
    const id = make('Course', { rule: { freq: 'daily', interval: 1, until: today() } });
    await alone();
    await sync();
    await tick(ALEX, id);
    await sync();
    expect(there()).toEqual([['Course', '1', today(), true]]);
    await settled();
  });

  test('one person\'s copy made repeating in Vikunja never moves the task for the other', async () => {
    const id = make('Vote', { who: [ALEX, SAM] });
    await both();
    await sync();
    fake.change(copyOf(1, 'Vote'), { repeat_after: 86_400 });
    await tick(ALEX, id);
    await sync();
    expect([names(ALEX), names(SAM)]).toEqual([['Vote ✓'], ['Vote']]);
    await settled();
  });
});

describe('when things go wrong', () => {
  test('an answer lost on the way does not make a second copy, and the same task in both places is one', async () => {
    make('Stamps');
    make('Vet', { rule: { freq: 'once', date: shiftDay(today(), 2) } });
    fake.add(HOME, 'Vet', { due_date: `${shiftDay(today(), 2)}T17:00:00Z` });
    await alone();
    fake.state.loseAnswers = 1;
    await sync();
    await sync();
    expect(there().map((t) => t[0]).sort()).toEqual(['Stamps', 'Vet']);
    expect(names(ALEX)).toEqual(['Stamps']);
    expect(aheadFor(app.db, ALEX, today()).later.map((i) => i.name)).toEqual(['Vet']);
    await settled();
  });

  test('someone else\'s task of the same name is not taken for a copy', async () => {
    make('Stamps');
    fake.add(HOME, 'Stamps', { due_date: `${today()}T17:00:00Z`, created_by: { id: 2 } });
    await both();
    await sync();
    expect(names(SAM)).toEqual(['Stamps']);
    expect(there()).toHaveLength(2);
    await settled();
  });

  test('offline, it waits; a project new tasks cannot go to says so and loses nothing', async () => {
    const id = make('Stamps');
    await alone();
    fake.state.down = 503;
    await sync();
    expect(waitingFor(app.db, vikunjaRow(app.db, ALEX)!)).toBe(1);
    fake.state.down = null;
    fake.state.projects[0]!.members.alex = 0;
    await sync();
    expect(syncStatus(app.db, ALEX)?.problem).toContain('Choose projects again');
    expect(taskById(app.db, id).archived_at).toBeNull();
    await connect(ALEX, ALEX_TOKEN, [WORK]);
    await sync();
    expect(fake.state.tasks.map((t) => t.project_id)).toEqual([WORK]);
    expect(syncStatus(app.db, ALEX)?.problem).toBeNull();
    await settled();
  });

  test('a whole project deleted or no longer shared archives nothing; unticked, its tasks are copied to the new one', async () => {
    const id = make('Stamps');
    await alone();
    await sync();
    const home = fake.state.projects.shift()!;
    fake.state.tasks[0]!.trashed = true;
    await sync();
    expect(taskById(app.db, id).archived_at).toBeNull();
    expect(syncStatus(app.db, ALEX)?.problem).toContain('Home');
    await connect(ALEX, ALEX_TOKEN, [WORK]);
    await sync();
    expect(there()).toEqual([['Stamps', '1', today(), false]]);
    expect(fake.state.tasks.at(-1)!.project_id).toBe(WORK);
    expect(home.id).toBe(HOME);
    await settled();
  });

  test('a copy moved to a project nobody ticked is still followed', async () => {
    make('Stamps');
    await connect(ALEX, ALEX_TOKEN, [HOME]);
    await sync();
    fake.change(copyOf(1, 'Stamps'), { project_id: WORK });
    await sync();
    fake.change(copyOf(1, 'Stamps'), { title: 'Buy stamps' });
    await sync();
    expect(names(ALEX)).toEqual(['Buy stamps']);
    await settled();
  });

  test('removing a connection keeps both sides; connecting again carries on with the same copies', async () => {
    make('Stamps');
    await both();
    await sync();
    removeVikunja(app.db, ALEX);
    fake.change(copyOf(1, 'Stamps'), { title: 'Buy stamps' });
    await sync();
    expect([names(ALEX), names(SAM)]).toEqual([['Stamps'], []]);
    await alone();
    await sync();
    expect(names(ALEX)).toEqual(['Buy stamps']);
    expect(there()).toHaveLength(1);
    await settled();
  });

  test('a restore keeps the copies, so none is made twice', async () => {
    make('Vote', { who: [ALEX, SAM] });
    await both();
    await sync();
    const before = app.db.query('SELECT * FROM tasks_vikunja_links ORDER BY vikunja_id').all();
    const files = exportTasks(app.db);
    restoreTasks(app.db, files, peopleInDb(app.db), new TextNormalization());
    expect(app.db.query('SELECT * FROM tasks_vikunja_links ORDER BY vikunja_id').all()).toEqual(before);
    await both();
    await sync();
    expect(there()).toHaveLength(2);
    await settled();
  });
});
