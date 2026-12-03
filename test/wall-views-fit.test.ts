/**
 * Nothing behind a door is ever out of reach (run ISA
 * burrow-wall-command-center, ISC-2; review of 2026-11-22). A section too tall
 * for its pane even at the readable floor is paged within itself, and a task
 * whose steps make it taller than her sheet is paged by its steps: every row
 * and every step is shown on some page, every page fits, and no page is drawn
 * under the readable floor. The layout runs against a small stand-in DOM that
 * stacks boxes top to bottom, so the paging arithmetic and the DOM walk are
 * the real code.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fitPane, layoutPane, showPanePage, WALL_PANE_MIN_ZOOM, watchPane } from '../client/src/wall/views/WallFit.tsx';
import * as fitRows from '../client/src/wall/views/fit-rows.ts';
import type { FitSelectors } from '../client/src/wall/views/fit-rows.ts';

const { layoutFitRows } = fitRows;
const fitRowsState = (...args: Parameters<typeof fitRows.fitRowsState>) => fitRows.fitRowsState(...args);
const fenceToWindow = (box: HTMLElement) => (fitRows as { fenceToWindow?: (box: HTMLElement) => void }).fenceToWindow!(box);

// ── a stand-in DOM: block boxes stacked top to bottom ───────────────────────

/** A box, or (with `text`) a run of words `h` px tall drawn in its box's flow, as a text node. */
type Spec = { tag?: string; cls?: string; attrs?: Record<string, string>; h?: number; w?: number; pad?: number; text?: string; kids?: Spec[] };

/** A run of words `h` px tall, as a text node of the box it is in. */
const words = (h: number, text = 'Words of their own'): Spec => ({ text, h });

/** A text node: words of its own box, taking `own` px of its flow. It cannot be hidden on its own. */
class FakeText {
  readonly nodeType = 3;
  parent: FakeEl | null = null;
  constructor(readonly textContent: string, readonly own: number) {}
  layoutHeight(): number { return this.own; }
  zoomOwn(): number { return 1; }
}

class FakeStyle {
  zoom: string | undefined = undefined;
  /** CSS `translate`, as "Xpx Ypx" or "": moves the box as drawn, never its layout. */
  translate = '';
  readonly props = new Map<string, string>();
  setProperty(name: string, value: string) { this.props.set(name, value); }
  removeProperty(name: string) { if (name === 'zoom') this.zoom = undefined; if (name === 'translate') this.translate = ''; this.props.delete(name); return ''; }
  shift(): { x: number; y: number } {
    const [x = '0', y = '0'] = this.translate.trim().split(/\s+/);
    return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
  }
}

class FakeEl {
  readonly tagName: string;
  readonly classes: Set<string>;
  readonly attrs: Map<string, string>;
  readonly nodeType = 1;
  readonly children: FakeEl[] = [];
  /** Every node in it, boxes and words, in reading order. */
  readonly nodes: (FakeEl | FakeText)[] = [];
  parent: FakeEl | null = null;
  /** A leaf's own height (a test may grow it, as a photo decoding does). */
  own: number;
  /** A leaf's own width, when it is wider than its box (a wide drawing). */
  readonly ownWidth: number;
  readonly pad: number;
  hidden = false;
  readonly style = new FakeStyle();
  /** A box of fixed height (a pane's view, a girl's sheet): its content may overflow it. */
  fixed: number | null = null;
  width = 800;

  constructor(spec: Spec) {
    this.tagName = (spec.tag ?? 'div').toUpperCase();
    this.classes = new Set((spec.cls ?? '').split(' ').filter(Boolean));
    this.attrs = new Map(Object.entries(spec.attrs ?? {}));
    this.own = spec.h ?? 0;
    this.ownWidth = spec.w ?? 0;
    this.pad = spec.pad ?? 0;
    for (const kid of spec.kids ?? []) {
      if (kid.text !== undefined) this.appendText(kid.text, kid.h ?? 0);
      else this.append(new FakeEl(kid));
    }
  }

  append(child: FakeEl): FakeEl { child.parent = this; this.children.push(child); this.nodes.push(child); return child; }
  appendText(words: string, h: number): FakeText { const text = new FakeText(words, h); text.parent = this; this.nodes.push(text); return text; }
  get childNodes(): (FakeEl | FakeText)[] { return this.nodes; }
  get parentElement(): FakeEl | null { return this.parent; }

  private matchOne(selector: string): boolean {
    if (selector.startsWith('[') && selector.endsWith(']')) return this.attrs.has(selector.slice(1, -1));
    const [tag, ...classes] = selector.split('.');
    if (tag && tag.toUpperCase() !== this.tagName) return false;
    return classes.every((name) => this.classes.has(name));
  }
  matches(selector: string): boolean { return selector.split(',').some((part) => this.matchOne(part.trim())); }
  querySelectorAll(selector: string): FakeEl[] {
    const scoped = /^:scope > (.+)$/.exec(selector.trim());
    if (scoped) return this.children.filter((child) => child.matches(scoped[1]!));
    const found: FakeEl[] = [];
    const walk = (el: FakeEl) => { for (const child of el.children) { if (child.matches(selector)) found.push(child); walk(child); } };
    walk(this);
    return found;
  }
  contains(other: FakeEl): boolean { for (let el: FakeEl | null = other; el; el = el.parent) if (el === this) return true; return false; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }

  get shown(): boolean { return !this.hidden && !this.attrs.has('data-wall-off'); }
  /** Laid-out height before any zoom. */
  layoutHeight(): number {
    if (!this.shown) return 0;
    if (this.fixed !== null) return this.fixed;
    return this.nodes.length ? this.pad * 2 + this.nodes.reduce((sum, node) => sum + node.layoutHeight(), 0) : this.own;
  }
  private contentHeight(): number { return this.pad * 2 + this.nodes.reduce((sum, node) => sum + node.layoutHeight() * node.zoomOwn(), 0); }
  /** Laid-out width before any zoom: the widest thing inside it (0 when nothing is wider than its box). */
  layoutWidth(): number {
    if (!this.shown) return 0;
    return Math.max(this.ownWidth, ...this.children.map((child) => child.layoutWidth() * child.zoomOwn()));
  }
  zoomOwn(): number { return this.style.zoom ? Number(this.style.zoom) : 1; }
  /** The zoom this box is drawn at: its own and every ancestor's. */
  zoomed(): number { let z = 1; for (let el: FakeEl | null = this; el; el = el.parent) z *= el.zoomOwn(); return z; }
  /** Where the box is drawn, from the root: layout, every zoom, and every translate (its own scaled by its own zoom). */
  private drawnAt(): { top: number; left: number } {
    const parent = this.parent;
    const own = this.style.shift();
    if (!parent) return { top: own.y, left: own.x };
    const at = parent.drawnAt();
    let flow = parent.pad;
    for (const sibling of parent.nodes) { if (sibling === this) break; flow += sibling.layoutHeight() * sibling.zoomOwn(); }
    const z = parent.zoomed();
    return { top: at.top + flow * z + own.y * this.zoomed(), left: at.left + own.x * this.zoomed() };
  }
  getBoundingClientRect() {
    const { top, left } = this.drawnAt();
    const height = this.layoutHeight() * this.zoomed();
    const width = (this.layoutWidth() || this.width) * this.zoomed();
    return { top, bottom: top + height, height, left, right: left + width, width };
  }
  get clientHeight() { return this.fixed ?? this.layoutHeight(); }
  get offsetHeight() { return this.clientHeight; }
  get scrollHeight() { return Math.max(this.clientHeight, this.contentHeight()); }
  get clientWidth() { return this.width; }
  get scrollWidth() { return Math.max(this.width, ...this.children.map((child) => child.layoutWidth() * child.zoomOwn())); }
}

/**
 * Of `el`, the bands drawn inside `box` on the page shown, in el's own pixels:
 * [start, end] along one axis, or none when it is not drawn or not in the box.
 */
function seenIn(box: FakeEl, el: FakeEl, axis: 'y' | 'x'): [number, number] | null {
  if (!drawn(el)) return null;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  const [from, to, lo, hi] = axis === 'y'
    ? [r.top, r.bottom, b.top, b.top + box.clientHeight]
    : [r.left, r.right, b.left, b.left + box.clientWidth];
  const start = Math.max(from, lo), end = Math.min(to, hi);
  if (end - start <= 0) return null;
  const scale = (to - from) / (axis === 'y' ? el.layoutHeight() : (el.layoutWidth() || el.width));
  return [(start - from) / scale, (end - from) / scale];
}

/** True when the bands together cover [0, length] (to the pixel). */
function covers(bands: [number, number][], length: number): boolean {
  let reach = 0;
  for (const [start, end] of [...bands].sort((a, b) => a[0] - b[0])) {
    if (start > reach + 1) return false;
    reach = Math.max(reach, end);
  }
  return reach >= length - 1;
}

function withStyleStub<T>(run: () => T): T {
  const saved = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (() => ({ paddingTop: '0', paddingBottom: '0', maxHeight: 'none' })) as never;
  try { return run(); } finally { globalThis.getComputedStyle = saved; }
}

// ── THE DAY's house list: a grocery list far too long for its pane ───────────

/** A pane 700 px tall holding a grocery section of `rows` rows and the post. */
function houseList(rows: number) {
  const view = new FakeEl({ cls: 'wall-pane-view' });
  view.fixed = 700;
  const inner = view.append(new FakeEl({ cls: 'wall-pane-inner' }));
  const grocery = inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [{
    tag: 'section', cls: 'panel-groceries', kids: [
      { tag: 'p', cls: 'label', h: 40 },
      { cls: 'stack', kids: Array.from({ length: rows }, (_, i) => ({ cls: 'row', attrs: { 'data-n': String(i) }, h: 60 })) },
    ],
  }] }));
  inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [{ tag: 'section', cls: 'ow-panel-post', h: 100 }] }));
  return { view, inner, grocery, rows: grocery.querySelectorAll('.row') };
}

/** Is `el` drawn: it and every ancestor shown. */
function drawn(el: FakeEl): boolean { for (let at: FakeEl | null = el; at; at = at.parent) if (!at.shown) return false; return true; }

describe('ISC-2 a section too tall for its pane at the floor is paged within itself', () => {
  test('every grocery is on some page, every page fits, and no page is drawn under the readable floor', () => {
    withStyleStub(() => {
      const { view, inner, grocery, rows } = houseList(30);
      const layout = layoutPane(view as never, inner as never);
      const seen = new Set<FakeEl>();
      expect(layout.pages.length).toBeGreaterThan(1);
      for (let page = 0; page < layout.pages.length; page++) {
        showPanePage(inner as never, layout, page);
        expect(view.scrollHeight).toBeLessThanOrEqual(view.clientHeight + 1);
        expect(inner.zoomOwn()).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
        for (const row of rows) if (drawn(row)) seen.add(row);
        // A page of the list keeps the list's heading, so a girl knows what she is reading.
        if (drawn(grocery) && rows.some(drawn)) expect(drawn(grocery.querySelectorAll('.label')[0]!)).toBe(true);
      }
      expect(seen.size).toBe(rows.length);
    });
  });

  test('a section that fits at the floor is not split, and a short pane is one page at full size', () => {
    withStyleStub(() => {
      const { view, inner } = houseList(4);
      const layout = layoutPane(view as never, inner as never);
      expect(layout.pages.length).toBe(1);
      showPanePage(inner as never, layout, 0);
      expect(inner.zoomOwn()).toBe(1);
      expect(inner.querySelectorAll('[data-wall-off]')).toHaveLength(0);
    });
  });

  test('a drawing marked whole is never split: it is drawn whole, scaled to its pane', () => {
    withStyleStub(() => {
      const view = new FakeEl({ cls: 'wall-pane-view' });
      view.fixed = 700;
      const inner = view.append(new FakeEl({ cls: 'wall-pane-inner' }));
      inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [{ attrs: { 'data-wall-whole': '' }, kids: [{ h: 600 }, { h: 600 }] }] }));
      const layout = layoutPane(view as never, inner as never);
      expect(layout.pages.length).toBe(1);
      showPanePage(inner as never, layout, 0);
      expect(view.scrollHeight).toBeLessThanOrEqual(view.clientHeight + 1);
      expect(inner.querySelectorAll('[data-wall-off]')).toHaveLength(0);
    });
  });
});

// ── a girl's open list: one task whose steps outgrow her sheet ──────────────

const OPEN_LIST: FitSelectors = { item: '.tasks-entry, .tasks-part', label: '.tasks-part', group: ':scope > section', part: '.tasks-step' };

function sheetWith(steps: number) {
  const box = new FakeEl({ cls: 'tasks-open-sheet' });
  box.fixed = 600;
  const section = box.append(new FakeEl({ tag: 'section' }));
  section.append(new FakeEl({ tag: 'h2', cls: 'tasks-part', h: 40 }));
  section.append(new FakeEl({ cls: 'tasks-entry', kids: [{ cls: 'tasks-row', h: 80 }] }));
  const big = section.append(new FakeEl({ cls: 'tasks-entry', kids: [
    { cls: 'tasks-row', h: 80 },
    { tag: 'details', cls: 'tasks-steps', kids: [{ tag: 'summary', h: 64 }, ...Array.from({ length: steps }, () => ({ tag: 'button', cls: 'tasks-step', h: 64 }))] },
  ] }));
  section.append(new FakeEl({ cls: 'tasks-entry', kids: [{ cls: 'tasks-row', h: 80 }] }));
  return { box, big, steps: big.querySelectorAll('.tasks-step') };
}

describe('ISC-2 a task taller than her sheet is paged by its steps', () => {
  test('every step of the tall task is on some page, each page fits, and the task\'s own row shows with its steps', () => {
    withStyleStub(() => {
      const { box, big, steps } = sheetWith(20);
      const first = layoutFitRows(box as never, OPEN_LIST, 0);
      const seen = new Set<FakeEl>();
      for (let page = 0; page < first.pages.length; page++) {
        layoutFitRows(box as never, OPEN_LIST, page);
        expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
        const shownSteps = steps.filter(drawn);
        for (const step of shownSteps) seen.add(step);
        if (shownSteps.length) expect(drawn(big.querySelectorAll('.tasks-row')[0]!)).toBe(true);
      }
      expect(seen.size).toBe(steps.length);
    });
  });

  test('a list whose tasks all fit pages by whole tasks, as before: no step is ever hidden', () => {
    withStyleStub(() => {
      const { box, steps } = sheetWith(3);
      const first = layoutFitRows(box as never, OPEN_LIST, 0);
      for (let page = 0; page < first.pages.length; page++) {
        layoutFitRows(box as never, OPEN_LIST, page);
        for (const step of steps) if (drawn(step.parent!.parent!)) expect(step.hidden).toBe(false);
      }
    });
  });
});

// ── review read 2 (2026-11-22): nothing indivisible is ever cut off unseen ──

/** A pane `room` px tall with one block holding `kids`. */
function paneOf(room: number, kids: Spec[], blockAttrs: Record<string, string> = {}) {
  const view = new FakeEl({ cls: 'wall-pane-view' });
  view.fixed = room;
  const inner = view.append(new FakeEl({ cls: 'wall-pane-inner' }));
  const block = inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [{ tag: 'section', attrs: blockAttrs, kids }] }));
  return { view, inner, block };
}

/** Every page of the pane in turn: the bands of each target it draws, and the zoom of each page. */
function walkPane(view: FakeEl, inner: FakeEl, targets: FakeEl[], whole = false) {
  const layout = layoutPane(view as never, inner as never, WALL_PANE_MIN_ZOOM, whole);
  const y = targets.map(() => [] as [number, number][]);
  const x = targets.map(() => [] as [number, number][]);
  const zooms: number[] = [];
  for (let page = 0; page < layout.pages.length; page++) {
    showPanePage(inner as never, layout, page);
    zooms.push(inner.zoomOwn());
    targets.forEach((el, i) => {
      const down = seenIn(view, el, 'y'), across = seenIn(view, el, 'x');
      if (down && across) { y[i]!.push(down); x[i]!.push(across); }
    });
  }
  return { pages: layout.pages.length, y, x, zooms };
}

describe('ISC-2 review read 2: a part too big for any page is shown in windows a tap turns, never clipped', () => {
  test('a single indivisible part taller than the pane at the floor: every band of it is on some page, never drawn under the floor', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'p', kids: [words(3000)] }]);
      const leaf = inner.querySelectorAll('p')[0]!;
      const seen = walkPane(view, inner, [leaf]);
      expect(seen.pages).toBeGreaterThan(1);
      expect(covers(seen.y[0]!, leaf.layoutHeight())).toBe(true);
      for (const zoom of seen.zooms) expect(zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
    });
  });

  test('a drawing marked whole that is too tall even at the last zoom: every band of it is on some page', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'p', h: 4000 }], { 'data-wall-whole': '' });
      const leaf = inner.querySelectorAll('p')[0]!;
      const seen = walkPane(view, inner, [leaf], true);
      expect(covers(seen.y[0]!, leaf.own)).toBe(true);
    });
  });

  test('a split section whose one part is too tall alone: that part and every row after it are seen whole', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [
        { tag: 'p', cls: 'label', h: 40 },
        { tag: 'p', cls: 'big', kids: [words(2000)] },
        ...Array.from({ length: 12 }, () => ({ cls: 'row', h: 60 })),
      ]);
      const targets = [inner.querySelectorAll('.big')[0]!, ...inner.querySelectorAll('.row')];
      const seen = walkPane(view, inner, targets);
      targets.forEach((el, i) => expect(covers(seen.y[i]!, el.layoutHeight()), `target ${i}`).toBe(true));
      for (const zoom of seen.zooms) expect(zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
    });
  });

  test('a part wider than the pane even at the floor: every band across it is on some page', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'p', w: 3000, kids: [words(200)] }]);
      const leaf = inner.querySelectorAll('p')[0]!;
      const seen = walkPane(view, inner, [leaf]);
      expect(covers(seen.x[0]!, leaf.ownWidth)).toBe(true);
      for (const zoom of seen.zooms) expect(zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
    });
  });
});

/** A sheet `room` px tall with one task: its row `row` px tall and steps of the given heights. */
function sheetOf(room: number, row: number, steps: number[]) {
  const box = new FakeEl({ cls: 'tasks-open-sheet' });
  box.fixed = room;
  const section = box.append(new FakeEl({ tag: 'section' }));
  const task = section.append(new FakeEl({ cls: 'tasks-entry', kids: [
    { cls: 'tasks-row', h: row },
    ...(steps.length ? [{ tag: 'details', cls: 'tasks-steps', kids: steps.map((h) => ({ tag: 'button', cls: 'tasks-step', h })) }] : []),
  ] }));
  return { box, task, row: task.querySelectorAll('.tasks-row')[0]!, steps: task.querySelectorAll('.tasks-step') };
}

/** Every page of the sheet in turn: the bands of each target it draws. */
function walkSheet(box: FakeEl, targets: FakeEl[], sel: FitSelectors = OPEN_LIST) {
  const first = layoutFitRows(box as never, sel, 0);
  const bands = targets.map(() => [] as [number, number][]);
  for (let page = 0; page < first.pages.length; page++) {
    layoutFitRows(box as never, sel, page);
    targets.forEach((el, i) => { const seen = seenIn(box, el, 'y'); if (seen) bands[i]!.push(seen); });
  }
  return bands;
}

describe('ISC-2 review read 2: a task taller than her sheet with its row and one step is still seen whole', () => {
  test('a task whose own row, with no steps, is taller than the sheet: every band of it is on some page', () => {
    withStyleStub(() => {
      const { box, row } = sheetOf(600, 1500, []);
      expect(covers(walkSheet(box, [row])[0]!, row.own)).toBe(true);
    });
  });

  test('a task with one step: its wrapped row and the step together outgrow the sheet, and both are seen whole', () => {
    withStyleStub(() => {
      const { box, row, steps } = sheetOf(600, 500, [300]);
      const bands = walkSheet(box, [row, ...steps]);
      expect(covers(bands[0]!, row.own)).toBe(true);
      expect(covers(bands[1]!, steps[0]!.own)).toBe(true);
    });
  });

  test('a task with many steps where one step and the repeated row outgrow the sheet: every step and the row are seen whole', () => {
    withStyleStub(() => {
      const { box, row, steps } = sheetOf(600, 400, [100, 300, 100, 100]);
      const bands = walkSheet(box, [row, ...steps]);
      [row, ...steps].forEach((el, i) => expect(covers(bands[i]!, el.own), `target ${i}`).toBe(true));
    });
  });

  test('a card that never pages (her card on the board) says in words when a row goes on below it', () => {
    withStyleStub(() => {
      const box = new FakeEl({ cls: 'tasks-board-items' });
      box.fixed = 300;
      box.append(new FakeEl({ cls: 'tasks-board-row', h: 900 }));
      const sel: FitSelectors = { item: '.tasks-board-row', label: '.label', group: '.group' };
      const layout = layoutFitRows(box as never, sel, 0);
      expect(fitRowsState(layout, 0, sel).more).toBe(true);
      const short = new FakeEl({ cls: 'tasks-board-items' });
      short.fixed = 300;
      short.append(new FakeEl({ cls: 'tasks-board-row', h: 100 }));
      expect(fitRowsState(layoutFitRows(short as never, sel, 0), 0, sel).more).toBe(false);
    });
  });
});

// ── review read 3 (2026-11-22): the window shown, its label and keyboard focus agree ──

describe('ISC-2 review read 3: focus can only land in the window on screen, and nothing scrolls under it', () => {
  /** Buttons every 300 px down one part too tall for any page, so it is shown in windows. */
  const buttons = Array.from({ length: 10 }, (_, i) => [{ h: 236 }, { tag: 'button', attrs: { 'data-n': String(i) }, h: 64 }]).flat();

  /** On every page: no button wholly outside the window can take focus, every one inside can, and each is reachable on some page. */
  function checkFence(box: FakeEl, pages: number, show: (page: number) => void) {
    const all = box.querySelectorAll('button');
    expect(pages).toBeGreaterThan(1);
    const reachable = new Set<FakeEl>();
    for (let page = 0; page < pages; page++) {
      show(page);
      for (const button of all) {
        const inWindow = seenIn(box, button, 'y') !== null;
        expect(button.hasAttribute('inert'), `page ${page}, button ${button.attrs.get('data-n')}`).toBe(!inWindow);
        if (inWindow) reachable.add(button);
      }
    }
    expect(reachable.size).toBe(all.length);
  }

  test('a pane shown in windows: a control below the window is not in the tab order until its window is shown', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ attrs: { 'data-wall-whole': '' }, kids: [{ kids: buttons }, { kids: buttons }] }]);
      const layout = layoutPane(view as never, inner as never);
      checkFence(view, layout.pages.length, (page) => { showPanePage(inner as never, layout, page); fenceToWindow(view as never); });
    });
  });

  test('her open list shown in windows: a step below the window is not in the tab order until its window is shown', () => {
    withStyleStub(() => {
      const box = new FakeEl({ cls: 'tasks-open-sheet' });
      box.fixed = 600;
      box.append(new FakeEl({ tag: 'section', kids: [{ cls: 'tasks-entry', kids: [{ cls: 'tasks-row', kids: buttons }] }] }));
      const first = layoutFitRows(box as never, OPEN_LIST, 0);
      checkFence(box, first.pages.length, (page) => { layoutFitRows(box as never, OPEN_LIST, page); });
    });
  });

  test('a pane, her sheet, her card and every box around them clip without being a scroll container, so focus never scrolls them', () => {
    const css = readFileSync(new URL('../client/src/wall/wall-views.css', import.meta.url), 'utf8');
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf('}', at));
    };
    for (const selector of [
      '.wall-pane', '.wall-pane-view',
      '.tasks-wall-hosted .tasks-board-items',
      '.tasks-wall-hosted .tasks-overlay:has(.tasks-open)',
      '.tasks-wall-hosted .tasks-wall-work:has(> .tasks-open)',
      '.tasks-wall-hosted .tasks-open-sheet',
    ]) {
      expect(rule(selector), selector).toContain('overflow: clip;');
      expect(rule(selector), selector).not.toContain('overflow: hidden');
    }
  });
});

// ── ISC-194: a paged pane keeps its page while its door's tab is hidden ─────

describe('ISC-194 a paged pane keeps its page when its tab is left and returned to', () => {
  test('page two of a long house list, the tab hidden and shown again: the pane keeps its page and its drawing', () => {
    withStyleStub(() => {
      const { view, inner, rows } = houseList(30);
      const turned = fitPane(view as never, inner as never, 1);
      expect(turned?.pages).toBeGreaterThan(2);
      expect(turned?.page).toBe(1);
      const onPageTwo = rows.filter(drawn);
      // The tab is left: its body is hidden, so the pane measures nothing, and the wall re-renders under it.
      view.fixed = 0;
      view.width = 0;
      expect(fitPane(view as never, inner as never, 1)).toBeNull();
      expect(rows.filter(drawn)).toEqual(onPageTwo);
      // The tab is shown again: the same page.
      view.fixed = 700;
      view.width = 800;
      expect(fitPane(view as never, inner as never, 1)).toEqual({ pages: turned!.pages, page: 1 });
      expect(rows.filter(drawn)).toEqual(onPageTwo);
    });
  });
});

// ── ISC-195: a task opened to its steps stays on the page the child used ─────

describe('ISC-195 a long task opened to its steps stays on its page with its section heading', () => {
  /** Her sheet, 600 px tall: the Morning heading, `before` short tasks, then one task opened to 30 steps. */
  function morningWith(before: number) {
    const box = new FakeEl({ cls: 'tasks-open-sheet' });
    box.fixed = 600;
    const section = box.append(new FakeEl({ tag: 'section' }));
    const heading = section.append(new FakeEl({ tag: 'h2', cls: 'tasks-part', h: 40 }));
    for (let i = 0; i < before; i++) section.append(new FakeEl({ cls: 'tasks-entry', kids: [{ cls: 'tasks-row', h: 80 }] }));
    const task = section.append(new FakeEl({ cls: 'tasks-entry', kids: [
      { cls: 'tasks-row', h: 80 },
      { tag: 'details', cls: 'tasks-steps', kids: [{ tag: 'summary', h: 64 }, ...Array.from({ length: 30 }, () => ({ tag: 'button', cls: 'tasks-step', h: 64 }))] },
    ] }));
    return { box, heading, row: task.querySelectorAll('.tasks-row')[0]!, toggle: task.querySelectorAll('summary')[0]!, steps: task.querySelectorAll('.tasks-step') };
  }

  /** Drawn and wholly inside the box on the page shown. */
  const inView = (box: FakeEl, el: FakeEl) => { const band = seenIn(box, el, 'y'); return band !== null && covers([band], el.layoutHeight()); };

  for (const before of [0, 2]) {
    test(`long task opened after ${before} other tasks: heading, task and its Steps control stay on the page in view, and every step is on some page`, () => {
      withStyleStub(() => {
        const { box, heading, row, toggle, steps } = morningWith(before);
        const layout = layoutFitRows(box as never, OPEN_LIST, 0);
        // The page she was on, page one: the heading, the task and its Steps control, whole, and the page fits.
        expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
        expect(inView(box, heading)).toBe(true);
        expect(inView(box, row)).toBe(true);
        expect(inView(box, toggle)).toBe(true);
        const seen = new Set<FakeEl>(steps.filter(drawn));
        for (let page = 1; page < layout.pages.length; page++) {
          layoutFitRows(box as never, OPEN_LIST, page);
          expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
          const shown = steps.filter(drawn);
          for (const step of shown) seen.add(step);
          if (shown.length) expect(inView(box, row)).toBe(true);
        }
        expect(seen.size).toBe(steps.length);
      });
    });
  }
});

// ── review reads of 451496e0 and f7ee2b01: a heading never stands alone, and no row loses its heading ──

describe('ISC-2 a section heading is never alone on a page, and no row is shown without its heading', () => {
  const item = (top: number, height: number, label = false) => ({ top, bottom: top + height, label });

  test('the arithmetic: a heading that fits but not with its first task shares one page with it', () => {
    // heading, a task too tall to sit beside it, then a second section
    const pages = fitRows.pageBreaks([item(0, 40, true), item(40, 580), item(620, 40, true), item(660, 80)], 600);
    expect(pages[0]).toEqual([0, 1]);
    expect(pages.flat().filter((k) => k !== 0 && k !== 2)).toEqual([1, 3]);
  });

  test('a row\'s headings are the last run before it held by its own groups: a part without a heading of its own is not given the part before it', () => {
    const at = (label: boolean, groups: number[]) => ({ top: 0, bottom: 0, label, groups });
    // Done today (group 0) · Morning (groups 0, 1) · a Morning row · a row of a part shown above (groups 0, 2)
    const heads = fitRows.headingsOf([at(true, [0]), at(true, [0, 1]), at(false, [0, 1]), at(false, [0, 2])]);
    expect(heads).toEqual([[], [], [0, 1], [0]]);
  });

  test('the arithmetic: a page that goes on inside a section opens with that section\'s heading again', () => {
    const rows = [item(0, 40, true), ...Array.from({ length: 12 }, (_, i) => item(40 + i * 80, 80))];
    const pages = fitRows.pageBreaks(rows, 600);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(page[0]).toBe(0);
    expect(pages.flatMap((page) => page.filter((k) => k !== 0))).toEqual(rows.slice(1).map((_, i) => i + 1));
  });

  /** Her sheet, 600 px tall, with the sections given: each a heading 40 px tall and its tasks' row heights. */
  function sheetOfSections(sections: { pad?: number; rows: number[] }[]) {
    const box = new FakeEl({ cls: 'tasks-open-sheet' });
    box.fixed = 600;
    const made = sections.map(({ pad, rows }) => {
      const section = box.append(new FakeEl({ tag: 'section', pad }));
      const heading = section.append(new FakeEl({ tag: 'h2', cls: 'tasks-part', h: 40 }));
      const tasks = rows.map((h) => section.append(new FakeEl({ cls: 'tasks-entry', kids: [{ cls: 'tasks-row', h }] })));
      return { heading, tasks };
    });
    return { box, sections: made };
  }

  /** Every page in turn: no heading is drawn without a row of its own section, every row drawn has its heading drawn, and every row is on some page. */
  function walkSections(box: FakeEl, sections: { heading: FakeEl; tasks: FakeEl[] }[]) {
    const first = layoutFitRows(box as never, OPEN_LIST, 0);
    const seen = new Set<FakeEl>();
    for (let page = 0; page < first.pages.length; page++) {
      layoutFitRows(box as never, OPEN_LIST, page);
      for (const { heading, tasks } of sections) {
        const shown = tasks.filter(drawn);
        for (const task of shown) seen.add(task);
        expect(drawn(heading) && shown.length === 0, `page ${page}: a heading alone`).toBe(false);
        if (shown.length) expect(drawn(heading), `page ${page}: a row without its heading`).toBe(true);
      }
    }
    expect(seen.size).toBe(sections.reduce((sum, { tasks }) => sum + tasks.length, 0));
    return first;
  }

  test('a heading that fits but not with its first task: never a page of the heading alone, never the task without it', () => {
    withStyleStub(() => {
      const { box, sections } = sheetOfSections([{ rows: [80, 80, 80, 80, 80, 80] }, { rows: [580] }]);
      walkSections(box, sections);
    });
  });

  test('a page the arithmetic fits but the real sheet does not (its section\'s padding): the settling never leaves the heading behind', () => {
    withStyleStub(() => {
      const { box, sections } = sheetOfSections([{ rows: [80, 80] }, { pad: 20, rows: [540] }]);
      walkSections(box, sections);
    });
  });

  test('when a heading and its first task cannot share a page at all, they are one page shown in windows, the heading atop the first', () => {
    withStyleStub(() => {
      const { box, sections } = sheetOfSections([{ rows: [900] }]);
      const { heading, tasks } = sections[0]!;
      const layout = walkSections(box, sections);
      expect(layout.pages.length).toBeGreaterThan(1);
      layoutFitRows(box as never, OPEN_LIST, 0);
      const top = seenIn(box, heading, 'y');
      expect(top).toEqual([0, 40]);
      expect(seenIn(box, tasks[0]!.children[0]!, 'y')).not.toBeNull();
    });
  });

  test('a long section paged by whole tasks: every page of it opens with its heading', () => {
    withStyleStub(() => {
      const { box, sections } = sheetOfSections([{ rows: Array.from({ length: 12 }, () => 80) }, { rows: [80, 80] }]);
      const layout = walkSections(box, sections);
      expect(layout.pages.length).toBeGreaterThan(1);
    });
  });

  test('a task paged by its steps keeps its section heading on every page of it', () => {
    withStyleStub(() => {
      const box = new FakeEl({ cls: 'tasks-open-sheet' });
      box.fixed = 600;
      const section = box.append(new FakeEl({ tag: 'section' }));
      const heading = section.append(new FakeEl({ tag: 'h2', cls: 'tasks-part', h: 40 }));
      section.append(new FakeEl({ cls: 'tasks-entry', kids: [
        { cls: 'tasks-row', h: 80 },
        { tag: 'details', cls: 'tasks-steps', kids: [{ tag: 'summary', h: 64 }, ...Array.from({ length: 30 }, () => ({ tag: 'button', cls: 'tasks-step', h: 64 }))] },
      ] }));
      const first = layoutFitRows(box as never, OPEN_LIST, 0);
      expect(first.pages.length).toBeGreaterThan(1);
      for (let page = 0; page < first.pages.length; page++) {
        layoutFitRows(box as never, OPEN_LIST, page);
        expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
        expect(seenIn(box, heading, 'y'), `page ${page}`).toEqual([0, 40]);
      }
    });
  });
});

describe('ISC-2 a heading inside a pane\'s split section never ends a page alone', () => {
  test('a heading that fits but not with the text after it shares a page with it', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [
        { tag: 'p', cls: 'label', kids: [words(40)] },
        ...Array.from({ length: 8 }, () => ({ cls: 'row', h: 60 })),
        { tag: 'h3', kids: [words(40)] },
        { tag: 'p', cls: 'long', kids: [words(760)] },
        { cls: 'row', h: 60 },
      ]);
      const mid = inner.querySelectorAll('h3')[0]!, long = inner.querySelectorAll('.long')[0]!;
      const after = inner.querySelectorAll('.row').at(-1)!;
      const layout = layoutPane(view as never, inner as never);
      let withIt = 0;
      for (let page = 0; page < layout.pages.length; page++) {
        showPanePage(inner as never, layout, page);
        const rest = [...inner.querySelectorAll('.row'), long].filter(drawn);
        // The heading is drawn only over something it heads: the text after it, or the row after that, which sits under it too.
        if (drawn(mid)) expect(drawn(long) || drawn(after), `page ${page}: the heading alone`).toBe(true);
        if (drawn(long)) { expect(drawn(mid), `page ${page}: the text without its heading`).toBe(true); withIt++; }
        expect(rest.length, `page ${page}`).toBeGreaterThan(0);
      }
      expect(withIt).toBeGreaterThan(0);
    });
  });
});

// ── review read of 90435ad0: no type in a pane is set so small that the pane's zoom takes it under 20 px ──

describe('ISC-3 behind the doors: type in a pane is 20 px or more as drawn at the floor zoom', () => {
  test('every fixed font size wall-views.css sets inside a pane, times WALL_PANE_MIN_ZOOM, is 20 px or more', () => {
    const css = readFileSync(new URL('../client/src/wall/wall-views.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // What a pane hosts and zooms: its own rules, and the sections drawn only inside one (the Remembrall's table, the groceries).
    const inPane = /\.wall-pane(?![\w-])|\.wall-remembrall|\.wall-groceries/;
    const sized: { selector: string; px: number }[] = [];
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const px = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(body!)?.[1];
      if (px && inPane.test(selector!)) sized.push({ selector: selector!.trim(), px: Number(px) });
    }
    expect(sized.length).toBeGreaterThan(5);
    for (const { selector, px } of sized) expect(px * WALL_PANE_MIN_ZOOM, selector).toBeGreaterThanOrEqual(20);
  });
});

// ── review of the paged panes (2026-11-22): words keep reading size, every heading a row sits under, words never repeated, new content watched ──

describe('ISC-3 a pane draws nothing that carries words under the readable floor; only a picture may be drawn smaller', () => {
  test('a button whose long label outgrows the pane at the floor is read a window at a time at the floor, never shrunk', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'button', kids: [words(1000, 'A long label on a button')] }]);
      const button = inner.querySelectorAll('button')[0]!;
      const seen = walkPane(view, inner, [button]);
      for (const zoom of seen.zooms) expect(zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
      expect(covers(seen.y[0]!, button.layoutHeight())).toBe(true);
    });
  });

  test('a letter marked whole that carries words (its seal line and postmark) is never drawn under the floor', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'article', attrs: { 'data-wall-whole': '' }, kids: [
        { cls: 'ow-bcast-seal', kids: [words(40, 'To everyone')] },
        { tag: 'svg', h: 900 },
        { cls: 'ow-postmark', kids: [words(40, 'By owl')] },
      ] }]);
      const letter = inner.querySelectorAll('article')[0]!;
      const seen = walkPane(view, inner, [letter]);
      for (const zoom of seen.zooms) expect(zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
      expect(covers(seen.y[0]!, letter.layoutHeight())).toBe(true);
    });
  });

  test('the one exception: a pane that is one drawing shown entire (the whole path) is scaled to fit, its own labels with it, on one page', () => {
    withStyleStub(() => {
      // Measured 2026-11-22 at 1920x1080: the whole-house plan fits only at about 0.575, its labels 6 to 11 px. Held to
      // the floor it would be windows a tap turns, rooms off screen; a new plan that fits is later work, not this rule's.
      const { view, inner } = paneOf(700, [{ cls: 'map-plan', kids: [{ tag: 'svg', h: 900 }, { cls: 'map-room', kids: [words(40, 'Kitchen')] }] }]);
      const plan = inner.querySelectorAll('.map-plan')[0]!;
      const seen = walkPane(view, inner, [plan], true);
      expect(seen.pages).toBe(1);
      expect(seen.zooms[0]!).toBeLessThan(WALL_PANE_MIN_ZOOM);
      expect(covers(seen.y[0]!, plan.layoutHeight())).toBe(true);
    });
  });

  test('a heading over a picture too tall for the pane: the heading keeps reading size, so the page is not shrunk under it', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'p', cls: 'label', kids: [words(40, 'The Pensieve')] }, { tag: 'img', h: 1200 }]);
      const photo = inner.querySelectorAll('img')[0]!;
      const seen = walkPane(view, inner, [photo]);
      for (const zoom of seen.zooms) expect(zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
      expect(covers(seen.y[0]!, photo.own)).toBe(true);
    });
  });

  test('a picture with no words on its page may still be drawn smaller, whole on one page', () => {
    withStyleStub(() => {
      for (const whole of [false, true]) {
        const { view, inner } = paneOf(700, [{ tag: 'img', h: 1200 }]);
        const seen = walkPane(view, inner, [inner.querySelectorAll('img')[0]!], whole);
        expect(seen.pages).toBe(1);
        expect(seen.zooms[0]!).toBeLessThan(WALL_PANE_MIN_ZOOM);
        expect(view.scrollHeight).toBeLessThanOrEqual(view.clientHeight + 1);
      }
    });
  });
});

describe('ISC-2 every page shows every heading its first row sits under, at every depth', () => {
  test('a pane: a subsection paged over two pages keeps the opening title and its own heading, and never shows another subsection\'s heading', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [
        { tag: 'p', cls: 'label', kids: [words(40, 'The house list')] },
        { cls: 'sub', kids: [{ tag: 'h3', kids: [words(40, 'Groceries')] }, ...Array.from({ length: 20 }, () => ({ cls: 'row g', h: 60 }))] },
        { cls: 'sub', kids: [{ tag: 'h3', kids: [words(40, 'The post')] }, ...Array.from({ length: 12 }, () => ({ cls: 'row p', h: 60 }))] },
      ]);
      const title = inner.querySelectorAll('.label')[0]!;
      const [groceries, post] = inner.querySelectorAll('h3') as [FakeEl, FakeEl];
      const rows = inner.querySelectorAll('.row');
      const layout = layoutPane(view as never, inner as never);
      expect(layout.pages.length).toBeGreaterThan(2);
      const seen = new Set<FakeEl>();
      for (let page = 0; page < layout.pages.length; page++) {
        showPanePage(inner as never, layout, page);
        expect(view.scrollHeight, `page ${page}`).toBeLessThanOrEqual(view.clientHeight + 1);
        const shown = rows.filter(drawn);
        for (const row of shown) seen.add(row);
        expect(shown.length, `page ${page}`).toBeGreaterThan(0);
        expect(drawn(title), `page ${page}: the opening title`).toBe(true);
        const ofGroceries = shown.some((row) => row.classes.has('g')), ofPost = shown.some((row) => row.classes.has('p'));
        expect(drawn(groceries), `page ${page}: Groceries`).toBe(ofGroceries);
        expect(drawn(post), `page ${page}: The post`).toBe(ofPost);
      }
      expect(seen.size).toBe(rows.length);
    });
  });

  test('the arithmetic: a row under Done today and Afternoon sits under both, though Morning\'s rows part the two headings', () => {
    const at = (label: boolean, groups: number[]) => ({ top: 0, bottom: 0, label, groups });
    // Done today (group 0) · Morning (0, 1) · a Morning row · Afternoon (0, 2) · two Afternoon rows
    const heads = fitRows.headingsOf([at(true, [0]), at(true, [0, 1]), at(false, [0, 1]), at(true, [0, 2]), at(false, [0, 2]), at(false, [0, 2])]);
    expect(heads).toEqual([[], [], [0, 1], [], [0, 3], [0, 3]]);
    // A later heading of the same section level takes over from an earlier one; two headings in a row both head.
    expect(fitRows.headingsOf([at(true, [0]), at(false, [0]), at(true, [0]), at(true, [0]), at(false, [0])])).toEqual([[], [0], [], [], [2, 3]]);
  });

  test('the arithmetic: a page that opens with a heading opens with the headings above it too', () => {
    const item = (top: number, height: number, label: boolean, groups: number[]) => ({ top, bottom: top + height, label, groups });
    // Done today, Morning and six rows fill the first page; Afternoon opens the second.
    const items = [item(0, 40, true, [0]), item(40, 40, true, [0, 1]), ...Array.from({ length: 6 }, (_, i) => item(80 + i * 80, 80, false, [0, 1])), item(560, 40, true, [0, 2]), ...Array.from({ length: 4 }, (_, i) => item(600 + i * 80, 80, false, [0, 2]))];
    const pages = fitRows.pageBreaks(items, 600);
    const second = pages.find((page) => page.includes(8))!;
    expect(second).toContain(0);
    expect(second).not.toContain(1);
  });

  test('a list: every page of Done today\'s Afternoon keeps Done today above Afternoon', () => {
    withStyleStub(() => {
      const sel: FitSelectors = { item: '.row, .label', label: '.label', group: '.done, .part' };
      const box = new FakeEl({ cls: 'tasks-board-items' });
      box.fixed = 600;
      const done = box.append(new FakeEl({ tag: 'section', cls: 'done' }));
      const top = done.append(new FakeEl({ tag: 'p', cls: 'label', h: 40 }));
      const parts = [4, 14].map((n) => {
        const part = done.append(new FakeEl({ cls: 'part' }));
        const heading = part.append(new FakeEl({ tag: 'p', cls: 'label', h: 40 }));
        return { heading, rows: Array.from({ length: n }, () => part.append(new FakeEl({ cls: 'row', h: 80 }))) };
      });
      const first = layoutFitRows(box as never, sel, 0);
      expect(first.pages.length).toBeGreaterThan(2);
      const seen = new Set<FakeEl>();
      for (let page = 0; page < first.pages.length; page++) {
        layoutFitRows(box as never, sel, page);
        expect(box.scrollHeight, `page ${page}`).toBeLessThanOrEqual(box.clientHeight + 1);
        for (const { heading, rows } of parts) {
          const shown = rows.filter(drawn);
          for (const row of shown) seen.add(row);
          if (shown.length) {
            expect(drawn(top), `page ${page}: Done today`).toBe(true);
            expect(drawn(heading), `page ${page}: its part of the day`).toBe(true);
          }
        }
      }
      expect(seen.size).toBe(18);
    });
  });
});

describe('ISC-2 a part with words of its own is never split so that its words show again on another page', () => {
  test('a long paragraph of plain words with links between them: read once, a window at a time at the floor, its links in their places', () => {
    withStyleStub(() => {
      const { view, inner } = paneOf(700, [{ tag: 'p', kids: [
        words(300), { tag: 'a', h: 60 }, words(300), { tag: 'a', h: 60 }, words(300), { tag: 'a', h: 60 }, words(300),
      ] }]);
      const paragraph = inner.querySelectorAll('p')[0]!;
      const layout = layoutPane(view as never, inner as never);
      const bands: [number, number][] = [];
      let opening = 0;
      for (let page = 0; page < layout.pages.length; page++) {
        showPanePage(inner as never, layout, page);
        expect(inner.zoomOwn(), `page ${page}`).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
        // Nothing of it is taken off a page: what moves is the window.
        expect(inner.querySelectorAll('[data-wall-off]'), `page ${page}`).toHaveLength(0);
        const band = seenIn(view, paragraph, 'y');
        if (band) { bands.push(band); if (band[0] < 1) opening++; }
      }
      expect(covers(bands, paragraph.layoutHeight())).toBe(true);
      // Its first line is read on one page only.
      expect(opening).toBe(1);
    });
  });

  test('a section whose words sit straight in its block, between links (a component drawn as a fragment), is read whole the same way', () => {
    withStyleStub(() => {
      const view = new FakeEl({ cls: 'wall-pane-view' });
      view.fixed = 700;
      const inner = view.append(new FakeEl({ cls: 'wall-pane-inner' }));
      const block = inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [words(400), { tag: 'a', h: 60 }, words(400), { tag: 'a', h: 60 }, words(400)] }));
      const layout = layoutPane(view as never, inner as never);
      const bands: [number, number][] = [];
      let opening = 0;
      for (let page = 0; page < layout.pages.length; page++) {
        showPanePage(inner as never, layout, page);
        expect(inner.zoomOwn(), `page ${page}`).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
        expect(inner.querySelectorAll('[data-wall-off]'), `page ${page}`).toHaveLength(0);
        const band = seenIn(view, block, 'y');
        if (band) { bands.push(band); if (band[0] < 1) opening++; }
      }
      expect(covers(bands, block.layoutHeight())).toBe(true);
      expect(opening).toBe(1);
    });
  });
});

describe('ISC-2 what a pane holds now is what its resize watching sees', () => {
  /** A stand-in ResizeObserver: at each rendering step it tells of every watched box whose size changed. */
  class StandInObserver {
    readonly watched = new Map<FakeEl, string>();
    calls = 0;
    constructor(readonly callback: () => void) {}
    private size(el: FakeEl) { return `${el.clientWidth}x${el.clientHeight}`; }
    observe(el: FakeEl) { this.watched.set(el, this.size(el)); }
    disconnect() { this.watched.clear(); }
    step() {
      const changed = [...this.watched].filter(([el, was]) => this.size(el) !== was);
      for (const [el] of changed) this.watched.set(el, this.size(el));
      if (changed.length) { this.calls++; this.callback(); }
    }
  }

  test('a letter that arrives after the pane is first drawn, and its picture growing as it decodes, re-fits the pane', () => {
    let observer: StandInObserver | null = null;
    const Observer = class extends StandInObserver { constructor(callback: () => void) { super(callback); observer = this; } };
    const view = new FakeEl({ cls: 'wall-pane-view' });
    view.fixed = 700;
    const inner = view.append(new FakeEl({ cls: 'wall-pane-inner' }));
    inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [{ tag: 'section', h: 100 }] }));
    let refits = 0;
    const stop = watchPane(view as never, inner as never, () => { refits++; }, Observer as never);
    // The post brings a letter: a new block, its drawing not decoded yet.
    const letter = inner.append(new FakeEl({ cls: 'wall-pane-block', kids: [{ tag: 'img', h: 0 }] }));
    observer!.step();
    const before = refits;
    letter.children[0]!.own = 900;
    observer!.step();
    expect(refits).toBeGreaterThan(before);
    // The tab shown again: the pane's own box coming back still re-fits it.
    view.fixed = 0;
    observer!.step();
    const hidden = refits;
    view.fixed = 700;
    observer!.step();
    expect(refits).toBeGreaterThan(hidden);
    stop();
    expect(observer!.watched.size).toBe(0);
  });
});
