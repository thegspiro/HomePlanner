/**
 * The wall's page shell (run ISA burrow-wall-command-center): the one panel
 * reader, the host of the three doors, and the order of the stage's layers.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createAnswerOrder } from '../client/src/answer-order.ts';
import type { MapDevice, MapPanelBlock, TasksBoard } from '../client/src/api.ts';
import type { WallDoor, WallPanel, WallViewHostProps } from '../client/src/wall/contract.ts';
import { createPanelReader } from '../client/src/wall/home/reader.ts';
import { TasksCard } from '../client/src/wall/home/TasksCard.tsx';
import { createWallHouseMap } from '../client/src/wall/views/WallHouse.tsx';
import { WallViewHost } from '../client/src/wall/views/WallViewHost.tsx';
import { runWallMedia } from '../client/src/wall/WallPage.tsx';

const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
/** The declarations of the one rule whose whole selector is `selector`, comments dropped. */
function rule(css: string, selector: string): string {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = bare.search(new RegExp(`(^|[}\\s])${escaped}\\s*\\{`));
  expect(at).toBeGreaterThanOrEqual(0);
  const open = bare.indexOf('{', at);
  return bare.slice(open + 1, bare.indexOf('}', open));
}
/** One property's value in a rule's declarations, or null. */
function prop(declarations: string, name: string): string | null {
  return new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+)`).exec(declarations)?.[1]?.trim() ?? null;
}

/** A tasks board with one girl who has done `done` of four. */
function tasksPanel(done: number): WallPanel {
  const items = [0, 1, 2, 3].map((i) => ({ id: `t${i}`, done: i < done })) as unknown as TasksBoard['lists'][number]['items'];
  return { today: '2026-11-22T15:00:00Z', blocks: { tasks: { day: '2026-11-22', current_part: 'morning', lists: [{ id: 'u-eli', name: 'Eli', glyph: '', items }] } } } as unknown as WallPanel;
}
const doneOf = (panel: WallPanel | undefined) => panel?.blocks.tasks?.lists[0]?.items.filter((item) => item.done).length;

describe('ISC-19 saved tick: the read after a save goes out at once', () => {
  test('saved tick: a reload asked while a poll is in flight reads now, shows its answer, and the older poll never replaces it', async () => {
    const answers: ((panel: WallPanel) => void)[] = [];
    const shown: WallPanel[] = [];
    const reader = createPanelReader({
      load: () => new Promise<WallPanel>((resolve) => { answers.push(resolve); }),
      apply: (panel) => { shown.push(panel); },
      now: () => 0,
    });
    // A poll goes out and is still waiting when Eli saves her last task.
    const poll = reader.read();
    await flush();
    expect(answers).toHaveLength(1);
    // The save asks for a read: it goes to the house now, not after the poll.
    const afterSave = reader.read();
    await flush();
    expect(answers).toHaveLength(2);
    answers[1]!(tasksPanel(4));
    await afterSave;
    expect(doneOf(shown.at(-1))).toBe(4);
    // The poll began before the save; its answer lands later and is not shown.
    answers[0]!(tasksPanel(3));
    await poll;
    expect(doneOf(shown.at(-1))).toBe(4);
    expect(shown).toHaveLength(1);
  });
});

describe('ISC-196 command answer: THE HOUSE takes the answer to a command the home board sent', () => {
  const SPEAKER = 'media_player.fixture_kitchen';
  const speaker = (state: string) => ({ entity_id: SPEAKER, kind: 'media', room: 'kitchen', floor: 1, x: 1, y: 1, hero: 0, room_x: null, room_y: null, display_name: 'Kitchen speaker', state }) as MapDevice;
  const block = (state: string) => ({ dogs: { room: null, at: null, mode: 'den' }, spells: [], spellZones: [], roomArt: {}, floors: [], devices: [speaker(state)] }) as unknown as MapPanelBlock;

  test('command answer: Pause on home, THE HOUSE opened before it returns with a Map read in flight, shows paused', async () => {
    // The panel on screen was read at `panelAsked`; THE HOUSE opens from it and its own Map read goes out.
    const panelAsked = createAnswerOrder().ask();
    let state: MapPanelBlock | null = block('playing');
    const reads: ((block: MapPanelBlock) => void)[] = [];
    const house = createWallHouseMap({
      read: () => new Promise<MapPanelBlock>((resolve) => { reads.push(resolve); }),
      setState: (action) => { state = typeof action === 'function' ? action(state) : action; },
      setProblem: () => {},
      setBusy: () => {},
      live: () => true,
    }, panelAsked);
    const inFlight = house.refresh();
    expect(reads).toHaveLength(1);

    // Pause comes back from the house, handed on as the shell hands it: the panel patched at its read's
    // number, and the speaker itself numbered as it arrived.
    // Both are set inside the callbacks below; `null as T` keeps their declared type at every later read.
    let handed = null as WallViewHostProps['houseAnswer'];
    let patched = null as MapPanelBlock | null;
    await runWallMedia({
      command: async () => ({ ok: true, entity: speaker('paused') }),
      accepted: () => {},
      showEntity: (entity) => { patched = block(entity.state); handed = { device: entity, at: createAnswerOrder().ask() }; },
      setBusy: () => {},
      setProblem: () => {},
      reload: async () => {},
    });
    // The patched panel carries its read's number, older than THE HOUSE's own read, so it is refused: that alone left Playing.
    house.fromPanel(patched!, panelAsked);
    expect(state!.devices[0]!.state).toBe('playing');
    house.answered(handed!.device, handed!.at);
    expect(state!.devices[0]!.state).toBe('paused');

    // The Map read asked before the answer lands later with the house as it was: it is not shown.
    reads[0]!(block('playing'));
    await inFlight;
    expect(state!.devices[0]!.state).toBe('paused');
    // A read asked after the answer is newer, and is shown.
    house.fromPanel(block('playing'), createAnswerOrder().ask());
    expect(state!.devices[0]!.state).toBe('playing');
  });

  test('command answer: the shell numbers the answer as it arrives and hands it to the door host, and THE HOUSE takes it', () => {
    const page = source('client/src/wall/WallPage.tsx');
    expect(page).toMatch(/setHouseAnswer\(\{ device: entity, at: [a-zA-Z]+\.ask\(\) \}\)/);
    expect(page).toContain('houseAnswer={houseAnswer}');
    expect(source('client/src/wall/views/WallViewHost.tsx')).toContain('answer={houseAnswer}');
    expect(source('client/src/wall/views/WallHouse.tsx')).toContain('map.answered(answer.device, answer.at)');
  });
});

describe('ISC-197 cold start: a door opened before the house has answered', () => {
  const host = (view: WallDoor, panel: WallPanel | null) =>
    renderToStaticMarkup(createElement(WallViewHost, { view, panel, reload: async () => {}, onHome: () => {}, focusPerson: null }));
  // What each door draws of its own once it is open: THE DAY's Month page and
  // THE HOUSE's Map read the house themselves; FAMILY's pages are its own.
  const OWN: Record<WallDoor, string> = { day: 'wall-month-body', family: 'wall-family', house: 'wall-house' };

  test('cold start: with no panel yet, every door opens its own screen and starts its own reads, never a loading line', () => {
    for (const view of ['day', 'family', 'house'] as const) {
      const html = host(view, null);
      expect(html).not.toContain('Reading the house');
      expect(html).toContain(OWN[view]);
    }
  });

  test('cold start: when the first panel arrives the same door shows it', () => {
    const html = host('family', tasksPanel(2));
    expect(html).toContain('Eli');
    expect(html).not.toContain('No task lists are on the wall today');
  });
});

describe('ISC-198 layers: nothing inside a door paints above Pat or a done card', () => {
  const zOf = (declarations: string): number | null => {
    const z = /z-index:\s*(-?\d+)/.exec(declarations);
    return z ? Number(z[1]) : null;
  };

  test('layers: the door host is its own stacking context with no z-index, under Pat (50) and the done card (120)', () => {
    const host = rule(source('client/src/wall/wall-views.css'), '.wall-view');
    // Layout or paint containment, or isolation, makes the host a stacking context: whatever z-index a screen
    // inside it uses is ordered inside the host, and the host paints at the stage's level 0.
    expect(host).toMatch(/\bcontain:\s*(layout|paint|strict|content)\b|\bisolation:\s*isolate\b/);
    expect(zOf(host)).toBeNull();
    expect(zOf(rule(source('client/src/wall/wall-pat.css'), '.wall-pat'))).toBe(50);
    expect(zOf(rule(source('client/src/wall/wall-timers.css'), '.wall-timer-done'))).toBe(120);
    // The timers' layer makes no stacking context of its own, so the done card's 120 counts on the stage.
    expect(zOf(rule(source('client/src/wall/wall-timers.css'), '.wall-timers'))).toBeNull();
  });

  test('layers: the hosted screens really reach above Pat, so the host is what keeps them under her', () => {
    // The Burrow's own screens a door hosts are styled in client/src/*.css; the highest stacking number there.
    const sheets = readdirSync(join(ROOT, 'client/src')).filter((name) => name.endsWith('.css'));
    expect(sheets.length).toBeGreaterThan(10);
    const numbers = sheets.flatMap((name) => [...source(`client/src/${name}`).matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1])));
    expect(Math.max(...numbers)).toBeGreaterThanOrEqual(100);
    expect(source('client/src/tasks.css')).toMatch(/\.tasks-overlay \{[^}]*z-index: 100;/);
  });

  test('layers: Pat and the timers are drawn on the stage after the door host, never inside it', () => {
    const page = source('client/src/wall/WallPage.tsx');
    const stage = page.slice(page.indexOf('data-wall="stage"'));
    const host = stage.indexOf('<WallViewHost');
    const pat = stage.indexOf('<PatLayer />');
    expect(host).toBeGreaterThan(0);
    expect(pat).toBeGreaterThan(host);
    expect(stage.indexOf('<TimersLayer')).toBeGreaterThan(pat);
    // The host closes itself (it has no closing tag and no children), so every layer written after it on the
    // stage, the memories viewer's and then Pat's and the timers', is its sibling and paints over it.
    expect(stage).not.toContain('</WallViewHost>');
    expect(stage.slice(host, pat)).toContain('/>');
  });
});

describe('ISC-17 tasks card: every roster up to twelve lists fits the home card', () => {
  const DENSE = '.wall-tasks:is([data-rows="3"], [data-rows="4"])';
  const n = (value: string | null): number => {
    expect(value).not.toBeNull();
    return parseFloat(value!);
  };

  test('tasks card: seven to twelve lists sit in three rows inside the card, names at 32 px, from the stylesheet\'s own numbers', () => {
    const css = source('client/src/wall/wall.css');
    const card = rule(css, '.wall-tasks');
    const [padY, padX] = prop(rule(css, '.wall-card'), 'padding')!.split(/\s+/).map(parseFloat) as [number, number];
    const contentHeight = n(prop(card, 'height')) - 2 * padY;
    const contentWidth = n(prop(card, 'width')) - 2 * padX;
    // The label's line: its larger type (the part of the day) at the label's line height.
    const labelLineHeight = parseFloat(/\/([\d.]+)/.exec(prop(rule(css, '.wall-label'), 'font')!)![1]!);
    const label = n(prop(rule(css, '.wall-label em'), 'font-size')) * labelLineHeight;
    const girls = rule(css, `${DENSE} .wall-girls`);
    const [rowGap, columnGap] = prop(girls, 'gap')!.split(/\s+/).map(parseFloat) as [number, number];
    const ring = rule(css, `${DENSE} .wall-ring`);
    const name = n(prop(rule(css, `${DENSE} .wall-girl b`), 'font-size'));
    const count = rule(css, `${DENSE} .wall-girl-count`);
    const girl = n(prop(ring, 'height')) + n(prop(ring, 'margin-bottom'))
      + name * n(prop(rule(css, '.wall-girl b'), 'line-height'))
      + n(prop(count, 'font-size')) * n(prop(count, 'line-height'));
    const foot = rule(css, '.wall-tasks-foot');
    const footHeight = n(prop(foot, 'margin-top')) + n(prop(foot, 'padding-top')) + n(prop(foot, 'border-top'))
      + n(prop(foot, 'font-size')) * n(prop(rule(css, `${DENSE} .wall-tasks-foot`), 'line-height'));
    const rows = 3;
    expect(label + n(prop(girls, 'margin-top')) + rows * girl + (rows - 1) * rowGap + footHeight).toBeLessThanOrEqual(contentHeight);
    // ISC-3: a child's name at 32 px or more, no text under 20 px; ISC-4: a ring's button at least 64 by 64.
    expect(name).toBeGreaterThanOrEqual(32);
    expect(n(prop(count, 'font-size'))).toBeGreaterThanOrEqual(20);
    expect(girl).toBeGreaterThanOrEqual(64);
    // Ten to twelve lists go four across, so they still make three rows, and a ring fits its column.
    expect(prop(rule(css, '.wall-tasks[data-rows="4"] .wall-girls'), 'grid-template-columns')).toBe('repeat(4, minmax(0, 1fr))');
    expect((contentWidth - 3 * columnGap) / 4).toBeGreaterThanOrEqual(n(prop(ring, 'width')));
  });

  test('tasks card: the card names its rows from its lists, so seven to nine read 3 and ten to twelve read 4', () => {
    const rowsFor = (count: number) => {
      const lists = Array.from({ length: count }, (_, i) => ({ id: `u${i}`, name: `Girl ${i}`, glyph: '', items: [] }));
      const html = renderToStaticMarkup(createElement(TasksCard, { board: { day: '2026-11-22', current_part: 'morning', lists } as unknown as TasksBoard, onRing: () => {} }));
      return /data-rows="(\d+)"/.exec(html)?.[1];
    };
    expect([6, 7, 9, 10, 12].map(rowsFor)).toEqual(['2', '3', '3', '4', '4']);
  });
});
