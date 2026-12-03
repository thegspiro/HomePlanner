/**
 * Zone Mode (Phase 48), the house's answers in order (fix round 1 of the
 * Review.ts block on 7c4d08d). A house part is never reported as done before
 * Home Assistant answered (C20); once a session has ended, no non-terminal cue
 * of it reaches the house, the terminal cue goes at once, and a call that timed
 * out is cancelled so it can never land after a later cue (C18).
 */
import { afterEach, expect, test } from 'bun:test';
import { sharedHomeAssistant } from '../server/ha.ts';
import { configureZoneMode, zoneSettled } from '../server/modules/tasks/zone.ts';
import { cleanupZone, zoneHouse } from './fixtures/zone.ts';

afterEach(cleanupZone);

type Options = Parameters<typeof configureZoneMode>[1];
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

/** A house whose every reply waits until the test answers it. */
function slowHouse(houseTimeoutMs = 30_000) {
  const answers: ((r: Response) => void)[] = [];
  const h = zoneHouse({ reply: () => new Promise<Response>(resolve => answers.push(resolve)), houseTimeoutMs });
  configureZoneMode(h.app.db, { briefMs: 20 } as Options);
  /** Every zone of hers ticked through the real route, without waiting for the house. */
  const tick = async (name: string) => {
    for (const id of await h.zones(name))
      expect((await h.call(name, '/api/m/tasks/marks', 'POST', { task_id: id, part: 'morning', done: true })).status).toBe(200);
  };
  const act = async (action: string) => (await h.call('Sam', `/api/m/tasks/zone-mode/${action}`, 'POST')).json() as Promise<any>;
  return { h, answers, tick, act };
}
const PENDING = { lights: 'pending', voice: 'pending', music: 'pending' };

test('C20: a house part reads pending until Home Assistant answers, and the answer replaces it', async () => {
  const { h, answers, act } = slowHouse();
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { music: 'Sam anthem' });
  // Home Assistant has not answered when the control returns: nothing reads as done.
  const started = await act('start');
  expect(started.view.session.house).toEqual(PENDING);
  expect((await h.view()).session.house).toEqual(PENDING);
  expect((await (await h.panel('/zone-mode')).json() as any).session.house).toEqual(PENDING);
  // ... then it fails, and the failure replaces the pending.
  answers.shift()!(new Response('no', { status: 500 }));
  await zoneSettled(h.app.db);
  expect((await h.view()).session.house).toEqual({ lights: 'failed', voice: 'failed', music: 'failed' });
  // A later cue is pending again until its own answer lands, and then reads its answer.
  const extended = await act('extend');
  expect(extended.view.session.house).toEqual(PENDING);
  answers.shift()!(Response.json([]));
  await zoneSettled(h.app.db);
  expect((await h.view()).session.house).toEqual({ lights: 'ok', voice: 'ok', music: 'ok' });
}, 20_000);

test('C20: with no music chosen, music stays off while the voice and lights are pending', async () => {
  const { h, answers, act } = slowHouse();
  expect((await act('start')).view.session.house).toEqual({ lights: 'pending', voice: 'pending', music: 'off' });
  answers.shift()!(Response.json([]));
  await zoneSettled(h.app.db);
  expect((await h.view()).session.house).toEqual({ lights: 'ok', voice: 'ok', music: 'off' });
}, 20_000);

test('C18: after Stop no queued cue of the ended session reaches the house, and Stop goes at once, ahead of them', async () => {
  const { h, answers, tick, act } = slowHouse();
  await act('start');
  await tick('Eli'); await tick('Leo'); await tick('Maya');
  // The start is still waiting on the house; three finish cues wait behind it.
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start']);
  await act('stop');
  // Stop reached the house before the start answered, and nothing of the ended session follows it.
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start', 'stop']);
  for (const answer of answers.splice(0)) answer(Response.json([]));
  await zoneSettled(h.app.db);
  await settle();
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start', 'stop']);
  const rows = h.moments();
  expect(rows.filter(m => m.cue === 'finished').map(m => m.result)).toEqual(['skipped', 'skipped', 'skipped']);
  expect(rows.find(m => m.key === 'end')).toMatchObject({ cue: 'stop', result: 'ok' });
  // The cut-off start had gone out but never answered: it is not reported as done.
  expect(rows.find(m => m.key === '0:start')!.result).toBe('failed');
}, 20_000);

test('C18: a queued cue of an older round is dropped after a restart', async () => {
  const { h, answers, act } = slowHouse();
  await act('start');
  await act('extend');
  await act('restart');
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start']);
  answers.shift()!(Response.json([]));
  await settle();
  // The round-0 +5 never reaches the house; the restart does.
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start', 'restart']);
  for (const answer of answers.splice(0)) answer(Response.json([]));
  await zoneSettled(h.app.db);
  expect(h.moments().find(m => m.cue === 'extend')!.result).toBe('skipped');
  expect(h.moments().find(m => m.cue === 'restart')!.result).toBe('ok');
}, 20_000);

test('C18: a house call that timed out is cancelled: a late house acquisition never sends an old cue after a later one', async () => {
  const h = zoneHouse({ houseTimeoutMs: 30 });
  let release!: () => void, first = true;
  const gate = new Promise<void>(resolve => { release = resolve; });
  configureZoneMode(h.app.db, {
    briefMs: 20,
    house: async (signal?: AbortSignal) => { if (first) { first = false; await gate; } return sharedHomeAssistant(signal); },
  } as Options);
  await h.control('start');
  expect(h.moments().find(m => m.key === '0:start')!.result).toBe('failed');
  await h.control('stop');
  expect(h.cues().map(c => c.variables.cue)).toEqual(['stop']);
  // The house acquisition for the timed-out start finally comes back, after the stop.
  release();
  await settle(30);
  await zoneSettled(h.app.db);
  expect(h.cues().map(c => c.variables.cue)).toEqual(['stop']);
}, 20_000);
