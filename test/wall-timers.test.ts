/**
 * TIMERS ON THE WALL (run ISA burrow-wall-command-center, F8: ISC-112 to
 * ISC-127, ISC-140, ISC-141, ISC-150).
 *
 * Every timed claim runs on a fake clock and a fake socket through the real
 * Pat feed client, the real feed bridge and the real timers controller and
 * model, as the page wires them. Frames are shaped as the voice software's
 * `linux_voice_assistant/satellite.py` and `peripheral_api.py` send them
 * (read 2026-11-21). The rendered pieces are checked by server rendering and
 * by calling their tap handlers; what needs a layout engine (whether a pill
 * fits whole, whether the list fits the screen, the motion) is named for its
 * real-browser measure and not claimed here.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAT_FEED_URL } from '../client/src/wall/contract.ts';
import { createPatFeed, PAT_RECONNECT_MS, type PatFeed, type PatSocketLike } from '../client/src/wall/pat/feed.ts';
import { PAT_TIMING } from '../client/src/wall/pat/machine.ts';
import { createFreshWatch, FRESH_CHECK_MS } from '../client/src/wall/home/fresh.ts';
import { WALL_IDLE_MS } from '../client/src/wall/views/auto-view.ts';
import { patNowOf } from '../client/src/wall/pat/Pat.tsx';
import { wallMayReload } from '../client/src/wall/reload-rule.ts';
import { WallHeader } from '../client/src/wall/home/WallHeader.tsx';
import { createFeedBridge } from '../client/src/wall/timers/bridge.ts';
import { createWallTimers, type WallTimers } from '../client/src/wall/timers/controller.ts';
import {
  cleanTimerName,
  fitPills,
  houseShortDate, nextPillFit, pillShape, pillsShown, timerClock, type PillFit, type WallTimer,
  missedWords,
  pillPlan,
  pillsFit,
  TIMER_LIST_PAGE,
  TIMER_PILLS_MAX,
  TIMER_RING_LIMIT_SECONDS,
  TIMER_TIMING,
  timerLabel,
  timersStep,
  initialTimersState,
  timerSecondsLeft,
  timerShortName,
  timersHoldReload,
  type TimersState,
  type TimerRing,
  type TimerMissed,
} from '../client/src/wall/timers/model.ts';
import { cancelAskFor, missedButton, pillButtons, TimerPillsView, TimersLayerView, TimersShow, timersNowOf } from '../client/src/wall/timers/Timers.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const CSS = source('client/src/wall/wall-timers.css');

// ---------------------------------------------------------------- the fakes

class FakeClock {
  t = 1_795_000_000_000;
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
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
  event(event: string, data?: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(data === undefined ? { event } : { event, data }) });
  }
}

interface Rig {
  clock: FakeClock;
  feed: PatFeed;
  timers: WallTimers;
  sockets: FakeSocket[];
  socket: () => FakeSocket;
  /** Every command sent on every socket, in order. */
  sent: () => string[];
  /** Open a fresh connection: the snapshot, and the replay of the service's last state when given. */
  connect: (replay?: { event: string; data?: Record<string, unknown> }) => void;
}

/** The page's wiring: Pat's feed hands every frame to the bridge, the timers listen and send through it. `start` sets the clock before anything reads it. */
function rig(start?: number): Rig {
  const clock = new FakeClock();
  if (start !== undefined) clock.t = start;
  const sockets: FakeSocket[] = [];
  const bridge = createFeedBridge();
  const feed = createPatFeed({
    url: PAT_FEED_URL,
    wanted: true,
    openSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onChange: () => {},
    onFrame: bridge.frame,
  });
  bridge.attach(feed.command);
  const timers = createWallTimers({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange: () => {}, send: bridge.send });
  bridge.listen(timers.frame);
  const r: Rig = {
    clock,
    feed,
    timers,
    sockets,
    socket: () => sockets[sockets.length - 1]!,
    sent: () => sockets.flatMap((s) => s.sent.map((x) => JSON.parse(x).command as string)),
    connect: (replay) => {
      const s = r.socket();
      s.onopen?.({});
      s.event('snapshot', { muted: false, volume: 0.6, ha_connected: true, last_stt_text: null, last_tts_text: null });
      if (replay) s.event(replay.event, replay.data);
      clock.advance(PAT_TIMING.connectSettleMs);
    },
  };
  r.connect();
  return r;
}

const data = (id: string, name: string, total: number, left: number) => ({ id, name, total_seconds: total, seconds_left: left });
const ticking = (r: Rig, id: string, name: string, total: number, left = total) => r.socket().event('timer_ticking', data(id, name, total, left));
const updated = (r: Rig, id: string, name: string, total: number, left: number) => r.socket().event('timer_updated', data(id, name, total, left));
const ringing = (r: Rig, id: string, name: string, total: number) => r.socket().event('timer_ringing', data(id, name, total, 0));

/** The feed's link drops and the page reconnects by itself, as it does after the voice service restarts. */
function reconnect(r: Rig, replay?: { event: string; data?: Record<string, unknown> }) {
  const before = r.sockets.length;
  r.socket().onclose?.({});
  r.clock.advance(PAT_RECONNECT_MS[0]);
  expect(r.sockets.length).toBe(before + 1);
  r.connect(replay);
}

const noop = () => {};
function layerTree(
  state: TimersState,
  home = true,
  on: Partial<Record<'stop' | 'close' | 'page' | 'touch' | 'cancel', (arg?: unknown) => void>> = {},
  cancellingId?: string | null,
): ReactElement {
  return TimersLayerView({
    state,
    home,
    onStop: on.stop ?? noop,
    onCloseList: on.close ?? noop,
    onPage: (delta) => (on.page ?? noop)(delta), onTouchList: () => (on.touch ?? noop)(),
    onCancel: on.cancel ? (timer) => on.cancel!(timer) : undefined,
    cancellingId,
  }) as ReactElement;
}
const layer = (state: TimersState, home = true) => renderToStaticMarkup(layerTree(state, home));
const pills = (state: TimersState) => renderToStaticMarkup(createElement(TimerPillsView, { state, onOpen: noop, onDismiss: noop }));

type El = { type: unknown; props: Record<string, unknown> };
/** Every element in a tree of plain elements, depth first. */
function walk(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
  } else if (node && typeof node === 'object' && 'props' in node) {
    const el = node as El;
    out.push(el);
    walk(el.props.children, out);
  }
  return out;
}
const tagged = (tree: unknown, part: string) => walk(tree).filter((el) => el.props['data-timers'] === part);
const tap = (tree: unknown, part: string) => {
  const [el] = tagged(tree, part);
  expect(el, `a control tagged ${part}`).toBeDefined();
  (el!.props.onClick as () => void)();
};

/** The CSS rule for one selector, exactly as written. */
function rule(selector: string): string {
  const at = CSS.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return CSS.slice(at, CSS.indexOf('}', at));
}
const px = (body: string, prop: string) => {
  const m = new RegExp(`(?:^|[;{\\s])${prop}:\\s*(-?[\\d.]+)px`).exec(body);
  expect(m, `${prop} in ${body.slice(0, 40)}`).not.toBeNull();
  return Number(m![1]);
};

// ---------------------------------------------------------------- ISC-112

describe('ISC-112: the "Timer set" card', () => {
  test('set card: a new timer drops a card naming it with its full length at once, and it leaves by itself inside 4 s', () => {
    const r = rig();
    ticking(r, 't1', 'pasta', 600);
    const html = layer(r.timers.state());
    expect(html).toContain('data-timers="pop"');
    expect(html).toContain('Timer set');
    expect(html).toContain('Pasta timer');
    expect(html).toContain('10:00');
    r.clock.advance(TIMER_TIMING.setCardMs - 1);
    expect(layer(r.timers.state())).toContain('data-timers="pop"');
    r.clock.advance(1);
    expect(layer(r.timers.state())).not.toContain('data-timers="pop"');
    // It leaves by unmounting: no exit fade stretches it past the 4 s.
    expect(TIMER_TIMING.setCardMs).toBeLessThanOrEqual(4_000);
    expect(rule('.wall-timer-pop')).not.toMatch(/transition/);
    expect(rule('.wall-timer-pop')).toMatch(/animation: wall-timer-drop /);
  });

  test('set card: only a timer the page has not seen yet drops a card, and never over a ringing timer', () => {
    const r = rig();
    ticking(r, 't1', 'pasta', 600);
    r.clock.advance(TIMER_TIMING.setCardMs);
    updated(r, 't1', 'pasta', 900, 900);
    expect(r.timers.state().pop).toBeNull();
    ringing(r, 't9', 'tea', 60);
    ticking(r, 't2', 'cookies', 720);
    expect(r.timers.state().pop).toBeNull();
    expect(r.timers.state().timers.map((t) => t.id)).toContain('t2');
  });
});

// ---------------------------------------------------------------- ISC-113, ISC-114, ISC-115

describe('ISC-113 to ISC-115: the pills in the header', () => {
  test('pills: each running timer is a pill with its name, a ring and its time left, between THE BURROW and the clock', () => {
    const r = rig();
    ticking(r, 't1', 'pasta', 600, 462);
    ticking(r, 't2', 'cookies', 720, 665);
    const st = r.timers.state();
    const html = pills(st);
    expect(html.match(/data-timers="pill"/g)?.length).toBe(2);
    expect(html).toContain('Pasta');
    expect(html).toContain('Cookies');
    expect(html.match(/class="wall-timer-ring"/g)?.length).toBe(2);
    expect(html).toContain('7:42');
    expect(html).toContain('11:05');
    // The ring is filled to how much of the timer has gone.
    expect(html).toMatch(/--p:23/);
    const now = new Date('2026-11-21T20:34:10Z');
    const header = renderToStaticMarkup(createElement(TimersShow, { state: st }, createElement(WallHeader, { now, lost: null })));
    const word = header.indexOf('THE BURROW');
    const pill = header.indexOf('data-timers="pill"');
    const clock = header.indexOf('wall-clock');
    expect(word).toBeGreaterThanOrEqual(0);
    expect(pill).toBeGreaterThan(word);
    expect(clock).toBeGreaterThan(pill);
  });

  test('count: a pill\'s time left is never more than 1 s from the voice software\'s own count, and follows a change at once', () => {
    const r = rig();
    const t0 = r.clock.t;
    ticking(r, 'p', 'pasta', 600, 600);
    /** The text on the pill's clock, as drawn. */
    const pillText = (st: TimersState, name: string) => {
      const html = pills(st);
      const at = html.indexOf(`>${name}<`);
      expect(at, name).toBeGreaterThanOrEqual(0);
      return /class="wall-timer-left">([^<]*)</.exec(html.slice(at))![1];
    };
    // Known feed values at known clock times, as literals: what the pill must read, not what the drawing code says.
    for (const [atMs, reads] of [[0, '10:00'], [1, '10:00'], [999, '10:00'], [1_000, '9:59'], [11_000, '9:49'], [11_999, '9:49'], [12_000, '9:48'], [60_000, '9:00'], [540_500, '1:00'], [599_001, '0:01']] as const) {
      r.clock.advance(t0 + atMs - r.clock.t);
      expect(pillText(r.timers.state(), 'Pasta'), `${atMs} ms in`).toBe(reads);
    }
    // At any length the pill is the clock with seconds, the same as the list: an hour or more is never shortened.
    const h = rig();
    ticking(h, 'h', 'roast', 7200, 3959);
    expect(pillText(h.timers.state(), 'Roast')).toBe('1:05:59');
    h.clock.advance(1_000);
    expect(pillText(h.timers.state(), 'Roast')).toBe('1:05:58');
    h.clock.advance(358_000);
    expect(pillText(h.timers.state(), 'Roast')).toBe('1:00:00');
    h.clock.advance(1_000);
    expect(pillText(h.timers.state(), 'Roast')).toBe('59:59');
    // The list reads the same clock as the pill.
    ticking(h, 'h2', 'stock', 10_800, 7_384);
    h.timers.openList();
    const list = layer(h.timers.state());
    expect(list).toContain('>59:59<');
    expect(list).toContain('>2:03:04<');
    expect(pillText(h.timers.state(), 'Stock')).toBe('2:03:04');
    // And against the service's own count, sampled every 137 ms: never more than 1 s apart.
    const s = rig();
    const s0 = s.clock.t;
    ticking(s, 'p', 'pasta', 600, 600);
    const check = (truth: number) => {
      const st = s.timers.state();
      const shown = timerSecondsLeft(st.timers[0]!, st.now);
      expect(Math.abs(shown - truth), `at ${s.clock.t - s0} ms`).toBeLessThanOrEqual(1);
    };
    for (let at = 137; at <= 45_000; at += 137) {
      s.clock.advance(137);
      check(600 - (s.clock.t - s0) / 1000);
    }
    s.clock.advance(300_000 - (s.clock.t - s0));
    check(300);
    expect(pillText(s.timers.state(), 'Pasta')).toBe('5:00');
    // Asked to add time: the service's new count takes over at once.
    updated(s, 'p', 'pasta', 900, 600);
    const s1 = s.clock.t;
    check(600);
    expect(pillText(s.timers.state(), 'Pasta')).toBe('10:00');
    s.clock.advance(59_321);
    check(600 - (s.clock.t - s1) / 1000);
    expect(pillText(s.timers.state(), 'Pasta')).toBe('9:01');
  });

  test('fit: the soonest timers first, as many as fit whole and two at most, then a "+N more" pill; the date steps aside', () => {
    const r = rig();
    ticking(r, 'a', 'pasta', 600, 300);
    ticking(r, 'b', 'tea', 600, 100);
    ticking(r, 'c', 'cookies', 900, 500);
    ticking(r, 'd', 'laundry', 3600, 50);
    const timers = r.timers.state().timers;
    expect(timers.map((t) => t.id)).toEqual(['d', 'b', 'a', 'c']);
    // A fake row: each pill 360 px, the more pill 150 px, 14 px gaps.
    const width = (plan: ReturnType<typeof pillPlan>) => {
      const parts = plan.pills.length + (plan.more ? 1 : 0);
      return plan.pills.length * 360 + (plan.more ? 150 : 0) + 14 * Math.max(0, parts - 1);
    };
    const fit = (room: number, list = timers) => fitPills(list, (plan) => width(plan) <= room);
    const two = fit(900);
    expect(two.pills.map((t) => t.id)).toEqual(['d', 'b']);
    expect(two.moreLabel).toBe('+2 more');
    const one = fit(800);
    expect(one.pills.map((t) => t.id)).toEqual(['d']);
    expect(one.moreLabel).toBe('+3 more');
    const none = fit(400);
    expect(none.pills).toEqual([]);
    expect(none.moreLabel).toBe('4 timers');
    expect(fit(100_000).pills.length).toBe(TIMER_PILLS_MAX);
    expect(TIMER_PILLS_MAX).toBe(2);
    const alone = fit(400, timers.slice(0, 1));
    expect(alone.pills.map((t) => t.id)).toEqual(['d']);
    expect(alone.more).toBe(0);
    // Every plan it returns fits: no pill is ever clipped.
    for (const room of [100, 200, 400, 524, 800, 900, 2_000]) {
      const plan = fit(room);
      if (plan.pills.length || plan.more) expect(width(plan) <= room || plan.pills.length === 0, `room ${room}`).toBe(true);
    }
    // The page's own measure, the same arithmetic over the laid-out row.
    expect(pillsFit({ width: 900, paddingLeft: 18, paddingRight: 18, gap: 14 }, [360, 360, 150])).toBe(false);
    expect(pillsFit({ width: 936, paddingLeft: 18, paddingRight: 18, gap: 14 }, [360, 360, 150])).toBe(true);
    // The row never squeezes a pill: pills keep their size and the row clips, never scrolls.
    expect(rule('.wall-timer-pill')).toMatch(/flex: none;/);
    expect(rule('.wall-timer-pills')).toMatch(/overflow: clip;/);
    expect(rule('.wall-timer-pills')).toMatch(/min-width: 0;/);
    // The date shortens while timers show.
    const now = new Date('2026-11-21T20:34:10Z');
    expect(houseShortDate(now)).toBe('Sat 21 Nov');
    const header = renderToStaticMarkup(createElement(TimersShow, { state: r.timers.state() }, createElement(WallHeader, { now, lost: null })));
    expect(header).toContain('Sat 21 Nov');
    expect(header).not.toContain('Saturday 21 November');
    const quiet = renderToStaticMarkup(createElement(WallHeader, { now, lost: null }));
    expect(quiet).toContain('Saturday 21 November');
    expect(quiet).not.toContain('wall-timer-pills');
  });
});

// ---------------------------------------------------------------- ISC-116

describe('ISC-116: a timer with no name', () => {
  test('unnamed: a timer set with no name is labelled by its length everywhere it shows', () => {
    const r = rig();
    ticking(r, 'u', '', 2700);
    const st = r.timers.state();
    expect(timerLabel(st.timers[0]!)).toBe('45 minute timer');
    expect(layer(st)).toContain('45 minute timer');
    expect(pills(st)).toContain('45 min');
    r.timers.openList();
    expect(layer(r.timers.state())).toContain('45 minute timer');
    ringing(r, 'u', '', 2700);
    expect(layer(r.timers.state())).toContain('45 minute timer');
    const t = (name: string, total: number) => ({ id: 'x', name, totalSeconds: total, endsAt: 0 });
    expect(timerLabel(t('', 30))).toBe('30 second timer');
    expect(timerLabel(t('', 90))).toBe('1 minute 30 second timer');
    expect(timerLabel(t('', 3600))).toBe('1 hour timer');
    expect(timerLabel(t('', 5400))).toBe('1 hour 30 minute timer');
    expect(timerShortName(t('', 5400))).toBe('1 hr 30 min');
    expect(timerShortName(t('', 30))).toBe('30 sec');
    // A name is the family's word, capitalised, and never "timer timer".
    // Names are cleaned as a frame is read.
    expect(cleanTimerName('pasta')).toBe('Pasta');
    expect(cleanTimerName('  pasta   timer ')).toBe('Pasta');
    expect(cleanTimerName('Timer')).toBe('');
    expect(cleanTimerName(42)).toBe('');
    expect(timerLabel(t(cleanTimerName('  pasta   timer '), 600))).toBe('Pasta timer');
    ticking(r, 'n', 'cookies timer', 720);
    expect(timerShortName(r.timers.state().timers.find((x) => x.id === 'n')!)).toBe('Cookies');
  });
});

// ---------------------------------------------------------------- ISC-117, ISC-118

describe('ISC-117, ISC-118: the list of every timer', () => {
  test('list: a tap on a pill opens every running timer with its name, time left and length, and one tap closes it', () => {
    const r = rig();
    ticking(r, 't1', 'pasta', 600, 462);
    ticking(r, 't2', 'cookies', 720, 665);
    ticking(r, 't3', '', 2700, 2650);
    const st = r.timers.state();
    // The pill and the "+N more" pill are the list's door.
    const opened: string[] = [];
    const buttons = pillButtons(pillPlan(st.timers, 1), st.now, () => opened.push('open'));
    for (const el of walk(buttons).filter((e) => e.type === 'button')) (el.props.onClick as () => void)();
    expect(opened).toEqual(['open', 'open']);
    r.timers.openList();
    const html = layer(r.timers.state());
    expect(html).toContain('data-timers="list"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html.match(/data-timers="row"/g)?.length).toBe(3);
    for (const words of ['Pasta timer', '7:42', 'of 10:00', 'Cookies timer', '11:05', 'of 12:00', '45 minute timer', '44:10', 'of 45:00']) expect(html).toContain(words);
    // Each running timer row carries a touch Cancel button (>= 64 px) while Add remains absent.
    expect(html).toContain('Say “Hey Pat, cancel the pasta timer” or “add five minutes to the pasta timer”');
    expect(html.match(/data-timers="cancel"/g)?.length).toBe(3);
    expect(html).toContain('>Cancel</button>');
    expect(html).not.toMatch(/>\s*Add\b/);
    expect(px(rule('.wall-timer-row-cancel'), 'height')).toBeGreaterThanOrEqual(64);
    // One tap on Close, or one on the dimmed board around it, closes it.
    for (const part of ['close', 'backdrop']) {
      r.timers.openList();
      tap(layerTree(r.timers.state(), true, { close: () => r.timers.closeList() }), part);
      expect(r.timers.state().list.open, part).toBe(false);
    }
    // The backdrop is a press-free control; the list sits only over the home board.
    expect(html).toMatch(/<button[^>]*class="wall-timer-backdrop"[^>]*data-no-press=""/);
    r.timers.openList();
    expect(layer(r.timers.state(), false)).not.toContain('data-timers="list"');
  });

  test('list cancel: tapping Cancel removes the timer without ever sending a custom spoken name (ISC-20, ISC-95)', () => {
    const r = rig();
    ticking(r, 't1', 'dinner', 600, 500);
    ticking(r, 't2', 'grandma birthday cake', 900, 800);
    r.timers.openList();
    // Preset names pass through normalized; custom spoken names are stripped to null so they never leave the screen.
    const [dinner, cake] = r.timers.state().timers;
    expect(cancelAskFor(dinner!)).toEqual({ seconds: 600, name: 'dinner' });
    expect(cancelAskFor(cake!)).toEqual({ seconds: 900, name: null });
    expect(cancelAskFor({ name: '', totalSeconds: 300 })).toEqual({ seconds: 300, name: null });
    // While in flight, the row button shows "Cancelling…" and disables itself.
    const inFlight = renderToStaticMarkup(layerTree(r.timers.state(), true, {}, 't1'));
    expect(inFlight).toContain('Cancelling…');
    // Tapping Cancel invokes the handler with the row's timer and removes it from state; removing the last closes the list.
    const tapped: WallTimer[] = [];
    tap(layerTree(r.timers.state(), true, {
      cancel: (timer) => {
        const target = timer as WallTimer;
        tapped.push(target);
        r.timers.cancel(target.id);
      },
    }), 'cancel');
    expect(tapped.map((t) => t.id)).toEqual(['t1']);
    expect(r.timers.state().timers.map((t) => t.id)).toEqual(['t2']);
    expect(r.timers.state().list.open).toBe(true);
    r.timers.cancel('t2');
    expect(r.timers.state().timers).toEqual([]);
    expect(r.timers.state().list.open).toBe(false);
  });

  /** A long timer and enough others for two pages of the list. */
  const longList = () => {
    const r = rig();
    ticking(r, 'long', 'roast', 4 * 3600);
    for (let i = 1; i <= 8; i++) ticking(r, `b${i}`, `batch ${i}`, 3600 + 600 * i);
    return r;
  };

  test('list close: one nobody touches closes by itself 90 s after it opened or was last paged, with an hours-long timer running', () => {
    expect(WALL_IDLE_MS).toBe(90_000);
    const r = longList();
    // Untouched: it closes WALL_IDLE_MS after it opened, so an hours-long timer never keeps it over the board.
    r.timers.openList();
    r.clock.advance(WALL_IDLE_MS - 1);
    expect(r.timers.state().list.open).toBe(true);
    r.clock.advance(1);
    expect(r.timers.state().list.open).toBe(false);
    expect(layer(r.timers.state())).not.toContain('data-timers="list"');
    // Paging is a touch: the wait starts again from the last page turn.
    r.timers.openList();
    r.clock.advance(60_000);
    r.timers.page(1);
    r.clock.advance(WALL_IDLE_MS - 1);
    expect(r.timers.state().list.open).toBe(true);
    r.clock.advance(1);
    expect(r.timers.state().list.open).toBe(false);
    expect(r.timers.state().timers.length).toBe(9);
  });

  test('list close: leaving the home board for any reason closes it in state, so coming home shows the board', () => {
    const r = longList();
    r.timers.openList();
    expect(r.timers.state().list.open).toBe(true);
    r.timers.leaveHome();
    expect(r.timers.state().list.open).toBe(false);
    expect(layer(r.timers.state(), true)).not.toContain('data-timers="list"');
    // The layer tells the timers the moment it is drawn away from home.
    const view = source('client/src/wall/timers/Timers.tsx');
    expect(view).toMatch(/useEffect\(\(\) => \{\s*if \(!home\) actions\.leaveHome\(\);\s*\}, \[home, actions\]\);/);
    // A ringing timer still takes the screen over an open list.
    r.timers.openList();
    r.socket().event('timer_ringing', data('long', 'roast', 4 * 3600, 0));
    expect(r.timers.state().list.open).toBe(false);
    expect(layer(r.timers.state())).toContain('data-timers="done"');
  });

  test('list fit: nine timers page six at a time with Back and Next, and the card\'s rows fit 1080 px with nothing scrolling', () => {
    const r = rig();
    for (let i = 1; i <= 9; i++) ticking(r, `t${i}`, `batch ${i}`, 600 * i);
    r.timers.openList();
    expect(TIMER_LIST_PAGE).toBe(6);
    const first = layer(r.timers.state());
    expect(first.match(/data-timers="row"/g)?.length).toBe(6);
    expect(first).toContain('1 of 2');
    const tree = layerTree(r.timers.state(), true, { page: (delta) => r.timers.page(delta as 1 | -1) });
    tap(tree, 'next');
    const second = layer(r.timers.state());
    expect(second.match(/data-timers="row"/g)?.length).toBe(3);
    expect(second).toContain('2 of 2');
    expect(second).toContain('Batch 9 timer');
    tap(layerTree(r.timers.state(), true, { page: (delta) => r.timers.page(delta as 1 | -1) }), 'back');
    expect(layer(r.timers.state())).toContain('1 of 2');
    // Six or fewer: no pager at all.
    const few = rig();
    for (let i = 1; i <= 6; i++) ticking(few, `t${i}`, `batch ${i}`, 600 * i);
    few.timers.openList();
    expect(layer(few.timers.state())).not.toContain('data-timers="next"');
    // The card hugs its rows, as the approved mockup's does: no fixed height on the card or the rows, only a cap,
    // and centred on the stage, so three timers make a short card and the header shows above it.
    const card = rule('.wall-timer-list-card');
    const rows = rule('.wall-timer-rows');
    expect(card).not.toMatch(/(?:^|[;{\s])height:/);
    expect(rows).not.toMatch(/(?:^|[;{\s])height:/);
    expect(rule('.wall-timer-list')).toMatch(/place-items: center;/);
    expect(rows).toMatch(/overflow: clip;/);
    const row = px(rule('.wall-timer-row'), 'height');
    expect(px(rows, 'max-height')).toBe(row * TIMER_LIST_PAGE);
    // A full page still fits: the card's own parts at six rows add up inside its cap, and the cap inside the stage.
    const cap = px(card, 'max-height');
    const full = px(card, 'padding-top') + px(rule('.wall-timer-list-head'), 'height') + row * TIMER_LIST_PAGE
      + px(rule('.wall-timer-hint'), 'margin-top') + px(rule('.wall-timer-hint'), 'height') + px(card, 'padding-bottom');
    expect(full).toBeLessThanOrEqual(cap);
    expect(cap).toBeLessThanOrEqual(1080 - 2 * 40);
    // Three rows: about the mockup's 560 px.
    const three = full - 3 * row;
    expect(three).toBeGreaterThan(500);
    expect(three).toBeLessThan(620);
    expect(CSS).not.toMatch(/overflow(-[xy])?:\s*(hidden|auto|scroll)/);
  });
});

// ---------------------------------------------------------------- ISC-119

describe('ISC-119: changed and cancelled by voice', () => {
  test('update cancel: a timer changed by voice updates at once, and a cancelled one disappears at once', () => {
    const r = rig();
    ticking(r, 't1', 'pasta', 600);
    ticking(r, 't2', 'tea', 300);
    r.clock.advance(10_000);
    updated(r, 't1', 'pasta', 900, 890);
    expect(pills(r.timers.state())).toContain('14:50');
    // Cancelled: timer_updated with nothing left, then idle (satellite.py, TIMER_CANCELLED).
    updated(r, 't2', 'tea', 300, 0);
    expect(r.timers.state().timers.map((t) => t.id)).toEqual(['t1']);
    expect(pills(r.timers.state())).not.toContain('Tea');
    r.socket().event('idle');
    expect(r.timers.state().ringing).toBeNull();
    // A cancel inside the "Timer set" card's few seconds takes the card too.
    ticking(r, 't3', 'cookies', 720);
    updated(r, 't3', 'cookies', 720, 0);
    expect(r.timers.state().pop).toBeNull();
    // A change to a timer the page never saw start carries its count: the page shows it from now on.
    updated(r, 't4', 'laundry', 3600, 1800);
    expect(r.timers.state().timers.map((t) => t.id)).toContain('t4');
    // A frame of the wrong shape changes nothing.
    r.socket().event('timer_updated', { id: 't1', name: 'pasta', total_seconds: 'lots', seconds_left: 3 });
    r.socket().event('timer_ticking', { name: 'no id', total_seconds: 60, seconds_left: 60 });
    expect(r.timers.state().timers.map((t) => t.id).sort()).toEqual(['t1', 't4']);
  });
});

// ---------------------------------------------------------------- ISC-120 to ISC-123, ISC-150

describe('ISC-120 to ISC-123, ISC-150: a timer is done', () => {
  test('done card: timer_ringing takes the whole screen with the timer\'s name and a Stop at least 160 px tall', () => {
    const r = rig();
    ticking(r, 't1', 'pasta', 600);
    r.clock.advance(600_000);
    ringing(r, 't1', 'pasta', 600);
    const st = r.timers.state();
    expect(st.ringing?.timers.map((t) => t.id)).toEqual(['t1']);
    expect(st.timers).toEqual([]);
    const html = layer(st);
    expect(html).toContain('data-timers="done"');
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('Pasta timer');
    expect(html).toContain('is done');
    expect(html).toMatch(/<button type="button" class="wall-timer-stop" data-timers="stop"[^>]*>STOP<\/button>/);
    expect(px(rule('.wall-timer-stop'), 'height')).toBeGreaterThanOrEqual(160);
    // The whole screen: the layer covers the stage and takes every touch under it.
    expect(rule('.wall-timer-done')).toMatch(/inset: 0;/);
    expect(rule('.wall-timer-done')).toMatch(/pointer-events: auto;/);
  });

  test('stop tap: Stop sends stop_timer_ringing on the feed and the card is gone at once', () => {
    const r = rig();
    ringing(r, 't1', 'pasta', 600);
    const before = r.sent().length;
    tap(layerTree(r.timers.state(), true, { stop: () => r.timers.stop() }), 'stop');
    expect(r.sent().slice(before)).toEqual(['stop_timer_ringing']);
    expect(r.socket().sent.at(-1)).toBe('{"command":"stop_timer_ringing"}');
    expect(r.timers.state().ringing).toBeNull();
    expect(layer(r.timers.state())).not.toContain('data-timers="done"');
    // Gone by unmounting, so no fade can hold it past 500 ms.
    expect(rule('.wall-timer-done')).not.toMatch(/transition/);
  });

  test('stop offline: Stop tapped while the feed is down keeps the card up, says the stop is on its way, and sends it as soon as the link is back', () => {
    const r = rig();
    ringing(r, 't1', 'pasta', 600);
    r.socket().onclose?.({});
    expect(r.feed.command('stop_timer_ringing')).toBe(false);
    const sentBefore = r.sent().length;
    tap(layerTree(r.timers.state(), true, { stop: () => r.timers.stop() }), 'stop');
    // A broken link is not proof the alarm stopped: the card stays, and says in words that the stop is waiting.
    expect(r.timers.state().ringing?.stopOwed).toBe(true);
    expect(r.sent().length).toBe(sentBefore);
    const html = layer(r.timers.state());
    expect(html).toContain('data-timers="done"');
    expect(html).toContain('data-timers="stop-owed"');
    expect(html).toContain('Stopping as soon as Pat’s speaker answers. You can also say “Stop”.');
    // The link comes back and the service's replayed state is still Pasta ringing: the stop goes out with the new
    // connection, once (ISC-207).
    r.clock.advance(PAT_RECONNECT_MS[0]);
    r.connect({ event: 'timer_ringing', data: data('t1', 'pasta', 600, 0) });
    expect(r.sent().slice(sentBefore)).toEqual(['stop_timer_ringing']);
    expect(r.socket().sent).toEqual(['{"command":"stop_timer_ringing"}']);
    // ISC-181: the owed Stop going out takes the card with it, as the tap's own send does: nothing waits for an idle.
    expect(r.timers.state().ringing).toBeNull();
    expect(layer(r.timers.state())).not.toContain('data-timers="done"');
    expect(r.timers.state().missed).toBeNull();
    // A late idle for the stopped alarm changes nothing, and the stop is never sent twice.
    r.socket().event('idle');
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(r.timers.state().ringing).toBeNull();
    expect(r.timers.state().missed).toBeNull();
    expect(r.sent().filter((c) => c === 'stop_timer_ringing').length).toBe(1);

    // The review's case (ISC-181): a timer reaches zero while the feed is down, so the wall rings it from its own count;
    // someone stops the real alarm by voice; STOP is tapped before the feed is back; the feed comes back with the
    // service already idle, and its replayed idle is ignored as live. The card goes with it; since ISC-207 nothing is
    // sent, because the service's last state names no alarm for the Stop to end.
    const s = rig();
    ticking(s, 't1', 'tea', 60);
    s.clock.advance(59_000);
    // The link drops; the feed's first retry opens a socket at 59.5 s that waits for an answer until 63.5 s.
    s.socket().onclose?.({});
    s.clock.advance(1_000 + TIMER_TIMING.ringGraceMs);
    expect(s.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['t1']);
    tap(layerTree(s.timers.state(), true, { stop: () => s.timers.stop() }), 'stop');
    expect(s.timers.state().ringing?.stopOwed).toBe(true);
    expect(layer(s.timers.state())).toContain('data-timers="stop-owed"');
    expect(s.sent()).toEqual([]);
    s.clock.advance(500);
    s.connect({ event: 'idle' });
    expect(s.sent()).toEqual([]);
    expect(s.timers.state().ringing).toBeNull();
    expect(layer(s.timers.state())).not.toContain('data-timers="done"');
    s.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(s.timers.state().missed).toBeNull();

    // The model's side of it: the replay that names the card's timer asks for the owed Stop and keeps the card until
    // it hears how the send went (ISC-207). Sent: the card goes. Not sent (the link dropped again in between): the card
    // stays and the stop is owed again.
    const t0 = 5_000_000;
    const owed: TimersState = {
      ...initialTimersState(t0),
      ringing: { timers: [{ id: 'a', name: 'Tea', totalSeconds: 60, endsAt: t0 }], startedAt: t0, stopAsked: true, stopOwed: true, heard: true, rungByPage: [] },
    };
    const connected = timersStep(owed, { kind: 'frame', raw: '{"event":"snapshot","data":{"ha_connected":true}}' }, t0).state;
    const snap = timersStep(connected, { kind: 'frame', raw: JSON.stringify({ event: 'timer_ringing', data: data('a', 'tea', 60, 0) }) }, t0 + 1);
    expect(snap.command).toBe('stop_timer_ringing');
    expect(snap.state.ringing?.stopOwed).toBe(false);
    expect(timersStep(snap.state, { kind: 'sent' }, t0 + 2).state.ringing).toBeNull();
    const again = timersStep(snap.state, { kind: 'unsent' }, t0 + 2).state;
    expect(again.ringing?.stopOwed).toBe(true);
    expect(layer(again)).toContain('data-timers="stop-owed"');
    // A send of a card nobody tapped Stop on clears nothing.
    const live: TimersState = { ...owed, ringing: { ...owed.ringing!, stopAsked: false, stopOwed: false } };
    expect(timersStep(live, { kind: 'sent' }, t0 + 2).state.ringing).not.toBeNull();

    // A second Stop on a link that is still down sends nothing either, and the stop is still owed.
    const t = rig();
    ringing(t, 't1', 'tea', 60);
    t.socket().onclose?.({});
    t.timers.stop();
    t.timers.stop();
    expect(t.sent()).toEqual([]);
    expect(t.timers.state().ringing?.stopOwed).toBe(true);
  });

  test('stop voice: the stop word\'s idle, a new wake or a listening ends the ringing, and the card is gone at once', () => {
    for (const [event, payload] of [['idle', undefined], ['wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 }], ['listening', undefined]] as const) {
      const r = rig();
      ringing(r, 't1', 'pasta', 600);
      expect(r.timers.state().ringing, `ringing before ${event}`).not.toBeNull();
      r.socket().event(event, payload);
      expect(r.timers.state().ringing, event).toBeNull();
      expect(layer(r.timers.state()), event).not.toContain('data-timers="done"');
      expect(r.timers.state().missed, event).toBeNull();
    }
  });

  test('pat turn: a timer that finishes while Pat speaks keeps its done card when her turn ends', () => {
    // A real turn as the feed orders it, with the timer finishing during her answer: the service's alarm cuts the
    // answer off and its _tts_finished ends her run with tts_finished then idle, while the alarm goes on ringing.
    const r = rig();
    ticking(r, 'a', 'pasta', 20);
    const s = r.socket();
    s.event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
    r.clock.advance(800);
    s.event('listening');
    r.clock.advance(2_500);
    s.event('stt_text', { text: 'what is for dinner' });
    s.event('thinking');
    r.clock.advance(1_800);
    s.event('tts_text', { text: 'Tacos, at six.' });
    s.event('tts_speaking');
    r.clock.advance(20_000 - 5_100);
    ringing(r, 'a', 'pasta', 20);
    s.event('tts_finished');
    s.event('idle');
    r.clock.advance(5_000);
    expect(r.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['a']);
    expect(layer(r.timers.state())).toContain('data-timers="done"');
    expect(r.feed.state().phase).toBe('idle');
  });

  test('pat turn: an idle that only ends Pat\'s own answer or an unmute, and a continued conversation\'s listening, leave the alarm on the card', () => {
    // A timer that finishes while Pat is speaking cuts her answer off: the service then sends tts_finished and idle
    // (or a continued conversation's listening) for her run, and the alarm goes on ringing (satellite.py _tts_finished).
    const r = rig();
    ringing(r, 't1', 'pasta', 600);
    r.socket().event('tts_finished');
    r.socket().event('idle');
    expect(r.timers.state().ringing).not.toBeNull();
    r.socket().event('tts_finished');
    r.socket().event('listening');
    expect(r.timers.state().ringing).not.toBeNull();
    r.socket().event('muted', { muted: false });
    r.socket().event('idle');
    expect(r.timers.state().ringing).not.toBeNull();
    // The stop word's own idle, on its own, still ends it.
    r.socket().event('idle');
    expect(r.timers.state().ringing).toBeNull();
  });

  test('two ringing: a second timer that reaches zero while one rings joins the card by name, from the page\'s own count', () => {
    const r = rig();
    ticking(r, 'a', 'pasta', 60);
    ticking(r, 'b', 'tea', 90);
    r.clock.advance(60_000);
    ringing(r, 'a', 'pasta', 60);
    r.clock.advance(29_999);
    expect(r.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['a']);
    // The service sends nothing for the second one (satellite.py: only when no timer is ringing); the page's clock does.
    r.clock.advance(1);
    const st = r.timers.state();
    expect(st.ringing?.timers.map((t) => t.id)).toEqual(['a', 'b']);
    expect(st.timers).toEqual([]);
    const html = layer(st);
    expect(html).toContain('Pasta and Tea');
    expect(html).toContain('timers are done');
    // A live ringing for Tea after the feed rang Pasta proves Pasta's alarm went silent on the Pi (the service rings
    // only when nothing rings): Tea is a new alarm on its own card, Pasta goes to the quiet notice (ISC-206). One Stop
    // ends the one alarm that rings.
    ringing(r, 'b', 'tea', 90);
    expect(r.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['b']);
    expect(r.timers.state().missed?.timers.map((t) => t.id)).toEqual(['a']);
    r.timers.stop();
    expect(r.timers.state().ringing).toBeNull();
    expect(r.sent().filter((c) => c === 'stop_timer_ringing')).toEqual(['stop_timer_ringing']);
  });

  test('two at zero: a timer that reached zero just before the alarm began is named on the card the moment it begins', () => {
    // ISC-183. The feed's timer_ringing names one timer; another that reached zero at the same moment joins at once.
    const r = rig();
    ticking(r, 'p', 'pasta', 600);
    ticking(r, 'q', 'rice', 600);
    r.clock.advance(600_000);
    expect(r.timers.state().due.map((d) => d.timer.id).sort()).toEqual(['p', 'q']);
    ringing(r, 'p', 'pasta', 600);
    let st = r.timers.state();
    expect(st.ringing?.timers.map((t) => t.id)).toEqual(['p', 'q']);
    expect(st.due).toEqual([]);
    expect(layer(st)).toContain('Pasta and Rice');
    expect(layer(st)).toContain('timers are done');
    // The page's own ring, too: Pasta's wait runs out at 602.5 s, and Rice, at zero since 601 s, is on that card at once.
    const s = rig();
    ticking(s, 'p', 'pasta', 600);
    ticking(s, 'q', 'rice', 601);
    s.clock.advance(600_000 + TIMER_TIMING.ringGraceMs);
    st = s.timers.state();
    expect(st.ringing?.timers.map((t) => t.id)).toEqual(['p', 'q']);
    expect(st.due).toEqual([]);
  });

  test('two at zero: ending the alarm takes every timer that had reached zero with it, so no second card rises for a silenced alarm', () => {
    // ISC-182, the reader's case: Pasta and Rice reach zero together, the feed rings Pasta, someone ends the alarm
    // inside 2.5 s, and nothing rises afterwards. By STOP, the stop word and a new "Hey Pat" alike.
    const ends: [string, (r: Rig) => void][] = [
      ['STOP', (r) => r.timers.stop()],
      ['the stop word', (r) => r.socket().event('idle')],
      ['a new Hey Pat', (r) => r.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 })],
    ];
    for (const [how, end] of ends) {
      const r = rig();
      ticking(r, 'p', 'pasta', 600);
      ticking(r, 'q', 'rice', 600);
      r.clock.advance(600_000);
      ringing(r, 'p', 'pasta', 600);
      r.clock.advance(1_000);
      end(r);
      expect(r.timers.state().ringing, how).toBeNull();
      expect(r.timers.state().due, how).toEqual([]);
      r.clock.advance(TIMER_TIMING.ringGraceMs + TIMER_TIMING.ringLimitMs);
      expect(r.timers.state().ringing, how).toBeNull();
      expect(r.timers.state().missed, how).toBeNull();
      expect(layer(r.timers.state()), how).not.toContain('data-timers="done"');
    }
    // Unchanged: with no alarm up, a stray idle or wake never drops a timer waiting out its 2.5 s; it still rings.
    const w = rig();
    ticking(w, 'a', 'tea', 60);
    w.clock.advance(60_000);
    w.socket().event('idle');
    w.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
    w.clock.advance(TIMER_TIMING.ringGraceMs);
    expect(w.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['a']);
    // Unchanged: a timer that reaches zero after the stop is a new alarm.
    const n = rig();
    ticking(n, 'p', 'pasta', 600);
    ticking(n, 'l', 'later', 610);
    n.clock.advance(600_000);
    ringing(n, 'p', 'pasta', 600);
    n.timers.stop();
    n.clock.advance(10_000);
    expect(n.timers.state().ringing).toBeNull();
    n.clock.advance(TIMER_TIMING.ringGraceMs);
    expect(n.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['l']);
  });

  test('self ring: a timer the page counts to zero with no ringing from the feed within 2.5 s shows its done card anyway', () => {
    const r = rig();
    ticking(r, 'a', 'pasta', 60);
    r.clock.advance(60_000);
    expect(r.timers.state().ringing).toBeNull();
    expect(r.timers.state().timers).toEqual([]);
    r.clock.advance(TIMER_TIMING.ringGraceMs - 1);
    expect(r.timers.state().ringing).toBeNull();
    r.clock.advance(1);
    expect(r.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['a']);
    expect(layer(r.timers.state())).toContain('Pasta timer');
    expect(TIMER_TIMING.ringGraceMs).toBe(2_500);
  });

  test('unseen timer: a ringing for a timer the page never saw start (it reloaded after a crash) still shows its card by name', () => {
    const r = rig();
    ringing(r, 'never-seen', 'cookies', 720);
    const html = layer(r.timers.state());
    expect(html).toContain('data-timers="done"');
    expect(html).toContain('Cookies timer');
  });

  test('replay: the frame the service replays right after its snapshot draws nothing, for timer_ticking and timer_ringing', () => {
    // A replayed timer_ticking carries the count from when the timer started, and a replayed timer_ringing may be an
    // alarm that gave up long ago (peripheral_api.py _send_snapshot and emit_event: both are "state" events, and the
    // alarm's own stop sends nothing, so the state stays "ringing").
    const again = rig();
    reconnect(again, { event: 'timer_ringing', data: data('old', 'tea', 60, 0) });
    expect(again.timers.state().ringing).toBeNull();
    expect(layer(again.timers.state())).toBe('<div class="wall-timers" data-timers="layer"></div>');
    reconnect(again, { event: 'timer_ticking', data: data('old2', 'tea', 600, 600) });
    expect(again.timers.state().timers).toEqual([]);
    expect(layer(again.timers.state())).toBe('<div class="wall-timers" data-timers="layer"></div>');
    expect(pills(again.timers.state())).toBe('');
    expect(timersHoldReload(again.timers.state())).toBe(false);
    // The same events live, after the connect has settled, are shown.
    ringing(again, 'live', 'tea', 60);
    expect(again.timers.state().ringing?.timers.map((t) => t.id)).toEqual(['live']);
  });
});

// ---------------------------------------------------------------- ISC-124

describe('ISC-124: a new build never reloads the wall over a timer', () => {
  test('no reload: a new build waits while a timer runs, rings or stands unanswered, and reloads once the last one has ended', async () => {
    const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
    const run = async (r: Rig, ms: number) => {
      for (let done = 0; done < ms; done += 5_000) { r.clock.advance(Math.min(5_000, ms - done)); await flush(); }
    };
    const watch = (r: Rig, reloads: string[]) => createFreshWatch({
      current: '/assets/index-AAAA.js',
      fetchMark: async () => '/assets/index-BBBB.js',
      quietFor: () => 10 * 60_000,
      // The page's own rule, fed the real Pat feed's state and the real timers' state, as WallPage feeds it.
      canReload: () => wallMayReload('home', patNowOf(r.feed.state()), timersNowOf(r.timers.state())),
      reloadedFor: () => null,
      reload: (attempt) => { reloads.push(attempt); },
      now: r.clock.now,
      schedule: (fn, ms) => r.clock.setTimer(fn, ms),
      cancel: (id) => r.clock.clearTimer(id),
    }).start();

    // Running, then ringing, then stopped.
    const r = rig();
    const reloads: string[] = [];
    ticking(r, 't1', 'pasta', 600);
    watch(r, reloads);
    await run(r, 600_000);
    expect(reloads).toEqual([]);
    ringing(r, 't1', 'pasta', 600);
    await run(r, 60_000);
    expect(reloads).toEqual([]);
    r.timers.stop();
    await run(r, 2 * FRESH_CHECK_MS);
    expect(reloads.length).toBe(1);

    // Rung out unanswered: the quiet notice holds the page until someone taps it away.
    const s = rig();
    const later: string[] = [];
    ringing(s, 't1', 'tea', 60);
    watch(s, later);
    await run(s, TIMER_RING_LIMIT_SECONDS * 1000 + 30 * 60_000);
    expect(s.timers.state().missed).not.toBeNull();
    expect(later).toEqual([]);
    s.timers.dismiss();
    await run(s, 2 * FRESH_CHECK_MS);
    expect(later.length).toBe(1);

    // A notice nobody taps ends by itself after an hour, and then holds nothing: the new build goes in.
    const u = rig();
    const unattended: string[] = [];
    ringing(u, 't1', 'tea', 60);
    watch(u, unattended);
    await run(u, TIMER_TIMING.ringLimitMs + TIMER_TIMING.missedMs - 5_000);
    expect(u.timers.state().missed).not.toBeNull();
    expect(unattended).toEqual([]);
    await run(u, 5_000 + 2 * FRESH_CHECK_MS);
    expect(u.timers.state().missed).toBeNull();
    expect(unattended.length).toBe(1);

    // The rule itself, case by case, on real states: each thing that must hold a reload holds it alone.
    const quiet = rig();
    const may = (q: Rig, view: 'home' | 'day' = 'home') => wallMayReload(view, patNowOf(q.feed.state()), timersNowOf(q.timers.state()));
    expect(may(quiet), 'nothing going on').toBe(true);
    expect(may(quiet, 'day'), 'a door is open').toBe(false);
    const running = rig();
    ticking(running, 't', 'pasta', 600);
    expect(may(running), 'a timer running').toBe(false);
    const rings = rig();
    ringing(rings, 't', 'pasta', 600);
    expect(may(rings), 'a timer ringing').toBe(false);
    const tag = rig();
    ringing(tag, 't', 'pasta', 600);
    tag.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(tag.timers.state().missed).not.toBeNull();
    expect(may(tag), 'the quiet tag standing').toBe(false);
    const talking = rig();
    talking.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 });
    expect(may(talking), 'Pat awake').toBe(false);
    // The page calls that same rule, with the view and both readers as they are this instant.
    const page = source('client/src/wall/WallPage.tsx');
    const canReload = /canReload: \(\) => \{([\s\S]*?)\n    \},/.exec(page)?.[1] ?? '';
    expect(canReload).toContain('wallMayReload(viewNow.current, patNow(), timersNow(), hold.held())');
  });
});

// ---------------------------------------------------------------- ISC-125, ISC-126

describe('ISC-125, ISC-126: nothing covers the done card, and nothing is told by colour alone', () => {
  test('never hidden: Pat\'s glow, a door\'s view and the idle return never cover or dismiss the ringing card', () => {
    const r = rig();
    ticking(r, 'a', 'pasta', 600);
    r.timers.openList();
    ringing(r, 'a', 'pasta', 600);
    // The list and the "Timer set" card give way to it.
    expect(r.timers.state().list.open).toBe(false);
    r.timers.openList();
    expect(r.timers.state().list.open).toBe(false);
    // A Pat turn that does not end the ring (her answer cut off by the alarm) never takes the card.
    for (const ev of ['thinking', 'tts_text', 'tts_speaking', 'tts_finished', 'idle', 'media_player_playing', 'volume_changed']) r.socket().event(ev, ev === 'tts_text' ? { text: 'Tacos at six.' } : undefined);
    expect(r.timers.state().ringing).not.toBeNull();
    // On a door's view and on the home board alike.
    expect(layer(r.timers.state(), false)).toContain('data-timers="done"');
    expect(layer(r.timers.state(), true)).toContain('data-timers="done"');
    // Above everything the wall stage paints: every z-index in the wall's own stylesheets (client/src/wall/*.css:
    // the board, the doors, the month view and Pat's layer). Other routes' stylesheets are left out on purpose: a
    // dialog of a signed-in screen never appears on the wall, and its z-index says nothing about this layer.
    const z = (text: string) => [...text.matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1]));
    const wallSheets = readdirSync(join(ROOT, 'client/src/wall')).filter((name) => name.endsWith('.css') && name !== 'wall-timers.css').map((name) => `client/src/wall/${name}`);
    expect(wallSheets).toEqual(expect.arrayContaining(['client/src/wall/wall.css', 'client/src/wall/wall-pat.css', 'client/src/wall/wall-views.css', 'client/src/wall/wall-month.css']));
    const zs = wallSheets.flatMap((file) => z(source(file)));
    expect(zs.length).toBeGreaterThan(3);
    expect(source('client/src/wall/wall-pat.css')).toMatch(/\.wall-pat \{[^}]*z-index: 50;/);
    expect(zs).toContain(50);
    expect(z(rule('.wall-timer-done'))[0]).toBeGreaterThan(Math.max(...zs));
    // The stage draws the timers' layer last, after Pat's, whatever the view.
    const page = source('client/src/wall/WallPage.tsx');
    expect(page).toMatch(/<PatLayer \/>\s*<TimersLayer home=\{view === 'home'\} \/>\s*<\/div>/);
    // The idle return and Zone Mode move the view under it; nothing in them reads or clears a timer.
    for (const file of ['client/src/wall/views/auto-view.ts', 'client/src/wall/views/WallViewHost.tsx']) expect(source(file)).not.toMatch(/timers\/|TimersState|ringing/);
  });

  test('last minute: a pill in its last minute pulses and says "soon"; a ringing card swings its bell and says "is done"', () => {
    const r = rig();
    ticking(r, 'a', 'pasta', 600, 61);
    expect(pills(r.timers.state())).not.toContain('soon');
    r.clock.advance(1_000);
    const html = pills(r.timers.state());
    expect(html).toContain('data-soon="true"');
    expect(html).toMatch(/class="wall-timer-soon"[^>]*>soon</);
    expect(CSS).toMatch(/\.wall-timer-pill\[data-soon="true"\] \{[^}]*animation: wall-timer-nudge /);
    ringing(r, 'a', 'pasta', 600);
    expect(layer(r.timers.state())).toContain('is done');
    expect(CSS).toMatch(/\.wall-timer-bell \{[^}]*animation: wall-timer-swing /);
    // Every colour a token, no colour transition, only transform and opacity animate.
    expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(CSS).not.toMatch(/transition\s*:[^;]*(background|colou?r)/i);
    for (const [, name, body] of CSS.matchAll(/@keyframes ([\w-]+) \{(.*)\}/g)) {
      for (const [, prop] of body!.matchAll(/([a-z-]+)\s*:/g)) expect(['transform', 'opacity'], `${name} animates ${prop}`).toContain(prop!);
    }
  });
});

// ---------------------------------------------------------------- ISC-140, ISC-141

describe('ISC-140, ISC-141: an alarm nobody stops', () => {
  test('missed: two minutes after the ring began, the card turns into a quiet notice naming the timer, until someone taps it away', () => {
    expect(TIMER_RING_LIMIT_SECONDS).toBe(120);
    expect(TIMER_TIMING.ringLimitMs).toBe(120_000);
    const r = rig();
    ringing(r, 't1', 'pasta', 600);
    r.clock.advance(119_999);
    expect(r.timers.state().ringing).not.toBeNull();
    expect(r.timers.state().missed).toBeNull();
    r.clock.advance(1);
    const st = r.timers.state();
    expect(st.ringing).toBeNull();
    // Nothing of it on the stage's layer, so it covers no card (ISC-155): it lives in the header row.
    const over = layer(st, true);
    expect(over).not.toContain('data-timers="done"');
    expect(over).not.toContain('data-timers="missed"');
    const html = pills(st);
    expect(html).toContain('data-timers="missed"');
    expect(html).toContain('Pasta timer finished');
    expect(html).toMatch(/rang at \d{1,2}:\d{2} (AM|PM) · tap to put away/);
    const now = new Date(st.now);
    const header = renderToStaticMarkup(createElement(TimersShow, { state: st }, createElement(WallHeader, { now, lost: null })));
    const word = header.indexOf('THE BURROW');
    const notice = header.indexOf('data-timers="missed"');
    const clock = header.indexOf('wall-clock');
    expect(notice).toBeGreaterThan(word);
    expect(clock).toBeGreaterThan(notice);
    expect(header).toContain(houseShortDate(now));
    // It shares the row with running timers by the pills' whole-or-nothing rule: the notice first, then the soonest
    // timers that fit, then "+N more". A running timer comes after it in the row.
    ticking(r, 'run', 'tea', 600);
    const row = pills(r.timers.state());
    expect(row.indexOf('data-timers="missed"')).toBeLessThan(row.indexOf('data-timers="pill"'));
    // Quiet, in the row and in the pills' size: no scrim, no light, nothing that moves, no text under 20 px.
    const notice_ = rule('.wall-timer-missed');
    expect(notice_).not.toMatch(/animation|position: absolute|z-index/);
    expect(notice_).toMatch(/flex: none;/);
    for (const sel of ['.wall-timer-missed-name', '.wall-timer-missed-when']) expect(px(rule(sel), 'font-size'), sel).toBeGreaterThanOrEqual(20);
    expect(CSS).not.toMatch(/\.wall-timer-missed[^{]*\{[^}]*animation/);
    updated(r, 'run', 'tea', 600, 0);
    // It stays until someone taps it away, or an hour after it appeared.
    expect(TIMER_TIMING.missedMs).toBe(3_600_000);
    r.clock.advance(TIMER_TIMING.missedMs - 1);
    expect(r.timers.state().missed).not.toBeNull();
    expect(timersHoldReload(r.timers.state())).toBe(true);
    r.clock.advance(1);
    expect(r.timers.state().missed).toBeNull();
    expect(pills(r.timers.state())).toBe('');
    expect(timersHoldReload(r.timers.state())).toBe(false);
    // One tap puts it away sooner.
    ringing(r, 't2', 'pasta', 600);
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(r.timers.state().missed).not.toBeNull();
    tap(missedButton(r.timers.state().missed!, () => r.timers.dismiss()), 'missed');
    expect(r.timers.state().missed).toBeNull();
    expect(pills(r.timers.state())).toBe('');
    // A ring someone stops is never a missed one.
    const s = rig();
    ringing(s, 't1', 'tea', 60);
    s.clock.advance(60_000);
    s.socket().event('idle');
    s.clock.advance(120_000);
    expect(s.timers.state().missed).toBeNull();
    // Rings missed one after another are named together on the one notice.
    const m = rig();
    ringing(m, 'a', 'tea', 60);
    m.clock.advance(120_000);
    ringing(m, 'b', 'cookies', 720);
    m.clock.advance(120_000);
    expect(pills(m.timers.state())).toContain('Tea and Cookies timers');
    // The quiet notice is a real button at least 64 px each way, with no transform to move it under a press.
    expect(html).toMatch(/<button type="button" class="wall-timer-missed" data-timers="missed"/);
    expect(px(rule('.wall-timer-missed'), 'min-height')).toBeGreaterThanOrEqual(64);
    expect(rule('.wall-timer-missed')).not.toMatch(/transform/);
  });
});

// ---------------------------------------------------------------- privacy, screens without her

describe('ISC-95 for timers: a timer\'s name is something a person said', () => {
  test('private: a timer\'s whole life touches no storage, sends no request, logs nothing, and no command carries its name', () => {
    const touched: string[] = [];
    const trap = (name: string) => (..._args: unknown[]) => {
      touched.push(name);
      return undefined;
    };
    const storage = { getItem: trap('getItem'), setItem: trap('setItem'), removeItem: trap('removeItem'), clear: trap('clear'), key: trap('key'), length: 0 };
    const saved = { fetch: globalThis.fetch, log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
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
      ticking(r, 'a', 'grandma birthday cake', 60);
      ticking(r, 'b', 'secret surprise', 90);
      r.timers.openList();
      layer(r.timers.state());
      pills(r.timers.state());
      r.clock.advance(60_000);
      ringing(r, 'a', 'grandma birthday cake', 60);
      r.clock.advance(150_000);
      // Both names are on the quiet notice now, and only on the screen.
      expect(pills(r.timers.state())).toContain('Grandma birthday cake and Secret surprise timers');
      r.timers.dismiss();
      expect(touched).toEqual([]);
      for (const sent of r.sockets.flatMap((s) => s.sent)) {
        expect(Object.keys(JSON.parse(sent))).toEqual(['command']);
        expect(sent).not.toMatch(/cake|surprise/);
      }
      // Once nothing shows, the names are gone from the timers' state too.
      expect(JSON.stringify(r.timers.state())).not.toMatch(/cake|surprise/);
    } finally {
      globalThis.fetch = saved.fetch;
      Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug });
      for (const name of names) {
        const descriptor = had.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
      }
    }
  });

  test('private: no file of the timers names a store, a request, a log or a history write (supporting sweep over a non-empty corpus)', () => {
    const dir = 'client/src/wall/timers';
    const files = readdirSync(join(ROOT, dir)).filter((name) => /\.(ts|tsx)$/.test(name));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const name of files) {
      const text = source(`${dir}/${name}`);
      expect(text.length, name).toBeGreaterThan(200);
      expect(text, name).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|sendBeacon|XMLHttpRequest|\bfetch\(|console\.|navigator\.|postMessage|caches\.|history\.|pushState|replaceState/);
    }
  });

  test('no voice: a screen with no voice feed shows nothing new, and the header is the one it always was', () => {
    const quiet = createWallTimers({ now: () => 0, setTimer: () => 0, clearTimer: () => {}, onChange: () => {}, send: () => false });
    expect(layer(quiet.state())).toBe('<div class="wall-timers" data-timers="layer"></div>');
    expect(timersHoldReload(quiet.state())).toBe(false);
    const now = new Date('2026-11-21T20:34:10Z');
    const html = renderToStaticMarkup(createElement(WallHeader, { now, lost: null }));
    expect(html).toBe('<header class="wall-header" data-wall-card="header"><div class="wall-word">THE BURROW<small>FAMILY PORTAL</small></div><div class="wall-when"><div class="wall-date">Saturday 21 November</div><div class="wall-clock">2:34<span>PM</span></div></div></header>');
    // A bridge with no feed behind it sends nothing and never throws.
    const bridge = createFeedBridge();
    expect(bridge.send('stop_timer_ringing')).toBe(false);
    bridge.frame('{"event":"timer_ticking"}');
  });
});

// ---------------------------------------------------------------- ISC-184 to ISC-188, ISC-159: the edge cases of the review

/** The link comes back after an outage of any length: wait for the feed's next try, then answer it, with the service's replay of its last state when given. */
function linkBack(r: Rig, replay?: { event: string; data?: Record<string, unknown> }) {
  const before = r.sockets.length;
  for (let i = 0; i < 100 && r.sockets.length === before; i++) r.clock.advance(100);
  expect(r.sockets.length, 'the feed tries again').toBeGreaterThan(before);
  r.connect(replay);
}
const ids = (timers: readonly { id: string }[] | undefined) => timers?.map((t) => t.id);

describe('ISC-184: a timer reaching zero as an unanswered alarm rings out', () => {
  test('limit boundary: one reaching zero the instant the alarm hits its limit is a new alarm with its own card, feed up', () => {
    const r = rig();
    ringing(r, 'p', 'pasta', 600);
    // Tea reaches zero exactly when Pasta's two minutes run out, on one clock step.
    ticking(r, 't', 'tea', TIMER_RING_LIMIT_SECONDS);
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    let st = r.timers.state();
    expect(st.ringing).toBeNull();
    expect(ids(st.missed?.timers)).toEqual(['p']);
    expect(ids(st.due.map((d) => d.timer))).toEqual(['t']);
    // The service rings Tea as its own alarm; STOP silences it and the quiet notice still names Pasta alone.
    ringing(r, 't', 'tea', TIMER_RING_LIMIT_SECONDS);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['t']);
    r.timers.stop();
    st = r.timers.state();
    expect(st.ringing).toBeNull();
    expect(ids(st.missed?.timers)).toEqual(['p']);
    expect(pills(st)).toContain('Pasta timer finished');
    expect(pills(st)).not.toContain('Tea');
  });

  test('limit boundary: with the feed down the page rings it itself, on its own card, and Pasta alone goes quiet', () => {
    const r = rig();
    ringing(r, 'p', 'pasta', 600);
    ticking(r, 't', 'tea', TIMER_RING_LIMIT_SECONDS);
    r.socket().onclose?.({});
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(r.timers.state().ringing).toBeNull();
    expect(ids(r.timers.state().missed?.timers)).toEqual(['p']);
    r.clock.advance(TIMER_TIMING.ringGraceMs);
    const st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['t']);
    expect(ids(st.missed?.timers)).toEqual(['p']);
    expect(layer(st)).toContain('Tea timer');
    expect(layer(st)).toContain('is done');
  });

  test('limit boundary: one that reached zero before the limit still belongs to the old alarm, even when one clock step covers both', () => {
    // In the rig: Tea a second before the limit joins Pasta's card, and both go quiet together.
    const r = rig();
    ringing(r, 'p', 'pasta', 600);
    ticking(r, 't', 'tea', TIMER_RING_LIMIT_SECONDS - 1);
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(r.timers.state().ringing).toBeNull();
    expect(ids(r.timers.state().missed?.timers)).toEqual(['p', 't']);
    // One late step (a throttled clock) over both: Tea before the limit is the old alarm's, Cookies at it is new.
    const t0 = 7_000_000;
    const timer = (id: string, name: string, endsAt: number): WallTimer => ({ id, name, totalSeconds: 60, endsAt });
    const start: TimersState = {
      ...initialTimersState(t0),
      timers: [timer('t', 'Tea', t0 + TIMER_TIMING.ringLimitMs - 1_000), timer('c', 'Cookies', t0 + TIMER_TIMING.ringLimitMs)],
      ringing: { timers: [timer('p', 'Pasta', t0)], startedAt: t0, stopAsked: false, stopOwed: false, heard: true, rungByPage: [] },
    };
    const after = timersStep(start, { kind: 'tick' }, t0 + TIMER_TIMING.ringLimitMs + 5_000).state;
    expect(ids(after.missed?.timers)).toEqual(['p', 't']);
    expect(ids(after.ringing?.timers)).toEqual(['c']);
    expect(after.ringing?.startedAt).toBe(t0 + TIMER_TIMING.ringLimitMs);
  });
});

describe('ISC-185: an owed STOP is for the timers on the card when it was tapped', () => {
  test('stop scope: a timer joining the card before the owed stop goes out cancels it, and the card offers STOP again', () => {
    const r = rig();
    ringing(r, 'p', 'pasta', 600);
    ticking(r, 't', 'tea', 30);
    r.socket().onclose?.({});
    tap(layerTree(r.timers.state(), true, { stop: () => r.timers.stop() }), 'stop');
    expect(r.timers.state().ringing?.stopOwed).toBe(true);
    r.clock.advance(30_000);
    let st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p', 't']);
    expect(st.ringing?.stopOwed).toBe(false);
    expect(st.ringing?.stopAsked).toBe(false);
    expect(layer(st)).not.toContain('data-timers="stop-owed"');
    expect(layer(st)).toContain('or say “Stop”');
    expect(layer(st)).toContain('Pasta and Tea');
    // The link comes back: nothing is sent for a stop nobody asked of Tea, and the card names both.
    linkBack(r);
    expect(r.sent()).toEqual([]);
    st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p', 't']);
    expect(layer(st)).toContain('data-timers="stop"');
    // STOP again, on the open link, goes out once and the card goes.
    tap(layerTree(st, true, { stop: () => r.timers.stop() }), 'stop');
    expect(r.sent()).toEqual(['stop_timer_ringing']);
    expect(r.timers.state().ringing).toBeNull();
  });
});

describe('ISC-186: STOP keeps its size whatever the names', () => {
  test('long names: three 80-character names cap their own block, and STOP, the bell and "or say Stop" keep theirs', () => {
    const long = (n: number) => `White chocolate macadamia nut cookies with walnuts for Wednesday morning breakfast ${n}`;
    const r = rig();
    for (const n of [1, 2, 3]) ticking(r, `c${n}`, long(n), 60);
    r.clock.advance(60_000);
    ringing(r, 'c1', long(1), 60);
    const st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['c1', 'c2', 'c3']);
    for (const t of st.ringing!.timers) expect(t.name.length).toBe(80);
    const html = layer(st);
    // The names' block, then the words, STOP and the spoken stop, each its own element in that order inside the card.
    const at = (needle: string) => {
      const i = html.indexOf(needle);
      expect(i, needle).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(html).toMatch(/<b class="wall-timer-done-name" data-long="true">[^<]+<\/b>/);
    expect(at('class="wall-timer-bell"')).toBeLessThan(at('class="wall-timer-done-name"'));
    expect(at('class="wall-timer-done-name"')).toBeLessThan(at('class="wall-timer-done-is"'));
    expect(at('class="wall-timer-done-is"')).toBeLessThan(at('data-timers="stop"'));
    expect(at('data-timers="stop"')).toBeLessThan(at('class="wall-timer-done-say"'));
    // The names' block is what gives way: clamped to whole lines with an ellipsis, clipped, never scrolled.
    const name = rule('.wall-timer-done-name');
    const longName = rule('.wall-timer-done-name[data-long="true"]');
    const num = (body: string, re: RegExp, what: string) => {
      const m = re.exec(body);
      expect(m, what).not.toBeNull();
      return Number(m![1]);
    };
    expect(name).toMatch(/display: -webkit-box;/);
    expect(name).toMatch(/-webkit-box-orient: vertical;/);
    expect(name).toMatch(/overflow: clip;/);
    const lh = num(name, /line-height: ([\d.]+);/, 'line-height');
    const cap = (body: string, font: number) => {
      const lines = num(body, /-webkit-line-clamp: (\d+);/, 'line clamp');
      // Its max-height is the same whole lines, so a browser that ignores the clamp still cuts it there.
      expect(num(body, /max-height: ([\d.]+)em;/, 'max-height')).toBeCloseTo(lines * lh, 5);
      return lines * lh * font;
    };
    const tallest = Math.max(cap(name, px(name, 'font-size')), cap(longName, px(longName, 'font-size')));
    // The card's own parts at their tallest add up inside its cap, so nothing below the names is ever clipped.
    // "or say Stop" is budgeted at two lines, the length of the owed-stop sentence; the real pixels are measured in Chrome.
    const card = rule('.wall-timer-done-card');
    expect(card).not.toMatch(/display: (flex|grid)/);
    const [, padTop, padBottom] = /padding: ([\d.]+)px [\d.]+px ([\d.]+)px;/.exec(card)!.map(Number);
    const margin = (body: string) => num(body, /margin(?:-top)?: ([\d.]+)px/, 'margin');
    const is = rule('.wall-timer-done-is');
    const say = rule('.wall-timer-done-say');
    const stop = rule('.wall-timer-stop');
    const lineOf = (body: string) => px(body, 'font-size') * num(body, /line-height: ([\d.]+);/, 'line-height');
    const tallestCard = padTop! + px(rule('.wall-timer-bell'), 'height') + tallest
      + margin(is) + lineOf(is) + margin(stop) + px(stop, 'height') + margin(say) + 2 * lineOf(say) + padBottom!;
    expect(tallestCard).toBeLessThanOrEqual(px(card, 'max-height'));
    // STOP has a fixed size that nothing can squeeze.
    expect(px(stop, 'height')).toBeGreaterThanOrEqual(160);
    expect(stop).not.toMatch(/max-height|min-height|flex/);
  });
});

describe('ISC-187: a timer the feed says is still running is on no done card', () => {
  test('still running: a live update with time left takes it off the card the page raised, and off the quiet tag', () => {
    // Tea's extension was missed while the link was down: the page rang it from its own count.
    const r = rig();
    ticking(r, 't', 'tea', 60);
    r.socket().onclose?.({});
    r.clock.advance(60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['t']);
    linkBack(r);
    updated(r, 't', 'tea', 360, 300);
    let st = r.timers.state();
    expect(st.ringing).toBeNull();
    expect(layer(st)).not.toContain('data-timers="done"');
    expect(ids(st.timers)).toEqual(['t']);
    expect(pills(st)).toContain('Tea');
    expect(pills(st)).toContain('5:00');
    // Another timer on the same card stays on it.
    const s = rig();
    ticking(s, 'p', 'pasta', 60);
    ticking(s, 't', 'tea', 60);
    s.socket().onclose?.({});
    s.clock.advance(60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(s.timers.state().ringing?.timers)).toEqual(['p', 't']);
    linkBack(s);
    updated(s, 't', 'tea', 360, 300);
    st = s.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p']);
    expect(layer(st)).toContain('Pasta timer');
    expect(ids(st.timers)).toEqual(['t']);
    // The same for a quiet tag the page's alarm rang out into.
    const m = rig();
    ticking(m, 't', 'tea', 60);
    m.socket().onclose?.({});
    m.clock.advance(60_000 + TIMER_TIMING.ringGraceMs + TIMER_TIMING.ringLimitMs);
    expect(ids(m.timers.state().missed?.timers)).toEqual(['t']);
    linkBack(m);
    updated(m, 't', 'tea', 360, 300);
    st = m.timers.state();
    expect(st.missed).toBeNull();
    expect(ids(st.timers)).toEqual(['t']);
  });
});

describe('ISC-188: the pills refit as they narrow', () => {
  test('refit: a pill hidden for room shows again once the pills narrow enough, and a row at the edge never flips back and forth', () => {
    // What this proves without a browser: the rule the layout effect runs, measured against a fake row whose pill widths
    // grow with their time text as tabular figures do. What it cannot prove: real widths and fonts, or that React
    // finishes the layout effect's redraws before the browser paints; the main session measures that in Chrome.
    const room = 776;
    const row = { width: room, paddingLeft: 18, paddingRight: 18, gap: 14 };
    const pillWidth = (t: WallTimer, now: number) => 200 + 22 * timerClock(timerSecondsLeft(t, now)).length;
    const widths = (timers: readonly WallTimer[], now: number, shown: number) => {
      const plan = pillPlan(timers, shown);
      return [...plan.pills.map((t) => pillWidth(t, now)), ...(plan.moreLabel ? [150] : [])];
    };
    /** One frame: measure and step until the fit holds, as the layout effect does before the browser paints. */
    const frame = (start: PillFit, timers: readonly WallTimer[], now: number) => {
      const key = timers.map((t) => t.id).join();
      const most = Math.min(TIMER_PILLS_MAX, timers.length);
      const drawn: number[] = [];
      let fit = start;
      for (let i = 0; i < 10; i++) {
        const shown = pillsShown(fit, key, most);
        drawn.push(shown);
        const next = nextPillFit(fit, { key, most, shape: pillShape(timers, now, room), fits: pillsFit(row, widths(timers, now, shown)) });
        if (next === fit) return { fit, shown, drawn };
        fit = next;
      }
      throw new Error(`no fit after 10 draws: ${drawn.join(' ')}`);
    };
    // Two long-named timers with ten hours to go: "10:00:05" and "10:00:40". Both wide, only one fits.
    const t0 = 9_000_000;
    const timers: WallTimer[] = [
      { id: 'p', name: 'Pasta', totalSeconds: 40_000, endsAt: t0 + 36_005_000 },
      { id: 'r', name: 'Roast', totalSeconds: 40_000, endsAt: t0 + 36_040_000 },
    ];
    let fit: PillFit = { key: '', shown: 0, failed: null };
    const painted: number[] = [];
    const draws: number[] = [];
    for (let s = 0; s <= 60; s++) {
      const now = t0 + s * 1_000;
      const out = frame(fit, timers, now);
      fit = out.fit;
      painted.push(out.shown);
      draws.push(out.drawn.length);
      // No pill is ever clipped: what is painted fits.
      expect(pillsFit(row, widths(timers, now, out.shown)), `second ${s}`).toBe(true);
    }
    // One pill until the second pill's own time drops under ten hours at 41 s; two from then on. Pasta's narrowing
    // at 6 s alone is not enough (744 px of 740), and the row at that edge holds one pill without flipping.
    expect(painted.slice(0, 41)).toEqual(Array(41).fill(1));
    expect(painted.slice(41)).toEqual(Array(20).fill(2));
    // At most one try per change of the pills' widths, and none while nothing changes.
    expect(Math.max(...draws)).toBeLessThanOrEqual(3);
    for (const s of [1, 2, 5, 7, 8, 20, 40, 42, 60]) expect(draws[s], `second ${s}`).toBe(1);
    // The page runs this same rule in its layout effect, measuring its own row.
    const view = source('client/src/wall/timers/Timers.tsx');
    expect(view).toMatch(/nextPillFit\(fit, \{ key, most, shape: pillShape\(state\.timers, state\.now, row\.clientWidth\), fits: measureRow\(row\) \}\)/);
  });
});

describe('ISC-159: a touch on the open list keeps it open', () => {
  test('list close: a touch anywhere inside the open list restarts its 90 s wait', () => {
    const r = rig();
    for (let i = 1; i <= 8; i++) ticking(r, `b${i}`, `batch ${i}`, 3600 + 600 * i);
    r.timers.openList();
    r.clock.advance(85_000);
    const tree = layerTree(r.timers.state(), true, { touch: () => r.timers.touchList() });
    // One handler on the list's card, so a touch on a row, the card itself, Back, Next or Close reaches it.
    const [card] = tagged(tree, 'list-card');
    expect(card, 'the list card').toBeDefined();
    expect(typeof card!.props.onPointerDown).toBe('function');
    const inside = walk(card!.props.children);
    for (const part of ['row', 'back', 'next', 'close']) expect(inside.some((el) => el.props['data-timers'] === part), part).toBe(true);
    // The backdrop is outside the card: a touch there closes the list instead.
    expect(inside.some((el) => el.props['data-timers'] === 'backdrop')).toBe(false);
    (card!.props.onPointerDown as () => void)();
    r.clock.advance(WALL_IDLE_MS - 1);
    expect(r.timers.state().list.open).toBe(true);
    r.clock.advance(1);
    expect(r.timers.state().list.open).toBe(false);
    // A touch with the list closed opens nothing.
    r.timers.touchList();
    expect(r.timers.state().list.open).toBe(false);
  });
});

// ---------------------------------------------------------------- ISC-189, ISC-200, ISC-201, ISC-203: the third review's findings

describe('ISC-189: a cancel while another timer rings is not a stop', () => {
  test('cancel during ring: cancelling one timer leaves the alarm that rings, its done card and STOP on screen', () => {
    // The reviewer's case. satellite.py on a cancel: timer_updated with nothing left, then idle, back to back, and its
    // alarm goes on ringing.
    const r = rig();
    ringing(r, 'p', 'pasta', 600);
    ticking(r, 't', 'tea', 300);
    r.clock.advance(5_000);
    updated(r, 't', 'tea', 300, 0);
    r.socket().event('idle');
    let st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p']);
    expect(st.timers).toEqual([]);
    const html = layer(st);
    expect(html).toContain('data-timers="done"');
    expect(html).toContain('data-timers="stop"');
    expect(html).toContain('Pasta timer');
    // A stop's own idle later still ends it, and an alarm stopped is never missed.
    r.clock.advance(3_000);
    r.socket().event('idle');
    expect(r.timers.state().ringing).toBeNull();
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(r.timers.state().missed).toBeNull();

    // The cancel's idle can come up to a second after its update; at exactly one second it is still the cancel's.
    const edge = rig();
    ringing(edge, 'p', 'pasta', 600);
    ticking(edge, 't', 'tea', 300);
    updated(edge, 't', 'tea', 300, 0);
    edge.clock.advance(1_000);
    edge.socket().event('idle');
    expect(ids(edge.timers.state().ringing?.timers)).toEqual(['p']);

    // Every other idle ends the alarm as before.
    const ends: [string, (r: Rig) => void][] = [
      ['an idle after an update that left time', (x) => { updated(x, 't', 'tea', 300, 200); x.socket().event('idle'); }],
      ['an idle more than a second after the cancel', (x) => { updated(x, 't', 'tea', 300, 0); x.clock.advance(1_001); x.socket().event('idle'); }],
      ['an idle that is not the next frame after the cancel', (x) => { updated(x, 't', 'tea', 300, 0); x.socket().event('stt_text', { text: 'stop' }); x.socket().event('idle'); }],
      ['a listening right after the cancel', (x) => { updated(x, 't', 'tea', 300, 0); x.socket().event('listening'); }],
      ['a wake word right after the cancel', (x) => { updated(x, 't', 'tea', 300, 0); x.socket().event('wake_word_detected', { wake_word_id: 'hey_pat', slot: 0, score: 0.97 }); }],
    ];
    for (const [how, end] of ends) {
      const x = rig();
      ringing(x, 'p', 'pasta', 600);
      ticking(x, 't', 'tea', 300);
      end(x);
      st = x.timers.state();
      expect(st.ringing, how).toBeNull();
      expect(layer(st), how).not.toContain('data-timers="done"');
    }
  });
});

describe('ISC-200: a cancelled timer is on no done card and in no quiet notice', () => {
  test('cancel after ring: a cancel takes the timer off the card and the notice the page raised from its own count', () => {
    // The page counted Tea to zero and, with no ringing from the feed inside its 2.5 s wait, raised the card itself;
    // then the cancel arrives (timer_updated with nothing left, then idle).
    const r = rig();
    ticking(r, 't', 'tea', 60);
    r.clock.advance(60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['t']);
    updated(r, 't', 'tea', 60, 0);
    r.socket().event('idle');
    expect(r.timers.state().ringing).toBeNull();
    expect(layer(r.timers.state())).not.toContain('data-timers="done"');
    r.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(r.timers.state().missed).toBeNull();
    expect(pills(r.timers.state())).toBe('');

    // Two on the card: the other stays, with STOP, and rings out into the notice alone.
    const s = rig();
    ticking(s, 'p', 'pasta', 60);
    ticking(s, 't', 'tea', 60);
    s.clock.advance(60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(s.timers.state().ringing?.timers)).toEqual(['p', 't']);
    updated(s, 't', 'tea', 60, 0);
    s.socket().event('idle');
    let st = s.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p']);
    expect(layer(st)).toContain('Pasta timer');
    expect(layer(st)).toContain('is done');
    expect(layer(st)).toContain('data-timers="stop"');
    s.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(ids(s.timers.state().missed?.timers)).toEqual(['p']);
    expect(pills(s.timers.state())).toContain('Pasta timer finished');

    // The quiet notice: the cancelled one leaves it, the other stays; the last one leaving takes the notice.
    const m = rig();
    ticking(m, 'p', 'pasta', 60);
    ticking(m, 't', 'tea', 60);
    m.clock.advance(60_000 + TIMER_TIMING.ringGraceMs + TIMER_TIMING.ringLimitMs);
    expect(ids(m.timers.state().missed?.timers)).toEqual(['p', 't']);
    updated(m, 't', 'tea', 60, 0);
    m.socket().event('idle');
    st = m.timers.state();
    expect(ids(st.missed?.timers)).toEqual(['p']);
    expect(pills(st)).toContain('Pasta timer finished');
    expect(pills(st)).not.toContain('Tea');
    updated(m, 'p', 'pasta', 60, 0);
    expect(m.timers.state().missed).toBeNull();
    expect(pills(m.timers.state())).toBe('');

    // A timer still waiting to ring still rings when another waiting with it is cancelled.
    const w = rig();
    ticking(w, 'p', 'pasta', 60);
    ticking(w, 'q', 'rice', 60);
    w.clock.advance(60_000);
    expect(ids(w.timers.state().due.map((d) => d.timer))).toEqual(['p', 'q']);
    updated(w, 'p', 'pasta', 60, 0);
    w.socket().event('idle');
    w.clock.advance(TIMER_TIMING.ringGraceMs);
    expect(ids(w.timers.state().ringing?.timers)).toEqual(['q']);

    // What the page did about a Stop on that card is kept for the timers that stay.
    const t0 = 5_000_000;
    const timer = (id: string, name: string): WallTimer => ({ id, name, totalSeconds: 60, endsAt: t0 });
    const owed: TimersState = {
      ...initialTimersState(t0),
      ringing: { timers: [timer('a', 'Pasta'), timer('b', 'Tea')], startedAt: t0, stopAsked: true, stopOwed: true, heard: false, rungByPage: ['a', 'b'] },
    };
    const frame = JSON.stringify({ event: 'timer_updated', data: data('b', 'tea', 60, 0) });
    const after = timersStep(owed, { kind: 'frame', raw: frame }, t0 + 1).state;
    expect(ids(after.ringing?.timers)).toEqual(['a']);
    expect(after.ringing?.stopAsked).toBe(true);
    expect(after.ringing?.stopOwed).toBe(true);
  });
});

describe('ISC-201: each unanswered alarm keeps its own ring time on the quiet notice', () => {
  // 6:00 PM in the house (CST, UTC-6) on Sunday 22 November 2026, and 11:50 AM that morning.
  const SIX_PM = Date.UTC(2026, 10, 23, 0, 0, 0);
  const TEN_TO_NOON = Date.UTC(2026, 10, 22, 17, 50, 0);
  const at = (start: number) => rig(start - PAT_TIMING.connectSettleMs);
  /** Ring `id` now and let nobody answer it for the ring limit. */
  const ringOut = (r: Rig, id: string, name: string) => {
    ringing(r, id, name, 600);
    r.clock.advance(TIMER_TIMING.ringLimitMs);
  };
  const toClock = (r: Rig, t: number) => r.clock.advance(t - r.clock.t);

  test('notice times: one, two and three alarms each say when they rang, in the exact words', () => {
    const r = at(SIX_PM);
    expect(r.clock.t).toBe(SIX_PM);
    ringOut(r, 'p', 'pasta');
    expect(missedWords(r.timers.state().missed!)).toEqual({ name: 'Pasta timer', when: 'rang at 6:00 PM' });
    toClock(r, SIX_PM + 15 * 60_000);
    ringOut(r, 't', 'tea');
    let st = r.timers.state();
    expect(missedWords(st.missed!)).toEqual({ name: 'Pasta and Tea timers', when: 'rang at 6:00 and 6:15 PM' });
    expect(pills(st)).toContain('rang at 6:00 and 6:15 PM · tap to put away');
    // It still ends an hour after the newest alarm rang out.
    expect(st.missed!.until).toBe(SIX_PM + 15 * 60_000 + TIMER_TIMING.ringLimitMs + TIMER_TIMING.missedMs);
    toClock(r, SIX_PM + 30 * 60_000);
    ringOut(r, 'c', 'cookies');
    st = r.timers.state();
    expect(missedWords(st.missed!)).toEqual({ name: 'Pasta, Tea and Cookies timers', when: 'first rang at 6:00 PM' });
    // A timer taken off the notice takes its alarm's time with it: Tea turns out to be running (ISC-187), Cookies is
    // cancelled (ISC-200).
    updated(r, 't', 'tea', 900, 300);
    expect(missedWords(r.timers.state().missed!)).toEqual({ name: 'Pasta and Cookies timers', when: 'rang at 6:00 and 6:30 PM' });
    updated(r, 'c', 'cookies', 720, 0);
    expect(missedWords(r.timers.state().missed!)).toEqual({ name: 'Pasta timer', when: 'rang at 6:00 PM' });

    // The halves differ: each time says its own.
    const n = at(TEN_TO_NOON);
    ringOut(n, 'p', 'pasta');
    toClock(n, TEN_TO_NOON + 15 * 60_000);
    ringOut(n, 't', 'tea');
    expect(missedWords(n.timers.state().missed!).when).toBe('rang at 11:50 AM and 12:05 PM');

    // Two timers on one alarm are one time; taking one of them off keeps its alarm's time for the other.
    const two = at(SIX_PM);
    ringing(two, 'p', 'pasta', 600);
    ticking(two, 'q', 'rice', 30);
    two.clock.advance(TIMER_TIMING.ringLimitMs);
    expect(ids(two.timers.state().missed?.timers)).toEqual(['p', 'q']);
    expect(missedWords(two.timers.state().missed!)).toEqual({ name: 'Pasta and Rice timers', when: 'rang at 6:00 PM' });
    toClock(two, SIX_PM + 15 * 60_000);
    ringOut(two, 't', 'tea');
    updated(two, 'q', 'rice', 30, 0);
    expect(missedWords(two.timers.state().missed!)).toEqual({ name: 'Pasta and Tea timers', when: 'rang at 6:00 and 6:15 PM' });
  });

  test('notice times: alarms whose printed times are equal count as one, and names keep the order the alarms rang', () => {
    const timer = (id: string, name: string): WallTimer => ({ id, name, totalSeconds: 60, endsAt: SIX_PM });
    const DAY = 24 * 3_600_000;
    const notice = (alarms: [[string, number], ...[string, number][]]) => {
      const [oldest, ...later] = alarms.map(([id, startedAt]) => ({ timers: [timer(id, id)], startedAt }));
      return { timers: alarms.map(([id]) => timer(id, id)), alarms: [oldest!, ...later] as [TimerRing, ...TimerRing[]], until: SIX_PM + 2 * DAY };
    };
    expect(missedWords(notice([['Pasta', SIX_PM], ['Tea', SIX_PM + DAY]]))).toEqual({ name: 'Pasta and Tea timers', when: 'rang at 6:00 PM' });
    expect(missedWords(notice([['Pasta', SIX_PM], ['Tea', SIX_PM + 30_000], ['Rice', SIX_PM + 15 * 60_000]]))).toEqual({ name: 'Pasta, Tea and Rice timers', when: 'rang at 6:00 and 6:15 PM' });
  });
});

describe('ISC-202: nothing in the header strip is cut, at the narrowest room the header leaves it', () => {
  test('narrowest: from two pills, the fit rule settles on a row that fits within three measures, a list control in it', () => {
    // Measured in real Chrome at 1920x1080, 2026-11-22 (run 9): the lost-the-house line showing, the widest short date of
    // the year ("Mon 14 Sept") and the widest clock ("12:00 AM"), a quiet notice naming an 80-character timer, three
    // 80-character timers in their last minute and a fourth. Each part's drawn width in px; the strip's inner room is
    // its width less its 18 px paddings. "+2 more" was not drawn there; it is taken as "+3 more", one digit apart.
    const faces = {
      mac: { inner: 786.3, notice: 440, pill: 428.9, more: 159.3, count: 151.4 },
      pi: { inner: 827, notice: 440, pill: 430.5, more: 150.3, count: 147.8 },
    };
    const t0 = 11_000_000;
    const timers: WallTimer[] = [0, 1, 2, 3].map((i) => ({ id: `n${i}`, name: i < 3 ? 'x'.repeat(80) : 'Eggs', totalSeconds: 600, endsAt: t0 + (56 + i) * 1_000 }));
    for (const [face, m] of Object.entries(faces)) {
      const row = { width: m.inner + 36, paddingLeft: 18, paddingRight: 18, gap: 14 };
      const widths = (shown: number) => {
        const plan = pillPlan(timers, shown);
        return [m.notice, ...plan.pills.map(() => m.pill), ...(plan.moreLabel ? [shown > 0 ? m.more : m.count] : [])];
      };
      const key = 'narrowest';
      const most = Math.min(TIMER_PILLS_MAX, timers.length);
      let fit: PillFit = { key, shown: most, failed: null };
      const measures: number[] = [];
      for (let second = 0; second < 5; second++) {
        const now = t0 + second * 1_000;
        let count = 0;
        for (;;) {
          count++;
          const shown = pillsShown(fit, key, most);
          const next = nextPillFit(fit, { key, most, shape: pillShape(timers, now, row.width), fits: pillsFit(row, widths(shown)) });
          if (next === fit) break;
          fit = next;
          expect(count, `${face}: no fit after ${count} measures`).toBeLessThan(10);
        }
        measures.push(count);
        // What is drawn fits whole, and the count pill that opens the list is in it.
        const shown = pillsShown(fit, key, most);
        expect(pillsFit(row, widths(shown)), `${face} second ${second}`).toBe(true);
        expect(pillPlan(timers, shown).moreLabel, face).toBe('4 timers');
      }
      // Two pills, then one, then none: three measures the first time, one each second after, and no flip.
      expect(measures[0], face).toBeLessThanOrEqual(3);
      expect(measures.slice(1), face).toEqual([1, 1, 1, 1]);
    }
    // The strip's rule says why it cannot clip, where the next reader looks.
    const at = CSS.indexOf('.wall-timer-pills {');
    expect(CSS.slice(CSS.lastIndexOf('/*', at), at)).toMatch(/cannot clip[^*]*ISC-202/);
  });
});

describe('ISC-206: a live ringing for another timer is a new alarm', () => {
  const SIX_PM = Date.UTC(2026, 10, 23, 0, 0, 0);
  const toClock = (r: Rig, t: number) => r.clock.advance(t - r.clock.t);

  test('new alarm over old card: the reviewer\'s sequence, a restart then a live ringing for Tea while Pasta\'s card is up', () => {
    const r = rig(SIX_PM - PAT_TIMING.connectSettleMs);
    ringing(r, 'p', 'pasta', 600);
    ticking(r, 't', 'tea', 90);
    r.clock.advance(20_000);
    // The voice service restarts: a new connection, whose replay of Pasta's ringing is dropped. Pasta's card stays.
    reconnect(r, { event: 'timer_ringing', data: data('p', 'pasta', 600, 0) });
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p']);
    // Tea runs out on the page's count and joins the card it shows (ISC-123); then the service's live ringing for Tea.
    toClock(r, SIX_PM + 90_000);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p', 't']);
    r.clock.advance(400);
    const frameAt = r.clock.t;
    ringing(r, 't', 'tea', 90);
    let st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['t']);
    expect(st.ringing?.startedAt).toBe(frameAt);
    expect(layer(st)).toContain('Tea timer');
    expect(layer(st)).toContain('is done');
    expect(layer(st)).not.toContain('Pasta');
    // Pasta's alarm ended unheard: it is on the quiet notice with its own ring time, as one that rang out.
    expect(ids(st.missed?.timers)).toEqual(['p']);
    expect(missedWords(st.missed!)).toEqual({ name: 'Pasta timer', when: 'rang at 6:00 PM' });
    // Tea's own two minutes, counted from its frame; then it joins the notice with its own time (ISC-201).
    r.clock.advance(TIMER_TIMING.ringLimitMs - 1);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['t']);
    r.clock.advance(1);
    st = r.timers.state();
    expect(st.ringing).toBeNull();
    expect(missedWords(st.missed!)).toEqual({ name: 'Pasta and Tea timers', when: 'rang at 6:00 and 6:01 PM' });

    // The same when the frame comes just before the page's own count reaches zero.
    const e = rig(SIX_PM - PAT_TIMING.connectSettleMs);
    ringing(e, 'p', 'pasta', 600);
    ticking(e, 't', 'tea', 90);
    toClock(e, SIX_PM + 89_500);
    ringing(e, 't', 'tea', 90);
    expect(ids(e.timers.state().ringing?.timers)).toEqual(['t']);
    expect(ids(e.timers.state().missed?.timers)).toEqual(['p']);
  });

  test('new alarm over old card: a late ringing for a card the page raised is the same alarm, and a stopped card just goes', () => {
    // The page raised the card from its own count (no ringing inside 2.5 s); the feed's ringing for one of its timers
    // comes late. The same alarm: the card keeps its timers and counts from the frame.
    const r = rig(SIX_PM - PAT_TIMING.connectSettleMs);
    ticking(r, 'p', 'pasta', 60);
    ticking(r, 't', 'tea', 60);
    r.clock.advance(60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p', 't']);
    r.clock.advance(5_000);
    const frameAt = r.clock.t;
    ringing(r, 't', 'tea', 60);
    let st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p', 't']);
    expect(st.ringing?.startedAt).toBe(frameAt);
    expect(st.missed).toBeNull();
    // Now heard from the feed: a live ringing for a third timer is a new alarm, and this one goes quiet.
    ticking(r, 'c', 'cookies', 30);
    r.clock.advance(29_000);
    ringing(r, 'c', 'cookies', 30);
    st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['c']);
    expect(ids(st.missed?.timers)).toEqual(['p', 't']);

    // Timers waiting out their wait still join the new alarm (ISC-183).
    const w = rig();
    ringing(w, 'p', 'pasta', 600);
    w.timers.stop();
    ticking(w, 'q', 'rice', 60);
    ticking(w, 's', 'soup', 60);
    w.clock.advance(60_000);
    ringing(w, 'q', 'rice', 60);
    expect(ids(w.timers.state().ringing?.timers)).toEqual(['q', 's']);

    // Someone had tapped Stop on the card the page still showed: it simply goes, nothing on the notice.
    const t0 = 5_000_000;
    const timer = (id: string, name: string): WallTimer => ({ id, name, totalSeconds: 60, endsAt: t0 });
    const asked: TimersState = {
      ...initialTimersState(t0),
      ringing: { timers: [timer('p', 'Pasta')], startedAt: t0, stopAsked: true, stopOwed: false, heard: true, rungByPage: [] },
    };
    const after = timersStep(asked, { kind: 'frame', raw: JSON.stringify({ event: 'timer_ringing', data: data('t', 'tea', 60, 0) }) }, t0 + 10_000).state;
    expect(ids(after.ringing?.timers)).toEqual(['t']);
    expect(after.ringing?.stopAsked).toBe(false);
    expect(after.missed).toBeNull();
  });
});

describe('ISC-206: on a card the page raised, only a timer the page rang after its wait is the same alarm', () => {
  const SIX_PM = Date.UTC(2026, 10, 23, 0, 0, 0);
  const toClock = (r: Rig, t: number) => r.clock.advance(t - r.clock.t);

  test('new alarm over old card: a restart leaves the page to ring Pasta; Tea joins that card at its zero and its frame is a new alarm', () => {
    // The voice service restarts with Pasta running and says nothing when Pasta finishes: the page rings Pasta itself.
    const r = rig(SIX_PM - PAT_TIMING.connectSettleMs);
    ticking(r, 'p', 'pasta', 120);
    r.clock.advance(10_000);
    reconnect(r);
    // Tea is set after the restart and reaches zero at 6:03, a minute after Pasta.
    ticking(r, 't', 'tea', (SIX_PM + 180_000 - r.clock.t) / 1_000);
    toClock(r, SIX_PM + 120_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p']);
    expect(r.timers.state().ringing?.heard).toBe(false);
    toClock(r, SIX_PM + 180_000);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p', 't']);
    // Tea's live ringing 50 ms after its zero: a new alarm, Tea alone, heard, counted from its frame.
    r.clock.advance(50);
    const frameAt = r.clock.t;
    ringing(r, 't', 'tea', 60);
    const st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['t']);
    expect(st.ringing?.heard).toBe(true);
    expect(st.ringing?.startedAt).toBe(frameAt);
    expect(layer(st)).not.toContain('Pasta');
    // Pasta's page-rung alarm leaves as one that rang out, with its own time: it began at Pasta's zero, 6:02.
    expect(ids(st.missed?.timers)).toEqual(['p']);
    expect(missedWords(st.missed!)).toEqual({ name: 'Pasta timer', when: 'rang at 6:02 PM' });
  });

  test('new alarm over old card: the feed late for a timer the page rang after its wait is the same alarm, from exactly the wait on', () => {
    // The page raises Pasta and Rice after the wait; Pasta's ringing comes after that: the same alarm, counted from it.
    const r = rig(SIX_PM - PAT_TIMING.connectSettleMs);
    ticking(r, 'p', 'pasta', 60);
    ticking(r, 'q', 'rice', 60);
    toClock(r, SIX_PM + 60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p', 'q']);
    r.clock.advance(700);
    const frameAt = r.clock.t;
    ringing(r, 'p', 'pasta', 60);
    let st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['p', 'q']);
    expect(st.ringing?.startedAt).toBe(frameAt);
    expect(st.missed).toBeNull();

  });

  test('joined is never late: a timer that joined a page-raised card at its zero, or was folded in as it began, rings as a new alarm however late', () => {
    // The reviewer's sequence: Pasta rings on a card the page raised; Tea reaches zero and joins it (ISC-123); the
    // feed's first ringing for Tea comes 2.5 s later, or 10 s later. Either way a new alarm: Tea alone, Pasta quiet.
    for (const after of [TIMER_TIMING.ringGraceMs, 10_000]) {
      const b = rig(SIX_PM - PAT_TIMING.connectSettleMs);
      ticking(b, 'p', 'pasta', 60);
      ticking(b, 't', 'tea', 90);
      toClock(b, SIX_PM + 90_000);
      expect(ids(b.timers.state().ringing?.timers), `${after}`).toEqual(['p', 't']);
      b.clock.advance(after);
      ringing(b, 't', 'tea', 90);
      const st = b.timers.state();
      expect(ids(st.ringing?.timers), `${after}`).toEqual(['t']);
      expect(st.ringing?.heard, `${after}`).toBe(true);
      expect(ids(st.missed?.timers), `${after}`).toEqual(['p']);
    }
    // Folded in from its wait when the page's alarm began (ISC-183): Pasta's wait runs out at 62.5 s with Rice at zero
    // since 61 s, so Rice is on the card without the page having rung it. Rice's frame is a new alarm too.
    const f = rig(SIX_PM - PAT_TIMING.connectSettleMs);
    ticking(f, 'p', 'pasta', 60);
    ticking(f, 'q', 'rice', 61);
    toClock(f, SIX_PM + 60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(f.timers.state().ringing?.timers)).toEqual(['p', 'q']);
    f.clock.advance(3_000);
    ringing(f, 'q', 'rice', 61);
    expect(ids(f.timers.state().ringing?.timers)).toEqual(['q']);
    expect(ids(f.timers.state().missed?.timers)).toEqual(['p']);
  });
});

describe('ISC-201: an empty quiet notice cannot be built', () => {
  test('notice times: the notice holds at least one alarm by its type, so its words never throw in a render', () => {
    const model = source('client/src/wall/timers/model.ts');
    expect(model).toMatch(/alarms: \[TimerRing, \.\.\.TimerRing\[\]\];/);
    const from = model.indexOf('export function missedWords(');
    const body = model.slice(from, model.indexOf('\n}\n', from));
    expect(from).toBeGreaterThan(0);
    expect(body).not.toMatch(/\bthrow\b/);
    // noticeOf is the one place a notice is made.
    expect([...model.matchAll(/alarms: \[/g)].length).toBeLessThanOrEqual(2);
  });
});

describe('ISC-207: an owed Stop goes out only for the alarm the service still names', () => {
  test('stop across reconnect: four reconnects, the Stop sent only when the replay names the card\'s timer, the card gone in all four', () => {
    // Pasta rings; the link drops; STOP is tapped on Pasta's card, so it is owed. The service's replay on the new
    // connection is its last state: stop_timer_ringing names no timer and ends whatever rings, so it goes out only
    // when that state is Pasta's ringing.
    const cases: [string, { event: string; data?: Record<string, unknown> } | undefined, string[]][] = [
      ['a replayed ringing for another timer (Tea rang in the restarted service)', { event: 'timer_ringing', data: data('t', 'tea', 60, 0) }, []],
      ['a replayed idle (the alarm was stopped)', { event: 'idle' }, []],
      ['no replay until the window ends', undefined, []],
      ['a replayed ringing for the card\'s own timer', { event: 'timer_ringing', data: data('p', 'pasta', 600, 0) }, ['stop_timer_ringing']],
    ];
    for (const [how, replay, sent] of cases) {
      const r = rig();
      ringing(r, 'p', 'pasta', 600);
      r.socket().onclose?.({});
      r.timers.stop();
      expect(r.timers.state().ringing?.stopOwed, how).toBe(true);
      linkBack(r, replay);
      expect(r.sent(), how).toEqual(sent);
      const st = r.timers.state();
      expect(st.ringing, how).toBeNull();
      expect(st.missed, how).toBeNull();
      expect(layer(st), how).not.toContain('data-timers="done"');
      // The replay is still never live: no card rises for it, and nothing goes quiet later.
      r.clock.advance(TIMER_TIMING.ringGraceMs + TIMER_TIMING.ringLimitMs);
      expect(r.timers.state().ringing, how).toBeNull();
      expect(r.timers.state().missed, how).toBeNull();
    }

    // The model's side: the snapshot sends nothing; the replay naming the card's timer asks for the Stop and keeps the
    // card until the send reports. Sent: the card goes. Not sent: owed again (ISC-151, ISC-181).
    const t0 = 5_000_000;
    const owed: TimersState = {
      ...initialTimersState(t0),
      ringing: { timers: [{ id: 'a', name: 'Tea', totalSeconds: 60, endsAt: t0 }], startedAt: t0, stopAsked: true, stopOwed: true, heard: true, rungByPage: [] },
    };
    const snap = timersStep(owed, { kind: 'frame', raw: '{"event":"snapshot","data":{"ha_connected":true}}' }, t0 + 1);
    expect(snap.command).toBeNull();
    expect(snap.state.ringing?.stopOwed).toBe(true);
    const named = timersStep(snap.state, { kind: 'frame', raw: JSON.stringify({ event: 'timer_ringing', data: data('a', 'tea', 60, 0) }) }, t0 + 2);
    expect(named.command).toBe('stop_timer_ringing');
    expect(named.state.ringing?.stopOwed).toBe(false);
    expect(timersStep(named.state, { kind: 'sent' }, t0 + 3).state.ringing).toBeNull();
    const again = timersStep(named.state, { kind: 'unsent' }, t0 + 3).state;
    expect(again.ringing?.stopOwed).toBe(true);
    expect(layer(again)).toContain('data-timers="stop-owed"');
  });
});

describe('ISC-207: only a connection opened while the Stop is owed decides it', () => {
  test('stop across reconnect: a stale window, or one opened by a connection that died, never ends a Stop owed later', () => {
    const decide = (r: Rig, how: string) => {
      // The card stays with its Stop owed until a real new connection's replay decides it.
      r.clock.advance(2_000);
      expect(ids(r.timers.state().ringing?.timers), how).toEqual(['p']);
      expect(r.timers.state().ringing?.stopOwed, how).toBe(true);
      expect(layer(r.timers.state()), how).toContain('data-timers="stop-owed"');
      linkBack(r, { event: 'timer_ringing', data: data('p', 'pasta', 600, 0) });
      expect(r.sent(), how).toEqual(['stop_timer_ringing']);
      expect(r.timers.state().ringing, how).toBeNull();
    };

    // Stale: a connection whose snapshot no frame followed leaves its window in the past; the link later drops and
    // STOP is tapped with no new connection.
    const stale = rig();
    ringing(stale, 'p', 'pasta', 600);
    reconnect(stale);
    stale.clock.advance(5_000);
    stale.socket().onclose?.({});
    stale.timers.stop();
    decide(stale, 'stale window');

    // Dead connection: a snapshot at T, the link drops at T + 0.2 s, STOP is tapped at T + 0.5 s.
    const dead = rig();
    ringing(dead, 'p', 'pasta', 600);
    dead.socket().onclose?.({});
    const before = dead.sockets.length;
    for (let i = 0; i < 100 && dead.sockets.length === before; i++) dead.clock.advance(100);
    const s = dead.socket();
    s.onopen?.({});
    s.event('snapshot', { muted: false, volume: 0.6, ha_connected: true, last_stt_text: null, last_tts_text: null });
    dead.clock.advance(200);
    s.onclose?.({});
    dead.clock.advance(300);
    dead.timers.stop();
    expect(dead.sent()).toEqual([]);
    decide(dead, 'dead connection');

    // The same after a replay-triggered send that did not go out: the "unsent" closes the window too.
    const t0 = 5_000_000;
    const owed: TimersState = {
      ...initialTimersState(t0),
      ringing: { timers: [{ id: 'p', name: 'Pasta', totalSeconds: 60, endsAt: t0 }], startedAt: t0, stopAsked: true, stopOwed: false, heard: true, rungByPage: [] },
      replayUntil: t0 + 900,
    };
    const unsent = timersStep(owed, { kind: 'unsent' }, t0 + 100).state;
    expect(unsent.replayUntil).toBeNull();
    expect(timersStep(unsent, { kind: 'tick' }, t0 + 5_000).state.ringing?.stopOwed).toBe(true);
  });
});

describe('ISC-208: the feed confirming the page\'s own alarm late keeps the Stop asked of it', () => {
  test('late ring keeps stop: STOP owed on a card the page raised survives the feed\'s late ringing for it, and goes out on the reconnect', () => {
    // The page raises Tea's card after its wait; STOP is tapped as the link drops, so it is owed.
    const r = rig();
    ticking(r, 't', 'tea', 60);
    r.clock.advance(60_000 + TIMER_TIMING.ringGraceMs);
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['t']);
    r.socket().onclose?.({});
    r.timers.stop();
    let st = r.timers.state();
    expect(st.ringing?.stopOwed).toBe(true);
    // A live ringing for Tea the browser had already queued arrives: the feed late for the same alarm.
    const frameAt = st.now + 200;
    const late = timersStep(st, { kind: 'frame', raw: JSON.stringify({ event: 'timer_ringing', data: data('t', 'tea', 60, 0) }) }, frameAt).state;
    expect(ids(late.ringing?.timers)).toEqual(['t']);
    expect(late.ringing?.startedAt).toBe(frameAt);
    expect(late.ringing?.heard).toBe(true);
    expect(late.ringing?.stopAsked).toBe(true);
    expect(late.ringing?.stopOwed).toBe(true);
    expect(layer(late)).toContain('data-timers="stop-owed"');
    // On the reconnect, the replay names Tea: the owed Stop goes out (ISC-207) and the card goes with it.
    const snap = timersStep(late, { kind: 'frame', raw: '{"event":"snapshot","data":{}}' }, frameAt + 1_000);
    const replay = timersStep(snap.state, { kind: 'frame', raw: JSON.stringify({ event: 'timer_ringing', data: data('t', 'tea', 60, 0) }) }, frameAt + 1_100);
    expect(replay.command).toBe('stop_timer_ringing');
    st = timersStep(replay.state, { kind: 'sent' }, frameAt + 1_101).state;
    expect(st.ringing).toBeNull();
    expect(st.missed).toBeNull();
  });
});

describe('ISC-209: a long name in the list takes two smaller lines before it is cut', () => {
  test('list long name: two lines at a smaller size, clamped with an ellipsis, inside the 118 px row; short names as today', () => {
    const base = rule('.wall-timer-row b');
    const long = rule('.wall-timer-row b[data-long="true"]');
    const row = px(rule('.wall-timer-row'), 'height');
    expect(row).toBe(118);
    // A short name is exactly as today: one line at 54 px, cut with an ellipsis only if the measure was wrong.
    expect(px(base, 'font-size')).toBe(54);
    expect(base).toMatch(/white-space: nowrap;/);
    expect(base).toMatch(/text-overflow: ellipsis;/);
    // A long one: two lines at a smaller size, clamped (with an ellipsis), clipped, never scrolled; both lines inside the row.
    const font = px(long, 'font-size');
    expect(font).toBeLessThan(54);
    expect(font).toBeGreaterThanOrEqual(30);
    expect(long).toMatch(/display: -webkit-box;/);
    expect(long).toMatch(/-webkit-box-orient: vertical;/);
    expect(long).toMatch(/-webkit-line-clamp: 2;/);
    expect(long).toMatch(/white-space: normal;/);
    const lh = Number(/line-height: ([\d.]+);/.exec(long)![1]);
    expect(Number(/max-height: ([\d.]+)em;/.exec(long)![1])).toBeCloseTo(2 * lh, 5);
    expect(2 * lh * font).toBeLessThanOrEqual(row - 8);
    // The page decides by measuring: the row's name is drawn by the element that measures its own one line.
    const view = source('client/src/wall/timers/Timers.tsx');
    expect(view).toMatch(/<ListName label=\{timerLabel\(timer\)\} \/>/);
    expect(view).toMatch(/scrollWidth > (el|name)\.clientWidth/);
    // The pill keeps its 150 px cut, and says why where its rule is.
    const at = CSS.indexOf('.wall-timer-name {');
    expect(px(rule('.wall-timer-name'), 'max-width')).toBe(150);
    expect(CSS.slice(CSS.lastIndexOf('/*', at), at)).toMatch(/150 px[^*]*the list is where/);
  });
});

describe('ISC-210: a tap on STOP is judged at the moment of the tap', () => {
  test('stop at tap time: a card past its two minutes with the deadline not yet run sends nothing at the tap, and goes quiet', () => {
    const r = rig();
    ringing(r, 'p', 'pasta', 600);
    const startedAt = r.timers.state().ringing!.startedAt;
    // The page's timer for the limit has not run yet (a late clock step): the clock is past it, the screen still
    // shows Pasta's card, and the service has moved on to Tea, which the wall has not heard yet.
    r.clock.t = startedAt + TIMER_TIMING.ringLimitMs + 50;
    expect(ids(r.timers.state().ringing?.timers)).toEqual(['p']);
    tap(layerTree(r.timers.state(), true, { stop: () => r.timers.stop() }), 'stop');
    expect(r.sent()).toEqual([]);
    let st = r.timers.state();
    expect(st.ringing).toBeNull();
    expect(missedWords(st.missed!).name).toBe('Pasta timer');
    // Tea's frame then comes: its own card, and nothing silenced it.
    ringing(r, 't', 'tea', 60);
    st = r.timers.state();
    expect(ids(st.ringing?.timers)).toEqual(['t']);
    expect(r.sent()).toEqual([]);

    // Unchanged: a card still up at the moment of the tap sends the Stop and goes at once.
    const u = rig();
    ringing(u, 'p', 'pasta', 600);
    u.clock.t = u.timers.state().ringing!.startedAt + TIMER_TIMING.ringLimitMs - 1;
    tap(layerTree(u.timers.state(), true, { stop: () => u.timers.stop() }), 'stop');
    expect(u.sent()).toEqual(['stop_timer_ringing']);
    expect(u.timers.state().ringing).toBeNull();
    expect(u.timers.state().missed).toBeNull();
  });
});

describe('ISC-211: however late a clock step runs, each alarm the page rings is judged from its own zeros', () => {
  const t0 = 7_000_000;
  const timer = (id: string, zeroAt: number): WallTimer => ({ id, name: id, totalSeconds: 60, endsAt: t0 + zeroAt });
  const step = (timers: WallTimer[], at: number) => timersStep({ ...initialTimersState(t0), timers }, { kind: 'tick' }, t0 + at).state;
  const alarms = (st: TimersState) => st.missed?.alarms.map((a) => [ids(a.timers), a.startedAt - t0]);

  test('late step: B reaching zero at A\'s limit while the clock stalled is its own alarm, never folded into A or A\'s notice', () => {
    // (a) The feed down, callbacks stalled across A's zero at 60 s; B reaches zero exactly two minutes later, at 180 s;
    // the clock steps again at 180.5 s. A rang out unseen; B waits out its own wait and rings on its own card.
    let st = step([timer('A', 60_000), timer('B', 180_000)], 180_500);
    expect(alarms(st)).toEqual([[['A'], 60_000]]);
    expect(st.ringing).toBeNull();
    expect(ids(st.due.map((d) => d.timer))).toEqual(['B']);
    st = timersStep(st, { kind: 'tick' }, t0 + 180_000 + TIMER_TIMING.ringGraceMs).state;
    expect(ids(st.ringing?.timers)).toEqual(['B']);
    expect(st.ringing?.startedAt).toBe(t0 + 180_000);
    expect(alarms(st)).toEqual([[['A'], 60_000]]);
    expect(layer(st)).toContain('B timer');

    // (b) Suspended across A's zero at 0:10 and B's at 2:30, resumed at 2:35: A in the notice with its time, B on its
    // own card counted from its zero.
    st = step([timer('A', 10_000), timer('B', 150_000)], 155_000);
    expect(alarms(st)).toEqual([[['A'], 10_000]]);
    expect(ids(st.ringing?.timers)).toEqual(['B']);
    expect(st.ringing?.startedAt).toBe(t0 + 150_000);
    // Resumed at 4:35 instead: B's zero is over two minutes old, so it is in the notice too, with its own time.
    st = step([timer('A', 10_000), timer('B', 150_000)], 275_000);
    expect(alarms(st)).toEqual([[['A'], 10_000], [['B'], 150_000]]);
    expect(st.ringing).toBeNull();
  });

  test('late step: three alarms in one step, timers taken in the order they reached zero', () => {
    // A and A2 reach zero within two minutes of each other (one alarm); B at 130 s, C at 260 s; one step at 265 s.
    const st = step([timer('C', 260_000), timer('A2', 60_000), timer('B', 130_000), timer('A', 0)], 265_000);
    expect(alarms(st)).toEqual([[['A', 'A2'], 0], [['B'], 130_000]]);
    expect(ids(st.ringing?.timers)).toEqual(['C']);
    expect(st.ringing?.startedAt).toBe(t0 + 260_000);
    expect(st.due).toEqual([]);
    expect(st.timers).toEqual([]);
  });
});

describe('ISC-212: in the quiet notice only the name gives way', () => {
  test('notice finished: the name is cut before "finished", which stays whole; the tag keeps its size and its label', () => {
    const SIX_PM = Date.UTC(2026, 10, 23, 0, 0, 0);
    const long = 'White chocolate macadamia nut cookies with walnuts for Wednesday morning breakfa';
    const t: WallTimer = { id: 'c', name: long, totalSeconds: 600, endsAt: SIX_PM };
    const missed: TimerMissed = { timers: [t], alarms: [{ timers: [t], startedAt: SIX_PM }], until: SIX_PM + 3_600_000 };
    const html = renderToStaticMarkup(missedButton(missed, noop) as ReactElement);
    // The name is its own part, which gives way; "finished" is its own part beside it.
    expect(html).toContain(`<span class="wall-timer-missed-who">${long} timer</span><span class="wall-timer-missed-done">finished</span>`);
    expect(html).toContain(`aria-label="${long} timer finished, rang at 6:00 PM. Tap to put this away."`);
    const row = rule('.wall-timer-missed-name');
    const who = rule('.wall-timer-missed-who');
    const done = rule('.wall-timer-missed-done');
    expect(row).toMatch(/display: flex;/);
    expect(who).toMatch(/min-width: 0;/);
    expect(who).toMatch(/overflow: clip;/);
    expect(who).toMatch(/text-overflow: ellipsis;/);
    expect(who).toMatch(/white-space: nowrap;/);
    expect(done).toMatch(/flex: none;/);
    expect(done).toMatch(/white-space: nowrap;/);
    // The tag is the size it was.
    const tag = rule('.wall-timer-missed');
    expect(px(tag, 'max-width')).toBe(440);
    expect(px(tag, 'height')).toBe(76);
  });
});
