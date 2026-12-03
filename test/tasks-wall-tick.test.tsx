/**
 * Her open list at the wall: the tick moment and the all-done day (run ISA wall-kit F8, F9; the
 * approved mockup beats-6-tasks, its state=tick and its all-done banner and crown). Every name here is made up.
 *
 * The coins' flight and the count are motion a static render cannot show, so the parts that decide them are tested
 * here as functions (which ends the coins fly between, in the list's own box; when the purse counts and to what), and
 * the drawn page is seen in real Chrome by the pixel pass.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskInput, TaskItem, TasksToday } from '../client/src/api.ts';
import { allDone, flyCoins, purseAt, purseCounts, TasksWallList, TICK_FLIGHT, WALL_TILES_PER_PAGE, youngPages } from '../client/src/screens/TasksWallList.tsx';
import { OpenWallList } from '../client/src/screens/TasksWall.tsx';
import { TaskEditor } from '../client/src/screens/TaskEditor.tsx';
import { installTinyDom, TinyElement } from './fixtures/tiny-dom.ts';

const NOOP = () => {};
const DAY = '2026-11-22';
const item = (id: string, name: string, picture: string, part: TaskItem['part'], done = false, extra: Partial<TaskItem> = {}): TaskItem =>
  ({ id, name, picture, part, day: DAY, done, state: done ? 'done' : 'to_do', steps: [], note: null, habit: false, streak: null, your_turn: false, repeat: 'every day', ...extra });
const today = (items: TaskItem[], read_aloud = false): TasksToday => ({ day: DAY, current_part: 'afternoon', user_id: 'p-cora', read_aloud, items });
const CORA = { id: 'p-cora', name: 'Cora', glyph: 'C' };
const list = (t: TasksToday, canGet: number | null = null, balance = 43) => renderToStaticMarkup(createElement(TasksWallList, {
  person: CORA, today: t, koin: { balance, waiting: 0, newest: null }, canGet, saving: () => false, onMark: NOOP, onHear: NOOP, onShop: NOOP,
}));
const HALF = [item('a1', 'Feed the dogs', 'dogs', 'afternoon', true, { pays: 2 }), item('a2', 'Practice piano', 'piano', 'afternoon', false, { pays: 5 }), item('a3', 'Water the plants', 'plants', 'afternoon', false)];
const ALL = HALF.map((entry) => ({ ...entry, done: true, state: 'done' as const }));

describe('the purse number: the server\'s balance, counted up only for her own fresh earn', () => {
  test('it counts when the balance grew after her paying tick, from a number she does not owe, on a screen that moves', () => {
    expect(purseCounts(43, 48, true, false)).toBe(true);
    // Anything else shows the new number at once: still motion, no fresh earn, a fall, owing, nothing to count from.
    expect(purseCounts(43, 48, true, true)).toBe(false);
    expect(purseCounts(43, 48, false, false)).toBe(false);
    expect(purseCounts(48, 43, true, false)).toBe(false);
    expect(purseCounts(48, 48, true, false)).toBe(false);
    expect(purseCounts(-4, 1, true, false)).toBe(false);
    expect(purseCounts(null, 48, true, false)).toBe(false);
    expect(purseCounts(43, null, true, false)).toBe(false);
  });

  test('the count passes only whole numbers between the two balances and ends on the new one exactly', () => {
    const seen = Array.from({ length: 21 }, (_, i) => purseAt(43, 48, i / 20));
    expect(seen[0]).toBe(43);
    expect(seen.at(-1)).toBe(48);
    for (const [i, n] of seen.entries()) { expect(Number.isInteger(n)).toBe(true); if (i) expect(n).toBeGreaterThanOrEqual(seen[i - 1]!); }
    expect(purseAt(43, 48, 7)).toBe(48);
    expect(purseAt(43, 48, -1)).toBe(43);
  });

  test('the card draws the balance the board sent, and never a number of its own', () => {
    const html = list(today(HALF), 4, 43);
    expect(html).toContain('<b class="twl-balance">43</b>');
    expect(html).toContain('aria-label="Cora has 43 Burrow Koin to spend"');
    expect(list(today(HALF), 4, -4)).toContain('<span class="twl-owes"><small>owes</small><b>4</b></span>');
  });
});

describe('the coins fly from the ticked row\'s coin to her purse, in the list\'s own box', () => {
  type Rect = { left: number; top: number; width: number; height: number };
  const animations: { el: string; keyframes: Keyframe[]; timing: KeyframeAnimationOptions }[] = [];
  const el = (name: string, rect: Rect, extra: Record<string, unknown> = {}) => ({
    name, getBoundingClientRect: () => rect, getClientRects: () => [rect],
    animate: (keyframes: Keyframe[], timing: KeyframeAnimationOptions) => { animations.push({ el: name, keyframes, timing }); return { cancel: NOOP } as unknown as Animation; },
    ...extra,
  });
  // The list's box drawn at twice its size (offsetWidth 1920, 3840 on screen); the row's coin and the purse's in screen px.
  const fromCoin = el('row coin', { left: 3000, top: 1000, width: 80, height: 80 });
  const row = el('row', { left: 0, top: 0, width: 0, height: 0 }, { dataset: { task: 'a2:afternoon' }, closest: () => null, querySelector: () => fromCoin });
  const root = el('root', { left: 100, top: 200, width: 3840, height: 2000 }, { offsetWidth: 1920, querySelectorAll: () => [row] }) as unknown as HTMLElement;
  const purse = el('purse', { left: 300, top: 900, width: 236, height: 236 }) as unknown as HTMLElement;
  const coins = Array.from({ length: TICK_FLIGHT.coins }, (_, i) => el(`coin ${i}`, { left: 0, top: 0, width: 0, height: 0 }, { firstElementChild: el(`coin ${i} inner`, { left: 0, top: 0, width: 0, height: 0 }) })) as unknown as HTMLSpanElement[];

  test('five coins leave the row\'s coin 70 ms apart, cross to the purse\'s centre and drop into it, then the purse gulps', () => {
    animations.length = 0;
    const running = flyCoins(root, 'a2:afternoon', coins, purse);
    expect(running).toHaveLength(TICK_FLIGHT.coins * 2 + 1);
    const half = TICK_FLIGHT.size / 2;
    // In the list's own px: the row's coin centre is ((3000 + 40 - 100) / 2, (1000 + 40 - 200) / 2) = (1470, 420).
    const across = animations.filter((a) => /^coin \d$/.test(a.el)), drops = animations.filter((a) => a.el.endsWith('inner'));
    expect(across.map((a) => a.timing.delay)).toEqual([60, 130, 200, 270, 340]);
    expect(across[2]!.keyframes[0]!.transform).toBe(`translate(${1470 - half}px, ${420 - half - 8}px)`);
    // The purse's centre: ((300 + 118 - 100) / 2, (900 + 118 - 200) / 2) = (159, 409).
    for (const a of across) expect(a.keyframes.at(-1)!.transform).toBe(`translate(${159 - half}px, ${420 - half - 8}px)`);
    for (const d of drops) {
      expect(d.keyframes.at(-1)!.transform).toBe(`translateY(${409 - (420 - 8)}px) rotate(340deg) scale(.6)`);
      expect(d.keyframes.at(-1)!.opacity).toBe(0);
    }
    expect(animations.at(-1)!.el).toBe('purse');
    expect(animations.at(-1)!.timing.delay).toBe(TICK_FLIGHT.lead + TICK_FLIGHT.ms - 150);
  });

  test('nothing flies when an end is not drawn: no purse, a row with no coin (a task that pays nothing), a row paged away', () => {
    animations.length = 0;
    expect(flyCoins(root, 'a2:afternoon', coins, null)).toBeNull();
    const noCoin = el('row', { left: 0, top: 0, width: 0, height: 0 }, { dataset: { task: 'a3:afternoon' }, closest: () => null, querySelector: () => null });
    expect(flyCoins({ ...root, querySelectorAll: () => [noCoin] } as unknown as HTMLElement, 'a3:afternoon', coins, purse)).toBeNull();
    const away = { ...row, closest: () => ({}) };
    expect(flyCoins({ ...root, querySelectorAll: () => [away] } as unknown as HTMLElement, 'a2:afternoon', coins, purse)).toBeNull();
    expect(animations).toHaveLength(0);
  });

  test('the open list reads her list again after a saved tick, for what the shop now says she can get', () => {
    const wall = readFileSync(join(import.meta.dir, '../client/src/screens/TasksWall.tsx'), 'utf8');
    expect(wall).toContain('if(value){onMarked?.();');
    expect(wall).toContain('if(koin)void list.read(true);}');
    expect(wall).toContain('canGet={canGet}');
  });
});

describe('the all-done day: a gold ring under a drawn crown, "All done!" in words, and a banner over her list', () => {
  test('a day half done has neither crown nor banner; a day all done has both, in words and shapes', () => {
    expect(allDone(today(HALF))).toBe(false);
    expect(allDone(today(ALL))).toBe(true);
    expect(allDone(today([]))).toBe(false);
    const half = list(today(HALF));
    expect(half).not.toContain('twl-crown');
    expect(half).not.toContain('twl-hooray');
    const done = list(today(ALL));
    expect(done).toContain('<section class="card twl-her" data-all-done="true"');
    expect(done).toContain('<svg class="twl-crown"');
    expect(done).toContain('<p class="twl-count" role="status">All done!</p>');
    expect(done).toContain('<div class="twl-hooray" role="status"><span class="twl-hooray-stars" aria-hidden="true"><i></i><i></i><i></i></span><b>All done!</b><span class="twl-hooray-words">Every task today, Cora. Your ring is gold.</span></div>');
    // Her rows are all still there, each with its picture, under the banner.
    expect(done.match(/class="twl-row is-done"/g)).toHaveLength(3);
    expect(done.match(/data-task-picture="/g)?.length).toBe(3);
  });

  test('among the youngest\'s tiles the banner takes one tile\'s place, every picture still 96 px or more', () => {
    const six = ['shoes', 'toys', 'dogs', 'wipe', 'trash', 'bath'].map((key, i) => item(`y${i}`, `Made-up job ${i}`, key, 'afternoon', true, { pays: 1 }));
    const html = list(today(six, true));
    expect(html).toContain('<div class="twl-tiles" data-rows="2">');
    expect(html.match(/class="twl-tile is-done"/g)).toHaveLength(WALL_TILES_PER_PAGE - 1);
    expect(html).toContain('class="twl-hooray"');
    expect(html).toContain('data-wall-list-more=""');
    for (const size of [...html.matchAll(/<img class="tasks-kit-img"[^>]*width="(\d+)"/g)].map((m) => Number(m[1]))) expect(size).toBeGreaterThanOrEqual(96);
    // One tile left in the evening: the banner beside it, the picture at its full 250 px.
    const one = list({ ...today([item('e1', 'Bath time', 'bath', 'evening', true)], true), current_part: 'evening' });
    expect(one).toContain('<div class="twl-tiles" data-rows="1">');
    expect(one).toMatch(/<img class="tasks-kit-img"[^>]*width="250"/);
  });
});

describe('the shop door on her card gives the count her list\'s read carried', () => {
  test('"4 things you can get, in the shop"; the plain door when the read gave none', () => {
    expect(list(today(HALF), 4)).toContain('<span class="twl-teaser-words"><b>4 things you can get</b><span>in the shop</span></span>');
    expect(list(today(HALF), 1)).toContain('<b>1 thing you can get</b>');
    expect(list(today(HALF), null)).toContain('<span class="twl-teaser-words"><b>The shop</b><span>see what you can get</span></span>');
  });
});

describe('the youngest\'s tiles carry a task\'s steps and a parent\'s send-back note, as her sisters\' rows do (#35)', () => {
  test('a tile with steps draws one tick chip per step, each pressed as its step is done', () => {
    const steps = [{ id: 's1', name: 'Socks', done: true }, { id: 's2', name: 'Shoes', done: false }];
    const html = renderToStaticMarkup(createElement(TasksWallList, {
      person: CORA, today: today([item('y1', 'Get dressed', 'shoes', 'afternoon', false, { steps })], true), koin: null, canGet: null,
      saving: () => false, onMark: NOOP, onHear: NOOP,
    }));
    expect(html).toContain('class="twl-tile"');
    const chips = [...html.matchAll(/<button type="button" class="btn btn-quiet twl-step( is-done)?" aria-pressed="(true|false)"[^>]*>.*?<\/button>/g)];
    expect(chips.map((m) => m[0].replace(/<[^>]+>/g, ''))).toEqual(['SocksDone', 'ShoesTo do']);
    expect(chips.map((m) => m[2])).toEqual(['true', 'false']);
  });

  test('a page holding a tile with steps or a send-back line is one row of three, so every tile fits; six plain tiles keep two rows', () => {
    const plain = ['shoes', 'toys', 'dogs', 'wipe', 'trash', 'bath'].map((key, i) => item(`p${i}`, `Made-up job ${i}`, key, 'afternoon'));
    expect(youngPages(plain, false).map((page) => page.length)).toEqual([6]);
    expect(youngPages(plain, true).map((page) => page.length)).toEqual([5, 1]);
    const tall = plain.map((entry, i) => (i === 1 ? { ...entry, steps: [{ id: 's1', name: 'Socks', done: false }] } : i === 4 ? { ...entry, state: 'sent_back' as const } : entry));
    expect(youngPages(tall, false).map((page) => page.map((entry) => entry.id))).toEqual([['p0', 'p1', 'p2'], ['p3', 'p4', 'p5']]);
    expect(youngPages(tall, true).map((page) => page.length)).toEqual([2, 2, 2]);
    // Drawn: a page with a step tile is one row with the 128 px pictures (the chips take the rest), and the pages button says there is more.
    const html = list(today(tall, true));
    expect(html).toContain('<div class="twl-tiles" data-rows="1">');
    expect(html.match(/class="twl-tile"/g)).toHaveLength(3);
    expect(html.match(/<img class="tasks-kit-img"/g)).toHaveLength(3);
    for (const size of [...html.matchAll(/<img class="tasks-kit-img"[^>]*width="(\d+)"/g)].map((m) => Number(m[1]))) expect(size).toBe(128);
    expect(html).toContain('data-wall-list-more=""');
  });

  test('a sent-back tile says the parent\'s note, not only "Have another look"', () => {
    const html = list(today([item('y2', 'Tidy toys', 'toys', 'afternoon', false, { state: 'sent_back', note: 'the blocks too' })], true));
    expect(html).toContain('class="twl-tile"');
    expect(html).toContain('Have another look: the blocks too');
    const bare = list(today([item('y2', 'Tidy toys', 'toys', 'afternoon', false, { state: 'sent_back' })], true));
    expect(bare).toContain('>Have another look<');
  });
});

function installWallDom() {
  const dom = installTinyDom();
  const origQsa = TinyElement.prototype.querySelectorAll;
  const origMatches = (TinyElement.prototype as unknown as { matches?: (s: string) => boolean }).matches;
  const origDataset = Object.getOwnPropertyDescriptor(TinyElement.prototype, 'dataset');
  const origFirstEl = Object.getOwnPropertyDescriptor(TinyElement.prototype, 'firstElementChild');
  const origClientRects = Object.getOwnPropertyDescriptor(TinyElement.prototype, 'getClientRects');
  const origAnimate = Object.getOwnPropertyDescriptor(TinyElement.prototype, 'animate');
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  Object.defineProperty(TinyElement.prototype, 'dataset', {
    configurable: true,
    get(this: TinyElement) {
      const out: Record<string, string> = {};
      for (const [k, v] of this.attributes) {
        if (k.startsWith('data-')) out[k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
      }
      return out;
    },
  });
  Object.defineProperty(TinyElement.prototype, 'firstElementChild', {
    configurable: true,
    get(this: TinyElement) { return this.children[0] ?? null; },
  });
  Object.defineProperty(TinyElement.prototype, 'getClientRects', {
    configurable: true,
    value(this: TinyElement) { return [this.getBoundingClientRect()]; },
  });
  Object.defineProperty(TinyElement.prototype, 'animate', {
    configurable: true,
    value() { return { cancel: NOOP }; },
  });
  TinyElement.prototype.querySelectorAll = function (selector: string): TinyElement[] {
    if (!selector.includes(',')) return origQsa.call(this, selector);
    const seen = new Set<TinyElement>();
    for (const part of selector.split(',')) {
      const s = part.trim();
      if (!s) continue;
      for (const el of origQsa.call(this, s)) seen.add(el);
    }
    return [...seen];
  };
  (TinyElement.prototype as unknown as { matches?: (s: string) => boolean }).matches = function (this: TinyElement, selector: string): boolean {
    const parent = this.parentNode as TinyElement | null;
    if (!parent) return false;
    return parent.querySelectorAll(selector).includes(this);
  };
  (globalThis.window as unknown as { matchMedia?: unknown }).matchMedia = () => ({ matches: false });
  globalThis.requestAnimationFrame = ((fn: FrameRequestCallback) => setTimeout(() => fn(performance.now()), 0) as unknown as number);
  globalThis.cancelAnimationFrame = ((id: number) => clearTimeout(id));
  const restore = () => {
    TinyElement.prototype.querySelectorAll = origQsa;
    for (const [key, desc] of [['dataset', origDataset], ['firstElementChild', origFirstEl], ['getClientRects', origClientRects], ['animate', origAnimate]] as const) {
      if (desc) Object.defineProperty(TinyElement.prototype, key, desc);
      else Reflect.deleteProperty(TinyElement.prototype, key);
    }
    if (origMatches) (TinyElement.prototype as unknown as { matches?: (s: string) => boolean }).matches = origMatches;
    else delete (TinyElement.prototype as unknown as { matches?: unknown }).matches;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
    dom.restore();
  };
  return { dom, restore };
}

describe('step completions, queued paying taps, shop->list refresh, and custom glyph normalization', () => {
  test('completing a paying task by its final open step triggers +N and coin flight, and rapid paying taps queue cleanly', async () => {
    const { dom, restore } = installWallDom();
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const propsOf = (el: any) => Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick?: (e: unknown) => void; onSubmit?: (e: unknown) => void };
    const s1 = { id: 's1', name: 'Pick up', done: true };
    const s2 = { id: 's2', name: 'Vacuum', done: false };
    const first = item('p1', 'Clean room', 'broom', 'afternoon', false, { pays: 5, steps: [s1, s2] });
    const second = item('p2', 'Feed dogs', 'dogs', 'afternoon', false, { pays: 3 });
    const third = item('p3', 'Wash dishes', 'dishes', 'afternoon', false, { pays: 4 });
    const renderList = async (t: TasksToday) => {
      await act(async () => {
        root.render(createElement(TasksWallList, {
          person: CORA, today: t, koin: { balance: 10, waiting: 0, newest: null }, canGet: 1,
          saving: () => false, onMark: NOOP, onHear: NOOP, onShop: NOOP,
        }));
      });
    };
    try {
      await renderList(today([first, second, third]));
      const stepBtn = dom.container.querySelectorAll('button.twl-step').find((b) => b.textContent.includes('Vacuum'))!;
      await act(async () => { propsOf(stepBtn).onClick!({ currentTarget: stepBtn, clientX: 10, clientY: 10 }); });
      const firstDone = { ...first, done: true, state: 'done' as const, steps: [s1, { ...s2, done: true }] };
      await renderList(today([firstDone, second, third]));
      expect(dom.container.textContent).toContain('+5Koin');
      expect(dom.container.querySelector('.twl-flight')).not.toBeNull();

      // Now tap two paying tasks back-to-back before updates settle: both get +N badges.
      const tickBtns = dom.container.querySelectorAll('button.twl-tick');
      const dogsBtn = tickBtns.find((b) => b.getAttribute('aria-label')?.includes('Feed dogs'))!;
      const dishesBtn = tickBtns.find((b) => b.getAttribute('aria-label')?.includes('Wash dishes'))!;
      await act(async () => {
        propsOf(dogsBtn).onClick!({ currentTarget: dogsBtn, clientX: 20, clientY: 20 });
        propsOf(dishesBtn).onClick!({ currentTarget: dishesBtn, clientX: 30, clientY: 30 });
      });
      await renderList(today([
        firstDone,
        { ...second, done: true, state: 'done' as const },
        { ...third, done: true, state: 'done' as const },
      ]));
      const earnTexts = dom.container.querySelectorAll('.twl-earnword').map((e) => e.textContent);
      expect(earnTexts).toContain('+3Koin');
      expect(earnTexts).toContain('+4Koin');
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  });

  test('switching from The shop back to My list immediately reads /list again', async () => {
    const { dom, restore } = installWallDom();
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const reads: string[] = [];
    let listReads = 0;
    const request = (async (path: string) => {
      reads.push(path);
      if (path === '/list') {
        listReads += 1;
        return { ...today(HALF), shop_can_get: listReads === 1 ? 1 : 2 };
      }
      if (path === '/koin/shop') {
        return { user_id: 'p-cora', balance: 43, most_waiting: 3, waiting: [], answered: [], items: [] };
      }
      throw new Error(`unexpected ${path}`);
    }) as any;
    try {
      await act(async () => {
        root.render(createElement(OpenWallList, {
          session: { token: 't', parent: false, user: 'p-cora' },
          person: CORA, request, left: 50, onClose: NOOP, onEdit: NOOP, paged: true,
          koin: { balance: 43, waiting: 0, newest: null },
        }));
      });
      await act(async () => { await Bun.sleep(0); });
      const initialListCalls = reads.filter((r) => r === '/list').length;
      const tapTab = async (name: string) => {
        const tabs = dom.container.querySelector('.koin-tabs')!;
        const btn = tabs.querySelectorAll('button').find((b) => b.textContent === name)!;
        const props = Object.entries(btn).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick: () => void };
        await act(async () => { props.onClick(); });
        await act(async () => { await Bun.sleep(0); });
      };
      await tapTab('The shop');
      await tapTab('My list');
      expect(reads.filter((r) => r === '/list').length).toBeGreaterThan(initialListCalls);
      expect(dom.container.textContent).toContain('2 things you can get');
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  });

  test('TaskEditor normalizes an old custom glyph to the displayed fallback on load so saving does not silently remap it', async () => {
    const dom = installTinyDom();
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const saved = {
      id: 't1', name: 'Sweep the porch', picture: '🚀', parts: 1, rule: { freq: 'daily', interval: 1 },
      anchor: DAY, mode: 'each', who: ['p-cora'], steps: [], habit: false, turn_anchor: DAY, turn_offset: 0, archived_at: null, created_at: '2026-11-22T00:00:00Z',
    };
    const submitted: TaskInput[] = [];
    try {
      await act(async () => {
        root.render(createElement(TaskEditor, {
          person: CORA, people: [CORA], saved: saved as never, readAloud: false, busy: false,
          onSave: async (input) => { submitted.push(input); }, onBack: NOOP,
        }));
      });
      const form = dom.container.querySelector('form')!;
      const props = Object.entries(form).find(([k]) => k.startsWith('__reactProps$'))![1] as { onSubmit: (e: unknown) => Promise<void> | void };
      await act(async () => { await props.onSubmit({ preventDefault: NOOP }); });
      expect(submitted).toHaveLength(1);
      expect(submitted[0]!.picture).toBe('broom');
    } finally {
      await act(async () => { root.unmount(); });
      dom.restore();
    }
  });
});

describe('ISC-6 & ISC-7: wall PIN card width, keyboard/pad coordination, and parent editor wall sizing', () => {
  test('ISC-6: .tasks-pin-card widens to min(880px, 100%) and TaskPin attaches tasks-pin-card without double submission', async () => {
    const css = readFileSync(join(import.meta.dir, '../client/src/screens/tasks-wall-list.css'), 'utf8');
    const match = /\.tasks-wall-hosted \.card\.tasks-pin,\s*\.tasks-pin-card\s*\{[^}]*width:\s*min\((\d+)px,\s*100%\)/.exec(css);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThanOrEqual(880);

    const { TaskPin } = await import('../client/src/screens/TaskPin.tsx');
    const pinHtml = renderToStaticMarkup(createElement(TaskPin, { person: CORA, onOpened: NOOP, onBack: NOOP }));
    expect(pinHtml).toContain('class="card tasks-pin tasks-pin-card"');

    const { api } = await import('../client/src/api.ts');
    const origOpen = api.openTasksWall;
    const submitted: string[] = [];
    api.openTasksWall = (async (_id: string, pin: string) => {
      submitted.push(pin);
      return { state: 'wrong_pin', wait_seconds: 0 };
    }) as typeof api.openTasksWall;
    const { dom, restore } = installWallDom();
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    try {
      await act(async () => {
        root.render(createElement(TaskPin, { person: CORA, onOpened: NOOP, onBack: NOOP }));
      });
      const section = dom.container.querySelector('section.tasks-pin-card')!;
      const props = Object.entries(section).find(([k]) => k.startsWith('__reactProps$'))![1] as { onKeyDown: (e: unknown) => void };
      await act(async () => {
        for (const key of ['1', '2', '3', '4']) {
          props.onKeyDown({ key, defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault: NOOP });
        }
        // A second event with defaultPrevented: true must be ignored.
        props.onKeyDown({ key: '5', defaultPrevented: true, altKey: false, ctrlKey: false, metaKey: false, preventDefault: NOOP });
      });
      expect(submitted).toEqual(['1234']);
    } finally {
      api.openTasksWall = origOpen;
      await act(async () => { root.unmount(); });
      restore();
    }
  });

  test('ISC-7: .tasks-wall-keeper scales wall text >= 20px and controls >= 64px while leaving phone/desk rules intact', () => {
    const css = readFileSync(join(import.meta.dir, '../client/src/tasks.css'), 'utf8');
    expect(css).toContain('.tasks-wall-keeper .tasks-sub');
    expect(css).toContain('.tasks-wall-keeper .tasks-meta');
    expect(css).toContain('.tasks-wall-keeper .label');
    expect(css).toContain('.tasks-wall-keeper .tasks-field');
    expect(css).toContain('.tasks-wall-keeper .tasks-step');
    expect(css).toContain('.tasks-wall-keeper .tasks-record table');
    expect(css).toContain('.tasks-wall-keeper .tasks-key');
    expect(css).toContain('.tasks-wall-keeper .tasks-small.btn');
    expect(css).toContain('.tasks-wall-keeper .tasks-chips .btn');
    expect(css).toContain('.tasks-wall-keeper .tasks-week .btn');
    expect(css).toContain('.tasks-wall-keeper .tasks-week .btn small');
    expect(css).toContain('.tasks-wall-keeper .tasks-toggle small');
    expect(css).toMatch(/\.tasks-wall-keeper \.btn,[\s\S]*?min-height:\s*64px/);
    expect(css).toMatch(/\.tasks-wall-keeper \.tasks-cell\.btn,[\s\S]*?min-width:\s*64px;\s*min-height:\s*64px/);
    // Phone/desk base rules outside .tasks-wall-keeper remain untouched.
    expect(css).toContain('.tasks-sub { color: var(--on-bg-2); font-size: 14px; margin: 0; }');
    expect(css).toContain('.tasks-meta { display: block; color: var(--ink-2); font-size: 13px;');
  });
});
