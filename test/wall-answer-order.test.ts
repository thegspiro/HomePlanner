/**
 * The kitchen wall never lets an answer asked for before a newer state was
 * shown replace that newer state, whatever order the answers land in (run ISA
 * burrow-wall-command-center, the review round after the grocery fix
 * 3147a924). Every test holds each request open on a promise the test
 * resolves, so the landing order is the test's, not the network's. No real
 * house control is reached: every command and read here is a fake.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAnswerOrder } from '../client/src/answer-order.ts';
import type { GroceryPanelState, MapDevice, MapPanelBlock, TasksBoard, TasksToday } from '../client/src/api.ts';
import { createWallTaskState } from '../client/src/screens/TasksWall.tsx';
import { startPanelMapPolling } from '../client/src/screens/PanelMap.tsx';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { createPanelReader } from '../client/src/wall/home/reader.ts';
import { createWallGroceryList } from '../client/src/wall/views/WallDay.tsx';
import { createWallHouseMap } from '../client/src/wall/views/WallHouse.tsx';
import { runWallMedia } from '../client/src/wall/WallPage.tsx';

const SPEAKER = 'media_player.starter_kitchen';

function speaker(state: string): MapDevice {
  return {
    entity_id: SPEAKER, kind: 'media', room: 'Kitchen', floor: 1, x: 1, y: 1, hero: 0,
    room_x: null, room_y: null, display_name: 'Kitchen', state,
  } as MapDevice;
}

function panelWith(state: string): WallPanel {
  return { today: '2026-11-21', blocks: { map: { devices: [speaker(state)] } } } as unknown as WallPanel;
}

const speakerOn = (panel: WallPanel | null) => panel?.blocks.map?.devices.find((device) => device.entity_id === SPEAKER)?.state;

const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

/** A panel reader whose every load waits for the test to answer it, and the panel it puts on screen. */
function heldReader() {
  const answers: ((panel: WallPanel) => void)[] = [];
  const shown: WallPanel[] = [];
  const reader = createPanelReader({
    load: () => new Promise<WallPanel>((resolve) => { answers.push(resolve); }),
    apply: (panel) => { shown.push(panel); },
    now: () => 0,
  });
  return { reader, answers, shown, screen: () => shown.at(-1) ?? null };
}

/** The Music card's Play/Pause through the wall page's own flow; the card's patch lands on the same screen. */
function media(rig: ReturnType<typeof heldReader>, answer: () => Promise<unknown>) {
  const problems: string[] = [];
  const done = runWallMedia({
    command: answer as never,
    accepted: rig.reader.mark,
    showEntity: (entity) => {
      const current = rig.screen();
      if (!current?.blocks.map) return;
      rig.shown.push({ ...current, blocks: { ...current.blocks, map: { ...current.blocks.map, devices: current.blocks.map.devices.map((device) => device.entity_id === entity.entity_id ? entity : device) } } });
    },
    setBusy: () => {},
    setProblem: (message) => { problems.push(message); },
    reload: () => rig.reader.read(),
  });
  return { done, problems };
}

describe('the home board Music card (WallPage.tsx)', () => {
  test('a poll that went out while the speaker played never puts Playing back after a Pause the house accepted', async () => {
    const rig = heldReader();
    const first = rig.reader.read();
    rig.answers[0]!(panelWith('playing'));
    await first;
    expect(speakerOn(rig.screen())).toBe('playing');

    // The reviewer's order: a poll captures the speaker while it plays ...
    const poll = rig.reader.read();
    await flush();
    expect(rig.answers).toHaveLength(2);
    // ... Pause is tapped, the house accepts it and the card shows Paused ...
    const pause = media(rig, async () => ({ ok: true, entity: speaker('paused') }));
    await pause.done;
    expect(speakerOn(rig.screen())).toBe('paused');
    // ... then the earlier poll lands with its Playing snapshot.
    rig.answers[1]!(panelWith('playing'));
    await poll;
    expect(speakerOn(rig.screen())).toBe('paused');

    // The read asked after the command is shown, whatever it finds.
    await flush();
    expect(rig.answers).toHaveLength(3);
    const count = rig.shown.length;
    rig.answers[2]!(panelWith('paused'));
    await flush();
    expect(rig.shown).toHaveLength(count + 1);
    expect(speakerOn(rig.screen())).toBe('paused');
  });

  test('an accepted command with no speaker in its answer still keeps an older poll off the card', async () => {
    const rig = heldReader();
    const first = rig.reader.read();
    rig.answers[0]!(panelWith('playing'));
    await first;
    const poll = rig.reader.read();
    await flush();
    await media(rig, async () => ({ ok: true })).done;
    const count = rig.shown.length;
    rig.answers[1]!(panelWith('playing'));
    await poll;
    expect(rig.shown).toHaveLength(count);
    await flush();
    rig.answers[2]!(panelWith('paused'));
    await flush();
    expect(speakerOn(rig.screen())).toBe('paused');
  });

  test('a refused or failed command changes nothing in the house, so a poll already out is still shown', async () => {
    for (const answer of [async () => ({ ok: false, reason: 'busy', message: 'The speaker is busy.' }), async () => { throw new Error('The music would not answer.'); }]) {
      const rig = heldReader();
      const first = rig.reader.read();
      rig.answers[0]!(panelWith('paused'));
      await first;
      const poll = rig.reader.read();
      await flush();
      const run = media(rig, answer);
      await run.done;
      expect(run.problems.at(-1)).toMatch(/busy|would not answer/);
      rig.answers[1]!(panelWith('playing'));
      await poll;
      expect(speakerOn(rig.screen())).toBe('playing');
    }
  });

  test('the reader keeps hearing the house while it holds an old answer back', async () => {
    let at = 100;
    const answers: ((panel: WallPanel) => void)[] = [];
    const reader = createPanelReader({
      load: () => new Promise<WallPanel>((resolve) => { answers.push(resolve); }),
      apply: () => {},
      now: () => at,
    });
    const poll = reader.read();
    await flush();
    reader.mark();
    at = 200;
    answers[0]!(panelWith('playing'));
    await poll;
    expect(reader.heardAt()).toBe(200);
  });
});

const LAMP = 'light.starter_pantry_ceiling';
const HOUSE_SPEAKER = 'media_player.starter_study';

function houseMap(lampState: string, speakerState = 'playing'): MapPanelBlock {
  const device = (entity_id: string, kind: MapDevice['kind'], state: string) => ({
    entity_id, kind, room: 'kitchen', floor: 1, x: 1, y: 1, hero: 0, room_x: null, room_y: null, display_name: entity_id, state,
  }) as MapDevice;
  return {
    dogs: { room: null, at: null, mode: 'den' }, spells: [], spellZones: [], roomArt: {}, floors: [],
    devices: [device(LAMP, 'light', lampState), device(HOUSE_SPEAKER, 'media', speakerState)],
  } as unknown as MapPanelBlock;
}

const lampOn = (state: MapPanelBlock | null) => state?.devices.find((device) => device.entity_id === LAMP)?.state;
const speakerIn = (state: MapPanelBlock | null) => state?.devices.find((device) => device.entity_id === HOUSE_SPEAKER)?.state;

/**
 * THE HOUSE's map controller and its periodic poll, as WallHouse wires them,
 * with every read held until the test answers it and the poll's timer and the
 * page's visibility under the test's hand.
 */
function houseRig(panelAsked: number, start: MapPanelBlock = houseMap('off')) {
  let state: MapPanelBlock | null = start;
  let problem = '';
  const reads: { resolve: (state: MapPanelBlock) => void; reject: (error: Error) => void }[] = [];
  const read = () => new Promise<MapPanelBlock>((resolve, reject) => { reads.push({ resolve, reject }); });
  const setState = (action: MapPanelBlock | null | ((current: MapPanelBlock | null) => MapPanelBlock | null)) => {
    state = typeof action === 'function' ? action(state) : action;
  };
  const setProblem = (action: string | ((current: string) => string)) => {
    problem = typeof action === 'function' ? action(problem) : action;
  };
  const map = createWallHouseMap({ read, setState, setProblem, setBusy: () => {}, live: () => true }, panelAsked);
  let timer: (() => void) | null = null;
  let visible: (() => void) | null = null;
  const stop = startPanelMapPolling({
    visibility: () => 'visible',
    schedule: (run) => { timer = run; return 1; },
    cancel: () => { timer = null; },
    subscribe: (listener) => { visible = listener; return () => {}; },
    order: map.order,
    load: read,
    apply: setState,
    onSuccess: () => setProblem(''),
    onFailure: () => setProblem('The map lost the house.'),
  });
  return {
    map,
    reads,
    stop,
    /** The periodic poll's timer fires. */
    poll: () => { const run = timer; timer = null; run?.(); },
    /** The page becomes visible again while a poll may be out (an overlapping poll). */
    visible: () => visible?.(),
    state: () => state,
    problem: () => problem,
  };
}

/** A number on the page's answer-order count, as the panel reader gives the read it applies. */
const pageMoment = () => createAnswerOrder().ask();

describe('THE HOUSE map (WallHouse.tsx)', () => {
  test('a periodic read that saw the lamp off never turns it back off after the toggle and its refresh showed it on', async () => {
    const house = houseRig(pageMoment());
    house.poll(); // the periodic read captures the lamp while it is off
    expect(house.reads).toHaveLength(1);
    const toggle = house.map.toggle({ device: houseMap('off').devices[0]!, command: async () => ({ ok: true }) });
    expect(lampOn(house.state())).toBe('on'); // the toggle shows its new state at once
    await flush();
    expect(house.reads).toHaveLength(2); // the post-command refresh is out
    house.reads[1]!.resolve(houseMap('on'));
    await toggle;
    expect(lampOn(house.state())).toBe('on');
    house.reads[0]!.resolve(houseMap('off')); // the old periodic answer lands last
    await flush();
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });

  test('a periodic read asked before the tap never undoes the toggle while its command is still out', async () => {
    const house = houseRig(pageMoment());
    house.poll();
    let accept: () => void = () => {};
    const toggle = house.map.toggle({ device: houseMap('off').devices[0]!, command: () => new Promise<void>((resolve) => { accept = resolve; }) });
    house.reads[0]!.resolve(houseMap('off'));
    await flush();
    expect(lampOn(house.state())).toBe('on');
    accept();
    await flush();
    house.reads[1]!.resolve(houseMap('on'));
    await toggle;
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });

  test('a delayed /api/panel answer asked before the toggle never puts the old lamp back; one asked after is shown', async () => {
    const house = houseRig(pageMoment());
    const panelReadAsked = pageMoment(); // a /api/panel read goes out while the lamp is off
    const toggle = house.map.toggle({ device: houseMap('off').devices[0]!, command: async () => ({ ok: true }) });
    await flush();
    house.reads[0]!.resolve(houseMap('on'));
    await toggle;
    house.map.fromPanel(houseMap('off'), panelReadAsked); // ... and lands now
    expect(lampOn(house.state())).toBe('on');
    house.map.fromPanel(houseMap('off'), pageMoment()); // a panel read asked after: the house says off now
    expect(lampOn(house.state())).toBe('off');
    house.stop();
  });

  test('a /api/panel answer asked before the map\'s own newer read never replaces it', async () => {
    const house = houseRig(pageMoment());
    const panelReadAsked = pageMoment();
    const refresh = house.map.refresh();
    house.reads[0]!.resolve(houseMap('on'));
    await refresh;
    house.map.fromPanel(houseMap('off'), panelReadAsked);
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });

  test('a Pause the house accepted is never undone by a periodic read that saw the speaker playing', async () => {
    const house = houseRig(pageMoment(), houseMap('off', 'playing'));
    house.poll();
    const media = house.map.media({ device: houseMap('off').devices[1]!, command: async () => ({ ok: true }) });
    await flush();
    house.reads[1]!.resolve(houseMap('off', 'paused'));
    await media;
    expect(speakerIn(house.state())).toBe('paused');
    house.reads[0]!.resolve(houseMap('off', 'playing'));
    await flush();
    expect(speakerIn(house.state())).toBe('paused');
    house.stop();
  });

  test('two polls that overlap (the page came back into view mid-poll) land in either order and the newer stays', async () => {
    const house = houseRig(pageMoment());
    house.poll();
    house.visible();
    expect(house.reads).toHaveLength(2);
    house.reads[1]!.resolve(houseMap('on'));
    await flush();
    house.reads[0]!.resolve(houseMap('off'));
    await flush();
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });

  test('an older read failing after a newer one answered never says the map lost the house', async () => {
    const house = houseRig(pageMoment());
    house.poll();
    const refresh = house.map.refresh();
    house.reads[1]!.resolve(houseMap('on'));
    await refresh;
    house.reads[0]!.reject(new Error('timed out'));
    await flush();
    expect(house.problem()).toBe('');
    const late = house.map.refresh();
    house.poll();
    house.reads[3]!.resolve(houseMap('on'));
    await flush();
    house.reads[2]!.reject(new Error('timed out'));
    await late;
    expect(house.problem()).toBe('');
    // A read that is still the newest one out does report its failure.
    const last = house.map.refresh();
    house.reads[4]!.reject(new Error('offline'));
    await last;
    expect(house.problem()).toBe('The map lost the house.');
    house.stop();
  });

  test('a refused toggle puts the lamp back, and a read asked before the tap never re-shows the optimistic state', async () => {
    const house = houseRig(pageMoment());
    house.poll();
    const toggle = house.map.toggle({ device: houseMap('off').devices[0]!, command: async () => { throw new Error('The pantry candle refused.'); } });
    await flush();
    expect(lampOn(house.state())).toBe('off');
    expect(house.problem()).toBe('The pantry candle refused.');
    house.reads[0]!.resolve(houseMap('on'));
    await flush();
    expect(lampOn(house.state())).toBe('off');
    house.reads[1]!.resolve(houseMap('off'));
    await toggle;
    expect(lampOn(house.state())).toBe('off');
    expect(house.problem()).toBe('The pantry candle refused.');
    house.stop();
  });
});

test('the wall page hands THE HOUSE when its panel read was asked', () => {
  const page = readFileSync(join(import.meta.dir, '../client/src/wall/WallPage.tsx'), 'utf8');
  const host = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallViewHost.tsx'), 'utf8');
  expect(page).toContain('setBoard({ panel: next, asked });');
  expect(page).toContain('panelAsked={board?.asked ?? 0}');
  expect(host).toContain('<WallHouse panel={panel} panelAsked={panelAsked}');
});

/** A Family board snapshot: Maya's one task, done or not. */
function familyBoard(done: boolean): TasksBoard {
  return { lists: [{ id: 'u-maya', name: 'Maya', glyph: 'C', done: done ? 1 : 0, total: 1 }] } as unknown as TasksBoard;
}
const mayaDone = (board: TasksBoard | undefined) => (board as unknown as { lists: { done: number }[] } | undefined)?.lists[0]?.done;

/** The Family board's controller as TasksWall wires it, every read held until the test answers it. */
function familyRig(panelAsked: number) {
  const reads: { resolve: (board: TasksBoard) => void; reject: (error: Error) => void }[] = [];
  const shown: TasksBoard[] = [];
  const problems: string[] = [];
  const tasks = createWallTaskState<TasksBoard>({
    read: () => new Promise<TasksBoard>((resolve, reject) => { reads.push({ resolve, reject }); }),
    show: (board) => { shown.push(board); },
    problem: (message) => { problems.push(message); },
    live: () => true,
  }, panelAsked);
  return { tasks, reads, shown, problems, screen: () => shown.at(-1) };
}

describe('the Family board (TasksWall.tsx)', () => {
  test('a delayed poll that saw the task unchecked never undoes the tick the post-save panel refresh showed', async () => {
    const family = familyRig(pageMoment());
    const poll = family.tasks.read(); // the board's poll captures the unchecked task, and is slow
    family.tasks.mark(); // Maya ticks it off and the house saves it
    family.tasks.fromPanel(familyBoard(true), pageMoment()); // the post-save panel refresh reaches the board
    expect(mayaDone(family.screen())).toBe(1);
    family.reads[0]!.resolve(familyBoard(false)); // the delayed poll arrives
    await poll;
    expect(mayaDone(family.screen())).toBe(1);
  });

  test('a panel snapshot asked after the poll wins whichever lands first; one asked before it never replaces it', async () => {
    const family = familyRig(pageMoment());
    const poll = family.tasks.read();
    const laterPanel = pageMoment();
    family.tasks.fromPanel(familyBoard(true), laterPanel);
    family.reads[0]!.resolve(familyBoard(false));
    await poll;
    expect(mayaDone(family.screen())).toBe(1);

    const earlierPanel = pageMoment();
    const next = family.tasks.read();
    family.reads[1]!.resolve(familyBoard(false));
    await next;
    expect(mayaDone(family.screen())).toBe(0);
    family.tasks.fromPanel(familyBoard(true), earlierPanel); // asked before the poll that is showing
    expect(mayaDone(family.screen())).toBe(0);
  });

  test('a saved tick keeps every read already out off the board, even with no panel refresh behind it', async () => {
    const family = familyRig(pageMoment());
    const poll = family.tasks.read();
    family.tasks.mark();
    const count = family.shown.length;
    family.reads[0]!.resolve(familyBoard(false));
    await poll;
    expect(family.shown).toHaveLength(count);
    const after = family.tasks.read(); // the next read, asked after the save, is shown
    family.reads[1]!.resolve(familyBoard(true));
    await after;
    expect(mayaDone(family.screen())).toBe(1);
  });

  test('two of the board\'s own reads (the poll and the read when a list closes) land in either order and the newer stays', async () => {
    const family = familyRig(pageMoment());
    const poll = family.tasks.read();
    const closing = family.tasks.read(true);
    family.reads[1]!.resolve(familyBoard(true));
    await closing;
    family.reads[0]!.resolve(familyBoard(false));
    await poll;
    expect(mayaDone(family.screen())).toBe(1);
  });

  test('an older read failing after a newer answer writes no problem; the newest failing does, and a quiet one never does', async () => {
    const family = familyRig(pageMoment());
    const poll = family.tasks.read();
    family.tasks.fromPanel(familyBoard(true), pageMoment());
    family.reads[0]!.reject(new Error('offline'));
    await poll;
    expect(family.problems).toEqual([]);
    const quiet = family.tasks.read(true);
    family.reads[1]!.reject(new Error('offline'));
    await quiet;
    expect(family.problems).toEqual([]);
    const last = family.tasks.read();
    family.reads[2]!.reject(new Error('offline'));
    await last;
    expect(family.problems).toEqual(['offline']);
  });

  test('the wall hands the board the moment its panel read was asked', () => {
    const familyView = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallFamily.tsx'), 'utf8');
    const host = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallViewHost.tsx'), 'utf8');
    const wall = readFileSync(join(import.meta.dir, '../client/src/screens/TasksWall.tsx'), 'utf8');
    expect(host).toContain('<WallFamily panel={panel} panelAsked={panelAsked}');
    expect(familyView).toContain('initialAsked={panelAsked}');
    expect(wall).toContain('tasks.fromPanel(initial,initialAsked)');
    expect(wall).toContain('onMarked={()=>{tasks.mark();');
    // The board's reads all go through the ordered read; nothing else sets the board from a request.
    expect(wall).not.toMatch(/panelTasksToday\(\)\.then/);
  });
});

describe('THE HOUSE and the panel reader number from one page-wide count (review read 3, WallHouse.tsx:56)', () => {
  /** The real panel reader, every load held, recording what it applies and when that read was asked. */
  function panelRig() {
    const answers: ((panel: WallPanel) => void)[] = [];
    const applied: { panel: WallPanel; asked: number }[] = [];
    const reader = createPanelReader({
      load: () => new Promise<WallPanel>((resolve) => { answers.push(resolve); }),
      apply: (panel, asked) => { applied.push({ panel, asked }); },
      now: () => 0,
    });
    return { reader, answers, applied };
  }
  const panelCarrying = (map: MapPanelBlock) => ({ today: '2026-11-21', blocks: { map } }) as unknown as WallPanel;

  test('after the map has polled many times, a panel answer asked later with an updated map is shown', async () => {
    const page = panelRig();
    const opened = page.reader.read();
    page.answers[0]!(panelCarrying(houseMap('off')));
    await opened;
    const house = houseRig(page.applied[0]!.asked);
    // THE HOUSE stays open: its own poll runs far more often than the panel reader.
    for (let i = 0; i < 25; i += 1) {
      house.poll();
      house.reads.at(-1)!.resolve(houseMap('off'));
      await flush();
    }
    expect(lampOn(house.state())).toBe('off');
    // The panel reader's next read, asked after all of those, carries the lamp on.
    const later = page.reader.read();
    page.answers[1]!(panelCarrying(houseMap('on')));
    await later;
    const { panel, asked } = page.applied.at(-1)!;
    house.map.fromPanel(panel.blocks.map, asked);
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });

  test('with the map endpoint failing, a later successful panel answer still puts the map right', async () => {
    const page = panelRig();
    const opened = page.reader.read();
    page.answers[0]!(panelCarrying(houseMap('off')));
    await opened;
    const house = houseRig(page.applied[0]!.asked);
    for (let i = 0; i < 25; i += 1) {
      house.poll();
      house.reads.at(-1)!.reject(new Error('the map endpoint is down'));
      await flush();
    }
    expect(house.problem()).toBe('The map lost the house.');
    const later = page.reader.read();
    page.answers[1]!(panelCarrying(houseMap('on')));
    await later;
    const { panel, asked } = page.applied.at(-1)!;
    house.map.fromPanel(panel.blocks.map, asked);
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });

  test('the one panel answer refused is one asked before the map\'s newest shown read', async () => {
    const page = panelRig();
    const opened = page.reader.read();
    page.answers[0]!(panelCarrying(houseMap('off')));
    await opened;
    const house = houseRig(page.applied[0]!.asked);
    const slow = page.reader.read(); // asked now ...
    house.poll(); // ... then the map asks, and answers first
    house.reads[0]!.resolve(houseMap('on'));
    await flush();
    page.answers[1]!(panelCarrying(houseMap('off')));
    await slow;
    const { panel, asked } = page.applied.at(-1)!;
    house.map.fromPanel(panel.blocks.map, asked);
    expect(lampOn(house.state())).toBe('on');
    house.stop();
  });
});

/** A girl's open list: one task, done or not. */
function openList(done: boolean): TasksToday {
  return { day: '2026-11-21', items: [{ id: 't1', done }] } as unknown as TasksToday;
}
const firstDone = (list: TasksToday | undefined) => (list as unknown as { items: { done: boolean }[] } | undefined)?.items[0]?.done;

/** OpenWallList's list state as TasksWall wires it: the same controller, every read held. */
function openListRig() {
  const reads: { resolve: (list: TasksToday) => void; reject: (error: Error) => void }[] = [];
  const shown: TasksToday[] = [];
  const list = createWallTaskState<TasksToday>({
    read: () => new Promise<TasksToday>((resolve, reject) => { reads.push({ resolve, reject }); }),
    show: (value) => { shown.push(value); },
    problem: () => {},
    live: () => true,
  }, 0);
  return { list, reads, shown, screen: () => shown.at(-1) };
}

describe('a girl\'s open list (OpenWallList, TasksWall.tsx)', () => {
  test('two list reads with no tick between them land in either order, and the older never replaces the newer', async () => {
    const open = openListRig();
    const poll = open.list.read(); // the 30-second poll
    const again = open.list.read(); // the read after a failed save, or the next poll while the first is slow
    open.reads[1]!.resolve(openList(true));
    await again;
    open.reads[0]!.resolve(openList(false));
    await poll;
    expect(firstDone(open.screen())).toBe(true);
  });

  test('a read out when a tick goes out never lands over the box while it saves, nor over the saved list', async () => {
    const open = openListRig();
    const before = open.list.read();
    open.list.mark(); // the tick's write goes out
    open.reads[0]!.resolve(openList(false));
    await before;
    expect(open.shown).toHaveLength(0);
    const during = open.list.read();
    open.list.mark(); // the save lands: the list as saved goes on screen
    open.shown.push(openList(true));
    open.reads[1]!.resolve(openList(false));
    await during;
    expect(firstDone(open.screen())).toBe(true);
  });

  test('the open list reads and writes only through its ordered state', () => {
    const wall = readFileSync(join(import.meta.dir, '../client/src/screens/TasksWall.tsx'), 'utf8');
    const openWallList = /export function OpenWallList[\s\S]*?\n}\n/.exec(wall)?.[0] ?? '';
    expect(openWallList.length).toBeGreaterThan(500);
    expect(openWallList).not.toContain('revision');
    expect(openWallList).toContain("createWallTaskState<TasksToday>({read:()=>requestNow.current<TasksToday>('/list')");
    expect(openWallList).toContain('write:()=>{list.mark();');
    expect(openWallList).toContain('landed:saved=>{if(active.current){list.mark();setToday(saved);');
    expect(openWallList.match(/setToday\(/g)).toHaveLength(1);
  });
});

describe('THE DAY\'s grocery list (WallDay.tsx, ISC-180)', () => {
  const empty = { needs: 0, items: [] } as unknown as GroceryPanelState;
  const eggs = { needs: 1, items: [{ id: 'g1', name: 'Eggs', qty_note: null }] } as unknown as GroceryPanelState;

  /** THE DAY's list with every read held open for the test: the lists it showed and its problem line. */
  function groceryRig(add: () => Promise<unknown> = async () => undefined) {
    const reads: { resolve: (state: GroceryPanelState) => void; reject: (error: Error) => void }[] = [];
    const shown: GroceryPanelState[] = [];
    let problem = '';
    const list = createWallGroceryList({
      read: () => new Promise<GroceryPanelState>((resolve, reject) => { reads.push({ resolve, reject }); }),
      add,
      show: (state) => { shown.push(state); },
      problem: (update) => { problem = update(problem); },
      clear: () => undefined,
      focus: () => undefined,
    });
    return { list, reads, shown, problem: () => problem };
  }

  test('a failed read takes its place in order: an older good answer landing after it neither clears the warning nor is drawn as current', async () => {
    const day = groceryRig();
    const slow = day.list.poll(); // saw the list while it was empty, and is slow
    await flush();
    const next = day.list.poll(); // an item is added elsewhere; the next minute's read fails
    await flush();
    day.reads[1]!.reject(new Error('offline'));
    await next;
    expect(day.problem()).toBe('The grocery list lost the house.');
    day.reads[0]!.resolve(empty); // the older read lands at last
    await slow;
    expect(day.problem()).toBe('The grocery list lost the house.');
    expect(day.shown).not.toContain(empty);
    // A read asked after the failure is newer than it: it is shown and clears the warning.
    const after = day.list.poll();
    await flush();
    day.reads[2]!.resolve(eggs);
    await after;
    expect(day.shown.at(-1)).toBe(eggs);
    expect(day.problem()).toBe('');
  });

  test('a failed read after an add\'s refresh went out: the older refresh landing after it is not drawn as current', async () => {
    const day = groceryRig();
    const add = day.list.add('Lemons'); // the add answers; its refresh goes out and is slow
    await flush();
    const poll = day.list.poll(); // the minute's read goes out after it, and fails
    await flush();
    day.reads[1]!.reject(new Error('offline'));
    await poll;
    day.reads[0]!.resolve(eggs);
    await add;
    expect(day.shown).not.toContain(eggs);
    expect(day.problem()).toBe('The grocery list lost the house.');
  });

  test('the newest good read clears the lost-the-house line whichever path asked for it: an add\'s own read after a poll failed while the add was out', async () => {
    const adds: (() => void)[] = [];
    const day = groceryRig(() => new Promise<void>((resolve) => { adds.push(resolve); }));
    const add = day.list.add('Eggs'); // submitted off the kiosk; the house has not answered the add yet
    await flush();
    const poll = day.list.poll(); // the minute's read goes out while the add waits, and fails
    await flush();
    day.reads[0]!.reject(new Error('offline'));
    await poll;
    expect(day.problem()).toBe('The grocery list lost the house.');
    adds[0]!(); // the house takes the add, and the add's own read goes out after it
    await flush();
    day.reads[1]!.resolve(eggs);
    await add;
    expect(day.shown.at(-1)).toBe(eggs);
    expect(day.problem()).toBe('');
  });
});
