/**
 * The busy hold (run ISA wall-kit, build plan A-R2): what a
 * sheet over the home board uses to say "someone is in the middle of this",
 * so the wall never reloads itself onto a new build under it. The shell hands
 * `held()` to the reload rule (reload-rule.ts) as one of its inputs. Nothing
 * here holds the idle return or the front page: each lane that needs that
 * reads `held()` for itself.
 *
 * Every hold lapses by itself WALL_HOLD_MS after it was taken or last touched.
 * The wall's spec lets a new build wait at most five minutes once the board is
 * quiet; with the fresh-reload watch's own minute of nobody touching the wall,
 * a forgotten hold (a sheet that never released, a lane's bug) can never keep
 * the wall on an old build past that. A sheet still in use touches its hold on
 * each input (`useWallHold`'s `touch`), which restarts the four minutes.
 *
 * `createWallHold` is pure, with no DOM: its clock and its timer are handed in,
 * so the tests drive both directly. The two hooks are how a lane's sheet
 * reaches the shell's one hold.
 */
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import type { WallHold, WallHoldRelease } from './contract.ts';

/** How long a hold stands after it was taken or last touched: four minutes. */
export const WALL_HOLD_MS = 4 * 60_000;

/** The hold's clock: when it is, and how to be called back later. */
export interface WallHoldClock {
  now: () => number;
  schedule: (run: () => void, ms: number) => number;
  cancel: (id: number) => void;
}

const PAGE_CLOCK: WallHoldClock = {
  now: () => Date.now(),
  schedule: (run, ms) => window.setTimeout(run, ms),
  cancel: (id) => window.clearTimeout(id),
};

export function createWallHold(clock: WallHoldClock = PAGE_CLOCK): WallHold {
  const holds = new Map<number, { reason: string; touched: number; timer: number }>();
  const listeners = new Set<() => void>();
  let next = 0;
  const changed = () => { for (const listener of [...listeners]) listener(); };
  const standing = (touched: number) => clock.now() - touched < WALL_HOLD_MS;
  // Called back when a hold's four minutes are up: it goes, and listeners hear it.
  const lapse = (id: number) => {
    const entry = holds.get(id);
    if (!entry) return;
    const left = WALL_HOLD_MS - (clock.now() - entry.touched);
    // A timer that fired early (or a clock that went back) waits out the rest.
    if (left > 0) { entry.timer = clock.schedule(() => lapse(id), left); return; }
    holds.delete(id);
    changed();
  };
  return {
    hold(reason) {
      const id = ++next;
      holds.set(id, { reason, touched: clock.now(), timer: clock.schedule(() => lapse(id), WALL_HOLD_MS) });
      changed();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const entry = holds.get(id);
        if (!entry) return;
        clock.cancel(entry.timer);
        holds.delete(id);
        changed();
      };
      const touch = () => {
        if (released) return;
        const entry = holds.get(id);
        const wasStanding = entry ? standing(entry.touched) : false;
        if (entry) clock.cancel(entry.timer);
        holds.set(id, { reason, touched: clock.now(), timer: clock.schedule(() => lapse(id), WALL_HOLD_MS) });
        if (!wasStanding) changed();
      };
      return Object.assign(release, { touch }) satisfies WallHoldRelease;
    },
    // Read against the clock as well, so a timer the browser delayed never makes a lapsed hold count.
    held: () => [...holds.values()].some((entry) => standing(entry.touched)),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Outside a wall (a phone screen, a test) nothing is held and holding does nothing. */
const NO_WALL: WallHold = {
  hold: () => Object.assign(() => {}, { touch: () => {} }),
  held: () => false,
  subscribe: () => () => {},
};

export const WallHoldContext = createContext<WallHold>(NO_WALL);

/**
 * Hold the wall while `busy` is true; released when it turns false or the
 * caller unmounts. Each time `touch` changes (a sheet passes what it holds, say
 * the words typed so far) the hold's four minutes start again.
 */
export function useWallHold(busy: boolean, reason: string, touch?: unknown): void {
  const wall = useContext(WallHoldContext);
  const current = useRef<WallHoldRelease | null>(null);
  useEffect(() => {
    if (!busy) return undefined;
    const release = wall.hold(reason);
    current.current = release;
    return () => {
      release();
      if (current.current === release) current.current = null;
    };
  }, [wall, busy, reason]);
  useEffect(() => { if (busy) current.current?.touch(); }, [touch]);
}

/** Whether anything holds the wall right now, for a lane that waits on it. */
export function useWallHeld(): boolean {
  const wall = useContext(WallHoldContext);
  return useSyncExternalStore(wall.subscribe, wall.held, wall.held);
}
