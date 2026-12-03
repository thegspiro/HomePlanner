/**
 * The wall's Tasks card (run ISA burrow-wall-command-center, F1: ISC-17 to ISC-21).
 * A ring counts exactly what the Burrow's tasks board counts for that child
 * (every item on her list today, done or not), so the home board and the board
 * behind FAMILY never disagree.
 */
import { describe, expect, mock, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TasksBoard } from '../client/src/api.ts';
import { taskRings, tasksPartLine } from '../client/src/wall/home/tasks.ts';
import { TasksCard } from '../client/src/wall/home/TasksCard.tsx';
import { createPanelReader, PANEL_POLL_MS, PANEL_READ_TIMEOUT_MS } from '../client/src/wall/home/reader.ts';

type Item = TasksBoard['lists'][number]['items'][number];
function item(id: string, done: boolean, part: Item['part'] = 'morning'): Item {
  return {
    id, name: `task ${id}`, picture: '', part, day: '2026-11-21', done, state: done ? 'done' : 'to_do',
    steps: [], note: null, habit: false, your_turn: false, repeat: 'daily', flame: false,
  };
}
function board(lists: [string, string, boolean[]][], current: TasksBoard['current_part'] = 'afternoon'): TasksBoard {
  return {
    day: '2026-11-21', current_part: current,
    lists: lists.map(([id, name, marks]) => ({ id, name, glyph: '🦊', items: marks.map((done, i) => item(`${id}${i}`, done)) })),
  };
}
const FAMILY = board([
  ['u-maya', 'Maya', [true, true, false, false]],
  ['u-nora', 'Nora', [true, true, true]],
  ['u-eli', 'Eli', []],
]);

describe('wall Tasks · rings', () => {
  test('one ring per child with a list, filled done over total, counted "n of m" as the board counts', () => {
    const rings = taskRings(FAMILY);
    expect(rings.map((ring) => [ring.id, ring.done, ring.total, ring.words])).toEqual([
      ['u-maya', 2, 4, '2 of 4'],
      ['u-nora', 3, 3, 'All done!'],
      ['u-eli', 0, 0, 'Nothing today'],
    ]);
    expect(rings[0]!.pct).toBe(50);
    // The board behind FAMILY says "<left> left / of <total> today" over the same items.
    for (const [index, list] of FAMILY.lists.entries()) {
      expect(rings[index]!.total).toBe(list.items.length);
      expect(rings[index]!.total - rings[index]!.done).toBe(list.items.filter((entry) => !entry.done).length);
    }
    const html = renderToStaticMarkup(createElement(TasksCard, { board: FAMILY, onRing: () => {} }));
    expect(html).toContain('data-wall-card="tasks"');
    expect(html.match(/data-wall-ring=/g)).toHaveLength(3);
    expect(html).toContain('2 of 4');
    // The Pi has no emoji face: a ring shows her initial, never the glyph.
    expect(html).not.toContain('🦊');
    expect(html).toMatch(/<i[^>]*>M<\/i>/);
  });

  test('the small label says the count is the whole day, and which part of it is now', () => {
    expect(tasksPartLine(FAMILY)).toBe('today · afternoon now');
    expect(tasksPartLine({ ...FAMILY, current_part: 'anytime' })).toBe('today');
  });

  test('no task lists: the card says so in words', () => {
    const html = renderToStaticMarkup(createElement(TasksCard, { board: { ...FAMILY, lists: [] }, onRing: () => {} }));
    expect(html).toContain('No task lists today');
    expect(html).not.toContain('data-wall-ring');
  });
});

describe('wall Tasks · done', () => {
  test('a finished child shows a gold ring and the words "All done!"', () => {
    const html = renderToStaticMarkup(createElement(TasksCard, { board: FAMILY, onRing: () => {} }));
    expect(html).toMatch(/data-wall-ring="u-nora"[^>]*data-done="true"/);
    expect(html).toMatch(/data-wall-ring="u-maya"[^>]*data-done="false"/);
    expect(html).toMatch(/data-wall-ring="u-eli"[^>]*data-done="false"/);
    expect(html).toContain('All done!');
  });
});

describe('wall Tasks · pin', () => {
  test('a ring is a button that opens her list behind her PIN: setView("family", her id)', () => {
    const html = renderToStaticMarkup(createElement(TasksCard, { board: FAMILY, onRing: () => {} }));
    expect(html).toMatch(/<button[^>]*data-wall-ring="u-maya"/);
    expect(html).toContain('aria-label="Maya: 2 of 4 tasks done. Open her list with her PIN"');
    const onRing = mock((_id: string) => {});
    const element = TasksCard({ board: FAMILY, onRing });
    // Walk the element tree to the first ring and press it.
    const find = (node: unknown): { props: { onClick?: () => void; 'data-wall-ring'?: string } } | null => {
      if (!node || typeof node !== 'object') return null;
      const props = (node as { props?: Record<string, unknown> }).props;
      if (props?.['data-wall-ring'] === 'u-maya') return node as never;
      const kids = props?.children;
      for (const kid of Array.isArray(kids) ? kids.flat(4) : [kids]) { const hit = find(kid); if (hit) return hit; }
      return null;
    };
    find(element)!.props.onClick!();
    expect(onRing).toHaveBeenCalledWith('u-maya');
  });
});

describe('wall Tasks · wall tick and remote tick', () => {
  test('wall tick: reload() resolves only once the shell holds the new answer, so the ring has moved', async () => {
    let answer = FAMILY;
    const applied: TasksBoard[] = [];
    const reader = createPanelReader({
      load: async () => ({ today: '2026-11-21T20:30:00Z', blocks: { tasks: answer } }) as never,
      apply: (panel) => applied.push(panel.blocks.tasks!),
      now: () => 0,
    });
    await reader.read();
    answer = board([['u-maya', 'Maya', [true, true, true, false]]]);
    await reader.read();
    expect(taskRings(applied.at(-1)!)[0]!.words).toBe('3 of 4');
  });

  test('wall tick: a reload asked for while an older read is in flight reads again at once, never settling on the older answer', async () => {
    let answer = FAMILY;
    let release: () => void = () => {};
    const gates: Promise<void>[] = [new Promise<void>((resolve) => { release = resolve; })];
    const applied: TasksBoard[] = [];
    let loads = 0;
    const reader = createPanelReader({
      load: async () => {
        loads += 1;
        // The first read captures the answer as it starts, then waits.
        const seen = answer;
        if (loads === 1) await gates[0];
        return { today: '2026-11-21T20:30:00Z', blocks: { tasks: seen } } as never;
      },
      apply: (panel) => applied.push(panel.blocks.tasks!),
      now: () => 0,
    });
    const poll = reader.read();
    // A tick is saved while the poll is still waiting, then the view reloads.
    answer = board([['u-maya', 'Maya', [true, true, true, false]]]);
    const afterTick = reader.read();
    const alsoAfterTick = reader.read();
    release();
    await poll;
    await afterTick;
    await alsoAfterTick;
    // The poll and both reloads each went to the house; none waited for another (ISC-19).
    expect(loads).toBe(3);
    expect(taskRings(applied.at(-1)!)[0]!.words).toBe('3 of 4');
  });

  test('remote tick: the shell reads the panel again often enough that a read and its answer both land inside 60 seconds', () => {
    const timers: number[] = [];
    const reader = createPanelReader({ load: async () => ({ today: '', blocks: {} }) as never, apply: () => {}, now: () => 0 });
    const stop = reader.start((_run, ms) => { timers.push(ms); return timers.length; }, () => {});
    expect(timers).toEqual([PANEL_POLL_MS]);
    // The gap plus the longest a read may wait for its answer stays inside ISC-20's minute.
    expect(PANEL_POLL_MS + PANEL_READ_TIMEOUT_MS).toBeLessThan(60_000);
    stop();
  });

  test('remote tick: the next read is scheduled as a read starts, so a slow answer never stretches the gap', () => {
    const runs: (() => void)[] = [];
    let loads = 0;
    // An answer that never comes back.
    const reader = createPanelReader({ load: () => { loads += 1; return new Promise(() => {}); }, apply: () => {}, now: () => 0, timeoutMs: 1 });
    const stop = reader.start((run) => { runs.push(run); return runs.length; }, () => {});
    runs[0]!();
    expect(loads).toBe(1);
    // The next read is already on the clock while the first still waits.
    expect(runs).toHaveLength(2);
    stop();
  });

  test('remote tick: a read that never answers times out, so the reads after it still reach the house', async () => {
    let loads = 0;
    const applied: TasksBoard[] = [];
    const reader = createPanelReader({
      load: () => {
        loads += 1;
        // The first request hangs for ever; the next one answers.
        return loads === 1 ? new Promise(() => {}) : Promise.resolve({ today: '2026-11-21T20:00:00Z', blocks: { tasks: FAMILY } } as never);
      },
      apply: (panel) => applied.push(panel.blocks.tasks!),
      now: () => 0,
      timeoutMs: 5,
    });
    const first = reader.read();
    const second = reader.read();
    await first;
    await second;
    expect(loads).toBe(2);
    expect(applied).toEqual([FAMILY]);
  });
});
