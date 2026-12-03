// The daily Remembrall task (P9): a habit the scriptorium module keeps itself on each
// studying girl's Tasks lists, ticked by her own finished day and by nothing else.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mintToken } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { REMEMBRALL_HABIT_ID, remembrallHabits, remembrallStreak } from '../server/modules/scriptorium/study/habit.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { recordFinishedDay } from '../server/modules/scriptorium/study/store.ts';
import { scriptorium } from '../server/modules/scriptorium/index.ts';
import { listFor } from '../server/modules/tasks/model.ts';
import { userId } from '../server/seed.ts';
import { TaskRow, TasksListView } from '../client/src/screens/TaskList.tsx';
import type { TaskItem, TasksToday } from '../client/src/api.ts';
import { grade, own, studyDeck } from './fixtures/remembrall-answers.ts';
import { makeNote } from './fixtures/remembrall-study.ts';
import { taskHouse } from './fixtures/remembrall-task.ts';
import { cleanupTasks } from './fixtures/tasks.ts';

const roots: string[] = [];
afterEach(() => {
  cleanupTasks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const MAYA = userId('Maya');
const EVERYONE = ['Alex', 'Sam', 'Maya', 'Leo', 'Nora', 'Eli'];
const noop = () => {};

/** The launch decks (Alex, 19:15): Family Verses for five, Recitation Maya's only. */
function launch() {
  const h = taskHouse();
  const verses = h.deck('Family Verses', ['Alex', 'Sam', 'Maya', 'Leo', 'Nora'], 3);
  const recitation = h.deck('Recitation', ['Maya'], 2);
  return { ...h, verses, recitation };
}

describe('ISC-72 · every girl who studies a deck on her own account has a task named Remembrall', () => {
  test('each studying girl has the task: Maya, Leo and Nora, and no one else', async () => {
    const h = launch();
    const holders: string[] = [];
    for (const who of EVERYONE) {
      const { body } = await h.json(who, '/api/m/tasks/today');
      const mine = (body.items as TaskItem[]).filter((i) => i.id === REMEMBRALL_HABIT_ID);
      expect(mine.length, who).toBeLessThanOrEqual(1);
      if (mine.length) {
        expect(mine[0]).toMatchObject({ name: 'Remembrall', habit: true, part: 'anytime', done: false, href: '/remembrall' });
        holders.push(who);
      }
    }
    // Alex and Sam study too, but the task is the girls'; Eli, Maya and Eli study no deck.
    expect(holders).toEqual(['Maya', 'Leo', 'Nora']);
  });

  test('before the switch there is no task and no row is written', async () => {
    const h = taskHouse({ switched: false });
    h.deck('Family Verses', ['Maya'], 0);
    expect(await h.habit('Maya')).toBeNull();
    expect(h.finishedDays('Maya')).toEqual([]);
    expect(remembrallHabits({ db: h.db, userId: MAYA, day: todayOf(h.now()), at: Date.now() })).toEqual([]);
  });
});

describe('ISC-73 · her task shows done once all her decks are finished, with no tap', () => {
  test('task done when her decks are finished, with no Tasks mark', async () => {
    const h = launch();
    expect((await h.habit('Maya')).done).toBe(false);
    studyDeck(h.db, MAYA, h.verses.deckId, h.now(), () => 4);
    expect((await h.habit('Maya')).done).toBe(false);
    studyDeck(h.db, MAYA, h.recitation.deckId, h.now(), () => 4);
    expect(await h.habit('Maya')).toMatchObject({ done: true, state: 'done' });
    expect(h.db.query('SELECT COUNT(*) AS n FROM tasks_events').get()).toEqual({ n: 0 });
  });
});

describe('ISC-74 · not done while a card is left; once ticked it stays ticked', () => {
  test('task not done with a card left, and stays done when cards are added later that day', async () => {
    const h = launch();
    studyDeck(h.db, MAYA, h.recitation.deckId, h.now(), () => 4);
    // One Family Verses card answered, two left.
    grade(h.db, MAYA, h.verses.cards[0]!, 4, h.now());
    expect((await h.habit('Maya')).done).toBe(false);
    studyDeck(h.db, MAYA, h.verses.deckId, h.now(), () => 4);
    expect((await h.habit('Maya')).done).toBe(true);
    // A parent adds a card the same day: the task stays ticked (Alex, 2026-11-14).
    makeNote(h.db, { deckId: h.verses.deckId, kind: 'basic', place: 9 });
    const { body } = await h.json('Maya', '/api/m/scriptorium/study/decks');
    expect(body.decks.find((d: any) => d.name === 'Family Verses').counts.new).toBe(1);
    expect((await h.habit('Maya')).done).toBe(true);
  });
});

describe('ISC-75 · the task is on her kitchen wall list with her other tasks', () => {
  test('task on the wall list', async () => {
    const h = launch();
    const added = await h.json('Sam', '/api/m/tasks/tasks', 'POST', { name: 'Feed the cat', who: [MAYA], habit: true });
    expect(added.status).toBe(200);
    const board = await h.json('Maya', '/api/panel/m/tasks/today');
    const items = board.body.lists.find((p: any) => p.id === MAYA).items as any[];
    // Beside her other tasks (the house's seeded ones and the one just written).
    expect(items.filter((i) => ['Feed the cat', 'Remembrall'].includes(i.name)).map((i) => i.name).sort()).toEqual(['Feed the cat', 'Remembrall']);
    expect(items.length).toBeGreaterThan(3);
    expect(items.find((i) => i.id === REMEMBRALL_HABIT_ID)).toMatchObject({ done: false, habit: true, flame: false });
    // Her PIN-opened list at the wall carries it too, and the parents' family lists show it among her habits.
    await h.json('Sam', `/api/m/tasks/people/${MAYA}/pin`, 'POST', { pin: '1234' });
    const opened = (await h.json('Maya', '/api/panel/m/tasks/open', 'POST', { user_id: MAYA, pin: '1234' })).body;
    const list = await h.json('Maya', '/api/panel/m/tasks/list', 'GET', undefined, { 'x-burrow-wall-session': opened.wall_session });
    expect(list.body.items.some((i: any) => i.id === REMEMBRALL_HABIT_ID)).toBe(true);
    const family = await h.json('Sam', '/api/m/tasks/family');
    const habits = family.body.lists.find((p: any) => p.id === MAYA).habits as any[];
    expect(habits.find((x) => x.id === REMEMBRALL_HABIT_ID)).toMatchObject({ name: 'Remembrall', streak: 0, href: '/remembrall' });
  });
});

describe('ISC-76 · the streak counts her consecutive days done, shown like her other habits', () => {
  test('streak count over seeded days', async () => {
    const h = launch();
    const today = todayOf(h.now());
    const seed = (day: string) => recordFinishedDay(h.db, { userId: MAYA, day, kind: 'nothing_due', answerRow: null, at: `${day}T12:00:00.000Z` });
    // Five days back and three, two and one days back: the gap at four breaks the older day off.
    for (const back of [5, 3, 2, 1]) seed(shiftDay(today, -back));
    expect((await h.habit('Maya')).streak).toBe(3);
    // On the gap day itself only the day before it counts.
    expect(remembrallStreak(h.db, MAYA, shiftDay(today, -4))).toBe(1);
    // Today does not break it before it ticks; it counts once it does.
    studyDeck(h.db, MAYA, h.verses.deckId, h.now(), () => 4);
    studyDeck(h.db, MAYA, h.recitation.deckId, h.now(), () => 4);
    const item: TaskItem = await h.habit('Maya');
    expect(item.streak).toBe(4);
    const board = await h.json('Maya', '/api/panel/m/tasks/today');
    expect(board.body.lists.find((p: any) => p.id === MAYA).items.find((i: any) => i.id === REMEMBRALL_HABIT_ID).flame).toBe(true);
    // Shown the way a written habit with the same streak is shown.
    const written: TaskItem = { ...item, id: 'task_written', name: 'Make your bed', href: undefined };
    const streakOf = (row: TaskItem) => /<span class="tasks-streak"[^>]*>.*?<\/span><\/span>/.exec(
      renderToStaticMarkup(createElement(TaskRow, { item: row, readAloud: false, actions: { onMark: noop, onHear: noop } })),
    )?.[0];
    expect(streakOf(item)).toBe('<span class="tasks-streak" aria-label="4 day streak">🔥 <b>4</b><span>days</span></span>');
    expect(streakOf(item)).toBe(streakOf(written));
  });
});

describe('ISC-77 · tapping the task opens the Remembrall', () => {
  test('tapping the task opens the Remembrall: its box and its Up next button go to the deck list', async () => {
    const h = launch();
    const item: TaskItem = await h.habit('Maya');
    expect(item.href).toBe(scriptorium.nav.href);
    expect(item.href).toBe('/remembrall');
    const today: TasksToday = { day: item.day, current_part: 'morning', user_id: MAYA, read_aloud: false, items: [item] };
    const html = renderToStaticMarkup(createElement(TasksListView, { today, actions: { onMark: noop, onHear: noop } }));
    // Up next: one link to the Remembrall, never a Done button that would tick it.
    expect(html).toContain('<a class="btn tasks-main" href="/remembrall">Open the Remembrall</a>');
    expect(html).not.toContain('Done ✓');
    const row = renderToStaticMarkup(createElement(TaskRow, { item, readAloud: true, actions: { onMark: noop, onHear: noop } }));
    expect(row).toContain('href="/remembrall"');
    expect(row).toContain('aria-label="Open Remembrall · not done yet · ticks itself"');
    expect(row).not.toContain('<button');
    // At the kitchen wall the box shows the state in words and leads nowhere.
    const wall = renderToStaticMarkup(createElement(TaskRow, { item: { ...item, done: true }, readAloud: false, actions: { onMark: noop, onHear: noop }, links: false }));
    expect(wall).not.toContain('href=');
    expect(wall).toContain('aria-label="Remembrall · done · ticks itself"');
  });
});

describe('ISC-94 · the Remembrall task cannot be ticked by hand', () => {
  test('hand-ticking the Remembrall task is refused on every mark route', async () => {
    const h = launch();
    const id = REMEMBRALL_HABIT_ID;
    const tries: [string, string, unknown][] = [
      ['Maya', '/api/m/tasks/marks', { task_id: id, done: true }],
      ['Maya', '/api/m/tasks/steps', { task_id: id, step_id: 'x', done: true }],
      ['Sam', '/api/m/tasks/marks', { task_id: id, user_id: MAYA, done: true }],
      ['Sam', '/api/m/tasks/send-backs', { task_id: id, user_id: MAYA }],
      ['Sam', '/api/m/tasks/pardons', { task_id: id, user_id: MAYA, day: todayOf(h.now()) }],
    ];
    for (const [who, path, body] of tries) {
      const reply = await h.json(who, path, 'POST', body);
      expect(reply.status, `${who} ${path}`).toBe(409);
      expect(reply.body.error, path).toBe('ticks_itself');
    }
    // Her bound agent with tasks:write, and her PIN at the wall.
    const agent = mintToken(h.db, 'maya agent', ['tasks:read', 'tasks:write'], MAYA).token;
    const byAgent = await h.call('Maya', '/api/m/tasks/marks', 'POST', { task_id: id, done: true }, { authorization: `Bearer ${agent}`, cookie: '' });
    expect(byAgent.status).toBe(409);
    await h.json('Sam', `/api/m/tasks/people/${MAYA}/pin`, 'POST', { pin: '1234' });
    const opened = (await h.json('Maya', '/api/panel/m/tasks/open', 'POST', { user_id: MAYA, pin: '1234' })).body;
    const atWall = await h.json('Maya', '/api/panel/m/tasks/marks', 'POST', { task_id: id, user_id: MAYA, done: true }, { 'x-burrow-wall-session': opened.wall_session });
    expect(atWall.status).toBe(409);
    expect((await h.habit('Maya')).done).toBe(false);
    expect(h.db.query('SELECT COUNT(*) AS n FROM tasks_events').get()).toEqual({ n: 0 });
    expect(h.db.query('SELECT COUNT(*) AS n FROM tasks_pardons').get()).toEqual({ n: 0 });
    expect(h.finishedDays('Maya')).toEqual([]);
  });
});

describe('ISC-111 · her task counts only answers she gave herself', () => {
  test('her task after a parent or an agent answers her cards stays not done, streak unchanged', async () => {
    const h = launch();
    const yesterday = shiftDay(todayOf(h.now()), -1);
    recordFinishedDay(h.db, { userId: MAYA, day: yesterday, kind: 'nothing_due', answerRow: null, at: `${yesterday}T12:00:00.000Z` });
    expect((await h.habit('Maya')).streak).toBe(1);
    // Sam answers Family Verses for her; her own bound agent answers Recitation.
    studyDeck(h.db, MAYA, h.verses.deckId, h.now(), () => 4, { presser: { byUser: userId('Sam'), byActor: `user:${userId('Sam')}` } });
    studyDeck(h.db, MAYA, h.recitation.deckId, h.now(), () => 4, { presser: { byUser: MAYA, byActor: 'agent:tok_maya' } });
    const { body } = await h.json('Maya', '/api/m/scriptorium/study/decks');
    expect(body.decks.every((d: any) => d.counts.new + d.counts.learn + d.counts.due === 0)).toBe(true);
    expect(await h.habit('Maya')).toMatchObject({ done: false, streak: 1 });
    expect(h.finishedDays('Maya').map((r) => r.day)).toEqual([yesterday]);
  });
});

describe('ISC-112 · one stored, exported Remembrall row per finished day, read by the task', () => {
  test('who the automatic tick is recorded as: the answer that finished her day, never a Tasks mark', async () => {
    const h = launch();
    studyDeck(h.db, MAYA, h.verses.deckId, h.now(), () => 4);
    studyDeck(h.db, MAYA, h.recitation.deckId, h.now(), () => 4);
    const [row] = h.finishedDays('Maya');
    expect(row).toMatchObject({ day: todayOf(h.now()), kind: 'finished' });
    const last = h.db
      .query<{ id: number; user_id: string; by_user: string; by_actor: string }, []>('SELECT id, user_id, by_user, by_actor FROM scriptorium_answers ORDER BY id DESC LIMIT 1')
      .get()!;
    expect(row!.answer_row).toBe(last.id);
    // Her task reads that row: done, with no Tasks mark and no Tasks audit row behind it.
    expect(await h.habit('Maya')).toMatchObject({ done: true, streak: 1 });
    expect(last).toMatchObject({ user_id: MAYA, by_user: MAYA, by_actor: `user:${MAYA}` });
    expect(h.db.query('SELECT COUNT(*) AS n FROM tasks_events').get()).toEqual({ n: 0 });
    expect(h.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'tasks.%'").get()).toEqual({ n: 0 });
  });

  test('a restore brings back the same task and streak', async () => {
    const h = launch();
    const today = todayOf(h.now());
    for (const back of [2, 1]) {
      const day = shiftDay(today, -back);
      recordFinishedDay(h.db, { userId: MAYA, day, kind: 'nothing_due', answerRow: null, at: `${day}T12:00:00.000Z` });
    }
    studyDeck(h.db, MAYA, h.verses.deckId, h.now(), () => 4);
    studyDeck(h.db, MAYA, h.recitation.deckId, h.now(), () => 4);
    const task = (db: typeof h.db) => listFor(db, MAYA, today, Date.now()).find((i) => i.id === REMEMBRALL_HABIT_ID);
    const before = task(h.db);
    expect(before).toMatchObject({ done: true, streak: 3 });
    const root = mkdtempSync(join(tmpdir(), 'burrow-remembrall-task-'));
    roots.push(root);
    writeExport(h.db, join(root, 'export'));
    restore(join(root, 'export'), join(root, 'restored.sqlite'), join(root, 'media'));
    const restored = openDb(join(root, 'restored.sqlite'), allMigrations());
    try {
      expect(task(restored)).toEqual(before!);
    } finally {
      restored.close();
    }
  });
});

describe('ISC-113 · a day with nothing to study for her shows done', () => {
  test('task on a day with no cards for her is done, written once on the first read', async () => {
    const h = launch();
    const today = todayOf(h.now());
    // Yesterday she learned every card (Easy: each a review some days out), so nothing is due today.
    const yesterday = { now: Date.now() - 86_400_000, zone: h.now().zone };
    studyDeck(h.db, MAYA, h.verses.deckId, yesterday, () => 4);
    studyDeck(h.db, MAYA, h.recitation.deckId, yesterday, () => 4);
    expect(h.finishedDays('Maya')).toEqual([{ day: todayOf(yesterday), kind: 'finished', answer_row: expect.any(Number) }]);
    const { body } = await h.json('Maya', '/api/m/scriptorium/study/decks');
    expect(body.decks.map((d: any) => d.counts)).toEqual([{ new: 0, learn: 0, due: 0 }, { new: 0, learn: 0, due: 0 }]);
    expect(await h.habit('Maya')).toMatchObject({ done: true, streak: 2 });
    expect(h.finishedDays('Maya').at(-1)).toEqual({ day: today, kind: 'nothing_due', answer_row: null });
    // Read again: still one row for the day.
    await h.habit('Maya');
    expect(h.finishedDays('Maya').filter((r) => r.day === today)).toHaveLength(1);
    // Leo has cards today: her read writes nothing.
    expect((await h.habit('Leo')).done).toBe(false);
    expect(h.finishedDays('Leo')).toEqual([]);
  });
});
