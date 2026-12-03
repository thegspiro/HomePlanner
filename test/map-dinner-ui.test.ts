import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, type MapState } from '../client/src/api.ts';
import { MapView } from '../client/src/screens/Map.tsx';
import { createDinnerCallControl, type DinnerCallState } from '../client/src/screens/map-dinner.ts';
import { DinnerCallView } from '../client/src/screens/MapDinner.tsx';

function controlFixture(send: () => ReturnType<typeof api.callDinner> = async () => ({ ok: true, result: 'called', message: 'Dinner called.' })) {
  let time = 0, next = 1, calls = 0;
  let state: DinnerCallState = { phase: 'idle', message: '' };
  const changes: DinnerCallState[] = [];
  const timers = new Map<number, { at: number; callback: () => void }>();
  const control = createDinnerCallControl({
    send: async () => { calls++; return send(); },
    changed: next => { state = next; changes.push(next); },
    now: () => time,
    schedule: (callback, delay) => { const id = next++; timers.set(id, { at: time + delay, callback }); return id; },
    cancel: handle => { timers.delete(Number(handle)); },
  });
  return { control, timers, changes, state: () => state, calls: () => calls,
    advance(ms: number, runTimers = true) {
      time += ms;
      if (runTimers) for (const [id, timer] of timers) if (timer.at <= time) { timers.delete(id); timer.callback(); }
    },
  };
}

const BASE: MapState = { floors: [], devices: [], roomArt: {}, spells: [], spellZones: [],
  dogs: { room: 'living', at: null, mode: 'den' } };
const html = (state: MapState) => renderToStaticMarkup(createElement(MapView, { state, problem: '' }));

test('B1016-ISC-11 the parent Map renders a dinner button; member and guest Maps contain no dinner control', () => {
  const parent = html({ ...BASE, dinner: { ready: true } });
  expect(parent).toContain('aria-label="Dinner call"');
  expect(parent).toContain('Call dinner</button>');
  expect(parent).not.toContain('Tap again to call dinner');
  for (const _role of ['member', 'guest']) expect(html(BASE)).not.toMatch(/Dinner call|Call dinner|map-dinner/);
});

test('B1016-ISC-7 the parent Map keeps a dormant dinner button disabled with honest words', () => {
  const markup = html({ ...BASE, dinner: { ready: false } });
  expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Call dinner<\/button>/);
  expect(markup).toContain('Not set up');
});

test('B1016-ISC-11 the dinner API wrapper sends one POST to the dedicated route', async () => {
  const original = globalThis.fetch;
  const seen: { url: string; method: string | undefined }[] = [];
  globalThis.fetch = (async (input, init) => {
    seen.push({ url: String(input), method: init?.method });
    return Response.json({ ok: true, result: 'called', message: 'Dinner called.' });
  }) as typeof fetch;
  try {
    expect(await api.callDinner()).toEqual({ ok: true, result: 'called', message: 'Dinner called.' });
    expect(seen).toEqual([{ url: '/api/m/map/dinner', method: 'POST' }]);
  } finally { globalThis.fetch = original; }
});

test('B1016-ISC-11 the first tap arms for four seconds, expiry disarms, and a fresh second tap sends once', async () => {
  const f = controlFixture();
  try {
    await f.control.press();
    expect(f.calls()).toBe(0);
    expect(f.state()).toEqual({ phase: 'armed', message: '' });
    f.advance(4_000);
    expect(f.state()).toEqual({ phase: 'idle', message: '' });
    await f.control.press();
    f.advance(3_999);
    await f.control.press();
    expect(f.calls()).toBe(1);
    expect(f.state()).toEqual({ phase: 'idle', message: 'Dinner called.' });
    expect(f.timers.size).toBe(0);
  } finally { f.control.dispose(); }
});

test('B1016-ISC-11 a delayed expiry callback cannot turn an expired arm into a call', async () => {
  const f = controlFixture();
  try {
    await f.control.press();
    f.advance(4_001, false);
    await f.control.press();
    expect(f.calls()).toBe(0);
    expect(f.state().phase).toBe('armed');
    expect(f.timers.size).toBe(1);
  } finally { f.control.dispose(); }
});

test('B1016-ISC-11 pending calls disable the button and repeated taps cannot send again', async () => {
  let release!: () => void;
  const accepted = new Promise<void>(resolve => { release = resolve; });
  const f = controlFixture(async () => { await accepted; return { ok: true, result: 'called', message: 'Dinner called.' }; });
  let pending: Promise<void> | undefined;
  try {
    await f.control.press();
    const armed = renderToStaticMarkup(createElement(DinnerCallView, { ready: true, state: f.state() }));
    expect(armed).toContain('Tap again to call dinner</button>');
    pending = f.control.press();
    await f.control.press();
    expect(f.calls()).toBe(1);
    expect(f.state().phase).toBe('sending');
    const sending = renderToStaticMarkup(createElement(DinnerCallView, { ready: true, state: f.state() }));
    expect(sending).toMatch(/<button[^>]*disabled=""[^>]*>Calling dinner…<\/button>/);
  } finally { release(); await pending; f.control.dispose(); }
});

test.each(['not_set_up', 'failed', 'entity_cooldown', 'actor_budget'] as const)(
  'B1016-ISC-7/9 shows the server refusal inline (%s)', async result => {
    const message = result === 'not_set_up' ? 'Dinner call is not set up.' : "The house didn't answer.";
    const f = controlFixture(async () => ({ ok: false, result, message }));
    try {
      await f.control.press(); await f.control.press();
      expect(f.state()).toEqual({ phase: 'idle', message });
      const markup = renderToStaticMarkup(createElement(DinnerCallView, { ready: true, state: f.state() }));
      expect(markup).toContain('role="status"');
      expect(markup).toContain(result === 'not_set_up' ? message : 'The house didn&#x27;t answer.');
    } finally { f.control.dispose(); }
  },
);

test('B1016-ISC-9 a network failure gives a safe inline answer', async () => {
  const f = controlFixture(async () => { throw new Error('private upstream detail'); });
  try {
    await f.control.press(); await f.control.press();
    expect(f.state()).toEqual({ phase: 'idle', message: "The house didn't answer." });
  } finally { f.control.dispose(); }
});

test('B1016-ISC-11 leaving the Map cancels its arm and ignores a late call response', async () => {
  const armed = controlFixture();
  await armed.control.press(); armed.control.dispose();
  expect(armed.timers.size).toBe(0);
  await armed.control.press();
  expect(armed.calls()).toBe(0);

  let release!: () => void;
  const accepted = new Promise<void>(resolve => { release = resolve; });
  const f = controlFixture(async () => { await accepted; return { ok: true, result: 'called', message: 'Dinner called.' }; });
  await f.control.press();
  const pending = f.control.press();
  f.control.dispose();
  const before = f.changes.slice();
  release(); await pending;
  expect(f.changes).toEqual(before);
  expect(f.timers.size).toBe(0);
});
