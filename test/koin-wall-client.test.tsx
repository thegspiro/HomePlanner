// Burrow Koin on the kitchen wall, what the wall draws (run ISA wall-kit
// F9, release G3: ISC-79, ISC-80, ISC-87, ISC-88, ISC-121, ISC-136, ISC-137). Names,
// tasks, items and reasons are made up.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TasksBoard } from '../client/src/api.ts';
import { TasksCard } from '../client/src/wall/home/TasksCard.tsx';
import { KoinBadgeView, READY } from '../client/src/wall/koin/KoinBadge.tsx';
import { KoinStoryView } from '../client/src/wall/koin/KoinStory.tsx';
import { koinArrival, noticeWords, storyWords, type KoinStory, type KoinStoryRow } from '../client/src/wall/koin/koin-wall.ts';
import { TaskRow } from '../client/src/screens/TaskList.tsx';
import { KoinTabs } from '../client/src/screens/TasksWall.tsx';
import { KIT, kitPicture, type KitPlace } from '../client/src/wall/kit/kit.ts';
import { storyPicture, taskPictureKey } from '../client/src/wall/koin/koin-wall.ts';

const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
const noop = () => {};
const NAMES = ['Cora', 'Dell', 'Etta', 'Faye', 'Gwen', 'Hope'];
const AMOUNTS = [21, 7, 42, 14, 35, 28];
const board = (koin: (i: number) => TasksBoard['lists'][number]['koin']): TasksBoard => ({
  day: '2026-11-22', current_part: 'afternoon',
  lists: NAMES.map((name, i) => ({ id: `u-${name.toLowerCase()}`, name, glyph: 'x', items: [{ id: `t${i}`, name: 'Sweep', picture: 'broom', part: 'afternoon', day: '2026-11-22', done: false, state: 'to_do', steps: [], note: null, habit: false, flame: false, your_turn: false, repeat: 'every day' } as never], koin: koin(i) })),
});
/** Characters a Pi cannot draw: any pictograph or emoji presentation. */
const EMOJI = /\p{Extended_Pictographic}/u;
/** A kit picture as KitPicture draws it on a card (joined to the picture kit, 2026-11-22). */
const PIC = (place: KitPlace, key: string, size: number) => {
  const picture = kitPicture(place, key, 'card');
  expect(picture, `${place}/${key} is in the kit`).not.toBeNull();
  return `<img class="wall-kit-picture" src="${picture!.src}" alt="${picture!.label}" width="${size}" height="${size}" draggable="false"/>`;
};
/** A kit with no pictures at all: every box stays empty, never a glyph. */
const BARE = { root: [], task: [], shop: [], wx: [], mark: [] } as unknown as typeof KIT;

describe('her balance by her ring on the home board (ISC-79, ISC-137)', () => {
  test('four kids who earn: the mark and the number under each name, in family order, never sorted by amount', () => {
    expect(READY).toBe(true);
    const html = render(createElement(TasksCard, { board: board((i) => ({ balance: AMOUNTS[i]!, waiting: 0, newest: null })), onRing: noop, places: ['koin'] }));
    const badges = [...html.matchAll(/<span class="wall-koin" role="img" aria-label="([^"]+)">/g)].map((m) => m[1]);
    expect(badges).toEqual(NAMES.map((name, i) => `${name} has ${AMOUNTS[i]} Burrow Koin`));
    // Restated for the picture kit (joined 2026-11-22): each mark draws the kit's painted coin in its 38 px box.
    const mark = `<span class="wall-koin-mark" data-picture="koin" aria-hidden="true">${PIC('root', 'koin', 38)}</span><b>`;
    expect(html.split(mark).slice(1).map((s) => Number(/^(\d+)<\/b>/.exec(s)![1]))).toEqual(AMOUNTS);
    expect(EMOJI.test(html.replace(/glyph/g, ''))).toBe(false);
    // A kit without the coin leaves the mark's box empty: never a glyph.
    expect(render(createElement(KoinBadgeView, { koin: { balance: 7, waiting: 0, newest: null }, name: 'Cora', kit: BARE })))
      .toBe('<span class="wall-koin" role="img" aria-label="Cora has 7 Burrow Koin"><span class="wall-koin-mark" data-picture="koin" aria-hidden="true"></span><b>7</b></span>');
  });

  test('with nobody switched on to earn, the Tasks card keeps the live card: no Koin place and no Koin layout', () => {
    const none = render(createElement(TasksCard, { board: board(() => null), onRing: noop, places: ['koin'] }));
    expect(none).toBe(render(createElement(TasksCard, { board: board(() => null), onRing: noop, places: [] })));
    expect(none).not.toMatch(/data-koin|data-place="koin"|wall-koin/);
  });

  test('a girl who does not earn shows no badge; with no board koin at all nothing is drawn', () => {
    const html = render(createElement(TasksCard, { board: board((i) => (i === 1 ? null : { balance: 3, waiting: 0, newest: null })), onRing: noop, places: ['koin'] }));
    expect(html.match(/class="wall-koin"/g)).toHaveLength(5);
    expect(html).not.toContain('Dell has');
    expect(render(createElement(KoinBadgeView, { koin: undefined, name: 'Cora' }))).toBe('');
  });
});

describe('when she earns: coins by motion and "+N" in words (ISC-80)', () => {
  test('an earn newer than the one this wall last saw arrives; the first sight, the same earn or a row that is not an earn does not', () => {
    const earn = (seq: number, amount = 10) => ({ balance: 50, waiting: 0, newest: { seq, kind: 'earn' as const, amount } });
    expect(koinArrival(undefined, earn(7))).toBeNull();
    expect(koinArrival(7, earn(7))).toBeNull();
    expect(koinArrival(7, earn(9, 5))).toEqual({ seq: 9, amount: 5 });
    expect(koinArrival(0, earn(1, 3))).toEqual({ seq: 1, amount: 3 });
    expect(koinArrival(7, { balance: 50, waiting: 0, newest: null })).toBeNull();
    expect(koinArrival(7, null)).toBeNull();
  });

  test('arriving, the badge draws three falling coins and "+N Koin", and says it to a reader', () => {
    const html = render(createElement(KoinBadgeView, { koin: { balance: 128, waiting: 0, newest: { seq: 9, kind: 'earn', amount: 10 } }, name: 'Etta', arriving: { seq: 9, amount: 10 } }));
    expect(html).toContain('aria-label="Etta has 128 Burrow Koin, 10 just earned"');
    // Restated for the arrival over her ring (the lead's calls, 15:41 and 18:36): each falling coin is the kit's small coin at the mockup's 46 px.
    expect(html.split(`<span class="wall-koin-drop" data-picture="koin-small">${PIC('root', 'koin-small', 46)}</span>`)).toHaveLength(4);
    expect(html).toContain('<span class="wall-koin-plus">+10<small>Koin</small></span>');
    expect(render(createElement(KoinBadgeView, { koin: { balance: 128, waiting: 0, newest: null }, name: 'Etta', arriving: { seq: 9, amount: 10 }, kit: BARE })).match(/class="wall-koin-drop" data-picture="koin-small"><\/span>/g)).toHaveLength(3);
    const css = readFileSync(join(import.meta.dir, '../client/src/wall/koin/koin-wall.css'), 'utf8');
    expect(css).toMatch(/\.wall-koin-drop \{[^}]*animation: wall-koin-drop/);
    // The pill rises over her ring; the arrival itself paints nothing over her balance, which stays readable.
    expect(css).toMatch(/\.wall-koin-plus \{[^}]*animation: wall-koin-rise/);
    expect(css).not.toMatch(/\.wall-koin-arrive \{[^}]*background/);
  });

  test('"+N Koin" rises over her ring and the coins fall 60 px onto her balance: her place lets them out during an arrival only (the lead\'s calls, 15:41 and 18:36)', () => {
    const places = readFileSync(join(import.meta.dir, '../client/src/wall/wall-places.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const unclipped = [...places.matchAll(/([^{}]+)\{([^}]*overflow:\s*visible[^}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!.trim()]);
    // Exactly one rule in the shared places sheet unclips anything, and it is her Koin place holding an arrival.
    expect(unclipped).toEqual([['.wall-tasks[data-koin="true"] .wall-girl > .wall-place[data-place="koin"]:has(.wall-koin-arrive)', 'overflow: visible; position: relative; z-index: 2;']]);
    // Outside an arrival the place clips, as every place does.
    expect(places).toMatch(/\.wall-place \{[^}]*overflow: clip;/);
    // The coins fall the mockup's 60 px and come to rest on her balance: a 46 px coin centred on her 52 px place starts 57 px above it,
    // and its fall ends 60 px down. The "+N Koin" pill sits 40 px down her ring, whose top is 193.4 px above her place (TASKS_WITH_KOIN).
    const koinCss = readFileSync(join(import.meta.dir, '../client/src/wall/koin/koin-wall.css'), 'utf8');
    expect(Number(/\.wall-koin-drop \{[^}]*top: (-?\d+)px/.exec(koinCss)![1])).toBe(-57);
    expect(/@keyframes wall-koin-drop \{([\s\S]*?)\n\}/.exec(koinCss)![1]!.match(/translateY\((\d+)px\)/g)!.map((t) => Number(/\d+/.exec(t)![0])).reduce((a, b) => Math.max(a, b), 0)).toBe(60);
    expect(/@keyframes wall-koin-drop \{[\s\S]*?100% \{[^}]*translateY\(60px\)/.test(koinCss)).toBe(true);
    expect(Number(/\.wall-koin-plus \{[^}]*top: (-?[\d.]+)px/.exec(koinCss)![1])).toBe(40 - 193.4);
  });
});

describe('a debt is said in words, whole (ISC-88, ISC-136)', () => {
  test('below zero the badge says "owes N" with no coin mark, never hidden or rounded', () => {
    const html = render(createElement(KoinBadgeView, { koin: { balance: -1234, waiting: 0, newest: null }, name: 'Faye' }));
    expect(html).toContain('data-owes="true"');
    expect(html).toContain('aria-label="Faye owes 1234 Burrow Koin"');
    expect(html).toContain('<span class="wall-koin-owes"><small>owes</small><b>1234</b></span>');
    expect(html).not.toContain('wall-koin-mark');
  });

  test('the purse says what the newest take-back did: who sent what back, what it had paid, what came back first, what she owes', () => {
    expect(noticeWords({ task_name: 'Kitchen zone', amount: 10, by: 'Daddy', sent_back: true, owes: 5, released: [] }))
      .toBe('Daddy sent back Kitchen zone. It had paid 10. You owe 5. The next 5 Koin you earn pay it back first.');
    expect(noticeWords({ task_name: 'Kitchen zone', amount: 10, by: null, sent_back: false, owes: 4, released: ['A board game'] }))
      .toBe('Kitchen zone was unticked. It had paid 10. So your newest ask came back first: A board game. You owe 4. The next 4 Koin you earn pay it back first.');
    expect(noticeWords(null)).toBeNull();
  });
});

const ROW = (seq: number, kind: KoinStoryRow['kind'], amount: number, extra: Partial<KoinStoryRow> = {}): KoinStoryRow => ({
  seq, kind, amount, at: '2026-11-22T21:51:00.000Z', day: '2026-11-22', task_name: null, task_picture: null, sent_back: false, by: null, reason: null, item_name: null, because_task: null, ...extra,
});
const STORY: KoinStory = {
  user_id: 'u-cora', balance: -5, waiting: 0,
  week: { since: '2026-11-16', earned: 61, given: 5, spent: -25, taken: -3 },
  notice: { task_name: 'Kitchen zone', amount: 10, by: 'Daddy', sent_back: true, owes: 5, released: ['A board game'] },
  rows: [
    ROW(9, 'refund', 20, { reason: 'released', item_name: 'A board game', because_task: 'Kitchen zone' }),
    ROW(8, 'take_back', -10, { task_name: 'Kitchen zone', task_picture: 'broom', sent_back: true, by: 'Daddy' }),
    ROW(7, 'earn', 5, { task_name: 'Practise piano', task_picture: 'piano' }),
    ROW(6, 'give', 5, { by: 'Mommy', reason: 'For finding the shoes', day: '2026-11-21', at: '2026-11-21T17:00:00.000Z' }),
  ],
  older: true,
};

describe('her own story behind her PIN (ISC-87)', () => {
  test('her purse, her week and her rows newest first by day, with Newer and Older', () => {
    const html = render(createElement(KoinStoryView, { story: STORY, today: '2026-11-22', page: 0, onNewer: noop, onOlder: noop }));
    expect(html).toContain('<span>You owe</span><b>5</b>');
    expect(html).toContain('Daddy sent back Kitchen zone. It had paid 10. So your newest ask came back first: A board game. You owe 5.');
    expect(html).toContain('<b>+61</b>');
    expect(html).toContain('<b>−25</b>');
    expect(html.indexOf('Today · Sunday, November 22')).toBeLessThan(html.indexOf('Yesterday · Saturday, November 21'));
    expect([...html.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1])).toEqual(['refund', 'take_back', 'earn', 'give']);
    expect(html).toContain('A board game<small>given back when Kitchen zone was taken back</small>');
    expect(html).toContain('Kitchen zone<small>Daddy sent it back</small>');
    expect(html).toContain('Mommy gave you 5<small>“For finding the shoes”</small>');
    expect(html).toMatch(/<button type="button" class="btn btn-quiet" disabled="">Newer<\/button>/);
    expect(html).toMatch(/<button type="button" class="btn btn-quiet">Older<\/button>/);
    expect(EMOJI.test(html)).toBe(false);
    // Restated for the picture kit: her purse's coin, and beside each row the task's own picture or the coin.
    expect(html).toContain(`<span class="koin-purse-coin" data-picture="koin" aria-hidden="true">${PIC('root', 'koin', 120)}</span>`);
    expect([...html.matchAll(/<span class="koin-row-pic" data-picture="([a-z/-]+)" aria-hidden="true"><img class="wall-kit-picture" src="([^"]+)"[^>]*width="52" height="52"/g)].map((m) => [m[1], m[2]]))
      .toEqual([['koin', '/wall/kit/koin.svg'], ['task/broom', '/wall/kit/task/broom.svg'], ['task/piano', '/wall/kit/task/piano.svg'], ['koin', '/wall/kit/koin.svg']]);
    // A kit with no pictures leaves every box there and empty, never a glyph.
    const bare = render(createElement(KoinStoryView, { story: STORY, today: '2026-11-22', page: 0, onNewer: noop, onOlder: noop, kit: BARE }));
    expect(bare.match(/data-picture="[a-z/-]+" aria-hidden="true"><\/span>/g)!.length).toBe(1 + STORY.rows.length);
    expect(bare).not.toContain('<img');
    expect(EMOJI.test(bare)).toBe(false);
  });

  test('a task draws task/<key>, the kit\'s task/any when the kit holds no such picture; every other row draws the coin', () => {
    // A task's stored picture is its list's glyph or a kit key; either way it names a kit file or the fallback.
    expect(taskPictureKey('broom')).toBe('broom');
    expect(taskPictureKey('\u{1F3B9}')).toBe('piano');
    for (const stored of ['fern', '\u{1F4DD}', '', null, undefined]) expect(taskPictureKey(stored), String(stored)).toBe('any');
    expect(storyPicture(ROW(1, 'earn', 3, { task_name: 'A made-up fern', task_picture: 'fern' }))).toEqual({ place: 'task', name: 'any' });
    for (const kind of ['give', 'take', 'hold', 'spend', 'refund'] as const) expect(storyPicture(ROW(1, kind, 1)), kind).toEqual({ place: 'root', name: 'koin' });
    // A kit holding neither the picture nor the fallback draws nothing: the box is empty.
    expect(taskPictureKey('broom', { ...KIT, task: [] })).toBe('any');
    const empty = render(createElement(KoinStoryView, { story: { ...STORY, rows: [ROW(7, 'earn', 5, { task_name: 'Practise piano', task_picture: 'piano' })] }, today: '2026-11-22', page: 0, onNewer: noop, onOlder: noop, kit: { ...KIT, task: [] } }));
    expect(empty).toContain('<span class="koin-row-pic" data-picture="task/any" aria-hidden="true"></span>');
  });

  test('the words for every kind of row', () => {
    expect(storyWords(ROW(1, 'earn', 5, { task_name: 'Piano' }))).toEqual({ what: 'Piano', detail: null, word: 'earned', number: '+5' });
    expect(storyWords(ROW(1, 'take_back', -5, { task_name: 'Piano' }))).toEqual({ what: 'Piano', detail: 'unticked', word: 'taken back', number: '−5' });
    expect(storyWords(ROW(1, 'take', -2, { by: 'Daddy', reason: 'A rule' }))).toEqual({ what: 'Daddy took 2', detail: '“A rule”', word: 'taken', number: '−2' });
    expect(storyWords(ROW(1, 'hold', -25, { item_name: 'Ice cream' }))).toEqual({ what: 'Ice cream', detail: 'you asked', word: 'set aside', number: '−25' });
    expect(storyWords(ROW(1, 'spend', 0, { item_name: 'Ice cream', by: 'Mommy' }))).toEqual({ what: 'Ice cream', detail: 'Mommy said yes', word: 'spent', number: null });
    expect(storyWords(ROW(1, 'refund', 20, { item_name: 'Stay up late', reason: 'refused', by: 'Daddy' }))).toEqual({ what: 'Stay up late', detail: 'Daddy said not this time', word: 'came back', number: '+20' });
  });

  test('her open list has two word buttons, My list and My Koin, the one showing pressed', () => {
    const html = render(createElement(KoinTabs, { tab: 'koin', onTab: noop }));
    expect(html).toContain('aria-pressed="false">My list</button>');
    expect(html).toContain('aria-pressed="true">My Koin</button>');
  });
});

test('what a task pays stands beside it on her list at the wall: pays on an open row, earned on a done one (ISC-121)', () => {
  const item = { id: 't1', name: 'Practise piano', picture: 'piano', part: 'afternoon', day: '2026-11-22', done: false, state: 'to_do', steps: [], note: null, habit: false, streak: null, your_turn: false, repeat: 'every day', pays: 5 } as never;
  const actions = { onMark: noop, onHear: noop };
  const open = render(createElement(TaskRow, { item, readAloud: false, actions, links: false }));
  // Restated for the picture kit: the coin beside what it pays is the kit's, in its 40 px box.
  expect(open).toContain(`<span class="tasks-pays" aria-label="pays 5 Burrow Koin"><small>pays</small><span class="tasks-pays-mark" data-picture="koin" aria-hidden="true">${PIC('root', 'koin', 40)}</span><b>5</b></span>`);
  const done = render(createElement(TaskRow, { item: { ...(item as object), done: true, state: 'done' } as never, readAloud: false, actions, links: false }));
  expect(done).toContain('<small>earned</small>');
  expect(render(createElement(TaskRow, { item: { ...(item as object), pays: null } as never, readAloud: false, actions, links: false }))).not.toContain('tasks-pays');
});

test('the wall\'s Koin stylesheet: tokens only, no transition, text at least 20 px, a control at least 64 px', () => {
  const css = readFileSync(join(import.meta.dir, '../client/src/wall/koin/koin-wall.css'), 'utf8');
  expect(css.length).toBeGreaterThan(1000);
  expect(css).not.toMatch(/transition\s*:/);
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
  expect(sizes.length).toBeGreaterThan(10);
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(20);
  for (const rule of [...css.matchAll(/\.btn \{[^}]*\}/g)].map((m) => m[0])) expect(rule, rule).toMatch(/min-height: (6[4-9]|[7-9]\d)px/);
  // What is read across the kitchen, her balance, is at least 32 px.
  expect(css).toMatch(/\.wall-koin > b \{[^}]*font-size: (3[2-9]|[4-9]\d)px/);
  expect(css).toMatch(/\.wall-koin-owes b \{[^}]*font-size: (3[2-9]|[4-9]\d)px/);
});
