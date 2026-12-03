/**
 * THE TIMERS' READ-ONLY FRONT VIEW (run ISA burrow-wall-command-center, F8: ISC-213).
 *
 * A reader outside the timers' folder gets the timers only through `useTimersFront()`. Every state here is a real
 * one, made by driving `timersStep` with the voice feed's frames, and the words are compared with what the header
 * pills and the quiet notice draw for the same state.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { timersFront, type TimersFront } from '../client/src/wall/timers/front.ts';
import {
  initialTimersState,
  missedWords,
  pillPlan,
  timerClock,
  timerLabel,
  timerSecondsLeft,
  timerShortName,
  timersStep,
  TIMER_TIMING,
  type TimersState,
} from '../client/src/wall/timers/model.ts';
import { missedButton, pillButtons, TimersShow, useTimersFront } from '../client/src/wall/timers/Timers.tsx';

const ROOT = join(import.meta.dir, '..');
const T0 = Date.UTC(2026, 10, 23, 0, 0, 0);

const data = (id: string, name: string, total: number, left: number) => ({ id, name, total_seconds: total, seconds_left: left });
/** One frame of the feed at `now`: what the page's model gets from the bridge. */
const frame = (state: TimersState, event: string, payload: Record<string, unknown>, now: number): TimersState =>
  timersStep(state, { kind: 'frame', raw: JSON.stringify({ event, data: payload }) }, now).state;
const tick = (state: TimersState, now: number): TimersState => timersStep(state, { kind: 'tick' }, now).state;

/** Three running timers, started in an order that is not the order they end: an hour and some, nobody's name, a last minute. */
function threeRunning(): TimersState {
  let st = initialTimersState(T0);
  st = frame(st, 'timer_ticking', data('roast', 'roast', 4 * 3600, 3959), T0);
  st = frame(st, 'timer_ticking', data('plain', '', 600, 600), T0);
  st = frame(st, 'timer_ticking', data('pasta', 'pasta', 90, 45), T0);
  return st;
}

/** What a component outside the folder sees: the hook's value, read inside an optional provider. */
function read(state?: TimersState): TimersFront {
  let seen: TimersFront | null = null;
  const Probe = () => {
    seen = useTimersFront();
    return null;
  };
  renderToStaticMarkup(state ? createElement(TimersShow, { state }, createElement(Probe)) : createElement(Probe));
  return seen!;
}

describe('front view', () => {
  test('front view: three running timers come soonest first, with the words the pills draw', () => {
    const st = threeRunning();
    const view = read(st);
    expect(view.running.map((t) => t.id)).toEqual(['pasta', 'plain', 'roast']);
    expect(view.running.map((t) => t.clock)).toEqual(['0:45', '10:00', '1:05:59']);
    expect(view.running.map((t) => t.short)).toEqual(['Pasta', '10 min', 'Roast']);
    expect(view.running.map((t) => t.label)).toEqual(['Pasta timer', '10 minute timer', 'Roast timer']);
    expect(view.running.map((t) => t.soon)).toEqual([true, false, false]);

    // The pills draw the same label, short name and clock for the same state (aria-label, name span, time span).
    // The header shows two at most, so each timer is drawn as the one pill of its own plan: the hour timer too.
    for (const [i, timer] of st.timers.entries()) {
      const t = view.running[i]!;
      const markup = renderToStaticMarkup(createElement('div', null, ...pillButtons(pillPlan([timer], 1), st.now, () => {})));
      expect(markup).toContain(`aria-label="${t.label}, ${t.clock} left`);
      expect(markup).toContain(`<span class="wall-timer-name">${t.short}</span>`);
      expect(markup).toContain(`<span class="wall-timer-left">${t.clock}</span>`);
    }
    // And the same figures the model's own helpers give, one by one.
    for (const [i, timer] of st.timers.entries()) {
      const t = view.running[i]!;
      expect(t.label).toBe(timerLabel(timer));
      expect(t.short).toBe(timerShortName(timer));
      expect(t.secondsLeft).toBe(timerSecondsLeft(timer, st.now));
      expect(t.clock).toBe(timerClock(t.secondsLeft));
      expect(t.totalSeconds).toBe(timer.totalSeconds);
    }
  });

  test('front view: the clock text keeps up with the page, a second at a time', () => {
    const st = tick(threeRunning(), T0 + 1_000);
    const view = timersFront(st);
    expect(view.running.map((t) => t.clock)).toEqual(['0:44', '9:59', '1:05:58']);
    expect(view.running[0]!.secondsLeft).toBe(44);
  });

  test('front view: alarm is false with only running timers, true waiting out the wait, true on the done card, false after a stop', () => {
    let st = threeRunning();
    expect(timersFront(st).alarm).toBe(false);

    // The last-minute timer reaches zero on the page's own count: it waits for the feed's ringing (due).
    st = tick(st, T0 + 45_000);
    expect(st.due.length).toBe(1);
    expect(st.ringing).toBeNull();
    expect(timersFront(st).alarm).toBe(true);
    // A timer that has reached zero is no longer among the running ones.
    expect(timersFront(st).running.map((t) => t.id)).toEqual(['plain', 'roast']);

    // The feed rings it: the done card is up.
    st = frame(st, 'timer_ringing', data('pasta', 'pasta', 90, 0), T0 + 46_000);
    expect(st.ringing).not.toBeNull();
    expect(timersFront(st).alarm).toBe(true);

    // Someone stops it.
    st = timersStep(st, { kind: 'stop', sent: true }, T0 + 47_000).state;
    expect(st.ringing).toBeNull();
    expect(timersFront(st).alarm).toBe(false);
  });

  test('front view: missed is null until an alarm rings out unanswered, then the words the header tag shows', () => {
    let st = threeRunning();
    st = tick(st, T0 + 45_000);
    st = frame(st, 'timer_ringing', data('pasta', 'pasta', 90, 0), T0 + 46_000);
    expect(timersFront(st).missed).toBeNull();

    // Nobody answers for the ring limit: the card goes into the quiet notice.
    st = tick(st, T0 + 46_000 + TIMER_TIMING.ringLimitMs);
    expect(st.ringing).toBeNull();
    expect(st.missed).not.toBeNull();
    const view = timersFront(st);
    expect(view.missed).toEqual(missedWords(st.missed!));
    expect(view.missed!.name).toBe('Pasta timer');
    expect(view.alarm).toBe(false);

    const tag = renderToStaticMarkup(missedButton(st.missed!, () => {}) as never);
    expect(tag).toContain(view.missed!.name);
    expect(tag).toContain(view.missed!.when);
    // The notice's timer is not a running one.
    expect(view.running.map((t) => t.id)).toEqual(['plain', 'roast']);
  });

  test('front view: its keys are exactly the contract, nothing is a function, none of the inner state shows', () => {
    let st = threeRunning();
    st = tick(st, T0 + 45_000);
    st = frame(st, 'timer_ringing', data('pasta', 'pasta', 90, 0), T0 + 46_000);
    st = tick(st, T0 + 46_000 + TIMER_TIMING.ringLimitMs);
    const view = read(st);
    expect(Object.keys(view).sort()).toEqual(['alarm', 'missed', 'running']);
    for (const t of view.running) {
      expect(Object.keys(t).sort()).toEqual(['clock', 'id', 'label', 'secondsLeft', 'share', 'short', 'soon', 'totalSeconds']);
    }
    const walk = (value: unknown): void => {
      expect(typeof value).not.toBe('function');
      if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(view);
    for (const inner of ['due', 'ringing', 'replayUntil', 'lastEvent', 'cancelAt', 'list', 'pop']) {
      expect(inner in view).toBe(false);
      for (const t of view.running) expect(inner in t).toBe(false);
    }
    // A timer's own fields (`endsAt`, `name`) are not on the view either: only the words and the figures.
    for (const t of view.running) {
      expect('endsAt' in t).toBe(false);
      expect('name' in t).toBe(false);
    }
  });

  test('front view: outside a provider there are no timers, no alarm and no notice', () => {
    expect(read()).toEqual({ running: [], alarm: false, missed: null });
    expect(timersFront(initialTimersState(0))).toEqual({ running: [], alarm: false, missed: null });
  });

  test('front view: its source imports only the model and holds, stores and sends nothing', () => {
    const src = readFileSync(join(ROOT, 'client/src/wall/timers/front.ts'), 'utf8');
    const imports = [...src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/gms)].map((m) => m[1]);
    expect(imports).toEqual(['./model.ts']);
    for (const banned of ['localStorage', 'sessionStorage', 'console.', 'fetch(', 'WebSocket']) {
      expect(src.includes(banned)).toBe(false);
    }
  });
});
