// What the screens show with the kids switch off, and that with it on they draw exactly what they always did.
import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, type TasksBoard, type TasksFamilyPayload, type TasksToday } from '../client/src/api.ts';
import { KidsChoice } from '../client/src/screens/Admin.tsx';
import { PinChoice } from '../client/src/screens/HousePin.tsx';
import { familyLine } from '../client/src/screens/Family.tsx';
import { TasksBoardView } from '../client/src/screens/TasksBoard.tsx';
import { TasksFamilyView } from '../client/src/screens/TasksFamily.tsx';
import { TasksWallList } from '../client/src/screens/TasksWallList.tsx';
import { coinLetters, sameRowTap, taskLines, taskRings } from '../client/src/wall/home/tasks.ts';
import { TasksCard } from '../client/src/wall/home/TasksCard.tsx';
import { byKids, kidsOff, setWords } from '../client/src/words.ts';

afterEach(() => setWords({}));

const item = (name: string, done = false) => ({ id: `t_${name}`, name, part: 'anytime', done, picture: 'star', steps: [], state: done ? 'done' : 'to_do' }) as unknown as TasksBoard['lists'][number]['items'][number];
const person = (name: string, items: string[]) => ({ id: `u_${name}`, name, glyph: 'x', koin: null, items: [item('Finished', true), ...items.map((n) => item(n))] });
const boardOf = (...lists: ReturnType<typeof person>[]) => ({ day: '2026-12-21', current_part: 'evening', lists }) as unknown as TasksBoard;
const TWO = boardOf(person('Ada', ['One', 'Two', 'Three', 'Four', 'Five', 'Six']), person('Ben', []));
const card = (board: TasksBoard, adults: boolean) => renderToStaticMarkup(createElement(TasksCard, { board, adults, onRing: () => {} }));

describe('the wall card', () => {
  const names = (html: string) => [...html.matchAll(/class="wall-task-name">([^<]*)</g)].map((m) => m[1]);
  const THREE = boardOf(person('Ada', ['One']), person('Ben', ['Two']), person('Cy', ['Three']));

  test('kids off: one line a task whoever and however many they are, open ones first, each saying whose', () => {
    const html = card(THREE, true);
    expect(html).toContain('data-flat="true"');
    expect(html).not.toContain('wall-ring');
    expect(names(html)).toEqual(['One', 'Three', 'Two', 'Finished', 'Finished', 'Finished']);
    expect(html).toContain('aria-label="One, Ada, to do"');
    expect(html).toContain('aria-label="Finished, Cy, done"');
    expect(html).toContain('3 left today');
    expect(html).toContain('Tap a task, then your PIN, to tick it');
  });

  test('a circle is gray until everything of that person’s is done, then gold, in the corner and on their lines', () => {
    const html = card(boardOf(person('Ada', ['One']), person('Ben', [])), true);
    expect(html).toContain('aria-label="Ada: 1 of 2 done"><span class="wall-task-coin" data-done="false"');
    expect(html).toContain('aria-label="Ben: all done"><span class="wall-task-coin" data-done="true"');
    expect(html.match(/wall-task-coin" data-done="true"/g)).toHaveLength(2);
  });

  test('two people who share an initial get a few letters each, on their lines too', () => {
    expect([...coinLetters([{ id: 'a', name: 'Alex' }, { id: 'b', name: 'Avery' }, { id: 'c', name: 'Ben' }]).values()]).toEqual(['Al', 'Av', 'B']);
    const html = card(boardOf(person('Alex', ['Plants']), person('Avery', ['Plants'])), true);
    expect(html.match(/>Al<\/span>/g)).toHaveLength(3);
    expect(html.match(/>Av<\/span>/g)).toHaveLength(3);
  });

  test('seven lines, then the way to the rest', () => {
    const html = card(TWO, true);
    expect(names(html)).toHaveLength(7);
    expect(html).toContain('>1 more<');
  });

  test('the PIN off changes the words under the list', () => {
    const html = renderToStaticMarkup(createElement(TasksCard, { board: THREE, adults: true, pinOff: true, onRing: () => {}, onTick: async () => {} }));
    expect(html).toContain('Tap a task to tick it');
  });

  test('a line just ticked keeps its place; the part of the day is named only when a task comes twice', () => {
    const at = (name: string, part: string, done = false) => ({ ...item(name, done), part }) as ReturnType<typeof item>;
    const board = { ...TWO, lists: [{ id: 'u_Ada', name: 'Ada', glyph: 'x', items: [at('Pills', 'morning'), at('Pills', 'evening'), at('Walk', 'evening', true)] }] } as TasksBoard;
    expect(taskLines(board).map((line) => line.name)).toEqual(['Pills · evening', 'Pills · morning', 'Walk']);
    expect(taskLines(board, ['u_Ada:t_Walk:evening']).map((line) => line.name)).toEqual(['Pills · evening', 'Walk', 'Pills · morning']);
  });

  test('a quick second tap on a row that just changed is the same tap; the next row, or a later tap, is not', () => {
    const last = { row: 1, at: 1_000 };
    expect(sameRowTap(last, 1, 1_120)).toBe(true);
    expect(sameRowTap(last, 1, 1_501)).toBe(false);
    expect(sameRowTap(last, 2, 1_120)).toBe(false);
    expect(sameRowTap(last, 1, 900)).toBe(false);
    expect(sameRowTap(null, 1, 1_120)).toBe(false);
  });

  test('a task another module keeps is no button while the PIN is off', () => {
    const board = { ...TWO, lists: [{ id: 'u_Ada', name: 'Ada', glyph: 'x', items: [{ ...item('Remembrall'), href: '/review' }] }] } as TasksBoard;
    const html = renderToStaticMarkup(createElement(TasksCard, { board, adults: true, pinOff: true, onRing: () => {}, onTick: async () => {} }));
    expect(html).not.toContain('<button');
    expect(html).toContain('Remembrall, Ada, to do, ticks itself');
  });

  test('kids on keeps the card of rings', () => {
    const html = card(TWO, false);
    expect(html).not.toContain('data-flat');
    expect(html.match(/data-wall-ring=/g)).toHaveLength(2);
    expect(html).toContain('Open her list with her PIN');
  });

  test('a task name is escaped', () => {
    expect(card(boardOf(person('Ada', ['<img src=x>'])), true)).toContain('&lt;img src=x&gt;');
  });
});

describe('someone with nothing on their list today', () => {
  const bare = { ...TWO, lists: [{ ...TWO.lists[0]!, items: [] }] } as TasksBoard;
  const off = { ...bare, kids: 'off' } as TasksBoard;
  const wall = (board: TasksBoard) => renderToStaticMarkup(createElement(TasksBoardView, { board, onFace: () => {}, onParent: () => {} }));
  const family = () => renderToStaticMarkup(createElement(TasksFamilyView, { go: () => {}, family: {
    day: '2026-12-21', current_part: 'evening',
    lists: [{ id: 'u_Ada', name: 'Ada', glyph: 'x', done: 0, total: 0, habits: [], zones: [], open: [] }],
  } as TasksFamilyPayload }));
  const open = () => renderToStaticMarkup(createElement(TasksWallList, {
    person: { id: 'u_Ada', name: 'Ada', glyph: 'x' }, koin: null, canGet: null, saving: () => false, onMark: () => {}, onHear: () => {},
    today: { day: '2026-12-21', current_part: 'evening', user_id: 'u_Ada', read_aloud: false, items: [] } as unknown as TasksToday,
  }));

  test('is done on every screen while kids are off', () => {
    expect(taskRings(off)[0]).toMatchObject({ finished: true, pct: 100, words: 'All done!' });
    expect(card(off, true)).toContain('Nothing on the list today');
    expect(card(off, true)).toContain('aria-label="Ada: all done"><span class="wall-task-coin" data-done="true"');
    expect(wall(off)).toContain('<b>Done</b><small>nothing today</small>');
    setWords({ kids: 'off' });
    expect(family()).toContain('✓ Nothing due today');
    expect(family()).not.toContain('0 of 0');
    expect(open()).toContain('All done!');
    expect(open()).not.toContain('twl-hooray');
  });

  test('is counted as before while kids are on', () => {
    expect(taskRings(bare)[0]).toMatchObject({ finished: false, pct: 0, words: 'Nothing today' });
    expect(card(bare, false)).toContain('data-done="false"');
    expect(wall(bare)).toMatch(/<b>0 left<\/b><small>of 0 today<\/small>/);
    expect(family()).toContain('0 of 0 done');
    expect(family()).not.toContain('✓');
    expect(open()).not.toContain('All done!');
  });
});

test('the wall learns the switch from its own task read, with nobody signed in', async () => {
  const real = globalThis.fetch;
  try {
    for (const [answer, off] of [[{ ...TWO, kids: 'off' }, true], [TWO, false]] as const) {
      globalThis.fetch = (async () => Response.json(answer)) as unknown as typeof fetch;
      await api.panelTasksToday();
      expect(kidsOff()).toBe(off);
    }
  } finally {
    globalThis.fetch = real;
  }
});

describe('the words', () => {
  test('follow the switch both ways, and are the shipped ones until a read says otherwise', () => {
    expect([kidsOff(), byKids('kids', 'adults')]).toEqual([false, 'kids']);
    setWords({ kids: 'off' });
    expect([kidsOff(), byKids('kids', 'adults')]).toEqual([true, 'adults']);
    setWords({ kids: 'on' });
    expect([kidsOff(), byKids('kids', 'adults')]).toEqual([false, 'kids']);
  });

  test('the full board has no Mommy and Daddy doors with kids off', () => {
    const draw = (board: TasksBoard) => renderToStaticMarkup(createElement(TasksBoardView, { board, onFace: () => {}, onParent: () => {} }));
    expect(draw(TWO)).toContain('Open with Mommy’s PIN');
    expect(draw({ ...TWO, kids: 'off' })).not.toMatch(/Mommy|Daddy|Parent/);
  });

  test('nobody is one of the kids with kids off', () => {
    const member = { id: 'm', role: 'member' } as Parameters<typeof familyLine>[0];
    setWords({ kids: 'off' });
    expect(familyLine(member, [member])).toBe('one of the household');
  });
});

test('the House tab offers both choices, marks the current one and reports a pick', () => {
  const picked: string[] = [];
  const element = KidsChoice({ kids: 'on', disabled: false, onChoose: (kids) => picked.push(kids) });
  const html = renderToStaticMarkup(element);
  expect(html).toMatch(/<input[^>]*checked=""[^>]*value="on"/);
  expect(html).not.toMatch(/<input[^>]*checked=""[^>]*value="off"/);
  const labels = (element.props as { children: [unknown, { props: { children: [{ props: { onChange: () => void } }] } }[]] }).children[1];
  labels[1]!.props.children[0].props.onChange();
  expect(picked).toEqual(['off']);
});

test('the House tab offers the wall’s PIN on and off, and marks the current one', () => {
  const html = renderToStaticMarkup(createElement(PinChoice, { pin: 'off', disabled: false, onChoose: () => {} }));
  expect(html).toMatch(/<input[^>]*name="house-pin"[^>]*checked=""[^>]*value="off"/);
  expect(html).not.toMatch(/<input[^>]*checked=""[^>]*value="on"/);
});
