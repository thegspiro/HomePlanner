// What the screens show with the kids switch off, and that with it on they draw exactly what they always did.
import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, type TasksBoard, type TasksFamilyPayload, type TasksToday } from '../client/src/api.ts';
import { KidsChoice } from '../client/src/screens/Admin.tsx';
import { familyLine } from '../client/src/screens/Family.tsx';
import { TasksBoardView } from '../client/src/screens/TasksBoard.tsx';
import { TasksFamilyView } from '../client/src/screens/TasksFamily.tsx';
import { TasksWallList } from '../client/src/screens/TasksWallList.tsx';
import { openTasks, taskRings } from '../client/src/wall/home/tasks.ts';
import { TasksCard } from '../client/src/wall/home/TasksCard.tsx';
import { byKids, kidsOff, setWords } from '../client/src/words.ts';

afterEach(() => setWords({}));

const item = (name: string, done = false) => ({ id: `t_${name}`, name, part: 'anytime', done, picture: 'star', steps: [], state: done ? 'done' : 'to_do' }) as unknown as TasksBoard['lists'][number]['items'][number];
const person = (name: string, items: string[]) => ({ id: `u_${name}`, name, glyph: 'x', koin: null, items: [item('Finished', true), ...items.map((n) => item(n))] });
const boardOf = (...lists: ReturnType<typeof person>[]) => ({ day: '2026-12-21', current_part: 'evening', lists }) as unknown as TasksBoard;
const TWO = boardOf(person('Ada', ['One', 'Two', 'Three', 'Four', 'Five', 'Six']), person('Ben', []));
const card = (board: TasksBoard, adults: boolean) => renderToStaticMarkup(createElement(TasksCard, { board, adults, onRing: () => {} }));

describe('the wall card', () => {
  test('one or two adults: four open tasks each, the rest counted, nothing finished named', () => {
    expect(openTasks(TWO, 'u_Ada')).toEqual({ shown: ['One', 'Two', 'Three', 'Four'].map((name) => ({ key: `t_${name}:anytime`, name })), more: 2 });
    const html = card(TWO, true);
    expect(html).toContain('data-listed="true"');
    expect(html.match(/wall-girl-task/g)).toHaveLength(4);
    expect(html).toContain('2 more');
    expect(html).toContain('To do: One, Two, Three, Four, 2 more. Open this list');
    expect(card(TWO, false)).not.toContain('To do:');
    expect(html).not.toContain('Finished');
    expect(html).not.toContain('>Five<');
    expect(card(boardOf(person('Ada', ['One'])), true)).toContain('>One<');
  });

  test('three people, or kids on, keep the names-only card', () => {
    const three = boardOf(person('Ada', ['One']), person('Ben', ['Two']), person('Cy', ['Three']));
    for (const html of [card(three, true), card(TWO, false)]) {
      expect(html).not.toContain('data-listed');
      expect(html).not.toContain('wall-girl-task');
    }
    expect(card(TWO, false)).toContain('Open her list with her PIN');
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
    expect(card(off, true)).toMatch(/data-done="true"[^>]*aria-label="Ada: all done, nothing today\./);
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
