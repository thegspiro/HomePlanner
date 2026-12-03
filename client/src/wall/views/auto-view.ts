/**
 * The wall goes back to its board by itself (ISC-31), and Zone Mode takes the
 * wall from any view (ISC-85). Pure timing, no React and no DOM, so the rule
 * is proven with a fake clock; `useWallAutoView` is the thin hook around it.
 *
 * - A door left untouched for WALL_IDLE_MS goes home. Pat being active holds
 *   the count; when she finishes the count starts again from zero. A view
 *   still in use (`stay`: the note board while a finger is down or within 90 s
 *   of its last line, ISC-116) is left only once that use is over.
 * - Zone Mode is read every WALL_ZONE_POLL_MS from the login-free wall route.
 *   While its session runs or holds its ending (anything but 'normal' in
 *   `zoneWallScreen`), the wall is on FAMILY, whose tasks board is the
 *   scoreboard, and the idle return does nothing. When the takeover ends the
 *   wall goes home, because the takeover is what moved it.
 * - This read is the wall's only Zone Mode reader: FAMILY's scoreboard draws
 *   from `reading()` and its controls' answers come back through `accept`, so
 *   the scoreboard and the takeover never disagree, however FAMILY was opened
 *   (ISC-192).
 */
import type { ZoneModeView } from '../../api.ts';
import { createAnswerOrder } from '../../answer-order.ts';
import { zoneSkew, zoneWallScreen } from '../../zone-mode.ts';
import type { WallView } from '../contract.ts';

/** A door untouched this long goes home (ISC-31). */
export const WALL_IDLE_MS = 90_000;
/**
 * How often the wall reads Zone Mode. Reads start on this clock whatever their
 * answers do, so a session is seen within this gap plus one answer: 2.5 s
 * leaves 2.5 s of ISC-85's 5 s for the answer and the paint.
 */
export const WALL_ZONE_POLL_MS = 2_500;

export type WallAutoViewDeps = {
  now: () => number;
  schedule: (run: () => void, ms: number) => number;
  cancel: (timer: number) => void;
  loadZone: () => Promise<ZoneModeView>;
  go: (view: WallView) => void;
  /**
   * How much longer, in ms, the view on screen must stay before the idle
   * return may leave it; 0 (or absent) when it may go now. The note board
   * while it is written on (note/use.ts, run ISA wall-kit
   * ISC-116). Zone Mode never asks: it takes the wall at once.
   */
  stay?: (view: WallView) => number;
};

export type WallAutoViewState = { view: WallView; patActive: boolean };

/** What the wall last heard from Zone Mode, and the server clock's lead over this one. */
export type WallZoneReading = { view: ZoneModeView | null; skew: number };

export type WallAutoView = {
  /** The shell's current view and Pat's activity, on every render. */
  update: (state: WallAutoViewState) => void;
  /** A finger (or a key) on the wall: the untouched count starts again. */
  touch: () => void;
  /** True while Zone Mode holds the wall. */
  zoneOn: () => boolean;
  /** Read Zone Mode now (also what the poll runs). */
  poll: () => Promise<void>;
  /** A Zone Mode control's own answer: newer than every read already out. */
  accept: (view: ZoneModeView) => void;
  /** The same object until the next answer is taken. */
  reading: () => WallZoneReading;
  /** Told after every answer taken; returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  stop: () => void;
};

export function createWallAutoView(deps: WallAutoViewDeps): WallAutoView {
  let state: WallAutoViewState = { view: 'home', patActive: false };
  let idleTimer: number | null = null;
  let pollTimer: number | null = null;
  let stopped = false;
  let zone = false;
  let tookOver = false;
  let reading: WallZoneReading = { view: null, skew: 0 };
  const listeners = new Set<() => void>();
  const take = (view: ZoneModeView) => {
    reading = { view, skew: zoneSkew(view, deps.now(), reading.skew) };
    for (const listener of listeners) listener();
  };

  const clearIdle = () => {
    if (idleTimer !== null) deps.cancel(idleTimer);
    idleTimer = null;
  };
  /**
   * The idle count runs only on a door, with Pat quiet and Zone Mode off. When
   * it runs out on a view still in use (`stay`), it waits out what is left of
   * that use and asks again, so the wall goes home the moment the view is free.
   */
  const armIdle = () => {
    clearIdle();
    if (stopped || state.view === 'home' || state.patActive || zone) return;
    const due = () => {
      idleTimer = null;
      if (stopped || state.view === 'home' || state.patActive || zone) return;
      const stay = deps.stay?.(state.view) ?? 0;
      if (stay > 0) {
        idleTimer = deps.schedule(due, stay);
        return;
      }
      deps.go('home');
    };
    idleTimer = deps.schedule(due, WALL_IDLE_MS);
  };

  /** Apply what Zone Mode says at this moment: take the wall, keep it, or give it back. */
  const applyZone = () => {
    const screen = zoneWallScreen(reading.view, deps.now() + reading.skew);
    const on = screen.kind !== 'normal';
    zone = on;
    if (on) {
      clearIdle();
      tookOver = true;
      if (state.view !== 'family') deps.go('family');
      return;
    }
    if (tookOver) {
      tookOver = false;
      if (state.view !== 'home') deps.go('home');
      return;
    }
    if (idleTimer === null) armIdle();
  };

  const armPoll = () => {
    if (stopped) return;
    if (pollTimer !== null) deps.cancel(pollTimer);
    pollTimer = deps.schedule(() => {
      pollTimer = null;
      void poll();
    }, WALL_ZONE_POLL_MS);
  };

  // The next read goes on the clock as this one starts, so a slow answer never
  // stretches the gap between reads (ISC-85's 5 s holds with a 600 ms answer).
  // Reads may then overlap, so every answer, a failure included, takes its
  // place in one order (answer-order.ts): one asked before an answer already
  // taken is dropped, and a control's own answer (`accept`) is newer than
  // every read already out.
  const order = createAnswerOrder();
  const poll = async () => {
    if (stopped) return;
    const asked = order.ask();
    armPoll();
    let view: ZoneModeView | null = null;
    try {
      view = await deps.loadZone();
    } catch {
      // A failed read keeps what the wall last knew; the next poll tries again.
    }
    if (stopped || !order.show(asked)) return;
    if (view) take(view);
    applyZone();
  };

  void poll();

  return {
    update(next) {
      const changed = next.view !== state.view || next.patActive !== state.patActive;
      state = next;
      if (!changed) return;
      if (zone) {
        // Zone Mode holds the wall: a move off FAMILY is taken straight back.
        if (state.view !== 'family') deps.go('family');
        return;
      }
      armIdle();
    },
    touch() {
      if (idleTimer !== null) armIdle();
    },
    zoneOn: () => zone,
    poll,
    accept(view) {
      if (stopped) return;
      order.mark();
      take(view);
      applyZone();
    },
    reading: () => reading,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    stop() {
      stopped = true;
      listeners.clear();
      clearIdle();
      if (pollTimer !== null) deps.cancel(pollTimer);
      pollTimer = null;
    },
  };
}
