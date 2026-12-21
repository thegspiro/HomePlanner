/**
 * The wall's doors (run ISA burrow-wall-command-center, pass 1, views lane):
 * what THE DAY, FAMILY and THE HOUSE open, the idle return, and Zone Mode's
 * hold on the wall. Timing runs on a fake clock through the pure controller;
 * the views are rendered to markup. What needs a layout engine (fit, the
 * 300 ms paint, the PIN pad's size) is measured in a real browser, not here.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TasksBoard, ZoneModeView } from '../client/src/api.ts';
import { WALL_BLOCK_PLACES, type WallPanel, type WallView } from '../client/src/wall/contract.ts';
import { createWallAutoView, WALL_IDLE_MS, WALL_ZONE_POLL_MS } from '../client/src/wall/views/auto-view.ts';
import { WallViewHost, wallDoorBlocks } from '../client/src/wall/views/WallViewHost.tsx';
import { fitPage, panePageWords, WALL_PANE_LAST_ZOOM, WALL_PANE_MIN_ZOOM, WallFit } from '../client/src/wall/views/WallFit.tsx';
import { fitPageWords, layoutFitRows, moreWords, pageBreaks } from '../client/src/wall/views/fit-rows.ts';
import { focusTarget, TasksWall } from '../client/src/screens/TasksWall.tsx';

const NOOP = () => undefined;

// ── a fake clock ─────────────────────────────────────────────────────────────

function fakeClock(start = Date.parse('2026-11-21T16:00:00.000Z')) {
  let now = start, seq = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, run }); return id; },
    cancel: (id: number) => { timers.delete(id); },
    /** Move time forward, firing every timer due on the way, in order. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

const IDLE: ZoneModeView = { active: false, session: null, last: null, can_control: false } as unknown as ZoneModeView;
const runningAt = (now: number): ZoneModeView => ({
  active: true,
  can_control: false,
  last: null,
  session: { id: 'zone_1', part: 'morning', minutes: 30, started_at: new Date(now).toISOString(), ends_at: new Date(now + 30 * 60_000).toISOString(), now: new Date(now).toISOString(), girls: [], house: {} },
} as unknown as ZoneModeView);

function harness(zone: () => ZoneModeView) {
  const clock = fakeClock();
  const went: WallView[] = [];
  let view: WallView = 'home';
  const auto = createWallAutoView({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
    loadZone: async () => zone(),
    go: (next) => { went.push(next); view = next; auto.update({ view, patActive: false }); },
  });
  const at = (next: WallView, patActive = false) => { view = next; auto.update({ view, patActive }); };
  return { clock, went, auto, at, view: () => view };
}

describe('ISC-31 a door left untouched returns home, never while Pat is active', () => {
  test('idle: 90 s untouched on a door goes home, and a touch starts the count again', async () => {
    const h = harness(() => IDLE);
    await flush();
    h.at('day');
    await h.clock.advance(WALL_IDLE_MS - 1_000);
    expect(h.view()).toBe('day');
    h.auto.touch();
    await h.clock.advance(WALL_IDLE_MS - 1_000);
    expect(h.view()).toBe('day');
    await h.clock.advance(1_000);
    expect(h.view()).toBe('home');
    expect(WALL_IDLE_MS).toBe(90_000);
    h.auto.stop();
  });

  test('idle: while Pat is active the door stays, and her finish starts a fresh 90 s', async () => {
    const h = harness(() => IDLE);
    await flush();
    h.at('house', true);
    await h.clock.advance(5 * WALL_IDLE_MS);
    expect(h.view()).toBe('house');
    h.at('house', false);
    await h.clock.advance(WALL_IDLE_MS - 1);
    expect(h.view()).toBe('house');
    await h.clock.advance(1);
    expect(h.view()).toBe('home');
    h.auto.stop();
  });

  test('idle: the home board itself never counts down', async () => {
    const h = harness(() => IDLE);
    await flush();
    await h.clock.advance(10 * WALL_IDLE_MS);
    expect(h.went).toEqual([]);
    h.auto.stop();
  });
});

describe('ISC-85 Zone Mode takes the wall from any view within 5 s and the idle return leaves it alone', () => {
  for (const from of ['home', 'day', 'house'] as const) {
    test(`zone: a session that starts while the wall shows ${from} puts the scoreboard up within 5 s`, async () => {
      let zone = IDLE;
      const h = harness(() => zone);
      await flush();
      h.at(from);
      await h.clock.advance(30_000);
      expect(h.view()).toBe(from === 'home' ? 'home' : from);
      const started = h.clock.now();
      zone = runningAt(started);
      await h.clock.advance(5_000);
      expect(WALL_ZONE_POLL_MS).toBeLessThan(5_000);
      expect(h.view()).toBe('family');
      expect(h.auto.zoneOn()).toBe(true);
      h.auto.stop();
    });
  }

  test('zone: the idle return never closes the scoreboard, and a tap on Home is taken straight back', async () => {
    let zone = IDLE;
    const h = harness(() => zone);
    await flush();
    zone = runningAt(h.clock.now());
    await h.clock.advance(WALL_ZONE_POLL_MS);
    expect(h.view()).toBe('family');
    await h.clock.advance(10 * WALL_IDLE_MS);
    expect(h.view()).toBe('family');
    h.at('home');
    expect(h.view()).toBe('family');
    h.auto.stop();
  });

  test('zone: when the session and its hold are over the wall goes back to its board', async () => {
    let zone = IDLE;
    const h = harness(() => zone);
    await flush();
    zone = runningAt(h.clock.now());
    await h.clock.advance(WALL_ZONE_POLL_MS);
    expect(h.view()).toBe('family');
    zone = IDLE;
    await h.clock.advance(WALL_ZONE_POLL_MS);
    expect(h.view()).toBe('home');
    h.auto.stop();
  });

  test('zone: with every answer taking 1.2 s, a session that starts just after a read began still takes the wall within 5 s', async () => {
    const clock = fakeClock();
    let zone = IDLE;
    let view = 'day' as WallView;
    let reads = 0;
    let started: number | null = null;
    const slow = () => new Promise<ZoneModeView>((resolve) => {
      reads += 1;
      const seen = zone;
      // The session starts 10 ms after the third read began, so that read misses it.
      if (reads === 3) clock.schedule(() => { started = clock.now(); zone = runningAt(started); }, 10);
      clock.schedule(() => resolve(seen), 1_200);
    });
    const auto = createWallAutoView({
      now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
      loadZone: slow,
      go: (next) => { view = next; auto.update({ view, patActive: false }); },
    });
    auto.update({ view, patActive: false });
    while (started === null) await clock.advance(10);
    await clock.advance(5_000 - (clock.now() - started));
    expect(clock.now() - started).toBe(5_000);
    expect(view).toBe('family');
    auto.stop();
  });

  test('zone: an older answer that lands after a newer one never undoes it', async () => {
    const clock = fakeClock();
    const answers: ((view: ZoneModeView) => void)[] = [];
    let view = 'day' as WallView;
    const auto = createWallAutoView({
      now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
      loadZone: () => new Promise<ZoneModeView>((resolve) => { answers.push(resolve); }),
      go: (next) => { view = next; auto.update({ view, patActive: false }); },
    });
    auto.update({ view, patActive: false });
    await clock.advance(WALL_ZONE_POLL_MS);
    expect(answers).toHaveLength(2);
    // The second read answers first: the session is running.
    answers[1]!(runningAt(clock.now()));
    await flush();
    expect(view).toBe('family');
    // The first read's old answer arrives late and must not hand the wall back.
    answers[0]!(IDLE);
    await flush();
    expect(view).toBe('family');
    expect(auto.zoneOn()).toBe(true);
    auto.stop();
  });

  test('zone: a failed read keeps what the wall last knew', async () => {
    let fail = false;
    const clock = fakeClock();
    let view = 'day' as WallView;
    const auto = createWallAutoView({
      now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
      loadZone: async () => { if (fail) throw new Error('down'); return runningAt(clock.now()); },
      go: (next) => { view = next; auto.update({ view, patActive: false }); },
    });
    auto.update({ view, patActive: false });
    await clock.advance(WALL_ZONE_POLL_MS);
    expect(view).toBe('family');
    fail = true;
    await clock.advance(3 * WALL_ZONE_POLL_MS);
    expect(view).toBe('family');
    auto.stop();
  });
});

// ── the views, rendered ──────────────────────────────────────────────────────

const BOARD: TasksBoard = {
  day: '2026-11-21',
  current_part: 'afternoon',
  lists: [
    { id: 'u-nora', name: 'Nora', glyph: '🦊', items: [{ id: 't1', name: 'Feed the dogs', picture: '🐕', part: 'afternoon', done: false, flame: false, your_turn: false } as never] },
    { id: 'u-eli', name: 'Eli', glyph: '🐢', items: [{ id: 't2', name: 'Make the bed', picture: '🛏️', part: 'afternoon', done: true, flame: false, your_turn: false } as never] },
  ],
};

const PANEL = {
  today: '2026-11-21T16:00:00.000Z',
  season: { name: 'christmas', look: 'fireside' },
  blocks: {
    calendar: { date: '2026-11-21', events: [], pill: { kind: 'free', label: 'Dad', until: null, until_label: null, text: 'Dad is free' }, synced_at: '2026-11-21T15:58:00.000Z', stale: false, feeds: [{ id: 'work', label: 'Dad · work', person: null, kind: 'work', color: null, people: [], state: 'connected', account_email: null, last_synced_at: '2026-11-21T15:58:00.000Z', last_error: null, stale: false }] },
    pensieve: { status: 'ok', asOf: '2026-11-21T06:00:00.000Z', slides: [{ year: 2018, ago: '8 years ago', people: ['Reeds'], place: null, src: '/api/panel/m/pensieve/asset/sample-1/preview' }] },
    devotions: { plan: 'Gospel of John', day: 3, of: 21, display: 'John 3', question: 'Who came by night?', faces: [{ id: 'u-nora', name: 'Nora', glyph: '🦊', read: true }], paused: false },
    grocery: { needs: 2 },
    owlery: { flights: [{ to: 'Leo' }], broadcasts: [] },
    copywork: { assignments: [{ id: 'c1', user_id: 'u-eli', name: 'Eli', glyph: '🐢', reps_done: 1, reps_assigned: 3 }] },
    christmas: { edition: 2026, familyNumber: 4 },
    tasks: BOARD,
    scriptorium: { people: [{ id: 'u-nora', name: 'Nora', glyph: '🦊', due: 3, mastered: 12, studied_today: { reviews: 5, minutes: 4 } }], verse: { reference: 'John 3:16', text: 'For God so loved the world.' } },
    typing: { week: '2026-W47', top: [{ name: 'Nora', gain: 4 }] },
    telly: { now: '2026-11-21T16:00:00.000Z', day: '2026-11-21', playing: [], pool: null, plex: { configured: true, reachable: true }, line: 'Nothing on the Telly.' },
  },
} as unknown as WallPanel;

const render = (view: 'day' | 'family' | 'house', panel: WallPanel | null = PANEL, focusPerson: string | null = null) =>
  renderToStaticMarkup(createElement(WallViewHost, { view, panel, reload: async () => {}, onHome: NOOP, focusPerson }));

/** Render as a page at `/panel<search>`: only the address tells the kitchen kiosk (`?voice=1`) from any other screen. */
function atAddress<T>(search: string, run: () => T): T {
  const scope = globalThis as { window?: unknown };
  const had = 'window' in scope;
  const before = scope.window;
  scope.window = { location: { search } };
  try { return run(); } finally { if (had) scope.window = before; else delete scope.window; }
}

describe('ISC-29 and ISC-30 each door opens a full-stage view with one Home control', () => {
  for (const view of ['day', 'family', 'house'] as const) {
    test(`open: ${view} renders its root at once, before any read`, () => {
      const html = render(view);
      expect(html).toContain(`data-wall-view-root="${view}"`);
      expect(html).toContain(`wall-view wall-view-${view}`);
      // Nothing waits on the network: with no panel yet the door itself still opens (ISC-197).
      const empty = render(view, null);
      expect(empty).toContain(`data-wall-view-root="${view}"`);
      expect(empty).toContain('wall-view-body');
    });

    test(`home: ${view} carries exactly one Home control, a button`, () => {
      for (const html of [render(view), render(view, null)]) {
        const homes = html.match(/<button[^>]*data-wall-home=""[^>]*>/g) ?? [];
        expect(homes).toHaveLength(1);
        expect(homes[0]).toContain('type="button"');
        expect(html).toContain('HOME</span>');
      }
    });
  }
});

describe('ISC-33 THE DAY opens today\'s calendar with the Pensieve\'s photos and the house list', () => {
  test('day: calendar with its who-is-home line, photos, bread, groceries, post, copywork, stickers', () => {
    const html = render('day');
    expect(html).toContain('class="cal-panel"');
    expect(html).toContain('Dad is free');
    expect(html).toContain('class="pv-panel"');
    expect(html).toContain('class="bread-panel"');
    expect(html).toContain('Groceries · 2 needed');
    expect(html).toContain('An owl is winging its way to Leo');
    expect(html).toContain('The Quill');
  });

  test('day: on the kitchen kiosk (?voice=1), which has no keyboard, the grocery list has no text box', () => {
    const html = atAddress('?voice=1', () => render('day'));
    expect(html).toContain('panel-groceries');
    expect(html).toContain('Groceries · 2 needed');
    expect(html).not.toMatch(/<input|<textarea|<form/);
  });

  test('day: on any other screen that opens /panel the old add box is there', () => {
    for (const search of ['', '?voice=0', '?fixture=busy']) {
      const html = atAddress(search, () => render('day'));
      expect(html, search).toContain('panel-groceries');
      expect(html, search).toMatch(/<form class="row"[^>]*>\s*<input[^>]*name="grocery-item"/);
      expect(html, search).toContain('aria-label="Add a grocery item"');
      expect(html, search).toContain('placeholder="Add an item and press Enter"');
    }
    // With no window at all (this markup render) the screen is not the kiosk either.
    expect(render('day')).toContain('name="grocery-item"');
  });

  test('day: out of the Christmas season the stickers stay off', () => {
    const html = render('day', { ...PANEL, season: { name: 'base' } } as unknown as WallPanel);
    expect(html).not.toContain('data-christmas-wall');
  });
});

describe('ISC-32 FAMILY opens the tasks board for every child, ticking behind her PIN', () => {
  test('family: the full board, every child, a PIN on each face, and the second page', () => {
    const html = render('family');
    expect(html).toContain('aria-label="Tasks board"');
    expect(html).toContain('Open Nora’s list with a PIN');
    expect(html).toContain('Open Eli’s list with a PIN');
    expect(html).toContain('Tap your face, then your PIN, to tick your list.');
    expect(html).toContain('aria-label="The Remembrall"');
    expect(html).toContain('3 <small>due</small>');
    expect(html).toContain('5 · 4 min');
    expect(html).toContain('telly-panel');
    expect(html).toMatch(/data-wall-page="more"/);
  });

  test('family: the page buttons tell the page shown by a word, not colour alone', () => {
    const html = render('family');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-wall-page="tasks"[^>]*><span>Tasks<\/span><small>showing<\/small>/);
    expect(html).toMatch(/aria-pressed="false"[^>]*data-wall-page="more"[^>]*><span>[^<]+<\/span><small>tap to show<\/small>/);
  });
});

describe('ISC-21 a ring tapped on the home board opens her list behind her PIN', () => {
  test('pin: FAMILY opened for a girl shows her PIN pad over the board, at the first paint', () => {
    const html = render('family', PANEL, 'u-eli');
    expect(html).toContain('tasks-pin');
    expect(html).toMatch(/tasks-pin[^]*Eli/);
    // The board under the PIN pad cannot be reached while it is up.
    expect(html).toMatch(/class="tasks-board-base" inert=""/);
    // Her list is not open: that needs her PIN.
    expect(html).not.toContain('tasks-open');
  });

  test('pin: a ring that names nobody on the board opens the board as usual', () => {
    expect(focusTarget(BOARD, 'u-nobody')).toBeNull();
    expect(focusTarget(BOARD, null)).toBeNull();
    expect(focusTarget(null, 'u-eli')).toBeNull();
    expect(focusTarget(BOARD, 'u-eli')).toEqual({ id: 'u-eli', name: 'Eli', glyph: '🐢' });
    const html = render('family', PANEL, 'u-nobody');
    expect(html).not.toContain('tasks-pin');
  });

  test('pin: the same TasksWall without a focus, or on the old page, opens no PIN', () => {
    const plain = renderToStaticMarkup(createElement(TasksWall, { initial: BOARD, compact: true }));
    expect(plain).not.toContain('tasks-pin');
    expect(plain).toContain('tasks-panel-block');
  });
});

describe('ISC-13 each block behind a door is on that door', () => {
  const marks: Record<string, string> = {
    calendar: 'class="cal-panel"', pensieve: 'class="pv-panel"', devotions: 'class="bread-panel"', grocery: 'panel-groceries',
    owlery: 'ow-panel-post', copywork: 'quill-panel', christmas: 'data-christmas-wall', tasks: 'aria-label="Tasks board"',
    scriptorium: 'wall-remembrall', typing: 'typing', telly: 'telly-panel', map: 'map-panel-full',
  };
  test('reachable: every door names its blocks from the contract, and draws each one', () => {
    const doors = ['day', 'family', 'house'] as const;
    let checked = 0;
    for (const [block, places] of Object.entries(WALL_BLOCK_PLACES)) {
      for (const door of doors) {
        if (!places.includes(door)) continue;
        expect(wallDoorBlocks(door)).toContain(block);
        if (block === 'map' || block === 'christmas') continue; // THE HOUSE's map needs a full map block; its own test below.
        expect(render(door), `${block} behind ${door}`).toContain(marks[block]!);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(4);
  });

  test('reachable: THE HOUSE with no map says so in words instead of an empty stage', () => {
    const html = render('house');
    expect(html).toContain('The Map is not on the wall today.');
  });
});

// ── a pane that holds more than fits ─────────────────────────────────────────

const VIEWS_CSS = readFileSync(new URL('../client/src/wall/wall-views.css', import.meta.url), 'utf8');

describe('ISC-2 a pane never scrolls: it zooms to a readable floor, then pages whole blocks', () => {
  /** A stand-in view: content `natural` px tall (and `wide` px wide) at zoom 1, in a `height` px view. */
  function pane(natural: number, height: number, wide = 800) {
    const style: Record<string, string> = {};
    const zoom = () => Number(style.zoom ?? '1') || 1;
    const box = {
      clientHeight: height,
      clientWidth: 800,
      get scrollHeight() { return Math.max(height, Math.ceil(natural * zoom())); },
      get scrollWidth() { return Math.max(800, Math.ceil(wide * zoom())); },
    };
    const inner = {
      style: {
        get zoom() { return style.zoom ?? ''; },
        set zoom(value: string) { style.zoom = value; },
        setProperty: (name: string, value: string) => { style[name] = value; },
        removeProperty: (name: string) => { delete style[name]; return ''; },
      },
    };
    return { box, inner, style };
  }

  test('a pane that fits as it is draws at full size and publishes no zoom', () => {
    const { box, inner, style } = pane(600, 700);
    expect(fitPage(box, inner as never)).toEqual({ zoom: 1, fits: true });
    expect(style.zoom).toBeUndefined();
    expect(style['--wall-pane-zoom']).toBeUndefined();
  });

  test('a little too tall: zoomed just enough, never below the floor, and the zoom is published to its controls', () => {
    const { box, inner, style } = pane(760, 700);
    const fit = fitPage(box, inner as never);
    expect(fit.fits).toBe(true);
    expect(fit.zoom).toBeLessThan(1);
    expect(fit.zoom).toBeGreaterThanOrEqual(WALL_PANE_MIN_ZOOM);
    expect(Math.ceil(760 * fit.zoom)).toBeLessThanOrEqual(700);
    expect(style['--wall-pane-zoom']).toBe(String(fit.zoom));
  });

  test('the floor keeps 24 px type at 20 px or more', () => {
    expect(24 * WALL_PANE_MIN_ZOOM).toBeGreaterThanOrEqual(20);
  });

  test('far too tall: the zoom stops at the floor and says it does not fit, so the pane pages', () => {
    const { box, inner } = pane(2000, 700);
    expect(fitPage(box, inner as never)).toEqual({ zoom: WALL_PANE_MIN_ZOOM, fits: false });
    // A floor of its own: a drawing that has no rows to page by is drawn smaller still, whole.
    expect(fitPage(box, inner as never, WALL_PANE_LAST_ZOOM).fits).toBe(true);
  });

  test('the paging button says which page is up and turns back to the start from the last', () => {
    expect(panePageWords(0, 3)).toBe('More · page 1 of 3');
    expect(panePageWords(1, 3)).toBe('More · page 2 of 3');
    expect(panePageWords(2, 3)).toBe('Back to the start · page 3 of 3');
  });

  test('a pane wraps each section in a block of its own, draws nothing for an empty one, and no paging button until it needs one', () => {
    const html = renderToStaticMarkup(createElement(WallFit, { label: 'The house list', children: [createElement('p', { key: 'a' }, 'milk'), null, createElement('p', { key: 'b' }, 'eggs')] }));
    expect(html).toContain('class="wall-pane-view"');
    expect(html.match(/class="wall-pane-block"/g) ?? []).toHaveLength(2);
    expect(html).not.toContain('data-wall-pane-more');
    expect(VIEWS_CSS).toMatch(/\.wall-pane-block:empty \{ display: none; \}/);
  });

  test('the paging button is a real 72 px control in the on-ground ink, and the view never scrolls under a finger', () => {
    const button = VIEWS_CSS.match(/\.wall-pane-more\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(button).toContain('height: 72px;');
    expect(button).toContain('color: var(--on-bg);');
    expect(button).toContain('background-color: var(--bg);');
    expect(VIEWS_CSS).toMatch(/\.wall-pane-view \{[^}]*overflow: clip;/);
    const source = readFileSync(new URL('../client/src/wall/views/WallFit.tsx', import.meta.url), 'utf8');
    expect(source).toContain('<button type="button" className="wall-pane-more"');
    // Paging is by whole blocks drawn or not drawn, never by scrolling the view.
    expect(source).not.toContain('scrollTop');
  });
});

// ── rows that never scroll: a girl's card and her open list ──────────────────

describe('ISC-2 behind FAMILY: whole rows, the rest counted in words or paged', () => {
  const item = (top: number, height: number, label = false) => ({ top, bottom: top + height, label });

  test('rows split into pages that each fit, every row on exactly one page, in order', () => {
    const rows = Array.from({ length: 10 }, (_, i) => item(i * 50, 46));
    const pages = pageBreaks(rows, 200);
    expect(pages).toEqual([[0, 1, 2, 3], [4, 5, 6, 7], [8, 9]]);
    expect(pages.flat()).toEqual(rows.map((_, i) => i));
    expect(pageBreaks([], 200)).toEqual([[]]);
  });

  test('a heading is never left at the foot of a page: it moves on with its rows', () => {
    // heading, row, row, heading | row, row
    const rows = [item(0, 30, true), item(30, 46), item(76, 46), item(122, 30, true), item(152, 46), item(198, 46)];
    const pages = pageBreaks(rows, 160);
    expect(pages[0]).toEqual([0, 1, 2]);
    expect(pages[1]![0]).toBe(3);
    expect(pages.flat()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test('a row taller than the box still gets a page of its own, never dropped', () => {
    expect(pageBreaks([item(0, 46), item(46, 400), item(446, 46)], 200)).toEqual([[0], [1], [2]]);
  });

  test('the words: to do and done told apart, nothing when every row shows', () => {
    expect(moreWords(12)).toBe('+12 more to do');
    expect(moreWords(12, 3)).toBe('+12 more to do · 3 done');
    expect(moreWords(0, 15)).toBe('+15 done');
    expect(moreWords(0, 0)).toBe('');
    expect(fitPageWords(0, 3)).toBe('More · page 1 of 3');
    expect(fitPageWords(2, 3)).toBe('Back to the start · page 3 of 3');
  });

  /** A stand-in list box: rows stacked top to bottom, the hidden ones taking no room. */
  function list(heights: number[], height: number, labels: number[] = []) {
    const rows = heights.map((h, i) => ({
      hidden: false,
      label: labels.includes(i),
      style: { translate: '' },
      matches(selector: string) { return selector === '.label' ? this.label : selector === '.is-done' ? false : true; },
      getBoundingClientRect() {
        let top = 0;
        for (let k = 0; k < i; k++) if (!rows[k]!.hidden) top += heights[k]!;
        return { top, bottom: top + heights[i]!, height: heights[i]! };
      },
    }));
    const box = {
      clientHeight: height,
      offsetHeight: height,
      get scrollHeight() { return Math.max(height, rows.reduce((sum, row, i) => sum + (row.hidden ? 0 : heights[i]!), 0)); },
      getBoundingClientRect: () => ({ top: 0, bottom: height, height }),
      // Rows only: the stand-in list holds no controls (buttons, links, fenced marks).
      querySelectorAll: (selector: string) => (selector === '.group' || selector.includes('button') || selector.includes('data-wall-fenced') ? [] : rows),
      // The rows are the box's own children, as on the wall; a page moved up into a window moves them.
      children: rows,
    };
    return { box, rows };
  }

  test('the real layout: the page shown fits whole, and turning shows the next rows', () => {
    const saved = globalThis.getComputedStyle;
    globalThis.getComputedStyle = (() => ({ paddingTop: '0', paddingBottom: '0' })) as never;
    try {
      const sel = { item: '.row', label: '.label', group: '.group' };
      const { box, rows } = list([46, 46, 46, 46, 46, 46, 46], 150);
      const first = layoutFitRows(box as never, sel, 0);
      expect(first.pages).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
      expect(rows.map((row) => row.hidden)).toEqual([false, false, false, true, true, true, true]);
      expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight);
      layoutFitRows(box as never, sel, 2);
      expect(rows.map((row) => row.hidden)).toEqual([true, true, true, true, true, true, false]);
    } finally {
      globalThis.getComputedStyle = saved;
    }
  });

  test('on the wall the board counts what it hides; on phones and desks the board is as it was', () => {
    const wall = renderToStaticMarkup(createElement(TasksWall, { initial: BOARD, hosted: true }));
    expect(wall).toMatch(/aria-label="Tasks board" data-wall-fit=""/);
    // Before a measure has run, nothing is hidden yet: the button reads as it always has.
    expect(wall).toContain('Tap my face to open ›');
    const desk = renderToStaticMarkup(createElement(TasksWall, { initial: BOARD }));
    expect(desk).not.toContain('data-wall-fit');
    expect(desk).toMatch(/class="tasks-board-items" tabindex="0"/);
    expect(desk).toContain('Tap my face to open ›');
  });

  test('on the wall no card and no open list scrolls, and the hidden rows really go', () => {
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \[hidden\] \{ display: none !important; \}/);
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-board-items \{ overflow: clip;/);
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-overlay:has\(\.tasks-open\) \{[^}]*overflow: clip;/);
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-wall-work:has\(> \.tasks-open\) \{ max-height: none; overflow: clip;/);
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-open-sheet \{[^}]*max-height: none; overflow: clip;/);
    const source = readFileSync(new URL('../client/src/screens/TasksWall.tsx', import.meta.url), 'utf8');
    expect(source).toContain('data-wall-list-more=""');
    expect(source).toContain('paged={hosted}');
  });

  test('ISC-4 her open list: every box a finger ticks is 64 px, and the paging button 72', () => {
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-open \.tasks-check\.btn,\s*\n\.tasks-wall-hosted \.tasks-open \.tasks-picture \{ width: 64px; height: 64px; \}/);
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-open \.tasks-steps summary \{[^}]*min-height: 64px;/);
    expect(VIEWS_CSS).toMatch(/\.tasks-wall-hosted \.tasks-list-more\.btn \{[^}]*min-height: 72px;/);
  });

  test('ISC-4 behind THE HOUSE: the floor switch and the spells keep 64 px at any zoom', () => {
    const rule = VIEWS_CSS.match(/\.wall-view \.wall-house \.map-floor-switch button,\s*\n\.wall-view \.wall-house \.map-spell-button \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('min-width: calc(64px / var(--wall-pane-zoom, 1));');
    expect(rule).toContain('min-height: calc(64px / var(--wall-pane-zoom, 1));');
  });
});
