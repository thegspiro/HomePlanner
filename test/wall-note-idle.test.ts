/**
 * The note board and the wall's own clock (run ISA wall-kit
 * F6, ISC-116 as the lead worded it at 14:01, and ISC-115): the idle return
 * never leaves the board while a finger is down or within 90 seconds of the
 * last line, and leaves after that; Zone Mode, started by a person, still takes
 * the wall at once; and the board's busy hold, which lapses four minutes after
 * its last touch, is renewed while someone writes, so a long sitting never
 * lapses in the middle of a line. Every clock here is a fake one moved by hand.
 * Made-up states only.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ZoneModeView } from '../client/src/api.ts';
import type { WallView } from '../client/src/wall/contract.ts';
import { createWallHold, WALL_HOLD_MS } from '../client/src/wall/hold.ts';
import { createNoteUse, NOTE_RENEW_MS } from '../client/src/wall/note/use.ts';
import { HOLD_AFTER_LINE } from '../client/src/wall/note/words.ts';
import { createWallAutoView, WALL_IDLE_MS } from '../client/src/wall/views/auto-view.ts';

const source = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

function fakeClock(start = Date.parse('2026-11-22T16:00:00.000Z')) {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, run }); return id; },
    cancel: (id: number) => { timers.delete(id); },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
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
    id: 'zone_1', part: 'morning', minutes: 30, via: 'home', started_by_name: 'Made-up parent',
    started_at: new Date(now).toISOString(), ends_at: new Date(now + 30 * 60_000).toISOString(), now: new Date(now).toISOString(),
    girls: [], house: {},
  },
} as unknown as ZoneModeView);

/** The wall's idle return on the note board, wired as WallViewHost wires it: the note's own in-use is asked. */
function noteOpen(zone: () => ZoneModeView = () => IDLE) {
  const clock = fakeClock();
  const use = createNoteUse(clock);
  let view: WallView = 'note';
  const went: WallView[] = [];
  const auto = createWallAutoView({
    now: clock.now, schedule: clock.schedule, cancel: clock.cancel,
    loadZone: async () => zone(),
    go: (next) => { went.push(next); view = next; auto.update({ view, patActive: false }); },
    stay: (shown) => (shown === 'note' ? use.stayFor() : 0),
  });
  auto.update({ view, patActive: false });
  /** A finger lands on the sheet: the shell's pointerdown touches the idle count, and the board's pad starts a line. */
  const land = () => { auto.touch(); use.down(); };
  return { clock, use, auto, went, land, view: () => view };
}

describe('the idle return leaves the note board only once it is no longer written on (ISC-116)', () => {
  test('a line held for three minutes keeps the board up, and so do the 90 seconds after it; then the wall goes home', async () => {
    const t = noteOpen();
    t.land();
    // A slow line: the finger stays down well past the 90 s idle count.
    await t.clock.advance(3 * 60_000);
    expect(t.went).toEqual([]);
    expect(t.view()).toBe('note');
    t.use.lifted();
    // Within 90 seconds of the last line: still the board, however the idle count has run.
    await t.clock.advance(HOLD_AFTER_LINE - 1_000);
    expect(t.went).toEqual([]);
    // After them: home.
    await t.clock.advance(2_000);
    expect(t.went).toEqual(['home']);
    t.auto.stop();
  });

  test('a short line: the wall goes home 90 seconds after the line ends, not 90 seconds after the finger landed', async () => {
    const t = noteOpen();
    t.land();
    await t.clock.advance(20_000);
    t.use.lifted();
    // 90 s after the landing is 70 s after the line: the board stays.
    await t.clock.advance(70_000);
    expect(t.went).toEqual([]);
    await t.clock.advance(HOLD_AFTER_LINE - 70_000 - 1);
    expect(t.went).toEqual([]);
    await t.clock.advance(1);
    expect(t.went).toEqual(['home']);
    t.auto.stop();
  });

  test('a board opened and never written on goes home on the idle count, as every door does', async () => {
    const t = noteOpen();
    await t.clock.advance(WALL_IDLE_MS - 1);
    expect(t.went).toEqual([]);
    await t.clock.advance(1);
    expect(t.went).toEqual(['home']);
    t.auto.stop();
  });

  test('the board closed (end) leaves nothing in use: the next view goes home on the plain count', () => {
    const clock = fakeClock();
    const use = createNoteUse(clock);
    use.down();
    expect(use.stayFor()).toBe(HOLD_AFTER_LINE);
    use.lifted();
    expect(use.stayFor()).toBe(HOLD_AFTER_LINE);
    use.end();
    expect(use.stayFor()).toBe(0);
  });

  test('Zone Mode, started by a person, takes the wall at once, even with a finger down on the note', async () => {
    let running: ZoneModeView | null = null;
    const t = noteOpen(() => running ?? IDLE);
    t.land();
    await t.clock.advance(10_000);
    expect(t.went).toEqual([]);
    running = runningAt(t.clock.now());
    // The next Zone Mode read (every 2.5 s) takes the wall to FAMILY; the board's closing finishes the line (ISC-115).
    await t.clock.advance(2_500);
    expect(t.went).toEqual(['family']);
    t.auto.stop();
  });

  test('the shell asks the note\'s own in-use, for the note view only, and the board tells it of every line', () => {
    const host = source('client/src/wall/views/WallViewHost.tsx');
    expect(host).toContain("stay: (shown) => (shown === 'note' ? wallNoteUse().stayFor() : 0),");
    const board = source('client/src/wall/note/WallNote.tsx');
    expect(board).toContain('use.down();');
    expect(board).toContain('use.lifted();');
    expect(board).toContain('useEffect(() => () => { use.end(); }, [use]);');
    // Zone Mode's takeover asks nothing of the note.
    const auto = source('client/src/wall/views/auto-view.ts');
    const applyZone = /const applyZone = \(\) => \{[\s\S]*?\n  \};/.exec(auto)?.[0];
    expect(applyZone, 'applyZone is found').toBeDefined();
    expect(applyZone).not.toContain('stay');
  });
});

describe('the board\'s hold is renewed while someone writes, so a long sitting never lapses mid-line (hold.ts)', () => {
  test('a finger down for ten minutes: the hold stands every second of it, and lapses four minutes after the last touch', async () => {
    const clock = fakeClock();
    const hold = createWallHold(clock);
    const use = createNoteUse(clock);
    const release = hold.hold('the note board is being written on');
    // The board touches its hold whenever the note-in-use says so (WallNote's renewal, through useWallHold).
    use.onRenew(() => release.touch());
    use.down();
    for (let second = 0; second < 10 * 60; second++) {
      await clock.advance(1_000);
      expect(hold.held(), `second ${second + 1}`).toBe(true);
    }
    use.lifted();
    await clock.advance(WALL_HOLD_MS - 1_000);
    expect(hold.held()).toBe(true);
    await clock.advance(1_000);
    expect(hold.held()).toBe(false);
  });

  test('without the renewals the same long line would lose its hold at four minutes: the test can fail', async () => {
    const clock = fakeClock();
    const hold = createWallHold(clock);
    const use = createNoteUse(clock);
    hold.hold('the note board is being written on');
    use.down();
    await clock.advance(WALL_HOLD_MS);
    expect(hold.held()).toBe(false);
  });

  test('renewals come as a finger lands, every half minute it stays down, and as the line ends; none while no finger is down', async () => {
    const clock = fakeClock();
    const use = createNoteUse(clock);
    let renewed = 0;
    const counts: number[] = [];
    use.onRenew((count) => { renewed++; counts.push(count); });
    use.down();
    expect(renewed).toBe(1);
    await clock.advance(NOTE_RENEW_MS * 3);
    expect(renewed).toBe(4);
    use.lifted();
    expect(renewed).toBe(5);
    await clock.advance(NOTE_RENEW_MS * 4);
    expect(renewed).toBe(5);
    // Each renewal is a new number, so the board's hold sees a changed value every time.
    expect(counts).toEqual([1, 2, 3, 4, 5]);
    expect(NOTE_RENEW_MS * 4).toBeLessThan(WALL_HOLD_MS);
  });

  test('the board passes its renewal to its one hold', () => {
    const board = source('client/src/wall/note/WallNote.tsx');
    expect(board).toContain("useWallHold(holding, 'the note board is being written on', renewal);");
    expect(board).toContain('useEffect(() => use.onRenew(setRenewal), [use]);');
  });
});
