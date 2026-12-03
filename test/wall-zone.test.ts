/**
 * Zone Mode on the wall when FAMILY is the door already open (run ISA
 * burrow-wall-command-center ISC-192, ISC-193) and the parents' editor behind
 * FAMILY (ISC-2, pre-read finding #18). Timing runs on a fake clock through
 * the pure controller; what TasksWall draws is rendered to markup; the wiring
 * between them is read from the source, because the views' effects need a
 * browser. The fit itself is measured in real Chrome, not here.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { Children, createElement, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, type TasksBoard, type ZoneModeView } from '../client/src/api.ts';
import type { WallPanel, WallView } from '../client/src/wall/contract.ts';
import { createWallAutoView, WALL_ZONE_POLL_MS, type WallAutoView } from '../client/src/wall/views/auto-view.ts';
import { shareWallZone, WallFamily } from '../client/src/wall/views/WallFamily.tsx';
import { WallViewBar } from '../client/src/wall/views/WallViewBar.tsx';
import { TaskPin } from '../client/src/screens/TaskPin.tsx';
import { OpenWallList, TasksWall, wallAtZoneStart } from '../client/src/screens/TasksWall.tsx';
import { TasksBoardView } from '../client/src/screens/TasksBoard.tsx';
import type { TaskPerson } from '../client/src/tasks-client.ts';
import { ZoneWall } from '../client/src/screens/ZoneWall.tsx';
import { wallLayer, zoneWallScreen } from '../client/src/zone-mode.ts';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function fakeClock(start = Date.parse('2026-11-21T16:00:00.000Z')) {
  let now = start, seq = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, run }); return id; },
    cancel: (id: number) => { timers.delete(id); },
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

const IDLE = { active: false, session: null, last: null, can_control: false } as unknown as ZoneModeView;
const runningAt = (now: number): ZoneModeView => ({
  active: true,
  can_control: false,
  last: null,
  session: {
    id: 'zone_1', part: 'morning', minutes: 30, via: 'home', started_by_name: 'Sam',
    started_at: new Date(now).toISOString(), ends_at: new Date(now + 30 * 60_000).toISOString(), now: new Date(now).toISOString(),
    girls: [], house: {},
  },
} as unknown as ZoneModeView);

const BOARD: TasksBoard = {
  day: '2026-11-21',
  current_part: 'afternoon',
  lists: [
    { id: 'u-nora', name: 'Nora', glyph: '🦊', items: [{ id: 't1', name: 'Feed the dogs', picture: '🐕', part: 'afternoon', done: false, flame: false, your_turn: false } as never] },
  ],
};

describe('ISC-192 zone already open: FAMILY shows the scoreboard within 5 s of the start', () => {
  /** The wall's one reader with FAMILY open, and what FAMILY's scoreboard draws from it. */
  function familyOpen(answerMs: number, zone: () => ZoneModeView) {
    const clock = fakeClock();
    let view: WallView = 'family';
    let told = 0;
    const auto = createWallAutoView({
      now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
      loadZone: () => { const seen = zone(); return new Promise((resolve) => clock.schedule(() => resolve(seen), answerMs)); },
      go: (next) => { view = next; auto.update({ view, patActive: false }); },
    });
    auto.update({ view, patActive: false });
    auto.subscribe(() => { told++; });
    const scoreboard = () => { const r = auto.reading(); return zoneWallScreen(r.view, clock.now() + r.skew).kind; };
    return { clock, auto, scoreboard, view: () => view, told: () => told };
  }

  for (const answerMs of [50, 1_200]) {
    test(`zone already open: a session that starts just after the wall's read, answers taking ${answerMs} ms, reaches FAMILY within 5 s`, async () => {
      let zone = IDLE;
      const h = familyOpen(answerMs, () => zone);
      await h.clock.advance(30_000);
      expect(h.scoreboard()).toBe('normal');
      // The session starts 10 ms after a read went out, so that read answers "nothing running".
      const toNextRead = WALL_ZONE_POLL_MS - (30_000 % WALL_ZONE_POLL_MS);
      await h.clock.advance(toNextRead + 10);
      zone = runningAt(h.clock.now());
      const before = h.told();
      await h.clock.advance(5_000);
      expect(h.scoreboard()).toBe('running');
      expect(h.told()).toBeGreaterThan(before);
      expect(h.view()).toBe('family');
      h.auto.stop();
    });
  }

  test('zone already open: a control answered on the wall is what FAMILY and the takeover both hold, and an older read does not undo it', async () => {
    const clock = fakeClock();
    const answers: Array<(v: ZoneModeView) => void> = [];
    let view: WallView = 'family';
    const auto = createWallAutoView({
      now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
      loadZone: () => new Promise((resolve) => answers.push(resolve)),
      go: (next) => { view = next; auto.update({ view, patActive: false }); },
    });
    auto.update({ view, patActive: false });
    answers[0]!(IDLE);
    await flush();
    await clock.advance(WALL_ZONE_POLL_MS); // a read is out
    auto.accept(runningAt(clock.now())); // Start, answered by the house
    expect(auto.zoneOn()).toBe(true);
    expect(auto.reading().view?.active).toBe(true);
    answers[1]!(IDLE); // the read asked before the start lands after it
    await flush();
    expect(auto.reading().view?.active).toBe(true);
    expect(auto.zoneOn()).toBe(true);
    expect(view).toBe('family');
    auto.stop();
  });

  test('zone already open: a failed read takes its place in order, so a read asked before it that stalled never takes the wall when it lands', async () => {
    const clock = fakeClock();
    const answers: { resolve: (v: ZoneModeView) => void; reject: (e: Error) => void }[] = [];
    let view: WallView = 'home';
    const auto = createWallAutoView({
      now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
      loadZone: () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
      go: (next) => { view = next; auto.update({ view, patActive: false }); },
    });
    auto.update({ view, patActive: false });
    answers[0]!.resolve(IDLE);
    await flush();
    await clock.advance(WALL_ZONE_POLL_MS); // a read goes out while a sprint runs, sees it, and stalls in transit
    const sprintStart = clock.now() - 60_000;
    await clock.advance(WALL_ZONE_POLL_MS); // the sprint has ended; the next read goes out and fails
    answers[2]!.reject(new Error('offline'));
    await flush();
    answers[1]!.resolve(runningAt(sprintStart)); // the stalled read lands at last
    await flush();
    expect(auto.zoneOn()).toBe(false);
    expect(auto.reading().view).toBe(IDLE);
    expect(view).toBe('home');
    // A read asked after the failure is newer than it, and is taken.
    await clock.advance(WALL_ZONE_POLL_MS);
    answers[3]!.resolve(IDLE);
    await flush();
    expect(auto.reading().view).toBe(IDLE);
    expect(view).toBe('home');
    auto.stop();
  });

  test('zone already open: TasksWall on the wall draws the scoreboard from the reading it is handed', () => {
    const reading = { view: runningAt(Date.now()), skew: 0, refresh: () => {}, accept: () => {} };
    const html = renderToStaticMarkup(createElement(TasksWall, { initial: BOARD, hosted: true, zone: reading }));
    expect(html).toContain('aria-label="Zone mode"');
    expect(html).not.toContain('aria-label="Tasks board"');
  });

  test('zone already open: FAMILY hands TasksWall the shell\'s reader, and TasksWall then runs no poll of its own', () => {
    const family = source('client/src/wall/views/WallFamily.tsx');
    const host = source('client/src/wall/views/WallViewHost.tsx');
    const wall = source('client/src/screens/TasksWall.tsx');
    expect(family).toContain('const reader = useWallZone();');
    expect(family).toMatch(/<TasksWall\s+initial=\{blocks\.tasks\}\s+hosted\s+zone=\{reader\}/);
    // The shell's own controller is the one FAMILY's hook reads, and it is taken back when the shell goes.
    expect(host).toContain('shareWallZone(controller);');
    expect(host).toContain('shareWallZone(null);');
    expect(family).toMatch(/useSyncExternalStore\(auto\?\.subscribe/);
    // One reader: TasksWall's own Zone Mode poll is off whenever it is handed one.
    expect(wall).toContain('const own=useZoneMode(api.panelZoneMode,!shared),zone=shared??own;');
  });
});

describe('ISC-193 zone clears: when Zone Mode takes the wall nothing stays open above the scoreboard', () => {
  const at = (s: { chosen: boolean; session: boolean; zoneParent: boolean; parent: boolean }) => ({ s, start: wallAtZoneStart(s) });

  test('zone clears: a PIN pad open at the start closes, and what was typed goes with it', () => {
    const { s, start } = at({ chosen: true, session: false, zoneParent: false, parent: false });
    expect(wallLayer(s)).toBe('pin');
    expect(start).toBe('close');
    // Closing unmounts the pad: its digits live only in it, and a PIN that answers after it is gone opens nothing.
    const pin = source('client/src/screens/TaskPin.tsx');
    expect(pin).toContain("if(!mounted.current){if(response.state==='open')void api.tasksWall('/close',response.wall_session,'DELETE')");
  });

  test('zone clears: a girl\'s open list closes at the start', () => {
    const { s, start } = at({ chosen: true, session: true, zoneParent: false, parent: false });
    expect(wallLayer(s)).toBe('list');
    expect(start).toBe('close');
  });

  test('zone clears: the parents\' editor gives way to the scoreboard\'s own footer, as a start from the wall does', () => {
    const { s, start } = at({ chosen: true, session: true, zoneParent: false, parent: true });
    expect(wallLayer(s)).toBe('list');
    expect(start).toBe('footer');
    expect(wallLayer({ ...s, zoneParent: true })).toBe('footer');
  });

  test('zone clears: the board alone, or a parent already working the footer, is left as it is', () => {
    expect(wallAtZoneStart({ chosen: false, session: false, zoneParent: false, parent: false })).toBe('board');
    expect(wallAtZoneStart({ chosen: true, session: true, zoneParent: true, parent: true })).toBe('board');
  });

  test('zone clears: TasksWall applies it before paint, once, at the moment Zone Mode comes on (the first pass included)', () => {
    const wall = source('client/src/screens/TasksWall.tsx');
    const effect = /const zoneWas=useRef\(false\);[\s\S]*?\},\[zoneOn\]\);/.exec(wall)?.[0] ?? '';
    expect(effect).toContain('useLayoutEffect(');
    expect(effect).toContain('if(!zoneOn||zoneWas.current){zoneWas.current=zoneOn;return;}');
    expect(effect).toContain('wallAtZoneStart({chosen:!!chosen,session:!!session,zoneParent,parent:!!session?.parent})');
    expect(effect).toContain("if(start==='footer'){setZoneParent(true);setEdit(false);}");
    expect(effect).toContain("else if(start==='close')close();");
  });
});

/**
 * TasksWall under a stand-in for React's hooks: its state, refs and effects live
 * here, and each pass runs the layout effects before the passive ones, as React
 * does. It renders TasksWall's own output only (its children are elements, not
 * run), with timers and the page's events stubbed and the board's read and the
 * desk's own Zone Mode read faked. It proves what TasksWall decides to draw; it
 * says nothing about layout or touch. `hookRig` is the same for any component.
 */
function tasksWallRig(props: Parameters<typeof TasksWall>[0], fakes: { board?: () => Promise<TasksBoard>; zone?: () => Promise<ZoneModeView> } = {}) {
  return hookRig(() => TasksWall(props), fakes);
}

function hookRig(component: () => unknown, fakes: { board?: () => Promise<TasksBoard>; zone?: () => Promise<ZoneModeView> } = {}) {
  const internals = (React as unknown as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
  const slots: unknown[] = [];
  const layout: (() => void)[] = [], passive: (() => void)[] = [];
  const cleanups = new Map<number, () => void>();
  let cursor = 0;
  const moved = (at: number, deps?: unknown[]) => { const held = slots[at] as unknown[] | undefined; return !held || !deps || deps.some((d, i) => d !== held[i]); };
  const effect = (queue: (() => void)[]) => (run: () => void | (() => void), deps?: unknown[]) => {
    const at = cursor++;
    if (!moved(at, deps)) return;
    slots[at] = deps;
    queue.push(() => { cleanups.get(at)?.(); const undo = run(); if (undo) cleanups.set(at, undo); else cleanups.delete(at); });
  };
  const hooks = {
    useState(initial: unknown) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[at], (next: unknown) => { slots[at] = typeof next === 'function' ? (next as (v: unknown) => unknown)(slots[at]) : next; }];
    },
    useRef(initial: unknown) { const at = cursor++; if (!(at in slots)) slots[at] = { current: initial }; return slots[at]; },
    useMemo(make: () => unknown, deps: unknown[]) {
      const at = cursor++;
      const held = slots[at] as { deps: unknown[]; value: unknown } | undefined;
      if (!held || deps.some((d, i) => d !== held.deps[i])) slots[at] = { deps, value: make() };
      return (slots[at] as { value: unknown }).value;
    },
    useCallback(fn: unknown, deps: unknown[]) { return hooks.useMemo(() => fn, deps); },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); },
    useEffect: effect(passive),
    useLayoutEffect: effect(layout),
  };
  const saved = { window: globalThis.window, document: globalThis.document, board: api.panelTasksToday, zone: api.panelZoneMode };
  const quiet = { addEventListener: () => {}, removeEventListener: () => {} };
  (globalThis as Record<string, unknown>).window = { ...quiet, setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {} };
  (globalThis as Record<string, unknown>).document = { ...quiet, visibilityState: 'visible' };
  api.panelTasksToday = fakes.board ?? (() => new Promise<TasksBoard>(() => {}));
  api.panelZoneMode = fakes.zone ?? (() => new Promise<ZoneModeView>(() => {}));
  const render = () => {
    cursor = 0;
    const previous = internals.H;
    internals.H = hooks;
    try { return component() as ReactElement; } finally { internals.H = previous; }
  };
  return {
    /** The first render, before any effect: what the very first pass draws. */
    first: render,
    /** Render and run effects until nothing is left to run (a few passes, with the fakes' answers in between). */
    async settle() {
      let tree = render();
      for (let pass = 0; pass < 6; pass++) {
        for (const run of layout.splice(0)) run();
        for (const run of passive.splice(0)) run();
        await flush();
        tree = render();
      }
      return tree;
    },
    close() {
      for (const undo of cleanups.values()) undo();
      (globalThis as Record<string, unknown>).window = saved.window;
      (globalThis as Record<string, unknown>).document = saved.document;
      api.panelTasksToday = saved.board;
      api.panelZoneMode = saved.zone;
    },
  };
}

/** The first element in `node` whose type is `type`, or null. */
function drawn(node: unknown, type: unknown): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  for (const child of Children.toArray((node.props as { children?: React.ReactNode }).children)) { const found = drawn(child, type); if (found) return found; }
  return null;
}

describe('ISC-193 zone at mount: a session already running when FAMILY mounts leaves nothing over the scoreboard', () => {
  const shell = (view: ZoneModeView) => ({ view, skew: 0, refresh: () => {}, accept: () => {} });

  test('zone at mount: a ring tap that opens her PIN pad in the same render a session first shows is closed before the scoreboard is used', async () => {
    const rig = tasksWallRig({ initial: BOARD, hosted: true, zone: shell(runningAt(Date.now())), focusPerson: 'u-nora' });
    try {
      // The first pass opens the pad from the tap, as it always did ...
      expect(drawn(rig.first(), TaskPin)).not.toBeNull();
      // ... and Zone Mode, on at mount, clears it in the layout pass, before paint.
      const tree = await rig.settle();
      expect(drawn(tree, TaskPin)).toBeNull();
      expect(drawn(tree, ZoneWall)).not.toBeNull();
    } finally { rig.close(); }
  });

  test('zone at mount: a ring tap whose girl first appears in a board read that lands during the session opens no PIN pad over it', async () => {
    const rig = tasksWallRig({ hosted: true, zone: shell(runningAt(Date.now())), focusPerson: 'u-nora' }, { board: async () => BOARD });
    try {
      const tree = await rig.settle();
      expect(drawn(tree, TaskPin)).toBeNull();
      expect(drawn(tree, ZoneWall)).not.toBeNull();
    } finally { rig.close(); }
  });

  test('zone at mount: with no session, the ring tap still opens her PIN pad', async () => {
    const rig = tasksWallRig({ initial: BOARD, hosted: true, zone: shell(IDLE), focusPerson: 'u-nora' });
    try {
      const tree = await rig.settle();
      expect((drawn(tree, TaskPin)?.props as { person?: { id: string } } | undefined)?.person?.id).toBe('u-nora');
    } finally { rig.close(); }
  });
});

describe('ISC-192 zone without a board: the wall\'s reader holding a session draws the scoreboard before any board has answered', () => {
  const shell = (view: ZoneModeView) => ({ view, skew: 0, refresh: () => {}, accept: () => {} });
  const foot = (tree: ReactElement) => (drawn(tree, ZoneWall)?.props as { foot: { problem: string; onParent: (p: { id: string; name: string; glyph: string }) => void } }).foot;

  test('no board: on the wall, a running session draws its scoreboard while the board is still being read, and the parents\' PIN says it is waiting', async () => {
    const rig = tasksWallRig({ hosted: true, zone: shell(runningAt(Date.now())) });
    try {
      const tree = await rig.settle();
      expect(drawn(tree, ZoneWall)).not.toBeNull();
      expect(foot(tree).problem).toBe('Parent PINs open once the Tasks board answers.');
      // A parent's face does nothing yet: a parent's PIN opens on a girl's list, which needs the board.
      foot(tree).onParent({ id: 'u-sam', name: 'Sam', glyph: '🌸' });
      expect(drawn(await rig.settle(), TaskPin)).toBeNull();
    } finally { rig.close(); }
  });

  test('no board: once the board answers, the waiting line goes and a parent\'s face opens the PIN pad', async () => {
    const rig = tasksWallRig({ hosted: true, zone: shell(runningAt(Date.now())) }, { board: async () => BOARD });
    try {
      const tree = await rig.settle();
      expect(foot(tree).problem).toBe('');
      foot(tree).onParent({ id: 'u-sam', name: 'Sam', glyph: '🌸' });
      expect(drawn(await rig.settle(), TaskPin)).not.toBeNull();
    } finally { rig.close(); }
  });

  test('no board: FAMILY with no tasks block drops the board when the session ends, and the takeover with it: its bar and pages are back', async () => {
    let reading = { view: runningAt(Date.now()), skew: 0 };
    shareWallZone({ subscribe: () => () => {}, reading: () => reading, poll: async () => {}, accept: () => {} } as unknown as WallAutoView);
    const panel = { today: '2026-11-21T16:00:00.000Z', season: { name: 'base' }, blocks: {} } as unknown as WallPanel;
    const rig = hookRig(() => WallFamily({ panel, reload: async () => {}, onHome: () => {}, focusPerson: null }));
    try {
      let tree = await rig.settle();
      const board = drawn(tree, TasksWall);
      expect(board).not.toBeNull();
      (board!.props as { onZoneScreen: (kind: string) => void }).onZoneScreen('running'); // the board reports its scoreboard, as its layout pass does
      tree = await rig.settle();
      expect((tree.props as { className: string }).className).toBe('wall-family is-zone');
      reading = { view: IDLE, skew: 0 }; // the session ends while the panel still has no tasks block
      tree = await rig.settle();
      expect(drawn(tree, TasksWall)).toBeNull();
      expect((tree.props as { className: string }).className).toBe('wall-family');
      expect(drawn(tree, WallViewBar)).not.toBeNull();
    } finally { rig.close(); shareWallZone(null); }
  });

  test('no board: the desk\'s and the phone\'s board (/panel/tasks, its own Zone Mode read) still says it is opening until its board answers', async () => {
    const rig = tasksWallRig({}, { zone: async () => runningAt(Date.now()) });
    try {
      const tree = await rig.settle();
      expect(drawn(tree, ZoneWall)).toBeNull();
      expect(renderToStaticMarkup(tree)).toBe('<p role="status">Opening the Tasks board…</p>');
    } finally { rig.close(); }
  });
});

describe('a saved tick after the list closed: the board shows it on the wall and at /panel/tasks, whichever read answers first', () => {
  const ticked: TasksBoard = { ...BOARD, lists: [{ ...BOARD.lists[0]!, items: [{ ...BOARD.lists[0]!.items[0]!, done: true }] }] };
  const shownDone = (tree: ReactElement) => (drawn(tree, TasksBoardView)?.props as { board: TasksBoard }).board.lists[0]!.items[0]!.done;
  const shell = { view: IDLE, skew: 0, refresh: () => {}, accept: () => {} };

  for (const where of ['/panel/tasks', 'the wall'] as const) {
    for (const first of ['the close read', 'the read after the save'] as const) {
      test(`saved after close: ${where}, ${first} answering first`, async () => {
        const reads: Array<(board: TasksBoard) => void> = [];
        const props = where === 'the wall' ? { initial: BOARD, hosted: true, zone: shell, onTicked: () => {} } : {};
        const rig = tasksWallRig(props, { board: () => new Promise<TasksBoard>((resolve) => { reads.push(resolve); }) });
        const wallSession = api.tasksWall;
        api.tasksWall = (async () => ({})) as typeof api.tasksWall;
        try {
          let tree = await rig.settle();
          if (where === '/panel/tasks') { reads.shift()!(BOARD); tree = await rig.settle(); }
          expect(reads).toHaveLength(0);
          // Nora opens her list with her PIN and ticks her task; she taps "I'm done for now" before the save answers.
          (drawn(tree, TasksBoardView)!.props as { onFace: (p: TaskPerson) => void }).onFace({ id: 'u-nora', name: 'Nora', glyph: '🦊' });
          tree = await rig.settle();
          (drawn(tree, TaskPin)!.props as { onOpened: (s: { token: string; parent: boolean; user: string }) => void }).onOpened({ token: 'wall-1', parent: false, user: 'u-nora' });
          tree = await rig.settle();
          const list = drawn(tree, OpenWallList)!.props as { onClose: () => void; onMarked: () => void };
          list.onClose();
          expect(reads).toHaveLength(1); // the close read, out
          list.onMarked(); // the save answers while the close read is still out
          const closeRead = reads[0]!, afterSave = reads[1];
          if (first === 'the close read') { closeRead(ticked); await flush(); afterSave?.(ticked); }
          else { afterSave?.(ticked); await flush(); closeRead(BOARD); } // the older read, answering last, holds the board from before
          tree = await rig.settle();
          expect(shownDone(tree)).toBe(true);
        } finally { api.tasksWall = wallSession; rig.close(); }
      });
    }
  }
});

describe('ISC-2 editor fits: the parents\' editor behind FAMILY never scrolls (pre-read #18)', () => {
  const css = source('client/src/wall/wall-views.css');
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('}', at));
  };

  test('editor fits: the overlay and the box round the editor clip instead of scrolling, as her open list does', () => {
    expect(rule('.tasks-wall-hosted .tasks-overlay:has(.tasks-wall-keeper)')).toContain('overflow: clip;');
    expect(rule('.tasks-wall-hosted .tasks-overlay:has(.tasks-wall-keeper)')).toContain('align-items: stretch;');
    const work = rule('.tasks-wall-hosted .tasks-wall-work:has(> .tasks-wall-keeper)');
    expect(work).toContain('max-height: none;');
    expect(work).toContain('overflow: clip;');
    expect(work).toContain('flex-direction: column;');
    expect(rule('.tasks-wall-hosted .tasks-wall-keeper')).toContain('flex: 1 1 auto;');
  });

  test('editor fits: the side-scrolling strips inside the editor (the faces, the two weeks) do not scroll on the wall either', () => {
    const strips = rule('.tasks-wall-keeper .tasks-faces,\n.tasks-wall-keeper .tasks-record-scroll');
    expect(strips).toContain('overflow: visible;');
    // The desk's own rules are where these strips scroll; the wall only overrides them inside its editor.
    expect(source('client/src/tasks.css')).toMatch(/\.tasks-faces \{[^}]*overflow-x: auto;/);
  });

  test('editor fits: what does not fit is paged by the wall\'s own pager, and never drawn smaller', () => {
    const wall = source('client/src/screens/TasksWall.tsx');
    expect(wall).toContain('<WallFit className="tasks-wall-keeper" label="Change family lists" floor={1}><TasksKeeperArea request={request} initialUser={session.user} onLeave={()=>setEdit(false)} wall/></WallFit>');
    // Off the wall the editor is drawn as it always was.
    expect(wall).toContain('hosted?<WallFit');
  });
});
