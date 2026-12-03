/**
 * Timers by touch (run ISA wall-kit F11: ISC-95, ISC-96,
 * ISC-128; F14 list v2 Part B item 10): client/src/wall/timer-start/ and
 * server/modules/map/timer-start.ts.
 *
 * - "switched off": both READY switches are false in the committed tree, so
 *   the board draws no Timer control and the wall route answers 404 (ISC-128:
 *   a touch-started timer must ring out loud and answer to voice, which only
 *   the 45-second test at the house can show).
 * - "the door": the server builds the house's intent request from fixed parts
 *   and refuses anything else with zero requests sent.
 * - "start": the sheet starts a timer in at most three taps (ISC-95).
 * - "same as voice": a touch start sends one request to the server and keeps
 *   nothing in the page; the house then tells the wall's timers on the voice
 *   service's feed exactly as for a spoken timer (ISC-96).
 *
 * Every name here is made up or one of the control's own ten words.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import { HomeAssistantClient } from '../server/ha.ts';
import { rid } from '../server/lib/ids.ts';
import type { PanelApiCtx } from '../server/module.ts';
import * as door from '../server/modules/map/timer-start.ts';
import { seedUsers } from '../server/seed.ts';
import * as control from '../client/src/wall/timer-start/TimerControl.tsx';
import { TimerStartControl } from '../client/src/wall/timer-start/Control.tsx';
import { CLOSED, problemOf, problemWords, timerAnswer, timerTap, typedMinutes, type TimerSheetState, type TimerTap } from '../client/src/wall/timer-start/flow.ts';
import { lengthParts, lengthWords, TIMER_LENGTHS, TIMER_NAME_CHOICES } from '../client/src/wall/timer-start/presets.ts';
import { sheetHow, startWords, TimerButtonView, TimerSheetView } from '../client/src/wall/timer-start/TimerSheet.tsx';
import { WallHeader } from '../client/src/wall/home/WallHeader.tsx';
import { WALL_PLACE_READY, wallPlacesOn } from '../client/src/wall/home/places.ts';
import { kitPicture } from '../client/src/wall/kit/kit.ts';
import { initialTimersState, timersStep, type TimersState } from '../client/src/wall/timers/model.ts';
import { TimerPillsView, TimersLayerView } from '../client/src/wall/timers/Timers.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const SATELLITE = '0123456789abcdef0123456789abcdef';
const HOUSE_NET = '192.0.2.0/24';
const AT_THE_WALL = '192.0.2.42';
const AT_THE_STUDIO = '198.51.100.204';

let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'burrow-touch-timer-')); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

function freshApp() {
  const app = createApp(join(tmp, `${rid('timer')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function withNets<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const before = process.env.BURROW_WALL_NETS;
  if (value === undefined) delete process.env.BURROW_WALL_NETS;
  else process.env.BURROW_WALL_NETS = value;
  return run().finally(() => {
    if (before === undefined) delete process.env.BURROW_WALL_NETS;
    else process.env.BURROW_WALL_NETS = before;
  });
}

// ---------------------------------------------------------------- switched on (ISC-16..ISC-20)

describe('switched on on the wall (ISC-16..ISC-20)', () => {
  test('both READY switches are true, so the board includes the timer place', () => {
    expect(control.READY).toBe(true);
    expect(door.READY).toBe(true);
    expect(WALL_PLACE_READY.timer).toBe(true);
    expect(wallPlacesOn()).toContain('timer');
  });

  test('the header draws the Timer control, and the control draws its closed button', () => {
    const now = new Date('2026-11-22T20:30:00Z');
    const header = renderToStaticMarkup(createElement(WallHeader, { now, lost: null, places: wallPlacesOn() }));
    expect(header).toContain('THE BURROW');
    expect(header).toContain('data-place="timer"');
    expect(header).toContain('data-timer-start="button"');
    expect(renderToStaticMarkup(createElement(control.TimerControl, {}))).toContain('data-timer-start="button"');
  });

  test('the wall start and cancel routes are live inside BURROW_WALL_NETS and 404 outside', async () => {
    await withNets(HOUSE_NET, async () => {
      const app = freshApp();
      for (const path of ['/api/panel/m/map/timer-start', '/api/panel/m/map/timer-cancel']) {
        const inside = await app.fetch(new Request(`http://burrow.local${path}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: `req${rid('t').slice(0, 16)}`, seconds: 600, name: null }),
        }), AT_THE_WALL);
        // Without HA/satellite configured in the test process, the live route answers 503 not_set_up.
        expect(inside.status, path).toBe(503);
        const outside = await app.fetch(new Request(`http://burrow.local${path}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: `req${rid('o').slice(0, 16)}`, seconds: 600, name: null }),
        }), AT_THE_STUDIO);
        expect(outside.status, path).toBe(404);
      }
      app.db.close();
    });
  });

  test('HomeAssistantClient.timerIntent validates before sending and posts to /api/intent/handle (ISC-16)', async () => {
    const requests: { url: string; method: string; auth: string | null; body: unknown }[] = [];
    const client = new HomeAssistantClient('http://ha.local:8123', 'test-token', {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        requests.push({
          url: String(input),
          method: init?.method ?? 'GET',
          auth: headers.get('authorization'),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return new Response(JSON.stringify({ response_type: 'action_done', speech: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    // Invalid intent or conversation_command throws with zero outbound requests.
    const badBodies = [
      { name: 'HassTurnOn', data: { minutes: 5 }, assistant: 'conversation', device_id: SATELLITE },
      { name: 'HassStartTimer', data: { minutes: 5, conversation_command: 'open the garage' }, assistant: 'conversation', device_id: SATELLITE },
      { name: 'HassCancelTimer', data: { start_minutes: 5 }, assistant: 'conversation', device_id: SATELLITE },
      { name: 'HassStartTimer', data: { minutes: 5 }, assistant: 'conversation', device_id: 'not-a-device' },
    ];
    for (const bad of badBodies) {
      await expect(client.timerIntent(bad as never)).rejects.toThrow('Invalid timer intent');
    }
    expect(requests).toEqual([]);

    const goodStart: door.TimerIntent = { name: 'HassStartTimer', data: { minutes: 5, name: 'dinner' }, assistant: 'conversation', device_id: SATELLITE };
    const reply = await client.timerIntent(goodStart);
    expect(reply).toEqual({ response_type: 'action_done', speech: {} });
    expect(requests).toEqual([{
      url: 'http://ha.local:8123/api/intent/handle',
      method: 'POST',
      auth: 'Bearer test-token',
      body: goodStart,
    }]);

    const goodCancel: door.TimerIntent = { name: 'HassCancelTimer', data: { minutes: 10 }, assistant: 'conversation', device_id: SATELLITE };
    await client.timerIntent(goodCancel);
    expect(requests[1]?.body).toEqual(goodCancel);
  });
});

// ---------------------------------------------------------------- the door (F14 Part B item 10)

describe('the door builds the house\'s request from fixed parts', () => {
  test('a twelve-minute dinner timer, aimed at the wall satellite', () => {
    const built = door.buildTimerIntent('HassStartTimer', SATELLITE, { seconds: 720, name: 'dinner' });
    expect(built).toEqual({ ok: true, body: { name: 'HassStartTimer', data: { minutes: 12, name: 'dinner' }, assistant: 'conversation', device_id: SATELLITE } });
  });

  test('a length becomes hours, minutes and seconds, the zero parts left out', () => {
    expect(door.lengthSlots(5400)).toEqual({ hours: 1, minutes: 30 });
    expect(door.lengthSlots(86_400)).toEqual({ hours: 24 });
    expect(door.lengthSlots(61)).toEqual({ minutes: 1, seconds: 1 });
    expect(door.lengthSlots(1)).toEqual({ seconds: 1 });
  });

  test('no satellite, a malformed one, a length out of range and a name off the list are refused', () => {
    expect(door.buildTimerIntent('HassStartTimer', null, { seconds: 60 })).toEqual({ ok: false, reason: 'no_satellite' });
    expect(door.buildTimerIntent('HassStartTimer', 'kitchen-wall', { seconds: 60 })).toEqual({ ok: false, reason: 'no_satellite' });
    for (const seconds of [0, -5, 1.5, 86_401, Number.NaN]) {
      expect(door.buildTimerIntent('HassStartTimer', SATELLITE, { seconds })).toEqual({ ok: false, reason: 'bad_length' });
    }
    expect(door.buildTimerIntent('HassStartTimer', SATELLITE, { seconds: 60, name: 'garage' })).toEqual({ ok: false, reason: 'bad_name' });
  });

  test('the status and cancel bodies carry preset names and/or duration slots', () => {
    expect(door.buildTimerIntent('HassTimerStatus', SATELLITE, {})).toEqual({ ok: true, body: { name: 'HassTimerStatus', data: {}, assistant: 'conversation', device_id: SATELLITE } });
    expect(door.buildTimerIntent('HassCancelTimer', SATELLITE, { name: 'bath' })).toEqual({ ok: true, body: { name: 'HassCancelTimer', data: { name: 'bath' }, assistant: 'conversation', device_id: SATELLITE } });
    expect(door.buildTimerIntent('HassCancelTimer', SATELLITE, { seconds: 600, name: null })).toEqual({ ok: true, body: { name: 'HassCancelTimer', data: { minutes: 10 }, assistant: 'conversation', device_id: SATELLITE } });
    expect(door.buildTimerIntent('HassCancelTimer', SATELLITE, { seconds: 720, name: 'dinner' })).toEqual({ ok: true, body: { name: 'HassCancelTimer', data: { minutes: 12, name: 'dinner' }, assistant: 'conversation', device_id: SATELLITE } });
    expect(door.buildTimerIntent('HassCancelTimer', SATELLITE, { name: null })).toEqual({ ok: false, reason: 'bad_length' });
  });

  test('the check refuses any other intent, any other slot, conversation_command, an extra key and a wrong device id', () => {
    const good = { name: 'HassStartTimer', data: { minutes: 5 }, assistant: 'conversation', device_id: SATELLITE };
    expect(door.isTimerIntent(good)).toBe(true);
    const bad: unknown[] = [
      { ...good, name: 'HassTurnOn' },
      { ...good, name: 'HassOpenCover' },
      { ...good, data: { minutes: 5, conversation_command: 'open the garage' } },
      { ...good, data: { minutes: 5, area: 'garage' } },
      { ...good, data: { minutes: 5, name: 'garage' } },
      { ...good, data: { minutes: 60 } },
      { ...good, data: { hours: 25 } },
      { ...good, data: { hours: 24, minutes: 1 } },
      { ...good, data: {} },
      { ...good, data: { minutes: 2.5 } },
      { ...good, data: { minutes: '5' } },
      { ...good, language: 'en' },
      { ...good, assistant: 'other' },
      { ...good, device_id: 'not-a-device' },
      { name: 'HassTimerStatus', data: { minutes: 5 }, assistant: 'conversation', device_id: SATELLITE },
      { name: 'HassCancelTimer', data: { start_minutes: 5 }, assistant: 'conversation', device_id: SATELLITE },
      null, [], 'HassStartTimer',
    ];
    for (const body of bad) expect(door.isTimerIntent(body), JSON.stringify(body)).toBe(false);
  });

  test('the house\'s answer: handled with no words is started; an error, typed or spoken, is not', () => {
    expect(door.intentAnswered({ response_type: 'action_done', speech: {}, data: { targets: [] } })).toBe(true);
    expect(door.intentAnswered({ response_type: 'action_done', speech: { plain: { speech: '' } } })).toBe(true);
    expect(door.intentAnswered({ response_type: 'action_done', speech: { plain: { speech: 'Device does not support timers' } } })).toBe(false);
    expect(door.intentAnswered({ response_type: 'error', data: { code: 'failed_to_handle' } })).toBe(false);
    expect(door.intentAnswered(null)).toBe(false);
  });

  test('the server\'s ten names are the control\'s ten, word for word, and each has its kit picture', () => {
    expect(TIMER_NAME_CHOICES.map(({ key }) => key)).toEqual([...door.TIMER_NAMES]);
    expect(door.TIMER_NAMES.length).toBeLessThanOrEqual(door.TIMER_NAMES_MAX);
    for (const { picture, word } of TIMER_NAME_CHOICES) expect(kitPicture(picture.place, picture.name, 'card'), word).not.toBeNull();
    expect(kitPicture('mark', 'timer', 'ground')).not.toBeNull();
  });
});

// ---------------------------------------------------------------- the wall route, with a fake house

type Sent = { body: door.TimerIntent }[];

function rig(over: Partial<door.TimerStartDeps> & { reply?: () => unknown } = {}) {
  const sent: Sent = [];
  let clock = Date.parse('2026-11-22T20:30:00Z');
  const api = door.createTimerStartApi({
    send: () => async (body) => { sent.push({ body }); return over.reply ? over.reply() : { response_type: 'action_done', speech: {} }; },
    satellite: () => SATELLITE,
    nets: () => HOUSE_NET,
    now: () => clock,
    ...over,
  });
  const app = freshApp();
  const call = async (body: unknown, opts: { ip?: string; method?: string; path?: string; headers?: Record<string, string> } = {}) => {
    const req = new Request('http://burrow.local/api/panel/m/map/timer-start', { method: opts.method ?? 'POST', headers: opts.headers });
    const ctx: PanelApiCtx = {
      db: app.db, req, ip: opts.ip ?? AT_THE_WALL, method: opts.method ?? 'POST', subPath: opts.path ?? '/timer-start',
      body: async <T,>() => body as T,
    };
    try {
      const res = await api(ctx);
      return res ? { status: res.status, json: await res.json() as Record<string, unknown> } : null;
    } catch (error) {
      return { status: (error as { status: number }).status, json: { message: (error as Error).message } };
    }
  };
  const audits = () => app.db.query<{ action: string; target: string | null; meta: string | null }, []>("SELECT action, target, meta FROM audit_log WHERE action LIKE 'map.panel.timer%' ORDER BY rowid").all();
  return { sent, call, audits, app, tick: (ms: number) => { clock += ms; } };
}

const ask = (over: Record<string, unknown> = {}) => ({ id: `t${rid('x').replace(/[^A-Za-z0-9]/g, '').slice(0, 20).padEnd(12, '0')}`, seconds: 720, name: 'dinner', ...over });

describe('the wall route: fenced, checked, and one request to the house', () => {
  test('outside the wall\'s networks, with them unset, or through the public door: 404 and nothing sent', async () => {
    const r = rig();
    expect((await r.call(ask(), { ip: AT_THE_STUDIO }))?.status).toBe(404);
    expect((await r.call(ask(), { ip: '127.0.0.1' }))?.status).toBe(404);
    expect((await r.call(ask(), { headers: { 'cf-connecting-ip': '203.0.113.9' } }))?.status).toBe(404);
    const unset = rig({ nets: () => undefined });
    expect((await unset.call(ask()))?.status).toBe(404);
    expect([...r.sent, ...unset.sent]).toEqual([]);
    r.app.db.close(); unset.app.db.close();
  });

  test('other paths and other methods are passed on', async () => {
    const r = rig();
    expect(await r.call(ask(), { method: 'GET' })).toBeNull();
    expect(await r.call(ask(), { path: '/timer-start/x' })).toBeNull();
    expect(r.sent).toEqual([]);
    r.app.db.close();
  });

  test('a caller-supplied intent, device id, conversation_command, a length out of range or a name off the list: 400 and nothing sent', async () => {
    const r = rig();
    const bodies: unknown[] = [
      { ...ask(), intent: 'HassTurnOn' },
      { ...ask(), device_id: 'ffffffffffffffffffffffffffffffff' },
      { ...ask(), conversation_command: 'open the garage' },
      ask({ seconds: 0 }), ask({ seconds: 86_401 }), ask({ seconds: 90.5 }), ask({ seconds: '600' }),
      ask({ name: 'garage' }), ask({ name: 'Dinner' }), ask({ id: 'short' }),
      { seconds: 600, name: null }, null, [], 'start',
    ];
    for (const body of bodies) expect((await r.call(body))?.status, JSON.stringify(body)).toBe(400);
    expect(r.sent).toEqual([]);
    // Each refusal is audited, with no name in it.
    expect(r.audits().length).toBe(bodies.length);
    expect(r.audits().every(({ meta }) => !String(meta).includes('garage') && !String(meta).includes('inner'))).toBe(true);
    r.app.db.close();
  });

  test('a good start sends exactly the built body, the satellite from the server, and audits no name', async () => {
    const r = rig();
    const answer = await r.call(ask());
    expect(answer).toEqual({ status: 200, json: { ok: true } });
    expect(r.sent).toEqual([{ body: { name: 'HassStartTimer', data: { minutes: 12, name: 'dinner' }, assistant: 'conversation', device_id: SATELLITE } }]);
    const rows = r.audits();
    expect(rows.length).toBe(1);
    expect(rows[0]!.action).toBe('map.panel.timer.start');
    expect(JSON.parse(rows[0]!.meta!)).toEqual({ outcome: 'started', seconds: 720, named: true });
    expect(JSON.stringify(rows)).not.toContain('dinner');
    // An unnamed one carries no name slot at all.
    await r.call(ask({ seconds: 90, name: null }));
    expect(r.sent[1]!.body.data).toEqual({ minutes: 1, seconds: 30 });
    r.app.db.close();
  });

  test('a repeat of the same id gets the first answer and sends nothing again', async () => {
    const r = rig();
    const once = ask();
    expect((await r.call(once))?.status).toBe(200);
    expect((await r.call(once))?.json).toEqual({ ok: true });
    expect(r.sent.length).toBe(1);
    r.tick(door.TIMER_REPEAT_MS + 1);
    expect((await r.call(once))?.status).toBe(200);
    expect(r.sent.length).toBe(2);
    r.app.db.close();
  });

  test('a child pressing every button starts six inside a minute, then the house is given a moment', async () => {
    const r = rig();
    for (let n = 0; n < door.TIMER_BURST; n++) expect((await r.call(ask()))?.status).toBe(200);
    expect(await r.call(ask())).toEqual({ status: 429, json: { ok: false, reason: 'too_many' } });
    expect(r.sent.length).toBe(door.TIMER_BURST);
    r.tick(door.TIMER_BURST_MS + 1);
    expect((await r.call(ask()))?.status).toBe(200);
    r.app.db.close();
  });

  test('POST /timer-cancel cancels named and unnamed timers, enforces BURROW_WALL_NETS, and audits without the name (ISC-18)', async () => {
    const r = rig();
    expect((await r.call(ask(), { path: door.TIMER_CANCEL_PATH, ip: AT_THE_STUDIO }))?.status).toBe(404);
    expect((await r.call(ask(), { path: door.TIMER_CANCEL_PATH, headers: { 'cf-connecting-ip': '203.0.113.9' } }))?.status).toBe(404);
    expect(r.sent).toEqual([]);

    const named = await r.call(ask({ seconds: 720, name: 'dinner' }), { path: door.TIMER_CANCEL_PATH });
    expect(named).toEqual({ status: 200, json: { ok: true } });
    expect(r.sent[0]).toEqual({ body: { name: 'HassCancelTimer', data: { minutes: 12, name: 'dinner' }, assistant: 'conversation', device_id: SATELLITE } });

    const unnamed = await r.call(ask({ seconds: 600, name: null }), { path: door.TIMER_CANCEL_PATH });
    expect(unnamed).toEqual({ status: 200, json: { ok: true } });
    expect(r.sent[1]).toEqual({ body: { name: 'HassCancelTimer', data: { minutes: 10 }, assistant: 'conversation', device_id: SATELLITE } });

    const rows = r.audits();
    expect(rows.map((row) => row.action)).toEqual(['map.panel.timer.cancel', 'map.panel.timer.cancel']);
    expect(JSON.parse(rows[0]!.meta!)).toEqual({ outcome: 'cancelled', seconds: 720, named: true });
    expect(JSON.parse(rows[1]!.meta!)).toEqual({ outcome: 'cancelled', seconds: 600, named: false });
    expect(JSON.stringify(rows)).not.toContain('dinner');
    r.app.db.close();
  });

  test('no sender or no satellite set: not_set_up, nothing sent', async () => {
    for (const over of [{ send: () => null }, { satellite: () => null }] as Partial<door.TimerStartDeps>[]) {
      const r = rig(over);
      expect(await r.call(ask())).toEqual({ status: 503, json: { ok: false, reason: 'not_set_up' } });
      expect(r.sent).toEqual([]);
      r.app.db.close();
    }
    expect(door.wallSatellite({ BURROW_WALL_SATELLITE: SATELLITE.toUpperCase() })).toBe(SATELLITE);
    expect(door.wallSatellite({ BURROW_WALL_SATELLITE: 'kitchen' })).toBeNull();
    expect(door.wallSatellite({})).toBeNull();
  });

  test('a house that cannot be reached, or says no: the wall is told so', async () => {
    const away = rig({ send: () => async () => { throw new Error('connection refused'); } });
    expect(await away.call(ask())).toEqual({ status: 502, json: { ok: false, reason: 'house_unreachable' } });
    const no = rig({ reply: () => ({ response_type: 'action_done', speech: { plain: { speech: 'Device does not support timers' } } }) });
    expect(await no.call(ask())).toEqual({ status: 502, json: { ok: false, reason: 'house_said_no' } });
    expect(JSON.stringify(no.audits())).not.toContain('support');
    away.app.db.close(); no.app.db.close();
  });

  test('server/ha.ts ALLOWED_SERVICES stays closed to timer, intent and conversation services', () => {
    const ha = source('server/ha.ts');
    const allowed = ha.slice(ha.indexOf('const ALLOWED_SERVICES'), ha.indexOf(']);', ha.indexOf('const ALLOWED_SERVICES')));
    expect(allowed.length).toBeGreaterThan(100);
    expect(allowed).not.toMatch(/timer|intent|conversation/);
    expect(ha).toContain('async timerIntent(');
    expect(ha).toContain("'/api/intent/handle'");
  });
});

// ---------------------------------------------------------------- start (ISC-95)

/** Taps from a closed sheet, counting each: what the last starting tap asked for. */
function taps(list: TimerTap[]): { state: TimerSheetState; start: { seconds: number; name: string | null } | undefined; count: number } {
  let state = CLOSED;
  let start: { seconds: number; name: string | null } | undefined;
  for (const tap of list) {
    const step = timerTap(state, tap);
    state = step.state;
    if (step.start) start = step.start;
  }
  return { state, start, count: list.length };
}

describe('start: at most three taps (ISC-95)', () => {
  test('a preset in two taps: TIMER, then a length', () => {
    const run = taps([{ kind: 'open' }, { kind: 'length', minutes: 10 }]);
    expect(run.count).toBe(2);
    expect(run.start).toEqual({ seconds: 600, name: null });
    expect(run.state.sending).toBe(true);
  });

  test('a named preset in three: TIMER, a name, a length', () => {
    const run = taps([{ kind: 'open' }, { kind: 'name', key: 'dinner' }, { kind: 'length', minutes: 20 }]);
    expect(run.count).toBe(3);
    expect(run.start).toEqual({ seconds: 1200, name: 'dinner' });
  });

  test('a typed length in three: TIMER, the minutes on the pad, START', () => {
    const run = taps([{ kind: 'open' }, { kind: 'typed', value: '7' }, { kind: 'start-typed' }]);
    expect(run.count).toBe(3);
    expect(run.start).toEqual({ seconds: 420, name: null });
    expect(taps([{ kind: 'open' }, { kind: 'name', key: 'bath' }, { kind: 'typed', value: '12' }, { kind: 'start-typed' }]).start).toEqual({ seconds: 720, name: 'bath' });
  });

  test('every preset is offered, from one minute to two hours, and each starts its own length', () => {
    expect([...TIMER_LENGTHS]).toEqual([1, 3, 5, 10, 15, 20, 30, 45, 60, 120]);
    for (const minutes of TIMER_LENGTHS) expect(taps([{ kind: 'open' }, { kind: 'length', minutes }]).start).toEqual({ seconds: minutes * 60, name: null });
    expect(lengthParts(120)).toEqual({ value: 2, unit: 'hours' });
    expect(lengthParts(60)).toEqual({ value: 1, unit: 'hour' });
    expect(lengthWords(45)).toBe('45 min');
  });

  test('a name taps off again; nothing starts with nothing typed, off the list, or while a start is on its way', () => {
    expect(taps([{ kind: 'open' }, { kind: 'name', key: 'dinner' }, { kind: 'name', key: 'dinner' }]).state.name).toBeNull();
    expect(taps([{ kind: 'open' }, { kind: 'start-typed' }]).start).toBeUndefined();
    expect(taps([{ kind: 'open' }, { kind: 'typed', value: '0' }, { kind: 'start-typed' }]).start).toBeUndefined();
    expect(taps([{ kind: 'open' }, { kind: 'length', minutes: 7 }]).start).toBeUndefined();
    expect(taps([{ kind: 'length', minutes: 5 }]).start).toBeUndefined();
    const sending = taps([{ kind: 'open' }, { kind: 'length', minutes: 5 }]).state;
    expect(timerTap(sending, { kind: 'length', minutes: 10 }).start).toBeUndefined();
    expect(timerTap(sending, { kind: 'name', key: 'bath' }).state).toBe(sending);
    expect(typedMinutes('999')).toBe(999);
    expect(typedMinutes('1000')).toBeNull();
  });

  test('the house started it: the sheet closes. It did not: the sheet stays and says why, beside the voice road', () => {
    const sending = taps([{ kind: 'open' }, { kind: 'name', key: 'piano' }, { kind: 'length', minutes: 15 }]).state;
    expect(timerAnswer(sending, { kind: 'answer', ok: true })).toEqual(CLOSED);
    const refused = timerAnswer(sending, { kind: 'answer', ok: false, problem: 'house' });
    expect(refused).toMatchObject({ open: true, sending: false, problem: 'house', name: 'piano' });
    expect(problemOf(404, undefined)).toBe('away');
    expect(problemOf(503, 'not_set_up')).toBe('not_set_up');
    expect(problemOf(429, 'too_many')).toBe('too_many');
    expect(problemOf(502, 'house_said_no')).toBe('house');
    expect(problemOf(null, undefined)).toBe('failed');
    for (const problem of ['not_set_up', 'away', 'house', 'failed'] as const) expect(problemWords(problem)).toContain('Hey Pat, set a timer');
    // A late answer to a sheet already closed changes nothing.
    expect(timerAnswer(CLOSED, { kind: 'answer', ok: true })).toBe(CLOSED);
  });

  test('the header button: the wide TIMER, or the round plus beside running timers', () => {
    const wide = renderToStaticMarkup(createElement(TimerButtonView, { beside: false, onOpen: () => {} }));
    expect(wide).toContain('data-timer-start="button"');
    expect(wide).toContain('<b>TIMER</b>');
    expect(wide).toContain('src="/wall/kit/mark/timer.ground.svg"');
    expect(wide).toContain('width="52"');
    const round = renderToStaticMarkup(createElement(TimerButtonView, { beside: true, onOpen: () => {} }));
    expect(round).toContain('data-beside="true"');
    expect(round).toContain('aria-label="Start a timer"');
    expect(round).toContain('<i class="wall-ts-plus" aria-hidden="true">+</i>');
    expect(round).not.toContain('TIMER</b>');
    // Switched on (as a test only), the control draws its closed button and no sheet.
    const on = renderToStaticMarkup(createElement(control.TimerControl, { ready: true }));
    expect(on).toContain('data-timer-start="button"');
    expect(on).not.toContain('data-timer-start="sheet"');
  });

  test('the sheet: ten names with their pictures, ten lengths, the pad and START; a chosen name is told by a tick and words', () => {
    const open = taps([{ kind: 'open' }]).state;
    const html = renderToStaticMarkup(createElement(TimerSheetView, { state: open, onTap: () => {}, onTouch: () => {} }));
    expect(html.match(/data-timer-start="name"/g)?.length).toBe(10);
    expect(html.match(/data-timer-start="length"/g)?.length).toBe(10);
    expect(html.match(/<img class="wall-kit-picture"/g)?.length).toBe(11);
    expect(html).toContain('src="/wall/kit/task/school.svg" alt="Schoolwork');
    expect(html.match(/data-key="\d"/g)?.length).toBe(10);
    expect(html).toContain('type the minutes first');
    expect(html).toContain('two taps: pick a length and it starts');
    expect(html).not.toContain('aria-pressed="true"');
    const named = taps([{ kind: 'open' }, { kind: 'name', key: 'dinner' }, { kind: 'typed', value: '12' }]).state;
    const chosen = renderToStaticMarkup(createElement(TimerSheetView, { state: named, onTap: () => {}, onTouch: () => {} }));
    expect(chosen.match(/aria-pressed="true"/g)?.length).toBe(1);
    expect(chosen).toContain('data-name="dinner" aria-pressed="true"');
    expect(chosen).toContain('<span class="wall-ts-tick" aria-hidden="true"></span>');
    expect(sheetHow(named)).toBe('Dinner chosen: now a length, and it starts');
    expect(startWords(named)).toEqual({ go: true, line: 'Dinner timer · 12 min' });
    expect(chosen).toContain('cancel the dinner timer');
    const refused = renderToStaticMarkup(createElement(TimerSheetView, { state: { ...named, problem: 'away' }, onTap: () => {}, onTouch: () => {} }));
    expect(refused).toContain('role="alert"');
    expect(refused).toContain('<span class="wall-ts-problem-mark" aria-hidden="true">!</span>Timers by touch work at home only.');
  });

  test('the sheet\'s buttons tap through to the flow', () => {
    const seen: TimerTap[] = [];
    const tree = TimerSheetView({ state: taps([{ kind: 'open' }]).state, onTap: (tap) => seen.push(tap), onTouch: () => {} });
    // Walk the plain elements the view returns and press each button it draws directly.
    const press = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(press); return; }
      const el = node as { type?: unknown; props?: { onClick?: (event?: unknown) => void; children?: unknown } };
      if (el.type === 'button' && el.props?.onClick) el.props.onClick();
      press(el.props?.children);
    };
    press(tree);
    expect(seen.filter((tap) => tap.kind === 'name').length).toBe(10);
    expect(seen.filter((tap) => tap.kind === 'length').map((tap) => (tap as { minutes: number }).minutes)).toEqual([...TIMER_LENGTHS]);
    expect(seen.filter((tap) => tap.kind === 'close').length).toBe(2);
    expect(seen.some((tap) => tap.kind === 'start-typed')).toBe(true);
  });
});

// ---------------------------------------------------------------- same as voice (ISC-96)

const FOLDER = 'client/src/wall/timer-start';
const files = () => readdirSync(join(ROOT, FOLDER)).filter((file) => /\.(ts|tsx|css)$/.test(file)).map((file) => `${FOLDER}/${file}`);

describe('a touch-started timer goes down the same road as a voice one (same as voice, ISC-96)', () => {
  test('the page keeps no timer: no clock, no count, no write into the wall\'s timers', () => {
    const corpus = files().filter((file) => !file.endsWith('.css'));
    expect(corpus.length, 'the control\'s files were found').toBeGreaterThanOrEqual(5);
    const all = corpus.map(source).join('\n');
    expect(all).not.toMatch(/setInterval|endsAt|totalSeconds|createWallTimers|timersStep|TimersShow|TimersProvider|bridge\.(frame|send)/);
    // From the wall's timers it reads one thing: whether the header holds any, for the button's shape.
    const fromTimers = [...all.matchAll(/import \{([^}]*)\} from '\.\.\/timers\/[^']+'/g)].map((m) => m[1]!.trim());
    expect(fromTimers).toEqual(['useTimersInHeader']);
    // The one wait in the page is the sheet's own idle close.
    expect(source(`${FOLDER}/Control.tsx`).match(/setTimeout\(/g)?.length).toBe(1);
    expect(source(`${FOLDER}/Control.tsx`)).toContain('setTimeout(() => setState(CLOSED), WALL_IDLE_MS)');
  });

  test('a start is one request to the server, and the server aims the house at the wall satellite, as a spoken timer is', async () => {
    const asked: { seconds: number; name: string | null }[] = [];
    let state = taps([{ kind: 'open' }, { kind: 'name', key: 'dinner' }]).state;
    const step = timerTap(state, { kind: 'length', minutes: 10 });
    state = step.state;
    if (step.start) asked.push(step.start);
    expect(asked).toEqual([{ seconds: 600, name: 'dinner' }]);
    const r = rig();
    await r.call({ id: 'abcdef0123456789', ...asked[0] });
    expect(r.sent.map(({ body }) => [body.name, body.device_id])).toEqual([['HassStartTimer', SATELLITE]]);
    r.app.db.close();
    // The page's request names only the length, a name from the list and an id.
    expect(source(`${FOLDER}/calls.ts`)).toContain("JSON.stringify({ id: requestId(), seconds: ask.seconds, name: ask.name })");
  });

  test('the feed\'s frame for that timer carries no origin, so the pill, the list and the done card are a spoken timer\'s', () => {
    const now = Date.parse('2026-11-22T20:30:00Z');
    const frame = (event: string, left: number) => JSON.stringify({ event, data: { id: 'touch-1', name: 'dinner', total_seconds: 720, seconds_left: left } });
    const step = (state: TimersState, raw: string, at: number) => timersStep(state, { kind: 'frame', raw }, at).state;
    const ticking = step(initialTimersState(now), frame('timer_ticking', 720), now);
    expect(ticking.timers.map((timer) => Object.keys(timer).sort())).toEqual([['endsAt', 'id', 'name', 'totalSeconds']]);
    expect(ticking.timers[0]).toMatchObject({ id: 'touch-1', name: 'Dinner', totalSeconds: 720 });
    const pill = renderToStaticMarkup(createElement(TimerPillsView, { state: ticking, onOpen: () => {}, onDismiss: () => {} }));
    expect(pill).toContain('<span class="wall-timer-name">Dinner</span>');
    expect(pill).toContain('12:00');
    const listed = timersStep(ticking, { kind: 'open-list' }, now).state;
    expect(renderToStaticMarkup(createElement(TimersLayerView, { state: listed, home: true, onStop: () => {}, onCloseList: () => {}, onPage: () => {}, onTouchList: () => {} }))).toContain('Dinner timer');
    const ringing = step(ticking, frame('timer_ringing', 0), now + 720_000);
    const done = renderToStaticMarkup(createElement(TimersLayerView, { state: ringing, home: true, onStop: () => {}, onCloseList: () => {}, onPage: () => {}, onTouchList: () => {} }));
    expect(done).toContain('data-timers="done"');
    expect(done).toContain('Dinner timer');
    expect(done).toContain('data-timers="stop"');
    // Stop goes out on the feed as for any timer.
    expect(timersStep(ringing, { kind: 'stop', sent: true }, now + 721_000).state.ringing).toBeNull();
  });
});

test('the driven control mounts without a stage and draws its button (smoke)', () => {
  expect(renderToStaticMarkup(createElement(TimerStartControl, {}))).toContain('data-timer-start="button"');
});
