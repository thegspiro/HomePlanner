/**
 * PAT ON THE WALL — her presence (run ISA burrow-wall-command-center, F4;
 * ISC-42, 43, 45, 46, 50–59, 94, 95, 98, and ISC-9 for her three states).
 *
 * Every timed claim runs on a fake clock and a fake socket through the real
 * feed client and the real state machine. The rendered pieces are checked by
 * server rendering; what needs a layout engine (fit, motion, frame rate) is
 * named for its real-browser or on-the-Pi measure and not claimed here.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAT_FEED_URL, patFeedWanted, type PatPhase } from '../client/src/wall/contract.ts';
import { createPatFeed, PAT_CONNECT_TIMEOUT_MS, PAT_RECONNECT_MS, type PatFeed, type PatSocketLike } from '../client/src/wall/pat/feed.ts';
import { fitAnswer, PAT_ANSWER_FLOOR, PAT_ELLIPSIS } from '../client/src/wall/pat/fit.ts';
import {
  initialPatState,
  PAT_LINES,
  PAT_TIMING,
  patStep,
  replayPatFeed,
  type PatState,
} from '../client/src/wall/pat/machine.ts';
import { browserSocket, PatButton, PatButtonView, PatLayer, PatLayerView, patApiOf, usePat } from '../client/src/wall/pat/Pat.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const CSS = source('client/src/wall/wall-pat.css');

// ---------------------------------------------------------------- the fakes

class FakeClock {
  t = 1_000_000;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimer = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimer = (handle: unknown) => {
    this.timers.delete(handle as number);
  };
  /** Move time forward, firing every timer that falls due, in order. */
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
}

class FakeSocket implements PatSocketLike {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.({});
  }
  event(event: string, data?: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(data === undefined ? { event } : { event, data }) });
  }
  drop() {
    this.onclose?.({});
  }
}

interface Rig {
  clock: FakeClock;
  feed: PatFeed;
  sockets: FakeSocket[];
  socket: () => FakeSocket;
  states: PatState[];
  /** Whether the service is up: a connect while it is down fails at once, as loopback does. */
  serviceUp: boolean;
  /** When set, a connect to a service that is up opens on the next turn of the loop. */
  autoOpen: boolean;
}

function rig(opts: { wanted?: boolean; open?: boolean; ha?: boolean | null; muted?: boolean; throws?: boolean } = {}): Rig {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const states: PatState[] = [];
  const r = { clock, sockets, states, serviceUp: true, autoOpen: false } as Rig;
  r.feed = createPatFeed({
    url: PAT_FEED_URL,
    wanted: opts.wanted ?? true,
    openSocket: (url) => {
      if (opts.throws) throw new Error('SecurityError');
      const s = new FakeSocket(url);
      sockets.push(s);
      if (!r.serviceUp) queueFail(s);
      else if (r.autoOpen) clock.setTimer(() => s.onopen?.({}), 0);
      return s;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onChange: (s) => states.push(s),
  });
  // A refused loopback connect fails on the next turn of the loop; here, on the next zero-delay timer.
  function queueFail(s: FakeSocket) {
    clock.setTimer(() => s.onerror?.({}), 0);
  }
  r.socket = () => sockets[sockets.length - 1]!;
  if ((opts.wanted ?? true) && (opts.open ?? true) && !opts.throws) {
    r.socket().open();
    const ha = opts.ha === undefined ? true : opts.ha;
    r.socket().event('snapshot', { muted: opts.muted ?? false, volume: 0.6, ha_connected: ha, last_stt_text: null, last_tts_text: null });
    // The real feed replays its last state right after the snapshot; the page waits that out (connectSettleMs).
    clock.advance(PAT_TIMING.connectSettleMs);
  }
  return r;
}

const phase = (r: Rig): PatPhase => r.feed.state().phase;
const commands = (s: FakeSocket) => s.sent.map((x) => JSON.parse(x).command as string);
const WAKE = { wake_word_id: 'hey_pat', slot: 0, score: 0.97 };

/** One real-shaped turn, as peripheral_api.md orders it. */
function turn(r: Rig, heard = 'what is on the calendar today', answer = 'One thing left today: board game evening at six thirty.') {
  const s = r.socket();
  s.event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
  r.clock.advance(800);
  s.event('listening');
  r.clock.advance(2_500);
  s.event('stt_text', { text: heard });
  s.event('thinking');
  r.clock.advance(1_800);
  s.event('tts_text', { text: answer });
  s.event('tts_speaking');
  r.clock.advance(3_000);
  s.event('tts_finished');
}

// ---------------------------------------------------------------- the button

describe('ISC-42, ISC-43: her button', () => {
  test('tap start: tapping PAT sends start_listening and lights her at once, with no wake word', () => {
    const r = rig();
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['start_listening']);
    expect(phase(r)).toBe('listening');
    // The feed then confirms the run and she stays.
    r.clock.advance(700);
    r.socket().event('listening');
    r.clock.advance(PAT_TIMING.confirmMs + 1_000);
    expect(phase(r)).toBe('listening');
  });

  test('tap stop behind a door: her card is a stop control while she is up, and gone when she is idle', () => {
    // The PAT button sits on the home board's dock only; on THE DAY, FAMILY or
    // THE HOUSE the card is what a finger can reach.
    const card = (state: PatState) => renderToStaticMarkup(createElement(PatLayerView, { state, onStop: () => {} }));
    const r = rig();
    expect(card(r.feed.state())).not.toContain('data-pat="stop"');
    r.socket().event('listening');
    const up = card(r.feed.state());
    expect(up).toMatch(/<button type="button" class="wall-pat-stop" data-pat="stop" data-no-press="" aria-label="Stop Pat"><\/button>/);
    // The card's button is the same tap as PAT: it cancels her run and the light goes.
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['cancel_run']);
    expect(phase(r)).toBe('idle');
    expect(source('client/src/wall/pat/Pat.tsx')).toContain('return <PatLayerView state={state} onStop={toggle} />;');
    // It is the one part of the layer a finger can hit; the rest stays tap-through.
    expect(CSS).toMatch(/\.wall-pat-stop \{[^}]*inset: 0;[^}]*pointer-events: auto;/);
    expect(CSS).toMatch(/\.wall-pat \{[^}]*pointer-events: none;/);
  });

  test('the commands are the protocol\'s exact JSON, and nothing else is ever sent', () => {
    const r = rig();
    r.feed.tap();
    r.feed.tap();
    r.socket().event('muted', { muted: true });
    r.socket().event('muted', { muted: false });
    r.socket().event('idle');
    r.clock.advance(2_000);
    r.feed.tap();
    r.socket().event('listening');
    r.socket().event('thinking');
    r.socket().event('tts_speaking');
    r.feed.tap();
    expect(r.socket().sent).toEqual([
      '{"command":"start_listening"}', '{"command":"cancel_run"}',
      '{"command":"start_listening"}', '{"command":"cancel_run"}',
    ]);
  });
});

// ---------------------------------------------------------------- a Stop is one cancel_run (the Stop redesign)

/** Every file under a folder of the client, read for a sweep. */
function sourcesUnder(dir: string): { path: string; text: string }[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(ts|tsx|css)$/.test(name))
    .map((name) => ({ path: `${dir}/${name}`, text: source(`${dir}/${name}`) }));
}

describe('ISC-146: a Stop sends the voice service one cancel_run, and the page never touches the microphone', () => {
  const sent = (r: Rig) => r.sockets.flatMap((s) => s.sent);

  test('cancel: in every phase, the microphone on or off, a Stop clears her at once and sends one cancel_run, and nothing follows', () => {
    const into: Record<string, (s: FakeSocket) => void> = {
      'the chime after a wake': (s) => s.event('wake_word_detected', WAKE),
      listening: (s) => s.event('listening'),
      thinking: (s) => (s.event('listening'), s.event('thinking')),
      'her answer on the card before it plays': (s) => (s.event('listening'), s.event('thinking'), s.event('tts_text', { text: 'Sure.' })),
      speaking: (s) => (s.event('listening'), s.event('thinking'), s.event('tts_speaking'), s.event('tts_text', { text: 'Sure.' })),
    };
    for (const muted of [false, true]) {
      for (const [name, go] of Object.entries(into)) {
        const r = rig({ muted });
        go(r.socket());
        expect(phase(r), name).not.toBe('idle');
        r.feed.tap();
        // The page clears itself at the touch, before the feed answers.
        expect(phase(r), name).toBe('idle');
        expect(sent(r), name).toEqual(['{"command":"cancel_run"}']);
        r.clock.advance(PAT_TIMING.holdMs * 2);
        expect(sent(r), name).toEqual(['{"command":"cancel_run"}']);
      }
    }
  });

  test('cancel: a second tap within 700 ms of a Stop is the same press and starts nothing; a tap after that starts her', () => {
    const r = rig();
    r.socket().event('listening');
    r.feed.tap();
    r.clock.advance(699);
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['cancel_run']);
    expect(phase(r)).toBe('idle');
    r.clock.advance(1);
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['cancel_run', 'start_listening']);
    expect(phase(r)).toBe('listening');
  });

  test('cancel: the page has two commands, and no microphone command or stop_pipeline is anywhere in its Pat code', () => {
    expect(source('client/src/wall/pat/machine.ts')).toContain("export type PatCommand = 'start_listening' | 'cancel_run';");
    const wall = sourcesUnder('client/src/wall');
    expect(wall.length).toBeGreaterThan(30);
    for (const { path, text } of wall) expect(text, path).not.toMatch(/mute_mic/);
    const pat = patSources();
    expect(pat.length).toBeGreaterThanOrEqual(4);
    for (const { path, text } of pat) expect(text, path).not.toMatch(/stop_pipeline/);
  });
});

describe('ISC-161: whenever the page ends a turn the feed did not, it tells the service to cancel it', () => {
  const others = (s: FakeSocket) => commands(s).filter((c) => c !== 'start_listening');
  /** The service is back: the page's next socket opens by itself. */
  const comeBack = (r: Rig) => {
    r.serviceUp = true;
    r.autoOpen = true;
    for (let i = 0; i < 300 && r.feed.state().link !== 'open'; i++) r.clock.advance(50);
    r.autoOpen = false;
    expect(r.feed.state().link).toBe('open');
  };
  const snapshot = (r: Rig) => r.socket().event('snapshot', { muted: false, ha_connected: true });
  /** The link drops mid-turn and stays down for `downMs`, then the page connects again. */
  const dropFor = (r: Rig, downMs: number) => {
    r.serviceUp = false;
    r.socket().drop();
    r.clock.advance(downMs);
    comeBack(r);
  };

  test('ends a turn: a tap, each watchdog, the microphone turned off and the house lost mid-turn each send one cancel_run at once', () => {
    const endings: [string, (r: Rig) => void][] = [
      ['a tap', (r) => { r.socket().event('listening'); r.feed.tap(); }],
      ['the house lost mid-turn', (r) => { r.socket().event('listening'); r.socket().event('disconnected'); }],
      ['a wake nothing confirmed in 4 s', (r) => { r.socket().event('wake_word_detected', WAKE); r.clock.advance(PAT_TIMING.confirmMs); }],
      ['a start tap nothing confirmed in 4 s', (r) => { r.feed.tap(); r.clock.advance(PAT_TIMING.confirmMs); }],
      ['20 quiet seconds of listening', (r) => { r.socket().event('listening'); r.clock.advance(PAT_TIMING.quietListenMs); }],
      ['90 s of speaking', (r) => { r.socket().event('listening'); r.socket().event('tts_speaking'); r.clock.advance(PAT_TIMING.holdMs); }],
      ['the microphone turned off mid-turn', (r) => { r.socket().event('listening'); r.socket().event('muted', { muted: true }); }],
    ];
    for (const [name, end] of endings) {
      const r = rig();
      end(r);
      expect(['idle', 'message'], name).toContain(phase(r));
      expect(others(r.socket()), name).toEqual(['cancel_run']);
      r.clock.advance(60_000);
      expect(others(r.socket()), name).toEqual(['cancel_run']);
    }
  });

  test('ends a turn: a turn the feed itself ends (her answer finished, an error) is never cancelled', () => {
    const ends: [string, (s: FakeSocket) => void][] = [
      ['finished', (s) => (s.event('tts_finished'), s.event('idle'))],
      ['pipeline_error', (s) => s.event('pipeline_error', { reason: 'intent-failed' })],
    ];
    for (const [name, end] of ends) {
      const r = rig();
      r.socket().event('listening');
      r.socket().event('tts_speaking');
      end(r.socket());
      r.clock.advance(60_000);
      expect(commands(r.socket()), name).toEqual([]);
    }
  });

  test('a cancel never crosses a dropped link: what the service began while the wall was away (a new "Hey Pat", a ringing timer) is never stopped on its return', () => {
    // The snapshot and the replay name no run (peripheral_api.py: muted, volume, ha_connected, the last words;
    // then the last state event), and cancel_run stops whatever is active (deploy/wall/lva_launch.py cancel_run).
    const meanwhile: [string, { event: string; data?: Record<string, unknown> }][] = [
      ['the old turn ended and a new "Hey Pat" began', { event: 'listening' }],
      ['the old turn ended and a timer rang', { event: 'timer_ringing', data: { id: 't1', name: 'tea', total_seconds: 60, seconds_left: 0 } }],
      ['the old turn ended and nothing began', { event: 'idle' }],
    ];
    for (const [name, replay] of meanwhile) {
      const r = rig();
      r.socket().event('listening');
      r.socket().event('thinking');
      r.serviceUp = false;
      r.socket().drop();
      expect(r.feed.state().message, name).toBe(PAT_LINES.dropped);
      r.clock.advance(5_000);
      comeBack(r);
      snapshot(r);
      r.socket().event(replay.event, replay.data);
      r.clock.advance(60_000);
      expect(commands(r.socket()), name).toEqual([]);
    }
  });

  test('a cancel sent just before the link dropped is never sent again on its return', () => {
    const r = rig();
    r.socket().event('listening');
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['cancel_run']);
    dropFor(r, 1_000);
    snapshot(r);
    r.socket().event('listening'); // the replay: the stopped run, or a new one, the page cannot tell
    r.clock.advance(60_000);
    expect(commands(r.socket())).toEqual([]);
  });

  test('a turn the dropped link ended stays ended on the return: its late words never show, and a new wake does', () => {
    const r = rig();
    r.socket().event('listening');
    r.socket().event('stt_text', { text: 'what is for dinner' });
    r.socket().event('thinking');
    dropFor(r, 2_000);
    snapshot(r);
    r.socket().event('thinking'); // the replay
    r.clock.advance(PAT_TIMING.connectSettleMs + 300);
    // The old run, still going on the Pi, says its answer.
    r.socket().event('listening');
    r.socket().event('tts_text', { text: 'Tacos at six.' });
    r.socket().event('tts_speaking');
    expect(phase(r)).not.toBe('speaking');
    expect(r.feed.state().answer).toBe('');
    r.socket().event('tts_finished');
    r.socket().event('idle');
    r.socket().event('wake_word_detected', WAKE);
    r.socket().event('listening');
    expect(phase(r)).toBe('listening');
  });

  test('the house lost mid-turn ends the turn as the page ends one: one cancel_run, the line says she cannot reach the house, and that run\'s queued words never replace it', () => {
    const late: [string, (s: FakeSocket) => void][] = [
      ['a queued transcript', (s) => s.event('stt_text', { text: 'what is on the calendar' })],
      ['a queued answer', (s) => (s.event('thinking'), s.event('tts_text', { text: 'Board games at six.' }), s.event('tts_speaking'))],
      ['a queued listening', (s) => s.event('listening')],
    ];
    for (const [name, arrive] of late) {
      const r = rig();
      r.socket().event('listening');
      r.socket().event('disconnected');
      expect(commands(r.socket()), name).toEqual(['cancel_run']);
      expect(phase(r), name).toBe('message');
      expect(r.feed.state().message, name).toBe(PAT_LINES.noHouse);
      arrive(r.socket());
      expect(phase(r), name).toBe('message');
      expect(r.feed.state().message, name).toBe(PAT_LINES.noHouse);
      expect(r.feed.state().heard, name).toBe('');
      expect(r.feed.state().answer, name).toBe('');
      expect(commands(r.socket()), name).toEqual(['cancel_run']);
      // The house back and a new wake: that run shows.
      r.socket().event('zeroconf', { status: 'connected' });
      r.socket().event('wake_word_detected', WAKE);
      r.socket().event('listening');
      expect(phase(r), name).toBe('listening');
    }
  });
});

// ---------------------------------------------------------------- a command is sent only on an open socket

describe('a command is reported sent only when the socket was open as it went out', () => {
  /** The browser's WebSocket as it behaves: send throws while CONNECTING and discards in silence while CLOSING or CLOSED. */
  class BrowserLikeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static made: BrowserLikeSocket[] = [];
    readyState = BrowserLikeSocket.CONNECTING;
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    wire: string[] = [];
    constructor(readonly url: string) {
      BrowserLikeSocket.made.push(this);
    }
    send(data: string) {
      if (this.readyState === BrowserLikeSocket.CONNECTING) throw new Error('InvalidStateError');
      if (this.readyState !== BrowserLikeSocket.OPEN) return;
      this.wire.push(data);
    }
    close() {
      this.readyState = BrowserLikeSocket.CLOSING;
    }
  }
  const realSocket = globalThis.WebSocket;
  afterEach(() => {
    globalThis.WebSocket = realSocket;
    BrowserLikeSocket.made = [];
  });

  test('closing: STOP on a ringing timer while the socket is CLOSING (its close event not yet come) reads as not sent', () => {
    globalThis.WebSocket = BrowserLikeSocket as unknown as typeof WebSocket;
    const clock = new FakeClock();
    const feed = createPatFeed({
      url: PAT_FEED_URL,
      wanted: true,
      openSocket: browserSocket,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onChange: () => {},
    });
    const ws = BrowserLikeSocket.made[0]!;
    ws.readyState = BrowserLikeSocket.OPEN;
    ws.onopen?.({});
    ws.onmessage?.({ data: '{"event":"snapshot","data":{"muted":false,"ha_connected":true}}' });
    expect(feed.command('stop_timer_ringing')).toBe(true);
    expect(ws.wire).toEqual(['{"command":"stop_timer_ringing"}']);
    // The service closed the link: the browser is CLOSING, and its close event comes later.
    ws.readyState = BrowserLikeSocket.CLOSING;
    expect(feed.state().link).toBe('open');
    expect(feed.command('stop_timer_ringing')).toBe(false);
    expect(ws.wire).toEqual(['{"command":"stop_timer_ringing"}']);
    feed.stop();
  });

  test('closing: Pat\'s own tap on a CLOSING socket puts nothing on the wire, and the close event that follows ends her turn in words', () => {
    globalThis.WebSocket = BrowserLikeSocket as unknown as typeof WebSocket;
    const clock = new FakeClock();
    const feed = createPatFeed({
      url: PAT_FEED_URL,
      wanted: true,
      openSocket: browserSocket,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onChange: () => {},
    });
    const ws = BrowserLikeSocket.made[0]!;
    ws.readyState = BrowserLikeSocket.OPEN;
    ws.onopen?.({});
    ws.onmessage?.({ data: '{"event":"snapshot","data":{"muted":false,"ha_connected":true}}' });
    clock.advance(PAT_TIMING.connectSettleMs);
    ws.readyState = BrowserLikeSocket.CLOSING;
    feed.tap();
    expect(ws.wire).toEqual([]);
    ws.readyState = BrowserLikeSocket.CLOSED;
    ws.onclose?.({});
    expect(feed.state().phase).toBe('message');
    expect(feed.state().message).toBe(PAT_LINES.dropped);
    feed.stop();
  });
});

// ---------------------------------------------------------------- a run this connection saw start (review read 3)

describe('fact 3, review read 3: only a run this connection saw start is ever shown', () => {
  const connect = () => {
    const r = rig({ open: false });
    r.socket().open();
    r.socket().event('snapshot', { muted: false, ha_connected: true });
    return r;
  };

  test('a tap between the snapshot and the replay of the last turn: the old answer never shows, and the tap\'s turn still waits for its own start', () => {
    const r = connect();
    r.feed.tap();
    expect(phase(r)).toBe('listening');
    const confirmBy = r.feed.state().confirmBy;
    expect(confirmBy).not.toBeNull();
    // The service replays the state it was in at connect: the last turn's answer.
    r.socket().event('tts_text', { text: 'The answer to the last turn.' });
    expect(r.feed.state().answer).toBe('');
    expect(phase(r)).toBe('listening');
    expect(r.feed.state().confirmBy).toBe(confirmBy);
  });

  test('after the replay, the tap\'s own run lights her at once, inside the settle window too', () => {
    const r = connect();
    r.socket().event('listening'); // the replay
    r.feed.tap();
    r.clock.advance(80);
    r.socket().event('listening'); // her own run, from the tap
    expect(phase(r)).toBe('listening');
    expect(r.feed.state().confirmBy).toBeNull();
    r.socket().event('stt_text', { text: 'what is for dinner' });
    expect(r.feed.state().heard).toBe('what is for dinner');
  });

  test('a run already under way when the page connected is never shown, tapped or not, and the next run is', () => {
    const r = connect();
    r.socket().event('thinking'); // the replay
    r.clock.advance(PAT_TIMING.connectSettleMs + 500);
    r.socket().event('tts_text', { text: 'An answer to a question asked before the page connected.' });
    r.socket().event('tts_speaking');
    expect(phase(r)).toBe('idle');
    expect(r.feed.state().answer).toBe('');
    r.socket().event('tts_finished');
    r.socket().event('idle');
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
    r.socket().event('listening');
    r.socket().event('stt_text', { text: 'and now?' });
    expect(phase(r)).toBe('listening');
    expect(r.feed.state().heard).toBe('and now?');
  });
});

describe('fact 3, follow-up read: the replay after a snapshot is never shown, whatever event it is', () => {
  test('a replayed wake (the wall reconnected during the chime) opens nothing, and the old turn\'s words never show; a real wake later does', () => {
    const r = rig({ open: false });
    r.socket().open();
    r.socket().event('snapshot', { muted: false, ha_connected: true });
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 }); // the replay
    expect(phase(r)).toBe('idle');
    r.clock.advance(PAT_TIMING.connectSettleMs + 200);
    // The rest of the turn from before the reconnect.
    r.socket().event('stt_text', { text: 'a question from before the reconnect' });
    r.socket().event('thinking');
    r.socket().event('tts_text', { text: 'An answer to it.' });
    expect(phase(r)).toBe('idle');
    expect(r.feed.state().heard).toBe('');
    expect(r.feed.state().answer).toBe('');
    r.socket().event('tts_finished');
    r.socket().event('idle');
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
    expect(phase(r)).toBe('listening');
  });
});

// ---------------------------------------------------------------- when she cannot answer

describe('ISC-45: when she cannot answer, a plain line within 5 seconds', () => {
  const plain = (line: string) => {
    expect(line.length).toBeGreaterThan(10);
    expect(line.length).toBeLessThan(80);
    expect(line).not.toMatch(/pipeline|error|websocket|home assistant|\bHA\b|tts|stt|socket|server|null|undefined/i);
  };
  for (const line of Object.values(PAT_LINES)) test(`unreachable: the line reads plainly: ${line}`, () => plain(line));

  test('unreachable: a snapshot with ha_connected false, then a wake: the line at once', () => {
    const r = rig({ ha: false });
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.9 });
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.noHouse);
  });

  test('unreachable: a snapshot with ha_connected false, then a tap: the line at once, and no command', () => {
    const r = rig({ ha: false });
    r.feed.tap();
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.noHouse);
    expect(r.socket().sent).toEqual([]);
  });

  test('unreachable: disconnected mid-turn shows the line; zeroconf connected clears the cause', () => {
    const r = rig();
    r.socket().event('listening');
    r.socket().event('disconnected');
    expect(r.feed.state().message).toBe(PAT_LINES.noHouse);
    r.socket().event('zeroconf', { status: 'connected' });
    r.clock.advance(PAT_TIMING.messageMs);
    expect(phase(r)).toBe('idle');
    r.feed.tap();
    // The cancel is the page ending the turn the lost house cut off; the tap then starts a new one.
    expect(commands(r.socket())).toEqual(['cancel_run', 'start_listening']);
  });

  test('unreachable: pipeline_error mid-turn shows a line', () => {
    const r = rig();
    r.socket().event('listening');
    r.socket().event('pipeline_error', { reason: 'stt-stream-failed' });
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.error);
    expect(r.feed.state().message).not.toContain('stt-stream-failed');
  });

  test('unreachable: a feed that drops mid-turn shows a line', () => {
    const r = rig();
    r.socket().event('listening');
    r.socket().event('thinking');
    r.socket().drop();
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.dropped);
  });

  test('unreachable: a tap the feed never answers shows the line by 5 seconds, not before 4', () => {
    const r = rig();
    r.feed.tap();
    r.clock.advance(3_900);
    expect(phase(r)).toBe('listening');
    r.clock.advance(1_000);
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.noHouse);
  });

  test('unreachable: a wake that nothing follows shows the line by 5 seconds', () => {
    const r = rig();
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.9 });
    r.clock.advance(5_000);
    expect(phase(r)).toBe('message');
  });

  test('unreachable: a tap while the feed is not open (service restarting) shows a line, never a throw', () => {
    const r = rig({ open: false });
    r.feed.tap();
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.notReady);
  });

  test('a plain line closes by itself, and a tap closes it sooner', () => {
    const r = rig({ ha: false });
    r.feed.tap();
    r.clock.advance(PAT_TIMING.messageMs + 10);
    expect(phase(r)).toBe('idle');
    r.feed.tap();
    expect(phase(r)).toBe('message');
    r.feed.tap();
    expect(phase(r)).toBe('idle');
  });
});

// ---------------------------------------------------------------- the watchdogs

describe('ISC-46: watchdog — quiet listening closes at 20 s; thinking and speaking hold to their end or 90 s', () => {
  test('watchdog: listening with no feed event closes at 20 s, not before, with the plain line, then the board', () => {
    const r = rig();
    r.socket().event('listening');
    r.clock.advance(19_900);
    expect(phase(r)).toBe('listening');
    r.clock.advance(100);
    // The real feed's silently lost house looks exactly like this: say so in words (feed fact 2).
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.noHouse);
    r.clock.advance(PAT_TIMING.messageMs);
    expect(phase(r)).toBe('idle');
  });

  test('watchdog: a long thinking and a long answer keep the light well past 20 s', () => {
    const r = rig();
    r.socket().event('listening');
    r.socket().event('thinking');
    r.clock.advance(60_000);
    expect(phase(r)).toBe('thinking');
    r.socket().event('tts_text', { text: 'A long story.' });
    r.socket().event('tts_speaking');
    r.clock.advance(80_000);
    expect(phase(r)).toBe('speaking');
    r.socket().event('tts_finished');
    r.clock.advance(PAT_TIMING.closeGraceMs);
    expect(phase(r)).toBe('idle');
  });

  test('watchdog: thinking or speaking with no end event closes at 90 s', () => {
    for (const end of ['thinking', 'tts_speaking'] as const) {
      const r = rig();
      r.socket().event('listening');
      r.socket().event(end);
      r.clock.advance(89_900);
      expect(phase(r)).not.toBe('idle');
      r.clock.advance(100);
      expect(phase(r)).toBe('idle');
    }
  });

  test('watchdog: idle, pipeline_error and a closed feed each end thinking at once', () => {
    const ends: [string, (s: FakeSocket) => void, PatPhase][] = [
      ['idle', (s) => s.event('idle'), 'idle'],
      ['pipeline_error', (s) => s.event('pipeline_error', { reason: 'intent-failed' }), 'message'],
      ['closed feed', (s) => s.drop(), 'message'],
    ];
    for (const [, end, want] of ends) {
      const r = rig();
      r.socket().event('listening');
      r.socket().event('thinking');
      end(r.socket());
      r.clock.advance(PAT_TIMING.closeGraceMs);
      expect(phase(r)).toBe(want);
    }
  });
});

// ---------------------------------------------------------------- her presence

describe('ISC-50 to ISC-56: the glow, the words, the finish', () => {
  const layer = (state: PatState) => renderToStaticMarkup(createElement(PatLayerView, { state }));
  const stateAt = (go: (s: FakeSocket) => void) => {
    const r = rig();
    go(r.socket());
    return r.feed.state();
  };

  test('glow start: the wake opens her on the same clock tick, and the layer carries the scrim, the glow and the card', () => {
    const r = rig();
    const before = r.clock.t;
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.9 });
    expect(r.clock.t).toBe(before);
    expect(phase(r)).toBe('listening');
    const html = layer(r.feed.state());
    expect(html).toContain('data-pat-phase="listening"');
    for (const part of ['scrim', 'glow', 'card', 'state', 'answer']) expect(html).toContain(`data-pat="${part}"`);
    // The light is a ring on all four edges: the band's mask is the box less its content box.
    expect(CSS).toMatch(/\.wall-pat-band \{[^}]*padding: 20px;[^}]*content-box/);
    // It comes up inside 300 ms (ISC-50); the real measure is the stage capture at 300 ms on the Pi.
    expect(CSS).toMatch(/:not\(\[data-pat-phase="idle"\]\) \.wall-pat-glow \{[^}]*transition: opacity \.25s/);
  });

  test('glow start: a listening event alone (no wake, as a tap produces) opens her too', () => {
    expect(stateAt((s) => s.event('listening')).phase).toBe('listening');
  });

  test('words: listening, thinking and speaking show Listening, Thinking and Pat', () => {
    const cases: [(s: FakeSocket) => void, string][] = [
      [(s) => s.event('listening'), 'Listening'],
      [(s) => (s.event('listening'), s.event('thinking')), 'Thinking'],
      [(s) => (s.event('listening'), s.event('tts_text', { text: 'Hi.' })), 'Pat'],
    ];
    const words = cases.map(([go, want]) => {
      const html = layer(stateAt(go));
      const word = /data-pat="state"><span>([^<]*)<\/span>/.exec(html)?.[1];
      expect(word).toBe(want);
      return word;
    });
    expect(new Set(words).size).toBe(3);
  });

  test('motions: the three states bind three different animations, and a line holds still', () => {
    const bound = (phase: string) => {
      const rules = [...CSS.matchAll(new RegExp(`\\[data-pat-phase="${phase}"\\][^{]*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]!);
      return rules.map((r) => /animation:\s*([^;]+);/.exec(r)?.[1]).filter(Boolean).join(' | ');
    };
    const motions = ['listening', 'thinking', 'speaking'].map(bound);
    for (const m of motions) expect(m.length).toBeGreaterThan(0);
    expect(new Set(motions).size).toBe(3);
    expect(motions[0]).toContain('wall-pat-swell');
    expect(motions[1]).toMatch(/wall-pat-run 1\.3s/);
    expect(motions[2]).toMatch(/wall-pat-run 7s/);
    expect(bound('message')).toBe('');
  });

  test('heard: what she heard shows in quotes at 32 px or larger', () => {
    const html = layer(stateAt((s) => (s.event('listening'), s.event('stt_text', { text: 'what is for dinner' }))));
    expect(html).toContain('data-pat="heard">“what is for dinner”</div>');
    const size = Number(/\.wall-pat-heard \{[^}]*font-size: (\d+)px/.exec(CSS)?.[1]);
    expect(size).toBeGreaterThanOrEqual(32);
  });

  test('answer: tts_text shows as she starts to speak, at 44 px or larger', () => {
    const st = stateAt((s) => (s.event('listening'), s.event('thinking'), s.event('tts_text', { text: 'Movie night is at six thirty.' })));
    expect(st.phase).toBe('speaking');
    const html = layer(st);
    expect(html).toMatch(/data-pat="answer" style="font-size:48px">Movie night is at six thirty\.<\/div>/);
    expect(Number(/\.wall-pat-answer \{[^}]*font-size: (\d+)px/.exec(CSS)?.[1])).toBeGreaterThanOrEqual(44);
  });

  test('long answer: steps down to the 30 px floor, then ends in an ellipsis; she still says all of it', () => {
    // A stand-in for the box: 1312 px wide, 288 px tall, glyphs about half the size wide, lines 1.2 high.
    const box = (size: number, text: string) => {
      const perLine = Math.floor(1312 / (size * 0.5));
      const lines = Math.ceil(text.length / perLine);
      return lines * size * 1.2 <= 288;
    };
    const short = 'Movie night is at six thirty.';
    expect(fitAnswer(short, box)).toEqual({ size: 48, text: short });

    const medium = 'word '.repeat(60).trim();
    const m = fitAnswer(medium, box);
    expect(m.size).toBeLessThan(48);
    expect(m.size).toBeGreaterThanOrEqual(PAT_ANSWER_FLOOR);
    expect(m.text).toBe(medium);

    const long = Array.from({ length: 400 }, (_, i) => `w${i}`).join(' ');
    const l = fitAnswer(long, box);
    expect(l.size).toBe(PAT_ANSWER_FLOOR);
    expect(l.text.endsWith(PAT_ELLIPSIS)).toBe(true);
    expect(box(l.size, l.text)).toBe(true);
    // The longest run that fits: one more word would not.
    const kept = l.text.slice(0, -1).split(' ').length;
    expect(box(PAT_ANSWER_FLOOR, long.split(' ').slice(0, kept + 1).join(' ') + PAT_ELLIPSIS)).toBe(false);

    // The machine keeps her whole answer; only the card's copy is cut.
    const said = long.slice(0, 590).trim();
    const st = stateAt((s) => (s.event('listening'), s.event('tts_text', { text: said })));
    expect(st.answer).toBe(said);
  });

  test('long answer: the box the fit measures is the same box the answer draws in', () => {
    expect(CSS).toMatch(/\.wall-pat-answer \{[^}]*max-height: 288px;[^}]*overflow: hidden;/);
    expect(CSS).toMatch(/\.wall-pat-measure \{[^}]*left: 44px;[^}]*right: 44px;/);
    expect(CSS).toMatch(/\.wall-pat-card \{[^}]*padding: 30px 44px 34px;/);
  });

  test('finish: tts_finished closes the card and light within 1.5 s, the fade included', () => {
    const r = rig();
    turn(r);
    expect(phase(r)).toBe('speaking');
    r.clock.advance(PAT_TIMING.closeGraceMs);
    expect(phase(r)).toBe('idle');
    const fadeOut = Number.parseFloat(/\.wall-pat-glow \{[^}]*transition: opacity (\.\d+)s/.exec(CSS)?.[1] ?? 'NaN') * 1_000;
    expect(fadeOut).toBeGreaterThan(0);
    expect(PAT_TIMING.closeGraceMs + fadeOut).toBeLessThanOrEqual(1_500);
    expect(layer(r.feed.state())).toContain('data-pat-phase="idle"');
  });

  test('finish: unless she starts listening again inside the grace, which keeps the light', () => {
    const r = rig();
    turn(r);
    r.clock.advance(300);
    r.socket().event('listening');
    r.clock.advance(PAT_TIMING.closeGraceMs + 100);
    expect(phase(r)).toBe('listening');
  });

  test('a wake mid-answer starts a new turn and drops the old words', () => {
    const r = rig();
    turn(r, 'first question', 'first answer');
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.9 });
    expect(r.feed.state().heard).toBe('');
    expect(r.feed.state().answer).toBe('');
  });
});

// ---------------------------------------------------------------- the link

describe('ISC-57, ISC-58, ISC-59: her own feed, reconnecting, and screens without her', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test('local feed: the glow needs only the Pi\'s loopback feed, with the Burrow server unreachable', () => {
    let calls = 0;
    globalThis.fetch = (() => {
      calls += 1;
      return Promise.reject(new Error('the Burrow is unreachable'));
    }) as unknown as typeof fetch;
    const r = rig();
    expect(r.socket().url).toBe('ws://127.0.0.1:6055');
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.9 });
    expect(phase(r)).toBe('listening');
    expect(calls).toBe(0);
    // Her code imports nothing that reaches the Burrow server or Home Assistant.
    for (const file of patSources()) expect(file.text, file.path).not.toMatch(/from ['"][^'"]*\/api(\.ts)?['"]/);
  });

  test('reconnect: after the voice service restarts, the page is back on the feed within 10 s', () => {
    const r = rig();
    r.serviceUp = false;
    r.socket().drop();
    expect(r.feed.state().link).toBe('closed');
    // Down for 40 s: the page keeps trying, quietly, without piling up sockets.
    r.clock.advance(40_000);
    expect(r.sockets.length).toBeLessThan(15);
    expect(r.feed.state().link).toBe('closed');
    // The service is back; within 10 s a new socket is made and opens.
    r.serviceUp = true;
    r.autoOpen = true;
    const backAt = r.clock.t;
    let openAt: number | null = null;
    for (let step = 0; step < 150 && openAt === null; step++) {
      r.clock.advance(100);
      if (r.feed.state().link === 'open') openAt = r.clock.t;
    }
    expect(openAt).not.toBeNull();
    expect(openAt! - backAt).toBeLessThanOrEqual(10_000);
    r.socket().event('snapshot', { muted: false, ha_connected: true });
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['start_listening']);
    // The old sockets are let go: none still holds a handler.
    for (const s of r.sockets.slice(0, -1)) expect(s.onmessage).toBeNull();
  });

  test('back cache: a page brought back from the back-forward cache is on the feed again within 10 s, with no reload, and a tap starts her', () => {
    const r = rig();
    const first = r.socket();
    // Hidden in the cache, the socket was closed under the page and no close event reached it: a zombie the feed cannot notice.
    first.close();
    // Shown again: the page's pageshow handler makes the feed connect afresh.
    r.autoOpen = true;
    const shownAt = r.clock.t;
    r.feed.reconnect();
    for (let step = 0; step < 100 && r.feed.state().link !== 'open'; step++) r.clock.advance(100);
    expect(r.feed.state().link).toBe('open');
    expect(r.clock.t - shownAt).toBeLessThanOrEqual(10_000);
    expect(r.socket()).not.toBe(first);
    expect(first.onmessage).toBeNull();
    r.socket().event('snapshot', { muted: false, ha_connected: true });
    r.clock.advance(PAT_TIMING.connectSettleMs);
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['start_listening']);
    // The provider does that on a pageshow the cache restored, and nothing in the wall stops the feed on pagehide.
    const pat = source('client/src/wall/pat/Pat.tsx');
    expect(pat).toMatch(/const back = \(ev: PageTransitionEvent\) => \{\s*if \(ev\.persisted\) feed\.reconnect\(\);\s*\};/);
    expect(pat).toContain("window.addEventListener('pageshow', back);");
    expect(pat).toContain("window.removeEventListener('pageshow', back);");
    const wall = sourcesUnder('client/src/wall');
    expect(wall.length).toBeGreaterThan(30);
    for (const { path, text } of wall) expect(text, path).not.toContain('pagehide');
  });

  test('reconnect: a connect that hangs is dropped and tried again', () => {
    const r = rig({ open: false });
    expect(r.sockets.length).toBe(1);
    r.clock.advance(PAT_CONNECT_TIMEOUT_MS + 5_000);
    expect(r.sockets.length).toBeGreaterThan(1);
    expect(r.sockets[0]!.closed).toBe(true);
  });

  test('no service: a screen without voice=1 opens nothing, errors nothing, and says she lives on the kitchen wall', () => {
    expect(patFeedWanted('')).toBe(false);
    expect(patFeedWanted('?voice=0')).toBe(false);
    expect(patFeedWanted('?voice=1')).toBe(true);
    const r = rig({ wanted: false });
    r.clock.advance(60_000);
    expect(r.sockets).toEqual([]);
    r.feed.tap();
    expect(phase(r)).toBe('idle');
    const api = patApiOf(r.feed.state(), () => {});
    expect(api.available).toBe(false);
    const html = renderToStaticMarkup(createElement(PatButtonView, { state: r.feed.state(), onTap: () => {} }));
    expect(html).toContain('lives on the kitchen wall');
    expect(html).toContain('data-pat="button"');
    expect(html).toMatch(/^<button type="button"/);
  });

  test('no service: on the wall, a browser that refuses the socket is a closed link, never a throw', () => {
    const r = rig({ throws: true });
    expect(r.feed.state().link).toBe('closed');
    r.clock.advance(30_000);
    r.feed.tap();
    expect(r.feed.state().message).toBe(PAT_LINES.notReady);
    const html = renderToStaticMarkup(createElement(PatButtonView, { state: r.feed.state(), onTap: () => {} }));
    expect(html).toContain('data-pat-status="active"');
  });

  test('no service: outside a provider, the parts render as Pat away and do not throw', () => {
    const Probe = () => createElement('i', { 'data-available': String(usePat().available) });
    expect(renderToStaticMarkup(createElement(Probe))).toContain('data-available="false"');
    expect(renderToStaticMarkup(createElement(PatButton))).toContain('lives on the kitchen wall');
    expect(renderToStaticMarkup(createElement(PatLayer))).toContain('data-pat-phase="idle"');
  });
});

// ---------------------------------------------------------------- privacy

function patSources(): { path: string; text: string }[] {
  const dir = 'client/src/wall/pat';
  const files = readdirSync(join(ROOT, dir))
    .filter((name) => /\.(ts|tsx)$/.test(name) && statSync(join(ROOT, dir, name)).isFile())
    .map((name) => ({ path: `${dir}/${name}`, text: source(`${dir}/${name}`) }));
  return files;
}

describe('ISC-95: her words live only on the screen', () => {
  test('private: a whole conversation touches no storage, sends no request and logs nothing', () => {
    const touched: string[] = [];
    const trap = (name: string) => (..._args: unknown[]) => {
      touched.push(name);
      return undefined;
    };
    const storage = { getItem: trap('getItem'), setItem: trap('setItem'), removeItem: trap('removeItem'), clear: trap('clear'), key: trap('key'), length: 0 };
    const saved = {
      fetch: globalThis.fetch,
      log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug,
    };
    // Each global is put back exactly as it was: its own descriptor (a getter
    // stays a getter), or no property at all when there was none.
    const names = ['localStorage', 'sessionStorage', 'navigator', 'XMLHttpRequest', 'indexedDB'] as const;
    const had = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const));
    const plant = (name: (typeof names)[number], value: unknown) =>
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: true });
    try {
      globalThis.fetch = trap('fetch') as unknown as typeof fetch;
      console.log = console.info = console.warn = console.error = console.debug = trap('console');
      plant('localStorage', storage);
      plant('sessionStorage', storage);
      plant('XMLHttpRequest', function XMLHttpRequest() { touched.push('XMLHttpRequest'); });
      plant('indexedDB', { open: trap('indexedDB') });
      plant('navigator', { sendBeacon: trap('sendBeacon') });

      const r = rig();
      const heard = 'remind me about the dentist on tuesday';
      const answer = 'I will remind you about the dentist on Tuesday.';
      turn(r, heard, answer);
      r.socket().event('stt_text', { text: heard });
      r.feed.tap();
      r.feed.tap();
      r.socket().event('not json at all');
      r.socket().onmessage?.({ data: '{"event":' });
      r.clock.advance(30_000);

      expect(touched).toEqual([]);
      for (const sent of r.socket().sent) {
        expect(Object.keys(JSON.parse(sent))).toEqual(['command']);
        expect(sent).not.toContain('dentist');
      }
      // Once the card has closed and faded, her words are gone from the page's state too.
      expect(phase(r)).toBe('idle');
      expect(r.feed.state().heard).toBe('');
      expect(r.feed.state().answer).toBe('');
      expect(JSON.stringify(r.feed.state())).not.toContain('dentist');
    } finally {
      globalThis.fetch = saved.fetch;
      Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug });
      for (const name of names) {
        const descriptor = had.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
      }
    }
    for (const name of names) {
      expect(Object.getOwnPropertyDescriptor(globalThis, name), name).toEqual(had.get(name));
    }
  });

  test('private: her words stay through the card\'s fade and are gone once it has faded', () => {
    const r = rig();
    turn(r, 'what is for dinner tonight', 'Tacos, at six.');
    r.clock.advance(PAT_TIMING.closeGraceMs);
    expect(phase(r)).toBe('idle');
    // The card is fading: its words are still on it.
    expect(r.feed.state().answer).toBe('Tacos, at six.');
    r.clock.advance(PAT_TIMING.forgetMs);
    expect(r.feed.state().heard).toBe('');
    expect(r.feed.state().answer).toBe('');
    expect(PAT_TIMING.forgetMs).toBeGreaterThanOrEqual(450);
  });

  test('private: the snapshot\'s last words from before the page opened are never shown', () => {
    const r = rig({ open: false });
    r.socket().open();
    r.socket().event('snapshot', { muted: false, ha_connected: true, last_stt_text: 'an old secret', last_tts_text: 'an old answer' });
    expect(JSON.stringify(r.feed.state())).not.toContain('old');
  });

  test('private: no file of hers names a store, a request or a log (supporting sweep over a non-empty corpus)', () => {
    const files = patSources();
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const { path, text } of files) {
      expect(text.length, path).toBeGreaterThan(200);
      expect(text, path).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|sendBeacon|XMLHttpRequest|\bfetch\(|console\.|navigator\.|postMessage|caches\./);
    }
  });
});

// ---------------------------------------------------------------- muted

describe('ISC-98: the microphone muted', () => {
  const button = (state: PatState) => renderToStaticMarkup(createElement(PatButtonView, { state, onTap: () => {} }));

  test('muted: a muted snapshot, a muted event and an unmute each show on the button in words, with a mark', () => {
    const r = rig({ muted: true });
    expect(button(r.feed.state())).toContain('microphone is off');
    expect(button(r.feed.state())).toContain('data-pat-status="muted"');
    expect(CSS).toMatch(/\[data-pat-status="muted"\] \.wall-pat-orb-mark \{ display: block; \}/);
    r.socket().event('muted', { muted: false });
    expect(button(r.feed.state())).not.toContain('microphone is off');
    r.socket().event('muted');
    expect(button(r.feed.state())).toContain('microphone is off');
    expect(patApiOf(r.feed.state(), () => {}).muted).toBe(true);
  });

  test('muted: a tap while muted shows the plain line and sends nothing; muting mid-turn closes her', () => {
    const r = rig({ muted: true });
    r.feed.tap();
    expect(r.feed.state().message).toBe(PAT_LINES.muted);
    expect(r.socket().sent).toEqual([]);
    const s = rig();
    s.socket().event('listening');
    s.socket().event('muted', { muted: true });
    expect(phase(s)).toBe('idle');
  });
});

// ---------------------------------------------------------------- ISC-9, ISC-94, the repo's CSS rules

describe('ISC-9, ISC-94 and the repo guards: told without colour, moved without repaint', () => {
  test('her three states and her button states each carry a word or a mark of their own', () => {
    const lines = new Set<string>();
    for (const st of [
      initialPatState(false, 0),
      { ...initialPatState(true, 0), link: 'closed' as const },
      { ...initialPatState(true, 0), link: 'open' as const, muted: true },
      { ...initialPatState(true, 0), link: 'open' as const, haConnected: false },
      { ...initialPatState(true, 0), link: 'open' as const },
      { ...initialPatState(true, 0), link: 'open' as const, phase: 'listening' as const },
    ]) {
      lines.add(/<b>PAT<\/b><span>([^<]*)</.exec(renderToStaticMarkup(createElement(PatButtonView, { state: st, onTap: () => {} })))![1]!);
    }
    expect(lines.size).toBe(6);
  });

  test('only transform and opacity move, nothing is blurred live, and no custom property animates', () => {
    const frames = [...CSS.matchAll(/@keyframes ([\w-]+) \{(.*)\}/g)];
    expect(frames.length).toBeGreaterThanOrEqual(5);
    for (const [, name, body] of frames) {
      const props = [...body!.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      for (const p of props) expect(['transform', 'opacity'], `${name} animates ${p}`).toContain(p!);
    }
    expect(CSS).not.toMatch(/filter\s*:/);
    expect(CSS).not.toMatch(/@property/);
    expect(CSS).toMatch(/\.wall-pat-spin \{[^}]*will-change: transform;/);
  });

  test('no colour literal, no background or colour transition, every colour a token', () => {
    expect(CSS.length).toBeGreaterThan(2_000);
    expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(CSS).not.toMatch(/transition\s*:[^;]*background/i);
    expect(CSS).not.toMatch(/transition\s*:[^;]*colou?r/i);
    const used = new Set([...CSS.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]));
    for (const name of used) expect(name!, 'a known token').toMatch(/^--(pat-[\w-]+|surface|ink|ink-2|line|gold|gold-ink|accent|on-bg|on-bg-2)$/);
  });

  test('her controls are real buttons at least 64 px each way', () => {
    const html = renderToStaticMarkup(createElement(PatButtonView, { state: initialPatState(true, 0), onTap: () => {} }));
    expect(html).toMatch(/^<button type="button" class="wall-pat-button"/);
    expect(CSS).toMatch(/\.wall-pat-button \{[^}]*min-width: 64px;[^}]*min-height: 64px;/);
  });
});

// ---------------------------------------------------------------- replay, for the merge lane

describe('replay: recorded feed frames run through the same machine', () => {
  test('a recorded turn replays to listening, thinking, speaking and back to idle', () => {
    const frames = [
      { at: 0, frame: '{"event":"snapshot","data":{"muted":false,"ha_connected":true}}' },
      { at: 1_000, frame: '{"event":"wake_word_detected","data":{"wake_word_id":"hey_pat","slot":0,"score":0.98}}' },
      { at: 1_600, frame: '{"event":"listening"}' },
      { at: 4_000, frame: '{"event":"stt_text","data":{"text":"what time is it"}}' },
      { at: 4_010, frame: '{"event":"thinking"}' },
      { at: 6_000, frame: '{"event":"tts_text","data":{"text":"It is four o clock."}}' },
      { at: 6_050, frame: '{"event":"tts_speaking"}' },
      { at: 8_000, frame: '{"event":"tts_finished"}' },
      { at: 8_010, frame: '{"event":"idle"}' },
    ];
    const rows = replayPatFeed(frames);
    expect(rows.map((r) => r.phase)).toEqual(['idle', 'listening', 'listening', 'listening', 'thinking', 'speaking', 'speaking', 'speaking', 'speaking', 'idle']);
    expect(rows.at(-1)!.at).toBe(8_000 + PAT_TIMING.closeGraceMs);
  });

  test('the machine is pure: the same inputs give the same state, and the input state is never changed', () => {
    const s0 = initialPatState(true, 0);
    const frozen = JSON.stringify(s0);
    const a = patStep(s0, { kind: 'tap' }, 5);
    const b = patStep(s0, { kind: 'tap' }, 5);
    expect(a).toEqual(b);
    expect(JSON.stringify(s0)).toBe(frozen);
  });
});

// ---------------------------------------------------------------- the real feed, recorded on the wall's Pi

/**
 * Frames the pi-voice lane recorded from the real voice service on 2026-11-21
 * (tools/wall/fixtures/feed/). Order, data keys and timings are as recorded;
 * every heard and spoken text is neutral filler of the same length, so no
 * words from the studio are in the repo. Each test names what the real feed
 * does that the fake one did not.
 */
function recorded(name: string): { at: number; frame: string }[] {
  const lines = source(`tools/wall/fixtures/feed/${name}`).trim().split('\n').map((line) => JSON.parse(line) as { t: number; event: string; data: object });
  expect(lines.length).toBeGreaterThan(2);
  // `_feed_closed` is the recorder's own note that the socket closed, not a frame of the protocol.
  return lines.filter((line) => !line.event.startsWith('_')).map((line) => ({ at: line.t, frame: JSON.stringify({ event: line.event, data: line.data }) }));
}

describe('replay: frames recorded from the real feed', () => {
  test('ten turns in a row: each one opens, answers and closes, and the light never sticks', () => {
    const frames = recorded('ten-turns.jsonl');
    const rows = replayPatFeed(frames);
    // The connect: a snapshot, then the feed's replayed `idle`. Nothing lights.
    expect(rows.slice(0, 2).map((row) => row.phase)).toEqual(['idle', 'idle']);
    const lit = rows.filter((row, i) => row.phase === 'listening' && rows[i - 1]?.phase !== 'listening');
    // Nine asks, and the one follow-up listen Home Assistant opened by itself after a question
    // (recorded before the launcher's one-ask-one-answer patch, ISC-99).
    expect(lit.length).toBe(10);
    // Every turn ends idle exactly at the grace after tts_finished, unless she listened again inside it (ISC-56).
    for (const finished of frames.filter((f) => f.frame.includes('"tts_finished"'))) {
      const after = rows.find((row) => row.at >= finished.at + PAT_TIMING.closeGraceMs && row.at <= finished.at + PAT_TIMING.closeGraceMs + 1 && row.phase === 'idle');
      const again = frames.some((f) => f.frame.includes('"listening"') && f.at >= finished.at && f.at < finished.at + PAT_TIMING.closeGraceMs);
      // A tts_finished that lands while a plain line shows leaves the line on its own clock.
      const onLine = rows.find((row) => row.at === finished.at && row.cause === 'tts_finished')?.phase === 'message';
      if (!again && !onLine) expect(after, `idle after tts_finished at ${finished.at}`).toBeDefined();
    }
    expect(rows.at(-1)!.phase).toBe('idle');
  });

  test('the real feed sends tts_speaking before tts_text in most turns: the answer still lands on her card', () => {
    const frames = recorded('ten-turns.jsonl');
    const speakingFirst = frames.filter((f, i) => f.frame.includes('"tts_speaking"') && frames[i + 1]?.frame.includes('"tts_text"'));
    expect(speakingFirst.length).toBeGreaterThan(3);
    const rows = replayPatFeed(frames);
    for (const first of speakingFirst) {
      const text = rows.find((row) => row.at > first.at && row.cause === 'tts_text')!;
      expect(text.phase).toBe('speaking');
      expect(text.answer.length).toBeGreaterThan(0);
    }
  });

  test('a turn that ended in a follow-up listen then an error shows the plain line, then the board', () => {
    const rows = replayPatFeed(recorded('ten-turns.jsonl'));
    const error = rows.find((row) => row.cause === 'pipeline_error')!;
    expect(error.phase).toBe('message');
    expect(error.message).toBe(PAT_LINES.error);
    const after = rows.find((row) => row.at > error.at && row.phase === 'idle')!;
    expect(after.at - error.at).toBe(PAT_TIMING.messageMs);
  });

  test('Home Assistant silently gone: one listening, then nothing; at 20 s the card says so in words, never a bare drop', () => {
    const rows = replayPatFeed(recorded('ha-unreachable-tap.jsonl'));
    const listening = rows.find((row) => row.cause === 'listening')!;
    expect(listening.phase).toBe('listening');
    const tick = rows.find((row) => row.at > listening.at && row.cause === 'tick')!;
    expect(tick.at - listening.at).toBe(PAT_TIMING.quietListenMs);
    expect(tick.phase).toBe('message');
    expect(tick.message).toBe(PAT_LINES.noHouse);
    // The mute that followed (someone muting the wall) leaves her closed.
    expect(rows.find((row) => row.cause === 'muted')!.phase).toBe('idle');
  });

  test('a state replayed right after the snapshot never lights her; the same event once the connect has settled does', () => {
    // Seen by the main session on the real feed: an idle, quiet service answered a new connection
    // with its snapshot and then a stale `listening`.
    const snapshot = '{"event":"snapshot","data":{"muted":false,"ha_connected":true}}';
    for (const stale of ['listening', 'tts_speaking', 'thinking']) {
      const rows = replayPatFeed([{ at: 0, frame: snapshot }, { at: 3, frame: `{"event":"${stale}","data":{}}` }]);
      expect(rows.map((row) => row.phase), stale).toEqual(['idle', 'idle']);
    }
    const live = replayPatFeed([{ at: 0, frame: snapshot }, { at: PAT_TIMING.connectSettleMs, frame: '{"event":"listening","data":{}}' }]);
    expect(live[1]!.phase).toBe('listening');
  });

  test('a tap that stopped a run while it was still listening: the rest of that run never lights her again', () => {
    // The tap cancels the run, and the service drops the rest of it; should any of that run still
    // reach the page, the page cleared itself at the tap and ignores it.
    const r = rig();
    r.socket().event('listening');
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['cancel_run']);
    expect(phase(r)).toBe('idle');
    r.clock.advance(3_000);
    r.socket().event('stt_text', { text: 'what is for dinner' });
    r.socket().event('thinking');
    r.clock.advance(1_500);
    r.socket().event('tts_speaking');
    r.socket().event('tts_text', { text: 'Tacos tonight.' });
    expect(phase(r)).toBe('idle');
    expect(r.feed.state().heard).toBe('');
    r.socket().event('tts_finished');
    r.socket().event('idle');
    // That run is over: the next wake is a new turn and lights her.
    r.clock.advance(2_000);
    r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
    expect(phase(r)).toBe('listening');
  });
});

// ---------------------------------------------------------------- a run the page ended stays ended

describe('ISC-162: a run the wall gave up on never puts its late words on the card', () => {
  test('gave up: after each of the three watchdogs the late events of that run leave the card as it was, and a new wake still opens her', () => {
    const giveUps: [string, (r: Rig) => void][] = [
      ['a wake nothing confirmed in 4 s', (r) => { r.socket().event('wake_word_detected', WAKE); r.clock.advance(PAT_TIMING.confirmMs); }],
      ['20 quiet seconds of listening', (r) => { r.socket().event('listening'); r.clock.advance(PAT_TIMING.quietListenMs); }],
      ['90 s of thinking', (r) => { r.socket().event('listening'); r.socket().event('thinking'); r.clock.advance(PAT_TIMING.holdMs); }],
    ];
    const late = (r: Rig) => {
      const s = r.socket();
      s.event('listening');
      s.event('stt_text', { text: 'a question from the run she gave up on' });
      s.event('thinking');
      s.event('tts_text', { text: 'A late answer.' });
      s.event('tts_speaking');
    };
    const card = (r: Rig) => ({ phase: phase(r), heard: r.feed.state().heard, answer: r.feed.state().answer, message: r.feed.state().message });
    for (const [name, giveUp] of giveUps) {
      const r = rig();
      giveUp(r);
      const shown = card(r);
      expect(['message', 'idle'], name).toContain(shown.phase);
      late(r);
      expect(card(r), name).toEqual(shown);
      // And once the plain line has gone too: the old run never comes back on its own.
      r.clock.advance(PAT_TIMING.messageMs + PAT_TIMING.forgetMs);
      late(r);
      expect(card(r), name).toEqual({ phase: 'idle', heard: '', answer: '', message: '' });
      r.socket().event('wake_word_detected', WAKE);
      expect(phase(r), name).toBe('listening');
    }
  });
});

describe('ISC-177: nothing of a stopped run reaches a later turn', () => {
  test('stopped run: Stop while thinking, start again by a tap or a wake, and the old run\'s answer never lands on the new card', () => {
    for (const again of ['tap', 'wake'] as const) {
      const r = rig();
      const s = r.socket();
      s.event('listening');
      s.event('stt_text', { text: 'what is for dinner' });
      s.event('thinking');
      r.feed.tap();
      expect(phase(r), again).toBe('idle');
      r.clock.advance(1_000);
      if (again === 'tap') r.feed.tap();
      else s.event('wake_word_detected', WAKE);
      expect(phase(r), again).toBe('listening');
      // The stopped run's answer arrives late, before the new run's own start.
      s.event('tts_text', { text: 'Tacos tonight.' });
      s.event('tts_speaking');
      expect(r.feed.state().answer, again).toBe('');
      expect(phase(r), again).toBe('listening');
      // The new run's own events show.
      s.event('listening');
      s.event('stt_text', { text: 'and for pudding?' });
      expect(r.feed.state().heard, again).toBe('and for pudding?');
    }
  });
});

describe('ISC-166: a first word too long for the card is cut inside itself, so the ellipsis shows', () => {
  // The same stand-in for the box as the long-answer test: it wraps inside a word, as overflow-wrap: anywhere does.
  const box = (size: number, text: string) => Math.ceil(Array.from(text).length / Math.floor(1312 / (size * 0.5))) * size * 1.2 <= 288;

  test('long word: a 1,000-character unbroken answer ends in an ellipsis and passes the fit\'s own measure', () => {
    const url = `https://example.com/${'a'.repeat(980)}`;
    for (const answer of [url, `${url} and then some more words`]) {
      const fit = fitAnswer(answer, box);
      expect(fit.size).toBe(PAT_ANSWER_FLOOR);
      expect(fit.text.endsWith(PAT_ELLIPSIS)).toBe(true);
      expect(box(fit.size, fit.text)).toBe(true);
      expect(url.startsWith(fit.text.slice(0, -1))).toBe(true);
      // The longest cut that fits: one more character would not.
      expect(box(PAT_ANSWER_FLOOR, url.slice(0, fit.text.length) + PAT_ELLIPSIS)).toBe(false);
    }
    // The cut falls between characters, never inside one.
    const marks = '😀'.repeat(1_000);
    const cut = fitAnswer(marks, box).text;
    expect(box(PAT_ANSWER_FLOOR, cut)).toBe(true);
    expect(cut).toMatch(/^(😀)+…$/u);
  });
});

describe('ISC-55: a long answer reaches the card whole', () => {
  test('long answer: a 1,200-character answer reaches the fit whole, and only an absurd one is cut, with an ellipsis', () => {
    const r = rig();
    const words = 'one two three four five six seven eight nine ten '.repeat(24).trim();
    expect(words.length).toBeGreaterThan(1_100);
    r.socket().event('listening');
    r.socket().event('thinking');
    r.socket().event('tts_text', { text: words });
    // The whole answer is kept, so the card steps down to its floor and draws its own ellipsis.
    expect(r.feed.state().answer).toBe(words);
    const absurd = 'word '.repeat(2_000).trim();
    r.socket().event('tts_text', { text: absurd });
    const kept = r.feed.state().answer;
    expect(kept.endsWith('…')).toBe(true);
    expect(kept.length).toBeLessThanOrEqual(4_001);
  });
});

// ---------------------------------------------------------------- review read 2 (2026-11-22)

describe('review read 2: a new turn, by wake or by tap, has seen nothing of an earlier run', () => {
  test('new turn: a wake after a turn reached listening holds the old turn\'s queued answer off the new card until the new run\'s own start', () => {
    const r = rig();
    const s = r.socket();
    s.event('listening');
    s.event('stt_text', { text: 'what is for dinner' });
    s.event('thinking');
    s.event('wake_word_detected', WAKE);
    expect(phase(r)).toBe('listening');
    // The old turn's answer, queued behind the wake, arrives before the new run's listening.
    s.event('tts_text', { text: 'Tacos tonight.' });
    s.event('tts_speaking');
    expect(phase(r)).toBe('listening');
    expect(r.feed.state().answer).toBe('');
    expect(r.feed.state().heard).toBe('');
    // The new run's own start, then its words.
    s.event('listening');
    s.event('stt_text', { text: 'and for pudding?' });
    expect(r.feed.state().heard).toBe('and for pudding?');
    expect(commands(s)).toEqual([]);
  });

  test('new turn: a start tap after a turn that finished normally holds that turn\'s late words off the new card until the tap\'s own run starts', () => {
    const r = rig();
    turn(r, 'first question', 'first answer');
    r.clock.advance(PAT_TIMING.closeGraceMs + PAT_TIMING.forgetMs);
    expect(phase(r)).toBe('idle');
    r.feed.tap();
    expect(commands(r.socket())).toEqual(['start_listening']);
    r.socket().event('tts_text', { text: 'first answer, said again late' });
    expect(phase(r)).toBe('listening');
    expect(r.feed.state().answer).toBe('');
    r.socket().event('listening');
    r.socket().event('stt_text', { text: 'second question' });
    expect(r.feed.state().heard).toBe('second question');
  });
});

describe('review read 2: every frame that says the house is gone mid-turn ends the turn the one way', () => {
  test('house gone: disconnected, zeroconf getting_started and a snapshot saying so each end a live turn with the line and one cancel_run, and that run\'s queued words never replace it', () => {
    const ways: [string, (r: Rig) => void][] = [
      ['disconnected while listening', (r) => { r.socket().event('listening'); r.socket().event('disconnected'); }],
      ['zeroconf getting_started while listening', (r) => { r.socket().event('listening'); r.socket().event('zeroconf', { status: 'getting_started' }); }],
      ['zeroconf getting_started while thinking', (r) => { r.socket().event('listening'); r.socket().event('thinking'); r.socket().event('zeroconf', { status: 'getting_started' }); }],
    ];
    for (const [name, lose] of ways) {
      const r = rig();
      lose(r);
      expect(phase(r), name).toBe('message');
      expect(r.feed.state().message, name).toBe(PAT_LINES.noHouse);
      expect(commands(r.socket()), name).toEqual(['cancel_run']);
      r.socket().event('stt_text', { text: 'what is on the calendar' });
      r.socket().event('tts_text', { text: 'Board games at six.' });
      expect(r.feed.state().message, name).toBe(PAT_LINES.noHouse);
      expect(r.feed.state().answer, name).toBe('');
      r.clock.advance(60_000);
      expect(commands(r.socket()), name).toEqual(['cancel_run']);
    }
    // A tap made between the link opening and its snapshot, which then says the house is gone.
    const r = rig({ open: false });
    r.socket().open();
    r.feed.tap();
    r.socket().event('snapshot', { muted: false, ha_connected: false });
    expect(phase(r)).toBe('message');
    expect(r.feed.state().message).toBe(PAT_LINES.noHouse);
    expect(commands(r.socket())).toEqual(['start_listening', 'cancel_run']);
  });
});

describe('review read 2: once the feed has ended a turn, nothing in its closing moment sends a cancel', () => {
  const closingAfter: [string, (s: FakeSocket) => void][] = [
    ['tts_finished', (s) => s.event('tts_finished')],
    ['idle', (s) => s.event('idle')],
  ];
  const inGrace = (end: (s: FakeSocket) => void) => {
    const r = rig();
    r.socket().event('listening');
    r.socket().event('thinking');
    r.socket().event('tts_speaking');
    r.socket().event('tts_text', { text: 'Tacos at six.' });
    end(r.socket());
    r.clock.advance(PAT_TIMING.closeGraceMs / 2);
    expect(phase(r)).toBe('speaking');
    return r;
  };

  test('grace: a tap in the closing grace clears the card at once and sends nothing, and a second tap at once starts nothing', () => {
    for (const [name, end] of closingAfter) {
      const r = inGrace(end);
      r.feed.tap();
      expect(phase(r), name).toBe('idle');
      r.feed.tap();
      expect(phase(r), name).toBe('idle');
      r.clock.advance(60_000);
      expect(commands(r.socket()), name).toEqual([]);
    }
  });

  test('grace: the microphone turned off, the house lost or the link dropping in the closing grace sends nothing, and the card closes as it was closing', () => {
    const moments: [string, (r: Rig) => void][] = [
      ['muted', (r) => r.socket().event('muted', { muted: true })],
      ['disconnected', (r) => r.socket().event('disconnected')],
      ['zeroconf getting_started', (r) => r.socket().event('zeroconf', { status: 'getting_started' })],
      ['the link dropped', (r) => { r.serviceUp = false; r.socket().drop(); }],
    ];
    for (const [ending, end] of closingAfter) {
      for (const [name, moment] of moments) {
        const r = inGrace(end);
        moment(r);
        expect(r.feed.state().message, `${ending}, ${name}`).toBe('');
        r.clock.advance(PAT_TIMING.closeGraceMs);
        expect(phase(r), `${ending}, ${name}`).toBe('idle');
        r.clock.advance(60_000);
        expect(r.sockets.flatMap((s) => commands(s)), `${ending}, ${name}`).toEqual([]);
      }
    }
  });
});

describe('review read 2, disproved: her answer is fitted in the face it is drawn in, because the wall loads no font', () => {
  test('fonts: the one web font is the Shire headings\' (shire.css), and it never reaches her answer, so every face her answer draws in is installed and there from the first layout', () => {
    const client = sourcesUnder('client/src');
    expect(client.length).toBeGreaterThan(100);
    for (const { path, text } of client) {
      if (!path.endsWith('client/src/shire.css')) expect(text, path).not.toContain('@font-face');
      expect(text, path).not.toContain('new FontFace');
    }
    // The Shire's headings are fixed words. The rules that wear its face name none of Pat's layer, only the name on
    // her door, and the stacks her answer inherits are not redefined.
    const shire = source('client/src/shire.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(shire.match(/@font-face/g)).toHaveLength(1);
    const wearing = [...shire.matchAll(/([^{}]+)\{[^{}]*var\(--shire-font\)[^{}]*\}/g)].map((m) => m[1]!);
    expect(wearing).toHaveLength(2);
    expect(wearing.join(' ').match(/\.wall-pat[\w-]*/g)).toEqual(['.wall-pat-door-words']);
    expect(shire).not.toMatch(/--(?:wall-serif|display|body)\s*:/);
    expect(source('client/index.html')).not.toContain('@font-face');
    expect(source('design/tokens.css')).not.toContain('@font-face');
    expect(source('design/tokens.css')).toContain("--wall-serif: 'Iowan Old Style', P052, 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif;");
  });
});
