/**
 * FAMILY on the kitchen wall (run ISA burrow-wall-command-center: ISC-85 for the
 * Zone Mode scoreboard, ISC-3 behind the doors). Words through the real
 * components; the scoreboard's layout is pinned here and its fit is measured in
 * real Chrome (every girl's name and open zones whole, both faces).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskItem, TasksBoard, ZoneModeView } from '../client/src/api.ts';
import { TasksBoardView } from '../client/src/screens/TasksBoard.tsx';
import { TaskStreak } from '../client/src/screens/TaskList.tsx';
import { OpenWallList } from '../client/src/screens/TasksWall.tsx';
import { ZoneTrack } from '../client/src/screens/ZoneMode.tsx';
import type { WallPanel } from '../client/src/wall/contract.ts';
import type { WallAutoView } from '../client/src/wall/views/auto-view.ts';
import { shareWallZone, WallFamily } from '../client/src/wall/views/WallFamily.tsx';
import { WallViewHost } from '../client/src/wall/views/WallViewHost.tsx';

const CSS = readFileSync(join(import.meta.dir, '../client/src/wall/wall-views.css'), 'utf8');
/** The declarations of the rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const at = CSS.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return CSS.slice(CSS.indexOf('{', at) + 1, CSS.indexOf('}', at));
}

describe('zone', () => {
  test('zone: on the wall the running scoreboard stands the clock beside the girls, the foot under both', () => {
    expect(rule('.tasks-wall-hosted .zw[data-zone="running"]')).toContain('grid-template-columns: 740px minmax(0, 1fr);');
    expect(rule('.tasks-wall-hosted .zw[data-zone="running"] > .zw-hero')).toContain('grid-area: 1 / 1;');
    expect(rule('.tasks-wall-hosted .zw[data-zone="running"] > .zw-team')).toContain('grid-area: 2 / 1;');
    expect(rule('.tasks-wall-hosted .zw[data-zone="running"] > .zw-grid')).toContain('grid-area: 1 / 2 / 4 / 3;');
    expect(rule('.tasks-wall-hosted .zw[data-zone="running"] > .zw-foot')).toContain('grid-area: 4 / 1 / 5 / 3;');
  });

  test('zone: the ending it holds and the house still locked put the words left and every girl right', () => {
    expect(rule('.tasks-wall-hosted .zw-end')).toContain('grid-template-columns: 740px minmax(0, 1fr);');
    expect(rule('.tasks-wall-hosted .zw-end > :not(.zw-roll)')).toContain('grid-column: 1;');
    expect(rule('.tasks-wall-hosted .zw-end > .zw-roll')).toContain('grid-area: 1 / 2 / -1 / 3;');
  });

  test('zone: on the wall\'s 740 px track only the first and last marks carry words, so "5" never runs into "1 · last call"', () => {
    // A middle mark is a flag between two flags; its tick stays, its words go.
    expect(rule('.tasks-wall-hosted .zw-flag + .zw-flag:has(+ .zw-flag) > span')).toContain('display: none;');
    // The selector leans on the track's order: the rail, then every flag in time order, then the two times.
    const at = (minutes: number) => ({ minutes, started_at: '2026-11-22T10:00:00.000Z', ends_at: new Date(Date.parse('2026-11-22T10:00:00.000Z') + minutes * 60_000).toISOString() });
    const flags = (minutes: number) => {
      const html = renderToStaticMarkup(createElement(ZoneTrack, { session: at(minutes) as never, serverNow: Date.parse('2026-11-22T10:01:00.000Z'), variant: 'zw', wide: true }));
      expect(html).toMatch(/^<div class="zw-track"[^>]*><div class="zw-rail">.*?<\/div><\/div>(<div class="zw-flag[^"]*"[^>]*><i><\/i><span>[^<]*<\/span><\/div>)+<span class="zw-starts">/);
      return [...html.matchAll(/<div class="zw-flag[^"]*"[^>]*><i><\/i><span>([^<]*)<\/span><\/div>/g)].map(m => m[1]);
    };
    expect(flags(30)).toEqual(['15 left · halftime', '5', '1 · last call']);
    expect(flags(120)).toEqual(['60 left · halftime', '15 left', '5', '1 · last call']);
  });
});

describe('room, as the live wall had it (the look before release)', () => {
  const zone = readFileSync(join(import.meta.dir, '../client/src/zone.css'), 'utf8');
  const tasks = readFileSync(join(import.meta.dir, '../client/src/tasks.css'), 'utf8');
  const decl = (css: string, selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  };
  const px = (rule: string, prop: string) => Number(new RegExp(`(?:^|;)\\s*${prop}:\\s*(-?\\d+(?:\\.\\d+)?)px`).exec(rule)?.[1] ?? NaN);

  test('room: the team line\'s six pips are 44 px, 54 px apart, and each ring holds her 40 px mark, done or not', () => {
    // The look: 48 px pips (59 px apart) pushed "go" onto a second line and the sixth pip under the first.
    const pip = decl(zone, '.zw-pips > span');
    expect(px(pip, 'width')).toBe(44);
    expect(px(pip, 'height')).toBe(44);
    const gap = px(decl(zone, '.zw-pips'), 'gap');
    expect(6 * px(pip, 'width') + 5 * gap).toBe(314);
    const source = readFileSync(join(import.meta.dir, '../client/src/screens/ZoneWall.tsx'), 'utf8');
    expect(source).toContain('<TaskPersonMark id={g.user_id} name={g.name} size={40} />');
    for (const ring of [pip, decl(zone, '.zw-pips > span.done')]) expect(44 - 2 * px(ring, 'border')).toBeGreaterThanOrEqual(40);
  });

  test('room: a board row\'s picture takes the row\'s 36 px of room, so rows stay 44 px apart and a wall card keeps three', () => {
    // The look: 40 px pictures made each row 48 px, and every girl's card dropped its third row (her zone).
    const row = decl(tasks, '.tasks-board-row');
    expect(px(row, 'min-height')).toBe(44);
    const room = 44 - 2 * Number(/padding:\s*(\d+)px 0/.exec(row)?.[1]);
    expect(room).toBe(36);
    const board = readFileSync(join(import.meta.dir, '../client/src/screens/TasksBoard.tsx'), 'utf8');
    const size = Number(/<TaskPictureMark picture=\{item\.picture\} name=\{item\.name\} size=\{(\d+)\}\/>/.exec(board)?.[1]);
    expect(size).toBe(40);
    expect(size + 2 * px(decl(tasks, '.tasks-board-row .tasks-kit-picture'), 'margin-block')).toBe(room);
  });
});

describe('zone without tasks', () => {
  const RUNNING = {
    active: true, can_control: false, last: null,
    session: {
      id: 'zone_1', part: 'morning', minutes: 30, via: 'home', started_by_name: 'Sam',
      started_at: new Date(Date.now() - 60_000).toISOString(), ends_at: new Date(Date.now() + 29 * 60_000).toISOString(), now: new Date().toISOString(),
      girls: [], house: {},
    },
  } as unknown as ZoneModeView;
  const IDLE = { active: false, session: null, last: null, can_control: false } as unknown as ZoneModeView;
  /** FAMILY's markup with the shell's Zone Mode reader holding `view`, for a panel with no tasks block (not answered yet, failed, or withheld as another day's). */
  const familyWith = (view: ZoneModeView) => {
    const reading = { view, skew: 0 };
    shareWallZone({ subscribe: () => () => {}, reading: () => reading, poll: async () => {}, accept: () => {} } as unknown as WallAutoView);
    try {
      const panel = { today: '2026-11-22T15:00:00.000Z', season: { name: 'base' }, blocks: {} } as unknown as WallPanel;
      return renderToStaticMarkup(createElement(WallFamily, { panel, reload: async () => {}, onHome: () => {}, focusPerson: null }));
    } finally { shareWallZone(null); }
  };

  test('zone without tasks: a running session the wall\'s reader holds shows its countdown and scoreboard with no tasks block', () => {
    const html = familyWith(RUNNING);
    expect(html).toContain('aria-label="Zone mode"');
    expect(html).not.toContain('No task lists are on the wall today.');
    // A parent's PIN opens on a girl's list, which needs the board: the foot says it is waiting.
    expect(html).toContain('Parent PINs open once the Tasks board answers.');
  });

  test('zone without tasks: with no session, FAMILY still says no task lists are on the wall', () => {
    const html = familyWith(IDLE);
    expect(html).toContain('No task lists are on the wall today.');
    expect(html).not.toContain('aria-label="Zone mode"');
  });
});

describe('empty', () => {
  const EMPTY: TasksBoard = { day: '2026-11-22', current_part: 'morning', lists: [] };

  test('empty: FAMILY\'s Tasks page with no task lists says so in words', () => {
    const panel = { today: '2026-11-22T15:00:00.000Z', season: { name: 'base' }, blocks: { tasks: EMPTY } } as unknown as WallPanel;
    const html = renderToStaticMarkup(createElement(WallViewHost, { view: 'family', panel, reload: async () => {}, onHome: () => {}, focusPerson: null }));
    expect(html).toContain('No task lists today.');
  });

  test('empty: a board with lists draws no empty line', () => {
    const one: TasksBoard = { ...EMPTY, lists: [{ id: 'u1', name: 'Alma', glyph: '🦊', items: [] }] };
    const html = renderToStaticMarkup(createElement(TasksBoardView, { board: one, onFace: () => {}, onParent: () => {}, fit: true }));
    expect(html).toContain('Alma');
    expect(html).not.toContain('No task lists today.');
  });
});

describe('small print', () => {
  /** The size the wall sets for one selector inside a rule's selector list. */
  function size(selector: string): number {
    const at = CSS.indexOf(selector);
    expect(at, selector).toBeGreaterThan(-1);
    return Number(/font-size: (\d+)px/.exec(CSS.slice(at, CSS.indexOf('}', at)))?.[1]);
  }

  test('small print: the paused reading plan\'s line, the Telly\'s heading and a screen\'s minutes left are over 20 px at a pane\'s 0.85 zoom', () => {
    for (const selector of [
      '.wall-view .wall-pane .bread-panel .bread-panel-paused',
      '.wall-view .wall-pane .telly-panel h2',
      '.wall-view .wall-pane .telly-panel .telly-warning',
    ]) expect(size(selector) * 0.85, selector).toBeGreaterThanOrEqual(20);
  });
});

describe('streak', () => {
  const habit = (streak: number): TaskItem => ({
    id: 't1', name: 'Make your bed', picture: '🛏️', part: 'morning', day: '2026-11-22', done: false, state: 'to_do',
    steps: [], note: null, habit: true, streak, your_turn: false, repeat: 'every day',
  });

  test('streak: one day reads "1 day", more read "days"', () => {
    const one = renderToStaticMarkup(createElement(TaskStreak, { item: habit(1) }));
    expect(one).toContain('<b>1</b><span>day</span>');
    expect(one).not.toContain('days');
    expect(renderToStaticMarkup(createElement(TaskStreak, { item: habit(3) }))).toContain('<b>3</b><span>days</span>');
  });
});

describe('ISC-4 behind FAMILY: every control in the hosted Tasks board is a finger\'s size', () => {
  test('controls: one rule takes every control the hosted board and what it opens draw to 64 by 64 px', () => {
    const all = rule('.tasks-wall-hosted :is(button, summary, select, input, textarea, a[href])');
    expect(all).toContain('min-width: 64px;');
    expect(all).toContain('min-height: 64px;');
    // The one desk size whose selector outranks that rule: a girl's Done on her scoreboard card.
    expect(rule('.tasks-wall-hosted .zw .zw-card-end .zone-done')).toContain('min-height: 64px;');
  });

  test('controls: a parent\'s two buttons over her open list are buttons, so that rule reaches them', () => {
    const html = renderToStaticMarkup(createElement(OpenWallList, {
      session: { token: 'wall-1', parent: true, user: 'u-sam' }, person: { id: 'u-alma', name: 'Alma', glyph: '🦊' },
      request: (async () => ({})) as never, left: 60, onClose: () => {}, onEdit: () => {}, onZoneStart: () => {}, paged: true,
    }));
    expect(html).toContain('>Change family lists</button>');
    expect(html).toContain('>Start zone mode</button>');
  });

  test('controls: her two weeks, a finger\'s width a day, widen the editor\'s column so no day is drawn off its card', () => {
    const page = rule('.tasks-wall-hosted .tasks-wall-keeper .tasks-page:has(.tasks-record)');
    expect(page).toContain('max-width: none;');
    expect(page).toContain('width: fit-content;');
  });
});
