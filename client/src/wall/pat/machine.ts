/**
 * Pat on the wall: her state as a pure function of (state, input, clock).
 *
 * Run ISA burrow-wall-command-center, F4 (ISC-42, 43, 45, 46, 50–59, 95, 98).
 * The states follow the voice service's own feed (Linux Voice Assistant's
 * peripheral WebSocket, docs/peripheral_api.md), never a timer standing in for
 * an event. The only clocks here are the watchdogs ISC-46 names, the short
 * grace that lets a continued conversation keep the light, and how long a
 * plain line stays up.
 *
 * Nothing in this file stores, logs or sends what she heard or said (ISC-95):
 * her words live in the state below only while her card is up, and are
 * forgotten shortly after it closes.
 */
import type { PatPhase } from '../contract.ts';

export const PAT_TIMING = {
  /** tts_finished or idle → the card starts to close. Plus the .45 s fade, well inside ISC-56's 1.5 s. */
  closeGraceMs: 700,
  /** Listening with no feed event for this long closes her (ISC-46). */
  quietListenMs: 20_000,
  /** Thinking or speaking with no feed event for this long closes her (ISC-46): the feed has no heartbeat. */
  holdMs: 90_000,
  /** A tap or a wake that nothing in the feed follows: the plain line, inside ISC-45's 5 s. */
  confirmMs: 4_000,
  /** How long a plain line stays on the card. */
  messageMs: 7_000,
  /** After the card closes, her words are dropped once the fade has finished (ISC-95). */
  forgetMs: 600,
  /**
   * A new connection gets the snapshot and then the last state event replayed,
   * which can be stale (real feed, 2026-11-21). A turn event this soon after
   * the snapshot, while she is closed, is that replay and never lights her.
   */
  connectSettleMs: 1_000,
  /** A tap this soon after a Stop is the same press, never a new start. */
  doubleTapWindowMs: 700,
} as const;

/** The plain lines, in words a child can read (ISC-45). */
export const PAT_LINES = {
  noHouse: "Pat can't reach the house right now. Try again in a little while.",
  error: "Pat didn't catch that. Please try again.",
  dropped: 'Pat stopped listening. Try again in a moment.',
  notReady: "Pat isn't ready yet. Try again in a moment.",
  muted: "Pat's microphone is off.",
} as const;

/** The word on her card for each phase (ISC-51). */
export const PAT_WORDS: Record<Exclude<PatPhase, 'idle'>, string> = {
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Pat',
  message: 'Sorry',
};

export type PatLink = 'connecting' | 'open' | 'closed';
export type PatCommand = 'start_listening' | 'cancel_run';

export interface PatState {
  /** This page's address carries voice=1, so it opens the feed at all. */
  wanted: boolean;
  link: PatLink;
  /** From the feed: true, false, or not said yet since the link opened. */
  haConnected: boolean | null;
  muted: boolean;
  phase: PatPhase;
  heard: string;
  answer: string;
  message: string;
  /** When a run she was opened for must show a pipeline event by, or the plain line shows. */
  confirmBy: number | null;
  /** The last feed event of this turn, for the ISC-46 watchdogs. */
  lastEventAt: number;
  /** When the card closes: the grace after tts_finished or idle, or the end of a plain line. */
  closeAt: number | null;
  /** When her words are dropped after the card closed. */
  forgetAt: number | null;
  /** Until when a turn event is a replay of the state at connect (connectSettleMs after the snapshot). */
  settleUntil: number | null;
  /** The next frame is the first since this connection's snapshot: the service's replay of its last state. */
  replayNext: boolean;
  /**
   * This connection has delivered the start of the run its events belong to
   * (a `listening` that is not the replay) since this turn began. Until it has,
   * a run's events are someone else's: from before the page connected, from a
   * run the page ended, or from the run before a new wake or start tap.
   */
  runSeen: boolean;
  /**
   * The page ended a turn the feed did not (endTurn): the rest of that run is
   * ignored, so its late words never open her card again. Lifted only by a
   * wake or the page's own start tap, never by a clock; an `idle` may be the
   * answer to the page's own cancel, never proof the run is over.
   */
  ignoring: boolean;
  /** When a tap last stopped her, so a second tap at once starts nothing (doubleTapWindowMs). */
  stoppedAt: number | null;
}

export type PatInput =
  | { kind: 'open' }
  | { kind: 'closed' }
  | { kind: 'frame'; raw: unknown }
  | { kind: 'tap' }
  | { kind: 'tick' };

export interface PatStep {
  state: PatState;
  command: PatCommand | null;
}

/** One feed message, checked for shape. */
export interface PatFeedEvent {
  event: string;
  data: Record<string, unknown>;
}

/**
 * A bound on what one frame may put on the card: the feed is local and
 * unauthenticated. Far past anything the card shows at its 30 px floor, so the
 * fit always sees the whole answer and draws its own ellipsis (ISC-55); a text
 * past the bound is cut and marked with one, never cut in silence.
 */
const MAX_TEXT = 4_000;
const TURN: readonly PatPhase[] = ['listening', 'thinking', 'speaking'];

export function initialPatState(wanted: boolean, now: number): PatState {
  return {
    wanted,
    link: wanted ? 'connecting' : 'closed',
    haConnected: null,
    muted: false,
    phase: 'idle',
    heard: '',
    answer: '',
    message: '',
    confirmBy: null,
    lastEventAt: now,
    closeAt: null,
    forgetAt: null,
    settleUntil: null,
    replayNext: false,
    runSeen: false,
    ignoring: false,
    stoppedAt: null,
  };
}

export function patActive(state: PatState): boolean {
  return state.phase !== 'idle';
}

/** True when this screen has a voice service answering on its own loopback. */
export function patAvailable(state: PatState): boolean {
  return state.wanted && state.link === 'open';
}

function inTurn(state: PatState): boolean {
  return TURN.includes(state.phase);
}

/**
 * Parse one frame off the socket. A frame that is not a JSON object with a
 * string `event` is not from the feed's protocol and is ignored on purpose:
 * the feed is local and unauthenticated, and nothing a frame says is logged.
 */
export function parseFeedFrame(raw: unknown): PatFeedEvent | null {
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { event, data } = value as { event?: unknown; data?: unknown };
  if (typeof event !== 'string' || event.length === 0) return null;
  const body = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  return { event, data: body };
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT).trimEnd()}…` : flat;
}

/** Open her card for a new turn: words cleared, light on. */
function openTurn(state: PatState, phase: PatPhase, now: number): PatState {
  return {
    ...state,
    phase,
    heard: '',
    answer: '',
    message: '',
    confirmBy: null,
    lastEventAt: now,
    closeAt: null,
    forgetAt: null,
  };
}

/**
 * A new run, by a wake or the page's own start tap: nothing this connection saw
 * or ended of an earlier run carries into it, so that run's late words wait for
 * the new run's own `listening` like any other run's.
 */
function newRun(state: PatState): PatState {
  return { ...state, runSeen: false, ignoring: false };
}

/** Keep the turn going in `phase`, opening it first if she was closed or showing a line. */
function continueTurn(state: PatState, phase: PatPhase, now: number): PatState {
  const base = inTurn(state) ? state : openTurn(state, phase, now);
  return { ...base, phase, lastEventAt: now, closeAt: null, forgetAt: null };
}

function showLine(state: PatState, line: string, now: number): PatState {
  return {
    ...state,
    phase: 'message',
    heard: '',
    answer: '',
    message: line,
    confirmBy: null,
    lastEventAt: now,
    closeAt: now + PAT_TIMING.messageMs,
    forgetAt: null,
  };
}

function close(state: PatState, now: number): PatState {
  if (state.phase === 'idle') return state;
  return { ...state, phase: 'idle', confirmBy: null, closeAt: null, forgetAt: now + PAT_TIMING.forgetMs };
}

function forget(state: PatState): PatState {
  return { ...state, heard: '', answer: '', message: '', forgetAt: null };
}

/**
 * A turn the feed has not ended. In a turn's phases `closeAt` is set only by
 * the feed's own end of it (tts_finished or idle, and its closing grace): only
 * a turn with none is one the page can end, and so cancel (endTurn).
 */
function liveTurn(state: PatState): boolean {
  return inTurn(state) && state.closeAt === null;
}

/**
 * The page has ended a turn the feed did not (a tap, a watchdog, the
 * microphone turned off or the house lost mid-turn, the link dropping): nothing more of that run
 * is shown (ISC-162, ISC-177), and on an open link the service is told at once
 * to cancel it (ISC-161).
 *
 * A cancel never waits for the link to come back. The feed names no run: its
 * snapshot carries the microphone, the volume, ha_connected and the last words,
 * and the frame replayed after it is the service's last state event (recorded on
 * the wall's Pi, tools/wall/fixtures/feed/ten-turns.jsonl), while cancel_run stops whatever is active when it arrives, a
 * ringing timer included (deploy/wall/lva_launch.py, cancel_run). On the return
 * the page cannot tell the turn it ended from a new "Hey Pat" or a timer that
 * began while it was away, so it sends nothing then. The link is a loopback
 * socket to the voice service, so it drops when that service restarts, and the
 * restart ends the run with it; after any other drop the run ends on the Pi by
 * itself, and `ignoring` keeps the rest of it off the card.
 */
function endTurn(ended: PatState): PatStep {
  const next: PatState = { ...ended, ignoring: true, runSeen: false };
  return { state: next, command: ended.link === 'open' ? 'cancel_run' : null };
}

/** The events of a run, which a replay at connect or a stopped run must not light her for. */
const RUN_EVENTS: ReadonlySet<string> = new Set(['listening', 'stt_text', 'thinking', 'tts_text', 'tts_speaking']);

function onEvent(state: PatState, ev: PatFeedEvent, now: number): PatState {
  // What this connection has delivered decides, never the card's phase: a tap lights the card
  // before any frame of its run has come. The first frame after the snapshot is the service's
  // replay of the state it was in at connect (fact 3, real feed): never shown, whatever it is.
  const replay = state.replayNext && state.settleUntil !== null && now < state.settleUntil;
  if (state.replayNext) state = { ...state, replayNext: false };
  // Whatever event it is, it is not shown and starts no run: a replayed wake must neither open her
  // nor count as a run's start. The one thing kept is the microphone's state,
  // which says no more than the snapshot did.
  if (replay && ev.event !== 'muted') return state;
  // The rest of a run the page ended: ignored until a wake or the page's own tap starts a new one
  // (fact 1, real feed). Not even its `listening` counts as a start.
  if (state.ignoring && RUN_EVENTS.has(ev.event)) return state;
  // A run's events show from its own `listening` on: any other event of a run this connection never
  // saw start belongs to a turn from before the page connected, or to one the page ended. A wake is
  // not that start, so a stopped run's late answer between a wake and its listening stays off the card.
  if (ev.event === 'listening') state = { ...state, runSeen: true };
  else if (RUN_EVENTS.has(ev.event) && !state.runSeen) return state;
  switch (ev.event) {
    case 'snapshot': {
      const ha = ev.data.ha_connected;
      return {
        ...state,
        muted: ev.data.muted === true,
        haConnected: ha === true ? true : ha === false ? false : state.haConnected,
        settleUntil: now + PAT_TIMING.connectSettleMs,
        replayNext: true,
        runSeen: false,
      };
    }
    case 'wake_word_detected': {
      // A wake is always a new run: the service hears "Hey Pat" only while no run of hers is active
      // (satellite.py, wakeup), so whatever came before it, the page's ended run included, is over.
      const fresh = newRun(state);
      if (state.haConnected === false) return showLine(fresh, PAT_LINES.noHouse, now);
      // The wake only says the chime is playing; the run is confirmed by what follows it.
      return { ...openTurn(fresh, 'listening', now), confirmBy: now + PAT_TIMING.confirmMs };
    }
    case 'listening':
      return { ...continueTurn(state, 'listening', now), confirmBy: null };
    case 'stt_text': {
      const next = continueTurn(state, inTurn(state) ? state.phase : 'listening', now);
      return { ...next, heard: cleanText(ev.data.text), confirmBy: null };
    }
    case 'thinking':
      return { ...continueTurn(state, 'thinking', now), confirmBy: null };
    case 'tts_text': {
      const next = continueTurn(state, 'speaking', now);
      return { ...next, answer: cleanText(ev.data.text), confirmBy: null };
    }
    case 'tts_speaking':
      return { ...continueTurn(state, 'speaking', now), confirmBy: null };
    case 'tts_finished':
    case 'idle': {
      // A plain line keeps its own clock; idle while closed means nothing.
      if (!inTurn(state)) return state;
      const at = now + PAT_TIMING.closeGraceMs;
      return { ...state, lastEventAt: now, confirmBy: null, closeAt: state.closeAt === null ? at : Math.min(state.closeAt, at) };
    }
    case 'pipeline_error':
      return inTurn(state) ? showLine(state, PAT_LINES.error, now) : state;
    case 'disconnected':
      // The house gone mid-turn ends the turn in patStep, whichever frame said so.
      return { ...state, haConnected: false };
    case 'zeroconf': {
      const status = ev.data.status;
      if (status === 'connected') return { ...state, haConnected: true };
      // The service starting up has not reached the house yet: the same news as `disconnected`.
      if (status === 'getting_started') return { ...state, haConnected: false };
      return state;
    }
    case 'muted': {
      // The feed sends `muted` with no data to mean muted (peripheral_api.md, the example's note).
      const muted = typeof ev.data.muted === 'boolean' ? ev.data.muted : true;
      const next = { ...state, muted };
      // The microphone turned off takes the light with it; patStep tells the service to cancel the run.
      return muted && inTurn(state) ? close(next, now) : next;
    }
    default:
      // Timers, media, volume, lights and buttons are the feed's other peripherals' business.
      return state;
  }
}

function onTap(state: PatState, now: number): PatStep {
  if (!state.wanted) return { state, command: null };
  if (inTurn(state)) {
    const cleared = { ...close(state, now), stoppedAt: now };
    // A Stop: the page clears itself at once, ignores what is left of this run, and cancels it. In the
    // closing grace the feed has already ended the run, so the card only goes: a cancel then would stop
    // whatever the service is doing by the time it arrives, a ringing timer included.
    return liveTurn(state) ? endTurn(cleared) : { state: cleared, command: null };
  }
  // Two taps in a row are one Stop, never a Stop and then a Start.
  if (state.stoppedAt !== null && now - state.stoppedAt < PAT_TIMING.doubleTapWindowMs) return { state, command: null };
  if (state.phase === 'message') return { state: close(state, now), command: null };
  if (state.link !== 'open') return { state: showLine(state, PAT_LINES.notReady, now), command: null };
  if (state.muted) return { state: showLine(state, PAT_LINES.muted, now), command: null };
  if (state.haConnected === false) return { state: showLine(state, PAT_LINES.noHouse, now), command: null };
  // The light comes on at the touch; the feed confirms the run, or the plain line shows.
  const opened = openTurn(newRun(state), 'listening', now);
  return { state: { ...opened, confirmBy: now + PAT_TIMING.confirmMs }, command: 'start_listening' };
}

/** The card's own clocks: the close after an answer, the confirm, the ISC-46 watchdogs, the forget. */
function onWatch(state: PatState, now: number): PatStep {
  let next = state;
  if (next.forgetAt !== null && now >= next.forgetAt && next.phase === 'idle') next = forget(next);
  if (next.phase === 'idle') return { state: next, command: null };
  if (next.closeAt !== null && now >= next.closeAt) return { state: close(next, now), command: null };
  // Each watchdog gives up on a run the feed has not ended, so the page ends it (endTurn).
  if (next.confirmBy !== null && now >= next.confirmBy) return endTurn(showLine(next, PAT_LINES.noHouse, now));
  // Twenty quiet seconds of listening is a house that went silent (real feed: one listening, then nothing,
  // and the snapshot still says connected): say so in words rather than drop the light bare (fact 2).
  if (next.phase === 'listening' && now - next.lastEventAt >= PAT_TIMING.quietListenMs) return endTurn(showLine(next, PAT_LINES.noHouse, now));
  if ((next.phase === 'thinking' || next.phase === 'speaking') && now - next.lastEventAt >= PAT_TIMING.holdMs) {
    return endTurn(close(next, now));
  }
  return { state: next, command: null };
}

/** The one transition function. Every time in it comes from `now`. */
export function patStep(state: PatState, input: PatInput, now: number): PatStep {
  switch (input.kind) {
    case 'open':
      return { state: { ...state, link: 'open', haConnected: null, replayNext: false, runSeen: false }, command: null };
    case 'closed': {
      // The link is down, so the turn ends with no command; endTurn says why none is owed for later. A turn
      // the feed had already ended keeps closing on its own clock.
      const next: PatState = { ...state, link: 'closed', haConnected: null };
      if (liveTurn(state)) return endTurn(showLine(next, PAT_LINES.dropped, now));
      return { state: next, command: null };
    }
    case 'frame': {
      const ev = parseFeedFrame(input.raw);
      if (!ev) return { state, command: null };
      const next = onEvent(state, ev, now);
      if (!liveTurn(state)) return { state: next, command: null };
      // The house gone mid-turn, whichever frame said so (`disconnected`, `zeroconf` getting_started, a
      // snapshot): the service lost Home Assistant, which says nothing of the run, so a queued transcript or
      // answer of it can still come. The feed did not end that run, so the page does, and nothing more of it shows.
      if (inTurn(next) && next.haConnected === false) return endTurn(showLine(next, PAT_LINES.noHouse, now));
      // The microphone turned off mid-turn closed her card: the same, with no line.
      if (ev.event === 'muted' && !inTurn(next)) return endTurn(next);
      return { state: next, command: null };
    }
    case 'tap':
      return onTap(state, now);
    case 'tick':
      return onWatch(state, now);
  }
}

/** The earliest time a tick would change something, or null when nothing is waiting. */
export function patNextDeadline(state: PatState): number | null {
  const times: number[] = [];
  if (state.forgetAt !== null) times.push(state.forgetAt);
  if (state.phase !== 'idle') {
    if (state.closeAt !== null) times.push(state.closeAt);
    if (state.confirmBy !== null) times.push(state.confirmBy);
    if (state.phase === 'listening') times.push(state.lastEventAt + PAT_TIMING.quietListenMs);
    if (state.phase === 'thinking' || state.phase === 'speaking') times.push(state.lastEventAt + PAT_TIMING.holdMs);
  }
  return times.length ? Math.min(...times) : null;
}

/** The small line under PAT on her button, in words (ISC-59, ISC-98). */
export function patButtonLine(state: PatState): string {
  if (!state.wanted) return 'lives on the kitchen wall';
  if (inTurn(state)) return 'tap to stop';
  if (state.link !== 'open') return "can't hear right now";
  if (state.muted) return 'microphone is off';
  if (state.haConnected === false) return "can't reach the house";
  return 'say "Hey Pat" or tap';
}

/** Which look her button wears, so a state is told by a word and a mark, never colour alone. */
export type PatButtonStatus = 'away' | 'waiting' | 'muted' | 'nohouse' | 'active' | 'ready';
export function patButtonStatus(state: PatState): PatButtonStatus {
  if (!state.wanted) return 'away';
  if (state.phase !== 'idle') return 'active';
  if (state.link !== 'open') return 'waiting';
  if (state.muted) return 'muted';
  if (state.haConnected === false) return 'nohouse';
  return 'ready';
}

/** One recorded frame: when it arrived (ms from the start of the recording) and its raw text. */
export interface PatRecordedFrame {
  at: number;
  frame: string;
}

/** What the wall showed after each recorded frame and each watchdog. */
export interface PatReplayRow {
  at: number;
  cause: string;
  phase: PatPhase;
  heard: string;
  answer: string;
  message: string;
}

/**
 * Replay recorded feed frames through the machine, ticking every watchdog in
 * between, for the merge lane's check against real feed recordings. The
 * recording opens the link at time 0, as the page does on connect.
 */
export function replayPatFeed(frames: readonly PatRecordedFrame[], untilMs?: number): PatReplayRow[] {
  const rows: PatReplayRow[] = [];
  let state = patStep(initialPatState(true, 0), { kind: 'open' }, 0).state;
  const push = (at: number, cause: string) =>
    rows.push({ at, cause, phase: state.phase, heard: state.heard, answer: state.answer, message: state.message });
  const runTicks = (until: number) => {
    for (let due = patNextDeadline(state); due !== null && due <= until; due = patNextDeadline(state)) {
      const before = state;
      state = patStep(state, { kind: 'tick' }, due).state;
      if (state.phase !== before.phase) push(due, 'tick');
      if (state === before) break;
    }
  };
  const sorted = [...frames].sort((a, b) => a.at - b.at);
  for (const { at, frame } of sorted) {
    runTicks(at);
    state = patStep(state, { kind: 'frame', raw: frame }, at).state;
    push(at, parseFeedFrame(frame)?.event ?? 'unreadable');
  }
  const last = sorted.length ? sorted[sorted.length - 1]!.at : 0;
  runTicks(untilMs ?? last + PAT_TIMING.holdMs + PAT_TIMING.messageMs);
  return rows;
}
