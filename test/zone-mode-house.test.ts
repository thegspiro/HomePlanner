/**
 * Zone Mode (Phase 48): the house. A fake Home Assistant behind the real
 * client records every request; the Burrow must send one script call per
 * moment and nothing else, name the right girls, and survive a dead house
 * without letting a byte of it reach anyone.
 */
import { afterEach, expect, spyOn, test } from 'bun:test';
import { userId } from '../server/seed.ts';
import { cleanupZone, HA_TOKEN, HA_URL, MIN, T0, zoneHouse } from './fixtures/zone.ts';

afterEach(cleanupZone);

test('C18: each moment is one call to the zone script with cue, message and music; nothing else reaches the house', async () => {
  const h = zoneHouse();
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { music: 'Sam anthem' });
  await h.control('start');
  await h.finish('Eli');
  await h.advance(T0 + 26 * MIN);
  await h.control('extend');
  await h.control('restart');
  await h.control('stop');
  expect(h.calls.length).toBeGreaterThan(0);
  for (const call of h.calls) {
    expect(call.path).toBe('/api/services/script/turn_on');
    expect(Object.keys(call.body).sort()).toEqual(['entity_id', 'variables']);
    expect(call.body.entity_id).toBe('script.zone_mode');
    expect(Object.keys(call.body.variables).sort()).toEqual(['cue', 'message', 'music']);
    expect(call.body.variables.music).toBe('Sam anthem');
  }
  expect(h.calls.map(c => c.body.variables.cue)).toEqual(['start', 'finished', 'fifteen', 'five', 'extend', 'restart', 'stop']);
  expect(h.moments().filter(m => m.result !== 'skipped').map(m => m.result).every(r => r === 'ok')).toBe(true);
  // The script is read per call: re-pointing it needs no restart; a non-script value is refused.
  process.env.BURROW_ZONE_MODE_SCRIPT = 'script.zone_mode_v2';
  await h.control('start');
  expect(h.calls.at(-1)!.body.entity_id).toBe('script.zone_mode_v2');
  await h.control('stop');
  process.env.BURROW_ZONE_MODE_SCRIPT = 'light.starter_kitchen';
  const before = h.calls.length;
  const v = (await (await h.control('start')).json() as any).view;
  expect(h.calls.length).toBe(before);
  expect(v.session.house).toEqual({ lights: 'off', voice: 'off', music: 'off' });
});

test('C19: the spoken lines carry the right names: finisher, who still has what, and the buzzer roll call', async () => {
  const h = zoneHouse();
  await h.control('start');
  await h.finish('Nora');
  await h.finish('Eli');
  const maya = await h.zones('Maya');
  for (const id of maya.slice(1)) await h.check('Maya', id);
  await h.advance(T0 + 31 * MIN);
  const said = (cue: string) => h.cues().filter(c => c.variables.cue === cue).map(c => c.variables.message);
  expect(said('finished')).toEqual(['Nora finished their zones!', 'Eli finished their zones!']);
  const open = 'Maya still has Kitchen. Leo still has Living Room and Study.';
  expect(said('fifteen')).toEqual([`15 minutes left. ${open}`]);
  expect(said('five')).toEqual([`Five minutes left. ${open}`]);
  expect(said('one')).toEqual([`Last call! One minute left. ${open}`]);
  expect(said('buzzer')).toEqual([`Time's up! Zone mode is over. Nora and Eli finished. ${open}`]);
  // A finished girl is never named as still having a zone.
  for (const line of [...said('fifteen'), ...said('five'), ...said('one')]) for (const n of ['Nora', 'Eli']) expect(line).not.toContain(n);
});

test('C20: a failing house never stops the session; the session records which parts did not fire', async () => {
  const h = zoneHouse({ reply: () => new Response('upstream exploded', { status: 500 }) });
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { music: 'Sam anthem' });
  const res = await h.control('start');
  expect(res.status).toBe(200);
  const v = (await res.json() as any).view;
  expect(v.active).toBe(true);
  expect(v.session.house).toEqual({ lights: 'failed', voice: 'failed', music: 'failed' });
  await h.finish('Eli');
  expect((await h.view()).session.girls.find((g: any) => g.name === 'Eli').finished_at).not.toBeNull();
  await h.advance(T0 + 16 * MIN);
  expect((await h.view()).session.seconds_left).toBe(14 * 60);
  expect(h.moments().map(m => [m.cue, m.result])).toEqual([['start', 'failed'], ['finished', 'failed'], ['fifteen', 'failed']]);
  await h.advance(T0 + 31 * MIN);
  expect((await h.view()).last.outcome).toBe('buzzer');
});

test('C20: a house that never answers is cut off at the bound and recorded as failed; music off stays off', async () => {
  const h = zoneHouse({ reply: () => new Promise<Response>(() => {}), houseTimeoutMs: 50 });
  const started = performance.now();
  const res = await h.control('start');
  expect(performance.now() - started).toBeLessThan(2_000);
  const v = (await res.json() as any).view;
  expect(v.active).toBe(true);
  expect(v.session.house).toEqual({ lights: 'failed', voice: 'failed', music: 'off' });
  expect(h.moments()[0]!.result).toBe('failed');
  // Checks keep working while the house is silent.
  await h.finish('Eli');
  expect((await h.view()).session.girls.find((g: any) => g.name === 'Eli').finished_at).not.toBeNull();
});

test('C20: with the env unset every house part reads off and the house is never called', async () => {
  const h = zoneHouse({ script: null });
  const v = (await (await h.control('start')).json() as any).view;
  expect(v.session.house).toEqual({ lights: 'off', voice: 'off', music: 'off' });
  await h.finish('Eli');
  await h.advance(T0 + 31 * MIN);
  expect(h.calls).toEqual([]);
  expect(h.moments().every(m => m.result === 'off' || m.result === 'skipped')).toBe(true);
  expect((await h.view()).last.outcome).toBe('buzzer');
});

test('C21: no upstream error, URL, token or response body reaches a caller, a payload or a log', async () => {
  const canary = 'zone-upstream-body-canary';
  const logs: string[] = [];
  const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); }));
  try {
    const h = zoneHouse({ reply: () => new Response(`${canary} ${HA_URL} ${HA_TOKEN}`, { status: 502, statusText: canary }) });
    const bodies: string[] = [];
    bodies.push(await (await h.control('start')).text());
    await h.finish('Eli');
    await h.advance(T0 + 26 * MIN);
    bodies.push(await (await h.control('extend')).text());
    bodies.push(await (await h.control('stop')).text());
    bodies.push(await (await h.call('Sam', '/api/m/tasks/zone-mode')).text());
    bodies.push(await (await h.panel('/zone-mode')).text());
    const audit = JSON.stringify(h.app.db.query('SELECT * FROM audit_log').all());
    const rows = JSON.stringify(['tasks_zone_sessions', 'tasks_zone_moments', 'tasks_zone_girls'].map(t => h.app.db.query(`SELECT * FROM ${t}`).all()));
    expect(h.calls.length).toBeGreaterThan(3);
    expect(bodies.length).toBe(5);
    for (const text of [...bodies, audit, rows, ...logs]) {
      expect(text).not.toContain(canary);
      expect(text).not.toContain(HA_URL);
      expect(text).not.toContain(HA_TOKEN);
      expect(text).not.toContain('502');
    }
  } finally { for (const spy of spies) spy.mockRestore(); }
});

test('C23 (server half): an agent with tasks:keeper + tasks:write is recorded as voice, with its token name as the actor', async () => {
  const h = zoneHouse();
  const pat = h.token('Pat', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
  const res = await (await h.bearer(pat, '/api/m/tasks/zone-mode/start', 'POST')).json() as any;
  expect(res.view.session).toMatchObject({ via: 'voice', started_by_name: 'Pat (voice)' });
  await h.bearer(pat, '/api/m/tasks/zone-mode/extend', 'POST', { via: 'voice' });
  await h.bearer(pat, '/api/m/tasks/zone-mode/stop', 'POST');
  const v = await (await h.bearer(pat, '/api/m/tasks/zone-mode')).json() as any;
  expect(v.last).toMatchObject({ outcome: 'stopped', ended_by_name: 'Pat (voice)' });
  const row = h.app.db.query<any, []>('SELECT * FROM tasks_zone_sessions').get();
  expect(row).toMatchObject({ via: 'voice', started_label: 'Pat (voice)', started_by: userId('Sam'), ended_via: 'voice', ended_label: 'Pat (voice)' });
  const audit = h.app.db.query<{ action: string; actor: string; meta: string }, []>("SELECT action,actor,meta FROM audit_log WHERE action LIKE 'tasks.zone.%' ORDER BY id").all();
  expect(audit.map(a => a.action)).toEqual(['tasks.zone.start', 'tasks.zone.extend', 'tasks.zone.stop']);
  for (const a of audit) { expect(a.actor).toMatch(/^agent:/); expect(JSON.parse(a.meta)).toMatchObject({ via: 'voice', label: 'Pat (voice)' }); }
  // Pat's own house call carries the announcement; any other agent label is 'agent' only when asked.
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start', 'extend', 'stop']);
  const desk = h.token('Butler', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Alex');
  const asAgent = await (await h.bearer(desk, '/api/m/tasks/zone-mode/start', 'POST', { via: 'agent' })).json() as any;
  expect(asAgent.view.session).toMatchObject({ via: 'agent', started_by_name: 'Butler' });
  expect((await h.bearer(desk, '/api/m/tasks/zone-mode/stop', 'POST', { via: 'home' })).status).toBe(400);
});
