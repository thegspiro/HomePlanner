/**
 * The wall's one reader of GET /api/panel (client/src/wall/home/reader.ts):
 * an answer that is not a panel is a failed read, and a read that runs out of
 * time is cancelled, not only abandoned.
 */
import { describe, expect, test } from 'bun:test';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { createPanelReader, todaysPanel } from '../client/src/wall/home/reader.ts';

const GOOD = { today: '2026-11-22T15:00:00.000Z', blocks: { scriptorium: { people: [], verse: null } } } as unknown as WallPanel;

describe('wall reader · not a panel', () => {
  test('a 200 whose today the day filter cannot read is a failed read: the last good board stays and nothing throws', async () => {
    // The reviewer's answer, and its neighbours: today empty, missing, not a string, not a date.
    const answers: unknown[] = [GOOD, { blocks: {}, today: '' }, { blocks: {} }, { blocks: {}, today: 12 }, { blocks: {}, today: 'not a day' }];
    const shown: WallPanel[] = [];
    let clock = 0;
    const reader = createPanelReader({
      load: async () => answers.shift() as WallPanel,
      apply: (panel) => { shown.push(panel); },
      now: () => clock,
    });
    clock = 1_000;
    await reader.read();
    expect(reader.heardAt()).toBe(1_000);
    for (let read = 0; read < 4; read++) {
      clock += 45_000;
      await reader.read();
    }
    expect(shown).toEqual([GOOD]);
    // Not heard: the header says the house is lost once five minutes pass with no good answer.
    expect(reader.heardAt()).toBe(1_000);
    // What the board is handed renders: the day filter reads the panel the reader kept.
    expect(() => todaysPanel(shown.at(-1)!, new Date('2026-11-22T16:00:00.000Z'))).not.toThrow();
    // The answer the reviewer named would have thrown there.
    expect(() => todaysPanel({ blocks: {}, today: '' } as unknown as WallPanel, new Date())).toThrow(RangeError);
  });
});

describe('wall reader · a read out of time', () => {
  test('a read with no answer by its deadline cancels its request', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const reader = createPanelReader({
      load: (signal) => { signals.push(signal); return new Promise<WallPanel>(() => {}); },
      apply: () => {},
      now: () => 0,
      timeoutMs: 5,
    });
    await reader.read();
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  test('a read answered in time is never cancelled', async () => {
    const signals: AbortSignal[] = [];
    const reader = createPanelReader({
      load: async (signal) => { signals.push(signal); return GOOD; },
      apply: () => {},
      now: () => 0,
      timeoutMs: 5,
    });
    await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signals[0]?.aborted).toBe(false);
  });
});
