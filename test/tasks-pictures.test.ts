/**
 * Pictures on tasks (run ISA wall-kit F8: ISC-70, ISC-71, ISC-72, ISC-73, ISC-74, ISC-120).
 * Lane G's file. Every name here is made up; the family's own people are found in the seeded database at
 * run time by their role, never written down.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskItem, TasksBoard, TasksToday } from '../client/src/api.ts';
import { KIT } from '../client/src/wall/kit/kit.ts';
import { TaskPictureMark } from '../client/src/screens/TaskMarks.tsx';
import { TasksBoardView } from '../client/src/screens/TasksBoard.tsx';
import { TasksWallList, WALL_TILE_PICTURE, WALL_ROW_PICTURE } from '../client/src/screens/TasksWallList.tsx';
import { TaskEditor } from '../client/src/screens/TaskEditor.tsx';
import { TaskPin } from '../client/src/screens/TaskPin.tsx';
import { wallListPages } from '../client/src/tasks-client.ts';
import { isTaskPicture, pictureFor, TASK_PICTURE_FALLBACK, TASK_PICTURE_KEYS, TASK_PICTURES, taskPicture, taskPictureToStore } from '../shared/tasks-pictures.ts';
import { cleanupTasks, house } from './fixtures/tasks.ts';
afterEach(cleanupTasks);

const noop = () => {};
/** A character the Pi's only typeface cannot draw: arrows, dingbats (the tick, the return arrow), emoji, presentation selectors. */
const NOT_ON_THE_PI = /[←-⯿\u{1f000}-\u{1faff}️]/u;
/** The words a reader sees in rendered markup: tags and attribute values gone. */
const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ');

const item = (id: string, name: string, picture: string, part: TaskItem['part'], done = false, extra: Partial<TaskItem> = {}): TaskItem =>
  ({ id, name, picture, part, day: '2026-11-22', done, state: done ? 'done' : 'to_do', steps: [], note: null, habit: false, streak: null, your_turn: false, repeat: 'every day', ...extra });

describe('the painted set and what a stored picture draws (ISC-70, ISC-120)', () => {
  test('the set is exactly the kit\'s task group, in its order, with any as the fallback', () => {
    expect([...TASK_PICTURE_KEYS] as string[]).toEqual(KIT.task.map((entry) => entry.key));
    expect(TASK_PICTURE_FALLBACK).toBe('any');
    expect(TASK_PICTURES.length, 'the keyword list is not empty').toBeGreaterThan(15);
    for (const pick of TASK_PICTURES) expect(isTaskPicture(pick.key)).toBe(true);
  });

  test('a key draws itself; an old glyph its key; the old generic glyph and an empty value the name\'s pick', () => {
    expect(taskPicture('dogs', 'whatever')).toBe('dogs');
    expect(taskPicture('🛏️', 'whatever')).toBe('bed');
    expect(taskPicture('🛏', 'whatever')).toBe('bed');
    expect(taskPicture('🧹', '')).toBe('broom');
    expect(taskPicture('📝', 'Feed the dogs')).toBe('dogs');
    expect(taskPicture('', 'Set the table')).toBe('table');
    expect(taskPicture(null, 'Something nobody named')).toBe('any');
  });

  test('ISC-120: a stored picture not in the painted set draws the painted fallback, whatever the name says', () => {
    expect(taskPicture('🦄', 'Feed the dogs')).toBe('any');
    expect(taskPicture('dog', 'Feed the dogs')).toBe('any');
    expect(taskPicture('<b>', 'Make your bed')).toBe('any');
    const html = renderToStaticMarkup(createElement(TaskPictureMark, { picture: '🦄', name: 'Feed the dogs', size: 112 }));
    expect(html).toBe('<span class="tasks-kit-picture" data-task-picture="any" aria-hidden="true"><img class="tasks-kit-img" src="/wall/kit/task/any.svg" alt="Any other task: a list with ticks and a star" width="112" height="112" draggable="false" fetchPriority="low"/></span>');
    expect(textOf(html)).not.toMatch(NOT_ON_THE_PI);
    expect(html).not.toContain('🦄');
  });

  test('every key draws a kit file on the card and on the ground, and the markup holds no glyph', () => {
    for (const key of TASK_PICTURE_KEYS) {
      for (const on of ['card', 'ground'] as const) {
        const html = renderToStaticMarkup(createElement(TaskPictureMark, { picture: key, name: '', size: 40, on }));
        expect(html).toContain(`src="/wall/kit/task/${key}${on === 'ground' ? '.ground' : ''}.svg"`);
        expect(html).not.toMatch(NOT_ON_THE_PI);
      }
    }
  });
});

describe('the keyword pick (ISC-71, ISC-72)', () => {
  test('generic house words find a fitting picture; a name with none of them gets the fallback', () => {
    const fits: [string, string][] = [
      ['Make your bed', 'bed'], ['Brush your teeth', 'teeth'], ['Brush hair', 'hair'], ['Feed the dogs', 'dogs'], ['Bath time', 'bath'],
      ['Clean the bathroom', 'bathroom'], ['Get dressed', 'dressed'], ['Fold your clothes', 'fold'], ['Laundry to the hamper', 'laundry'],
      ['Practice piano', 'piano'], ['Schoolwork', 'school'], ['Read a chapter', 'book'], ['Set the table', 'table'], ['Unload the dishes', 'dishes'],
      ['Kitchen counters', 'kitchen'], ['Wipe the windows', 'wipe'], ['Take out the trash', 'trash'], ['Water the plants', 'plants'],
      ['Tidy toys', 'toys'], ['Put shoes away', 'shoes'], ['Sweep the porch', 'broom'], ['Living room zone', 'broom'], ['Bedroom zone', 'bed'],
      ['Dining room zone', 'table'], ['Pantry zone', 'kitchen'], ['Backyard zone', 'plants'], ['Study zone', 'school'],
    ];
    for (const [name, key] of fits) expect([name, pictureFor(name)]).toEqual([name, key]);
    expect(pictureFor('Something nobody named')).toBe('any');
  });

  test('a write stores a key always: a key as it is, an old glyph as its key, anything else the name\'s pick', () => {
    expect(taskPictureToStore('dogs', 'Make your bed')).toBe('dogs');
    expect(taskPictureToStore('🧺', 'Make your bed')).toBe('laundry');
    expect(taskPictureToStore('🦄', 'Make your bed')).toBe('bed');
    expect(taskPictureToStore('🦄', 'Something nobody named')).toBe('any');
  });

  test('ISC-71 on the server: a new task gets its picture by keyword without being asked, and a typed glyph is never stored', async () => {
    const { app, call } = house();
    const parent = app.db.query<{ name: string }, []>("SELECT name FROM users WHERE role='admin' ORDER BY sort LIMIT 1").get()!.name;
    const girl = app.db.query<{ id: string }, []>("SELECT id FROM users WHERE role='member' ORDER BY sort LIMIT 1").get()!.id;
    const add = async (body: Record<string, unknown>) => (await (await call(parent, '/api/m/tasks/tasks', 'POST', { who: [girl], ...body })).json()) as { id: string; picture: string };
    expect((await add({ name: 'Feed the dogs' })).picture).toBe('dogs');
    expect((await add({ name: 'Feed the dogs', picture: 'piano' })).picture).toBe('piano');
    expect((await add({ name: 'Water plants', picture: '🪴' })).picture).toBe('plants');
    expect((await add({ name: 'Make your bed', picture: '🦄' })).picture).toBe('bed');
    const stored = app.db.query<{ picture: string }, []>('SELECT picture FROM tasks_tasks').all().map((row) => row.picture);
    expect(stored.length).toBeGreaterThanOrEqual(4);
    for (const picture of stored) expect(isTaskPicture(picture)).toBe(true);
  });

  test('ISC-71 on the phone: the parent picks from the painted set only, and the name\'s pick shows chosen until she does', () => {
    const person = { id: 'p-alma', name: 'Alma', glyph: 'A' };
    const draw = (picture: string, name: string) => renderToStaticMarkup(createElement(TaskEditor, {
      person, people: [person], readAloud: false, busy: false, onSave: async () => {}, onBack: noop,
      saved: { id: 't1', name, picture, parts: 0, rule: { freq: 'daily', interval: 1 }, who: [person.id], mode: 'each', steps: [], habit: false, archived_at: null } as never,
    }));
    const html = draw('', 'Feed the dogs');
    expect(html.match(/class="btn btn-quiet tasks-picture-pick"/g)).toHaveLength(TASK_PICTURE_KEYS.length);
    expect(html.match(/<img class="tasks-kit-img" src="\/wall\/kit\/task\/[a-z-]+\.svg"/g)).toHaveLength(TASK_PICTURE_KEYS.length);
    expect(html).toMatch(/aria-label="Feed the dogs" aria-pressed="true"/);
    expect(html).toContain('picked from the name');
    expect(html).not.toContain('Custom task picture');
    expect(html.match(/aria-pressed="true"><span class="tasks-kit-picture"/g)).toHaveLength(1);
    expect(draw('piano', 'Feed the dogs')).toMatch(/aria-label="Piano" aria-pressed="true"/);
  });
});

describe('her open list at the wall (ISC-73, ISC-74, ISC-70)', () => {
  const older: TaskItem[] = [
    item('m1', 'Make your bed', '🛏️', 'morning', true), item('m2', 'Brush teeth', 'teeth', 'morning'),
    item('a1', 'Feed the dogs', 'dogs', 'afternoon', true, { pays: 2 }), item('a2', 'Practice piano', '🎹', 'afternoon', false, { pays: 5 }),
    item('a3', 'Her own thing', '🦄', 'afternoon', false, { state: 'sent_back', note: 'once more' }),
    item('e1', 'Set the table', 'table', 'evening'), item('t1', 'Read a chapter', '📖', 'anytime', false, { habit: true, streak: 3 }),
  ];
  const today = (items: TaskItem[], read_aloud = false, current_part: TasksToday['current_part'] = 'afternoon'): TasksToday => ({ day: '2026-11-22', current_part, user_id: 'p-cora', read_aloud, items });
  const list = (t: TasksToday) => renderToStaticMarkup(createElement(TasksWallList, {
    person: { id: 'p-cora', name: 'Cora', glyph: 'C' }, today: t, koin: { balance: 12, waiting: 0, newest: null }, saving: () => false, onMark: noop, onHear: noop, onShop: noop,
  }));

  test('the pages: the current part first, any-time tasks on it, the other parts said now, earlier or later', () => {
    const { first, pages } = wallListPages(today(older));
    expect(first).toBe('afternoon');
    expect(pages.map((page) => [page.part, page.when, page.done, page.total])).toEqual([['morning', 'earlier', 1, 2], ['afternoon', 'now', 1, 4], ['evening', 'later', 0, 1]]);
    expect(pages[1]!.items.map((entry) => entry.id)).toEqual(['a1', 'a2', 'a3', 't1']);
    // A current part with nothing for her: the next part with something to do.
    expect(wallListPages(today(older.filter((entry) => entry.part !== 'afternoon' && entry.part !== 'anytime'))).first).toBe('evening');
    expect(wallListPages(today([])).first).toBeNull();
  });

  test('ISC-73: her list opens on the current part under its word, the other parts one tap away as word buttons', () => {
    const html = list(today(older));
    expect(html).toContain('<h2 class="twl-part-word">Afternoon</h2>');
    expect(html).toMatch(/<p class="twl-part-sub"><b>now<\/b> 1 of 4 done<\/p>/);
    const others = [...html.matchAll(/<button type="button" class="btn btn-quiet twl-other" data-part="(\w+)">/g)].map((m) => m[1]);
    expect(others).toEqual(['morning', 'evening']);
    expect(html).toContain('<b>Morning</b><span>1 to do</span>');
    // Only the shown part's tasks are rows; the morning's and the evening's wait behind their buttons.
    const rows = [...html.matchAll(/class="twl-row[^"]*" data-task="([^"]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual(['a1:afternoon', 'a2:afternoon', 'a3:afternoon', 't1:anytime']);
  });

  test('ISC-70, ISC-120: every row draws its painted picture beside its words, the unknown one the fallback, and no glyph', () => {
    const html = list(today(older));
    const keys = [...html.matchAll(/data-task-picture="([a-z-]+)"[^>]*><img class="tasks-kit-img" src="\/wall\/kit\/task\/([a-z-]+)\.svg"[^>]*width="(\d+)"/g)].map((m) => [m[1], m[2], Number(m[3])]);
    expect(keys).toEqual([['dogs', 'dogs', WALL_ROW_PICTURE], ['piano', 'piano', WALL_ROW_PICTURE], ['any', 'any', WALL_ROW_PICTURE], ['book', 'book', WALL_ROW_PICTURE]]);
    expect(textOf(html)).not.toMatch(NOT_ON_THE_PI);
    expect(html).toContain('Have another look: once more');
    expect(html).toContain('3 days in a row');
  });

  test('ISC-74: on the youngest girls\' lists (read to her) every picture is 96 px or more: 250 on one row of tiles, 128 on two', () => {
    expect(WALL_TILE_PICTURE.one).toBeGreaterThanOrEqual(96);
    expect(WALL_TILE_PICTURE.two).toBeGreaterThanOrEqual(96);
    const sizes = (html: string) => [...html.matchAll(/<img class="tasks-kit-img"[^>]*width="(\d+)"/g)].map((m) => Number(m[1]));
    const three = [item('y1', 'Shoes away', 'shoes', 'afternoon', true), item('y2', 'Tidy toys', 'toys', 'afternoon'), item('y3', 'Feed the dogs', 'dogs', 'afternoon')];
    const one = list(today(three, true));
    expect(one).toContain('data-young="true"');
    expect(one.match(/class="twl-tile( is-done)?"/g)).toHaveLength(3);
    expect(sizes(one)).toEqual([250, 250, 250]);
    const five = [...three, item('y4', 'Wipe the table', 'wipe', 'afternoon'), item('y5', 'Trash out', 'trash', 'afternoon')];
    const two = list(today(five, true));
    expect(sizes(two)).toEqual([128, 128, 128, 128, 128]);
    for (const size of [...sizes(one), ...sizes(two)]) expect(size).toBeGreaterThanOrEqual(96);
    // Her picture reads the task aloud to her; the tick is its own box, its state in words.
    expect(one).toContain('aria-label="Hear Tidy toys in Daddy’s voice"');
    expect(one).toContain('aria-label="Tick Tidy toys · Afternoon"');
    expect(one).toContain('aria-label="Untick Shoes away · Afternoon"');
    // Seven or more in one part go to a second page, six to a page, never smaller.
    const eight = [...five, item('y6', 'Bath time', 'bath', 'afternoon'), item('y7', 'Brush hair', 'hair', 'afternoon'), item('y8', 'Get dressed', 'dressed', 'afternoon')];
    const paged = list(today(eight, true));
    expect(sizes(paged)).toEqual([128, 128, 128, 128, 128, 128]);
    expect(paged).toContain('data-wall-list-more=""');
  });

  test('ISC-70: FAMILY\'s board and her PIN draw kit pictures and a person\'s letter in a ring, never an emoji, a tick glyph or a flame', () => {
    const board: TasksBoard = { day: '2026-11-22', current_part: 'afternoon', lists: [
      { id: 'p-cora', name: 'Cora', glyph: '🦊', items: [{ ...item('a1', 'Feed the dogs', '🐶', 'afternoon', true), flame: false }, { ...item('a2', 'Read', '📖', 'afternoon', false, { habit: true }), flame: true }] },
    ] };
    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(createElement(TasksBoardView, { board, compact, onFace: noop, onParent: noop }));
      expect(textOf(html)).not.toMatch(NOT_ON_THE_PI);
      expect(html).not.toContain('🦊');
      expect(html).toContain('<span class="tasks-person-mark" data-person="p-cora"');
      expect(html).toContain('<i>C</i>');
    }
    const full = renderToStaticMarkup(createElement(TasksBoardView, { board, onFace: noop, onParent: noop }));
    expect(full).toContain('<span class="tasks-box" data-tick="" aria-label="done"></span>');
    expect(full).toContain('data-task-picture="any"');
    expect(full).toContain('data-task-picture="book"');
    expect(full).toContain('<span class="tasks-flame" aria-label="habit, streak alive">streak</span>');
    const pin = renderToStaticMarkup(createElement(TaskPin, { person: { id: 'p-cora', name: 'Cora', glyph: '🦊' }, onOpened: noop, onBack: noop }));
    expect(pin).not.toContain('🦊');
    expect(pin).toContain('<span class="tasks-person-mark" data-person="p-cora" data-size="96" role="img" aria-label="Cora"><i>C</i></span>');
  });
});
