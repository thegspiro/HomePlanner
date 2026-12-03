/**
 * The wall's link to the voice service's feed on its own Pi (ISC-57, ISC-58).
 *
 * It opens ws://127.0.0.1:6055 only when the page was asked to (voice=1),
 * keeps it open, reconnects by itself, runs the machine's watchdogs on their
 * deadlines, and sends the two commands Pat's page has: start_listening, and
 * cancel_run whenever the page ends a turn the feed did not. It never goes
 * through the Burrow server or Home Assistant, and it never stores, logs or
 * forwards a frame (ISC-95). Every dependency is injected, so a fake socket
 * and a fake clock drive it in tests exactly as the browser does.
 */
import {
  initialPatState,
  patNextDeadline,
  patStep,
  type PatInput,
  type PatState,
} from './machine.ts';

/** The part of the browser's WebSocket the feed uses. */
export interface PatSocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  /**
   * Throws unless the data went out on an OPEN socket. The browser's own send
   * drops data in silence while CLOSING, so Pat.tsx's browserSocket checks
   * readyState first and throws.
   */
  send(data: string): void;
  close(): void;
}

export interface PatFeedDeps {
  url: string;
  wanted: boolean;
  /** new WebSocket(url) in the browser. May throw; the feed treats that as a closed link. */
  openSocket: (url: string) => PatSocketLike;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  onChange: (state: PatState) => void;
  /** Every frame as it arrives, after Pat's machine has it: the feed's other listener, the wall's timers (timers/bridge.ts). */
  onFrame?: (raw: unknown) => void;
}

export interface PatFeed {
  state: () => PatState;
  tap: () => void;
  /** Close the link and every timer; the feed does nothing after this. */
  stop: () => void;
  /**
   * Drop the link it holds and connect again (a page the browser brought back
   * from its back-forward cache): a socket closed under a hidden page can stay
   * open to the feed, which has no heartbeat to notice. With no socket held, a
   * reconnect is already on its way.
   */
  reconnect: () => void;
  /**
   * Send a command that is not Pat's own (the timers' stop_timer_ringing), on
   * an open link only. False when it did not go out.
   */
  command: (name: string) => boolean;
}

/** Waits before each reconnect attempt, the last repeated: a restarted service is back on the wall within 10 s (ISC-58). */
export const PAT_RECONNECT_MS = [500, 1_000, 2_000, 4_000, 5_000] as const;
/** A connect that neither opens nor fails in this time is dropped and tried again. */
export const PAT_CONNECT_TIMEOUT_MS = 4_000;

export function createPatFeed(deps: PatFeedDeps): PatFeed {
  let state = initialPatState(deps.wanted, deps.now());
  let socket: PatSocketLike | null = null;
  let attempts = 0;
  let stopped = false;
  let tickTimer: unknown = null;
  let retryTimer: unknown = null;
  let connectTimer: unknown = null;

  const clear = (handle: unknown) => {
    if (handle !== null) deps.clearTimer(handle);
  };

  /** One command as the protocol's JSON. True only when it went out on an open socket (PatSocketLike.send throws otherwise). */
  const sendCommand = (name: string): boolean => {
    if (!socket) return false;
    try {
      socket.send(JSON.stringify({ command: name }));
      return true;
    } catch {
      return false;
    }
  };

  const schedule = () => {
    clear(tickTimer);
    tickTimer = null;
    if (stopped) return;
    const due = patNextDeadline(state);
    if (due === null) return;
    tickTimer = deps.setTimer(() => {
      tickTimer = null;
      apply({ kind: 'tick' });
    }, Math.max(0, due - deps.now()));
  };

  const apply = (input: PatInput) => {
    if (stopped) return;
    const step = patStep(state, input, deps.now());
    const changed = step.state !== state;
    state = step.state;
    // Pat's own commands need no answer: one that did not go out was on a closing socket, whose close event
    // ends her turn (machine.ts, 'closed'), and the machine never sends a cancel after a drop (endTurn).
    if (step.command) sendCommand(step.command);
    schedule();
    if (changed) deps.onChange(state);
  };

  /** The frame, passed on to the feed's other listener as it came. */
  const hand = (raw: unknown) => {
    if (!stopped) deps.onFrame?.(raw);
  };

  /**
   * A command of another listener's, on the open link. False when it did not go out, a socket that is
   * CLOSING before its close event included, so the caller's own retry rule runs (the timers' owed STOP,
   * timers/model.ts).
   */
  const sendOther = (name: string): boolean => {
    if (stopped || state.link !== 'open') return false;
    return sendCommand(name);
  };

  const retry = () => {
    if (stopped || retryTimer !== null) return;
    const wait = PAT_RECONNECT_MS[Math.min(attempts, PAT_RECONNECT_MS.length - 1)]!;
    attempts += 1;
    retryTimer = deps.setTimer(() => {
      retryTimer = null;
      connect();
    }, wait);
  };

  const drop = (which: PatSocketLike) => {
    if (which !== socket) return;
    socket = null;
    clear(connectTimer);
    connectTimer = null;
    which.onopen = which.onmessage = which.onclose = which.onerror = null;
    try {
      which.close();
    } catch {
      // Closing a socket that never opened can throw in some engines; it is gone either way.
    }
    apply({ kind: 'closed' });
    retry();
  };

  const connect = () => {
    if (stopped) return;
    let next: PatSocketLike;
    try {
      next = deps.openSocket(deps.url);
    } catch {
      // The browser refused to make the socket at all: same as a closed link, try again later.
      apply({ kind: 'closed' });
      retry();
      return;
    }
    socket = next;
    connectTimer = deps.setTimer(() => {
      connectTimer = null;
      drop(next);
    }, PAT_CONNECT_TIMEOUT_MS);
    next.onopen = () => {
      if (next !== socket) return;
      clear(connectTimer);
      connectTimer = null;
      attempts = 0;
      apply({ kind: 'open' });
    };
    next.onmessage = (ev) => {
      if (next !== socket) return;
      apply({ kind: 'frame', raw: ev.data });
      hand(ev.data);
    };
    next.onclose = () => drop(next);
    next.onerror = () => drop(next);
  };

  if (deps.wanted) connect();

  const stop = () => {
    if (stopped) return;
    const last = socket;
    socket = null;
    stopped = true;
    clear(tickTimer);
    clear(retryTimer);
    clear(connectTimer);
    tickTimer = retryTimer = connectTimer = null;
    if (last) {
      last.onopen = last.onmessage = last.onclose = last.onerror = null;
      try {
        last.close();
      } catch {
        // Already closed.
      }
    }
  };

  return {
    state: () => state,
    tap: () => apply({ kind: 'tap' }),
    stop,
    reconnect: () => {
      if (!stopped && socket) drop(socket);
    },
    command: sendOther,
  };
}
