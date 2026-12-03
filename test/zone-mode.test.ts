/**
 * Zone Mode (Phase 48): the session, its clock and the controls.
 * Every case runs on an injected clock (`test/fixtures/zone.ts`), so a whole
 * 30-minute session is walked moment by moment without waiting for it.
 */
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { MODULES } from '../server/modules/index.ts';
import { tasks } from '../server/modules/tasks/index.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { startZoneClock, stopZoneClock, zoneClockState, zoneControl, zoneSchedule, ZONE_EXPORT_PATH } from '../server/modules/tasks/zone.ts';
import { NOT_IN_THE_EXPORT } from '../server/restore-drill.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { cleanupZone, GIRLS, MIN, T0, zoneHouse } from './fixtures/zone.ts';

afterEach(cleanupZone);

const ZONE_TABLES = ['tasks_zone_girls', 'tasks_zone_moments', 'tasks_zone_sessions', 'tasks_zone_settings'];
const ACTIONS = ['start', 'stop', 'restart', 'extend'] as const;
const count = (h: ReturnType<typeof zoneHouse>, cue: string) => h.cues().filter(c => c.variables.cue === cue).length;
const session = (h: ReturnType<typeof zoneHouse>) => h.app.db.query<any, []>('SELECT * FROM tasks_zone_sessions ORDER BY started_at DESC,rowid DESC LIMIT 1').get();

// ── F0 · cross-cutting ───────────────────────────────────────────────────────

test('C1: Zone Mode adds no registry entry and moves no registry position', () => {
  expect(MODULES[6]).toBe(tasks);
  expect(MODULES[7]!.id).toBe('map');
  expect(MODULES.filter(m => /zone/i.test(m.id) || /zone/i.test(m.title))).toEqual([]);
  expect(MODULES.filter(m => m.id === 'tasks')).toHaveLength(1);
  const zoneRoutes = tasks.routes.filter(r => r.path.startsWith('/zone-mode')).map(r => `${r.method} ${r.path}`);
  expect(zoneRoutes).toEqual(['GET /zone-mode', 'POST /zone-mode/start', 'POST /zone-mode/stop', 'POST /zone-mode/restart', 'POST /zone-mode/extend', 'POST /zone-mode/unlock', 'POST /zone-mode/girls/:user_id/done', 'GET /zone-mode/settings', 'PATCH /zone-mode/settings']);
});

test('C2: every mutating zone-mode handler writes an audit row naming the action and the via', async () => {
  const h = zoneHouse();
  const mutating = tasks.routes.filter(r => r.path.startsWith('/zone-mode') && r.method !== 'GET');
  expect(mutating.length).toBe(7); // + POST /zone-mode/unlock (F6), + POST /zone-mode/girls/:user_id/done (C47)
  for (const r of mutating) expect(r.handler.toString()).toContain('audit(');
  for (const action of ACTIONS) expect((await h.control(action === 'start' ? 'start' : action)).status).toBe(200);
  expect((await h.control('start')).status).toBe(200);
  expect((await h.control('start')).status).toBe(200); // already_running, still audited
  expect((await h.call('Alex', '/api/m/tasks/zone-mode/settings', 'PATCH', { minutes: 25 })).status).toBe(200);
  const rows = h.app.db.query<{ action: string; meta: string }, []>("SELECT action,meta FROM audit_log WHERE action LIKE 'tasks.zone.%' ORDER BY id").all();
  expect(rows.map(r => r.action)).toEqual(['tasks.zone.start', 'tasks.zone.stop', 'tasks.zone.restart', 'tasks.zone.extend', 'tasks.zone.start', 'tasks.zone.start', 'tasks.zone.settings']);
  for (const r of rows) expect(JSON.parse(r.meta).via).toBe('home');
  expect(rows.slice(0, 6).map(r => JSON.parse(r.meta).result)).toEqual(['ok', 'ok', 'not_running', 'not_running', 'ok', 'already_running']);
});

test('C2: a wall control is audited as via wall', async () => {
  const h = zoneHouse();
  await h.call('Sam', `/api/m/tasks/people/${userId('Sam')}/pin`, 'POST', { pin: '9876' });
  const opened = await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '9876' })).json() as any;
  expect(opened.parent).toBe(true);
  expect((await h.panel('/zone-mode/start', 'POST', {}, { 'x-burrow-wall-session': opened.wall_session })).status).toBe(200);
  const row = h.app.db.query<{ actor: string; meta: string }, []>("SELECT actor,meta FROM audit_log WHERE action='tasks.zone.start'").get()!;
  expect(row.actor).toBe(`user:${userId('Sam')}`);
  expect(JSON.parse(row.meta)).toMatchObject({ via: 'wall', label: 'Sam', result: 'ok' });
  expect(session(h)).toMatchObject({ via: 'wall', started_label: 'Sam', started_by: userId('Sam') });
});

test('C3: the zone tables export and restore through Tasks, byte-identical; none is exempt from the export', async () => {
  for (const t of ZONE_TABLES) expect(NOT_IN_THE_EXPORT[t]).toBeUndefined();
  const h = zoneHouse();
  expect(exportTasks(h.app.db).some(f => f.path === ZONE_EXPORT_PATH)).toBe(false); // never used: exports as before
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { music: 'Zone anthem', lines: { finished: '{name} is DONE!' } });
  await h.control('start');
  await h.finish('Eli');
  await h.advance(T0 + 16 * MIN);
  await h.control('extend');
  await h.control('stop');
  await h.control('start');
  const files = exportTasks(h.app.db);
  expect(files.some(f => f.path === ZONE_EXPORT_PATH)).toBe(true);
  const counts = (db: typeof h.app.db) => ZONE_TABLES.map(t => (db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
  expect(counts(h.app.db).every(n => n > 0)).toBe(true);
  const target = zoneHouse({ clock: false });
  restoreTasks(target.app.db, files, peopleInDb(target.app.db), new TextNormalization());
  expect(exportTasks(target.app.db)).toEqual(files);
  expect(counts(target.app.db)).toEqual(counts(h.app.db));
  // An export from before Phase 48 has no zone file and restores, clearing zone rows.
  const older = files.filter(f => f.path !== ZONE_EXPORT_PATH);
  restoreTasks(target.app.db, older, peopleInDb(target.app.db), new TextNormalization());
  expect(counts(target.app.db)).toEqual([0, 0, 0, 0]);
  // A malformed zone file is refused by name, leaving nothing half-restored.
  const broken = files.map(f => f.path === ZONE_EXPORT_PATH ? { ...f, content: '{"settings":null,"sessions":[{"id":"x"}]}' } : f);
  expect(() => restoreTasks(target.app.db, broken, peopleInDb(target.app.db), new TextNormalization())).toThrow(ZONE_EXPORT_PATH);
});

test('C4: tasks:keeper + tasks:write already reach every zone control for a parent-bound agent', async () => {
  const h = zoneHouse();
  const pat = h.token('Pat', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
  for (const [action, status] of [['start', 200], ['extend', 200], ['restart', 200], ['stop', 200]] as const) {
    const res = await h.bearer(pat, `/api/m/tasks/zone-mode/${action}`, 'POST');
    expect(res.status).toBe(status);
    expect((await res.json() as any).ok).toBe(true);
  }
  expect((await h.bearer(pat, '/api/m/tasks/zone-mode/settings')).status).toBe(200);
  expect((await (await h.bearer(pat, '/api/m/tasks/zone-mode')).json() as any).can_control).toBe(true);
  const readOnly = h.token('Reader', ['tasks:read', 'tasks:keeper'], 'Sam');
  expect((await (await h.bearer(readOnly, '/api/m/tasks/zone-mode')).json() as any).can_control).toBe(false);
});

// ── F1 · the session and its clock ───────────────────────────────────────────

test('C7: start opens one session of the configured minutes for the current part; a second start is already_running', async () => {
  const h = zoneHouse();
  const res = await (await h.control('start')).json() as any;
  expect(res.ok).toBe(true);
  expect(res.view.active).toBe(true);
  expect(res.view.session).toMatchObject({ part: 'morning', started_at: new Date(T0).toISOString(), ends_at: new Date(T0 + 30 * MIN).toISOString(), seconds_left: 1800, started_by_name: 'Sam', via: 'home' });
  const again = await (await h.control('start', 'Alex')).json();
  expect(again).toEqual({ ok: false, result: 'already_running', message: 'Zone mode is already running.' });
  expect(h.app.db.query('SELECT COUNT(*) AS n FROM tasks_zone_sessions').get()).toEqual({ n: 1 });
  await h.control('stop');
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { minutes: 20 });
  const twenty = await (await h.control('start')).json() as any;
  expect(Date.parse(twenty.view.session.ends_at) - Date.parse(twenty.view.session.started_at)).toBe(20 * MIN);
  // From noon on, a session is the evening's zones.
  await h.control('stop');
  h.setNow(Date.parse('2026-11-03T23:30:00.000Z')); // 17:30 Chicago
  expect((await (await h.control('start')).json() as any).view.session.part).toBe('evening');
});

test('C8: the girls are exactly those with a zone open in this part; with none, no_zones fires nothing', async () => {
  const h = zoneHouse();
  await h.finish('Eli');
  const res = await (await h.control('start')).json() as any;
  expect(res.view.session.girls.map((g: any) => g.name)).toEqual(['Maya', 'Leo', 'Nora']);
  for (const g of res.view.session.girls) expect(g.open.every((z: any) => / zone$/.test(z.name))).toBe(true);
  await h.control('stop');
  for (const girl of GIRLS) await h.finish(girl);
  // "Make your bed" is still open for every girl: it is not a zone.
  const today = await (await h.call('Maya', '/api/m/tasks/today')).json() as any;
  expect(today.items.some((i: any) => !i.done && !/ zone$/.test(i.name))).toBe(true);
  const before = h.cues().length, sessions = h.app.db.query('SELECT COUNT(*) AS n FROM tasks_zone_sessions').get();
  expect(await (await h.control('start')).json()).toEqual({ ok: false, result: 'no_zones', message: 'Nobody has a zone open right now.' });
  expect(h.cues().length).toBe(before);
  expect(h.app.db.query('SELECT COUNT(*) AS n FROM tasks_zone_sessions').get()).toEqual(sessions);
});

test('C9: a girl is finished when every zone of hers is done; a send-back un-finishes her', async () => {
  const h = zoneHouse();
  await h.control('start');
  const maya = await h.zones('Maya');
  await h.check('Maya', maya[0]!);
  let g = (await h.view()).session.girls.find((g: any) => g.name === 'Maya');
  expect(g).toMatchObject({ finished_at: null, done_count: 1, total: 2 });
  h.setNow(T0 + 4 * MIN);
  await h.check('Maya', maya[1]!);
  g = (await h.view()).session.girls.find((g: any) => g.name === 'Maya');
  expect(g).toMatchObject({ finished_at: new Date(T0 + 4 * MIN).toISOString(), done_count: 2, open: [] });
  await h.sendBack('Maya', maya[0]!);
  g = (await h.view()).session.girls.find((g: any) => g.name === 'Maya');
  expect(g.finished_at).toBeNull();
  expect(g.open.map((z: any) => z.task_id)).toEqual([maya[0]]);
  expect((await h.view()).active).toBe(true);
});

test('C10: when the last girl finishes before the clock, the session ends as swept at once', async () => {
  const h = zoneHouse();
  await h.control('start');
  for (const girl of GIRLS.slice(0, -1)) await h.finish(girl);
  expect((await h.view()).active).toBe(true);
  h.setNow(T0 + 12 * MIN);
  await h.finish('Eli');
  const v = await h.view();
  expect(v.active).toBe(false);
  expect(v.last).toMatchObject({ outcome: 'swept', ended_at: new Date(T0 + 12 * MIN).toISOString(), ended_by_name: null });
  expect(v.last.girls.every((g: any) => g.finished_at)).toBe(true);
  expect(h.pending()).toEqual([]);
});

test('C11: at the end of the clock the session ends as buzzer, recording who finished and who did not', async () => {
  const h = zoneHouse();
  await h.control('start');
  await h.finish('Leo');
  await h.advance(T0 + 31 * MIN);
  const v = await h.view();
  expect(v.active).toBe(false);
  expect(v.last.outcome).toBe('buzzer');
  expect(v.last.ended_at).toBe(new Date(T0 + 30 * MIN).toISOString());
  expect(v.last.girls.filter((g: any) => g.finished_at).map((g: any) => g.name)).toEqual(['Leo']);
  expect(v.last.girls.filter((g: any) => !g.finished_at).map((g: any) => g.name)).toEqual(['Maya', 'Nora', 'Eli']);
});

test('C12: stop ends the session as stopped and records who stopped it and how', async () => {
  const h = zoneHouse();
  await h.control('start');
  h.setNow(T0 + 7 * MIN);
  const res = await (await h.control('stop', 'Alex')).json() as any;
  expect(res.view.active).toBe(false);
  expect(res.view.last).toMatchObject({ outcome: 'stopped', ended_by_name: 'Alex', ended_at: new Date(T0 + 7 * MIN).toISOString() });
  expect(session(h)).toMatchObject({ ended_by: userId('Alex'), ended_label: 'Alex', ended_via: 'home' });
  expect(await (await h.control('stop')).json()).toEqual({ ok: false, result: 'not_running', message: 'Zone mode is not running.' });
  expect(await (await h.control('extend')).json()).toMatchObject({ ok: false, result: 'not_running' });
  expect(await (await h.control('restart')).json()).toMatchObject({ ok: false, result: 'not_running' });
});

test('C13: restart keeps every mark, gives a fresh full clock from now, and fires the start moment again', async () => {
  const h = zoneHouse();
  const first = (await (await h.control('start')).json() as any).view.session;
  await h.finish('Eli');
  const maya = await h.zones('Maya');
  await h.check('Maya', maya[0]!);
  await h.advance(T0 + 18 * MIN);
  const res = await (await h.control('restart')).json() as any;
  expect(res.view.session.id).toBe(first.id);
  expect(res.view.session.started_at).toBe(new Date(T0 + 18 * MIN).toISOString());
  expect(res.view.session.ends_at).toBe(new Date(T0 + 48 * MIN).toISOString());
  const girls = res.view.session.girls;
  expect(girls.find((g: any) => g.name === 'Eli').finished_at).not.toBeNull();
  expect(girls.find((g: any) => g.name === 'Maya').done_count).toBe(1);
  expect(count(h, 'start')).toBe(1);
  expect(count(h, 'restart')).toBe(1);
  expect(h.cues().at(-1)!.variables.message).toContain('30 minutes');
  // The new round's moments run against the new clock.
  await h.advance(T0 + 34 * MIN);
  expect(count(h, 'fifteen')).toBe(2);
  expect(count(h, 'finished')).toBe(1); // Eli is not re-announced
});

test('C14: +5 moves the end five minutes later, fires extend, and re-arms the 5- and 1-minute moments', async () => {
  const h = zoneHouse();
  await h.control('start');
  await h.advance(T0 + 26 * MIN);
  expect(count(h, 'five')).toBe(1);
  const res = await (await h.control('extend')).json() as any;
  expect(res.view.session.ends_at).toBe(new Date(T0 + 35 * MIN).toISOString());
  expect(count(h, 'extend')).toBe(1);
  expect(h.pending()).toEqual([T0 + 30 * MIN]);
  await h.advance(T0 + 30 * MIN);
  expect(count(h, 'five')).toBe(2);
  await h.advance(T0 + 34 * MIN);
  expect(count(h, 'one')).toBe(1);
  await h.advance(T0 + 36 * MIN);
  expect((await h.view()).last.outcome).toBe('buzzer');
  expect(count(h, 'buzzer')).toBe(1);
  expect(count(h, 'one')).toBe(1); // the old end's 1-minute moment never fires
});

test('C15: the clock lives in the database: a restart resumes the session and skips moments over 60 s late', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zone-restart-'));
  try {
    const h = zoneHouse({ path: join(dir, 'burrow.sqlite') });
    const id = (await (await h.control('start')).json() as any).view.session.id;
    await h.advance(T0 + 14 * MIN);
    // Down for 90 s across the halftime moment: 30 s late at resume, so it fires.
    h.down(); h.setNow(T0 + 15.5 * MIN); h.up();
    expect((await h.view()).session.id).toBe(id);
    expect(count(h, 'fifteen')).toBe(1);
    // Down across the 5-minute moment, two minutes late at resume: skipped, never replayed.
    h.down(); h.setNow(T0 + 27 * MIN); h.up();
    expect(count(h, 'five')).toBe(0);
    expect(h.moments(id).find(m => m.cue === 'five')!.result).toBe('skipped');
    expect(h.pending()).toEqual([T0 + 29 * MIN]);
    await h.advance(T0 + 29.2 * MIN);
    expect(count(h, 'one')).toBe(1);
    // Down through the end: the session ends as buzzer at its end; the house is
    // restored but hears nothing stale.
    h.down(); h.setNow(T0 + 45 * MIN); h.up();
    const v = await h.view();
    expect(v.active).toBe(false);
    expect(v.last).toMatchObject({ id, outcome: 'buzzer', ended_at: new Date(T0 + 30 * MIN).toISOString() });
    expect(h.cues().at(-1)!.variables).toEqual({ cue: 'buzzer', message: '' });
    expect(h.pending()).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C15: the live timer never holds the process open and stops with the clock; createApp alone arms nothing', () => {
  setSystemTime(new Date(T0));
  const app = createApp(':memory:');
  seedUsers(app.db);
  try {
    expect(tasks.start).toBeDefined();
    expect(zoneClockState(app.db).armed).toBe(false);
    startZoneClock(app.db);
    expect(zoneControl(app.db, 'start', { person: userId('Sam'), label: 'Sam', via: 'home' }).ok).toBe(true);
    const { armed, timer } = zoneClockState(app.db);
    expect(armed).toBe(true);
    expect((timer as { hasRef(): boolean }).hasRef()).toBe(false);
    stopZoneClock(app.db);
    expect(zoneClockState(app.db)).toEqual({ armed: false, timer: undefined });
  } finally { stopZoneClock(app.db); app.db.close(); setSystemTime(); }
});

test('C16: each moment fires exactly once across a whole session that ends in a sweep', async () => {
  const h = zoneHouse();
  await h.control('start');
  await h.advance(T0 + 3 * MIN);
  await h.finish('Eli');
  const stairs = (await h.zones('Eli'))[0]!;
  await h.check('Eli', stairs, false); // un-finish ...
  await h.check('Eli', stairs, true); // ... and finish again: still one announcement
  await h.advance(T0 + 10 * MIN);
  await h.finish('Maya');
  await h.advance(T0 + 20 * MIN);
  await h.finish('Leo');
  await h.advance(T0 + 26 * MIN);
  await h.finish('Nora');
  await h.advance(T0 + 60 * MIN);
  const fired = Object.fromEntries(['start', 'finished', 'fifteen', 'five', 'one', 'sweep', 'buzzer', 'extend', 'stop', 'restart'].map(c => [c, count(h, c)]));
  expect(fired).toEqual({ start: 1, finished: 3, fifteen: 1, five: 1, one: 0, sweep: 1, buzzer: 0, extend: 0, stop: 0, restart: 0 });
  expect(h.cues().filter(c => c.variables.cue === 'finished').map(c => c.variables.message)).toEqual(
    ['Eli', 'Maya', 'Leo'].map(n => `${n} finished their zones!`));
  expect(h.cues().at(-1)!.variables.message).toBe('Nora finished their zones! Every zone is done. Zone mode is over!');
  const keys = h.moments().map(m => m.key);
  expect(new Set(keys).size).toBe(keys.length);
  expect(h.moments().find(m => m.key.startsWith(`finish:${userId('Nora')}`))!.result).toBe('folded');
});

test('C16: each moment fires exactly once across a whole session that ends at the buzzer', async () => {
  const h = zoneHouse();
  await h.control('start');
  await h.finish('Eli');
  await h.advance(T0 + 31 * MIN);
  await h.advance(T0 + 120 * MIN);
  const fired = Object.fromEntries(['start', 'finished', 'fifteen', 'five', 'one', 'sweep', 'buzzer'].map(c => [c, count(h, c)]));
  expect(fired).toEqual({ start: 1, finished: 1, fifteen: 1, five: 1, one: 1, sweep: 0, buzzer: 1 });
  expect(h.cues().map(c => c.variables.cue)).toEqual(['start', 'finished', 'fifteen', 'five', 'one', 'buzzer']);
  expect(h.pending()).toEqual([]);
  // Halftime IS the 15-left moment on a 30-minute session; longer sessions add 15 left (D5).
  expect(zoneSchedule({ round: 0, minutes: 30, started_at: new Date(T0).toISOString(), ends_at: new Date(T0 + 30 * MIN).toISOString() }).map(m => (m.at - T0) / MIN)).toEqual([15, 25, 29]);
  expect(zoneSchedule({ round: 0, minutes: 60, started_at: new Date(T0).toISOString(), ends_at: new Date(T0 + 60 * MIN).toISOString() }).map(m => (m.at - T0) / MIN)).toEqual([30, 45, 55, 59]);
});

test('C17: results are kept per girl per session, and only today\'s last ended session is ever returned', async () => {
  const h = zoneHouse();
  const one = (await (await h.control('start')).json() as any).view.session.id;
  await h.finish('Maya');
  await h.control('stop');
  h.setNow(T0 + 40 * MIN);
  const two = (await (await h.control('start')).json() as any).view.session.id;
  await h.finish('Nora');
  await h.control('stop');
  const rows = h.app.db.query<{ session_id: string; user_id: string; finished_at: string | null }, []>('SELECT * FROM tasks_zone_girls').all();
  expect(rows.filter(r => r.session_id === one).find(r => r.user_id === userId('Maya'))!.finished_at).not.toBeNull();
  expect(rows.filter(r => r.session_id === one).find(r => r.user_id === userId('Nora'))!.finished_at).toBeNull();
  expect(rows.filter(r => r.session_id === two).map(r => r.user_id)).not.toContain(userId('Maya'));
  const v = await h.view();
  expect(v.last.id).toBe(two);
  expect(Object.keys(v.last).sort()).toEqual(['ended_at', 'ended_by_name', 'ends_at', 'girls', 'id', 'outcome']);
  expect(JSON.stringify(v)).not.toContain(one);
  h.setNow(T0 + 24 * 60 * MIN); // tomorrow
  expect((await h.view()).last).toBeNull();
});

// ── F3 · Pat and the controls ────────────────────────────────────────────────

test('C24: only a parent reaches the four controls; a girl, a girl\'s wall session and a member token get 403', async () => {
  const h = zoneHouse();
  await h.call('Sam', `/api/m/tasks/people/${userId('Maya')}/pin`, 'POST', { pin: '1234' });
  await h.call('Sam', `/api/m/tasks/people/${userId('Sam')}/pin`, 'POST', { pin: '9876' });
  const girlWall = (await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '1234' })).json() as any).wall_session;
  const member = h.token('Maya helper', ['tasks:read', 'tasks:write'], 'Maya');
  const noKeeper = h.token('Sam helper', ['tasks:read', 'tasks:write'], 'Sam');
  let refused = 0;
  for (const action of ACTIONS) {
    for (const res of [
      await h.call('Maya', `/api/m/tasks/zone-mode/${action}`, 'POST'),
      await h.panel(`/zone-mode/${action}`, 'POST', {}, { 'x-burrow-wall-session': girlWall }),
      await h.panel(`/zone-mode/${action}`, 'POST', {}),
      await h.bearer(member, `/api/m/tasks/zone-mode/${action}`, 'POST'),
      await h.bearer(noKeeper, `/api/m/tasks/zone-mode/${action}`, 'POST'),
    ]) { expect(res.status).toBe(403); refused++; }
  }
  expect(refused).toBe(20);
  expect(h.app.db.query('SELECT COUNT(*) AS n FROM tasks_zone_sessions').get()).toEqual({ n: 0 });
  expect((await h.call('Maya', '/api/m/tasks/zone-mode/settings', 'PATCH', { minutes: 5 })).status).toBe(403);
  expect((await h.call('Maya', '/api/m/tasks/zone-mode/settings')).status).toBe(403);
  // The view is for every family member, and the wall; can_control only for a parent.
  expect((await h.view('Maya')).can_control).toBe(false);
  expect((await h.view('Alex')).can_control).toBe(true);
  expect((await (await h.panel('/zone-mode')).json() as any).can_control).toBe(false);
  expect((await (await h.panel('/zone-mode', 'GET', undefined, { 'x-burrow-wall-session': girlWall })).json() as any).can_control).toBe(false);
  // A parent wall session works all four.
  const parentWall = (await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '9876' })).json() as any).wall_session;
  expect((await (await h.panel('/zone-mode', 'GET', undefined, { 'x-burrow-wall-session': parentWall })).json() as any).can_control).toBe(true);
  for (const action of ['start', 'extend', 'restart', 'stop']) {
    const res = await h.panel(`/zone-mode/${action}`, 'POST', {}, { 'x-burrow-wall-session': parentWall });
    expect(res.status).toBe(200);
    expect((await res.json() as any).ok).toBe(true);
  }
  expect((await h.view()).last).toMatchObject({ outcome: 'stopped', ended_by_name: 'Sam' });
});

test('C24: a signed-in grown-up cannot claim to be the wall or the voice', async () => {
  const h = zoneHouse();
  expect((await h.control('start', 'Sam', { via: 'voice' })).status).toBe(400);
  expect((await h.control('start', 'Sam', { via: 'wall' })).status).toBe(400);
  expect((await h.control('start', 'Sam', { surprise: true })).status).toBe(400);
  expect((await h.control('start', 'Sam', { via: 'home' })).status).toBe(200);
});

test('C25: parents edit minutes, music and the ten lines; an empty music runs voice and lights only', async () => {
  const h = zoneHouse();
  const defaults = await (await h.call('Sam', '/api/m/tasks/zone-mode/settings')).json() as any;
  expect(defaults.minutes).toBe(30);
  expect(defaults.music).toBeNull();
  expect(Object.keys(defaults.lines).sort()).toEqual(['buzzer', 'extend', 'fifteen', 'finished', 'five', 'one', 'restart', 'start', 'stop', 'sweep']);
  const saved = await (await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { minutes: 25, music: 'Sam anthem', lines: { start: 'Zones! {minutes} minutes, girls.' } })).json() as any;
  expect(saved).toMatchObject({ minutes: 25, music: 'Sam anthem', lines: { start: 'Zones! {minutes} minutes, girls.', stop: defaults.lines.stop } });
  expect(await (await h.call('Alex', '/api/m/tasks/zone-mode/settings')).json()).toEqual(saved);
  for (const bad of [{ minutes: 2 }, { minutes: 30.5 }, { lines: { start: 'Hi {who}' } }, { lines: { dinner: 'x' } }, { lines: { stop: '' } }, { colour: 'red' }, {}])
    expect((await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', bad)).status).toBe(400);
  let v = (await (await h.control('start')).json() as any).view;
  expect(Date.parse(v.session.ends_at) - Date.parse(v.session.started_at)).toBe(25 * MIN);
  expect(h.cues().at(-1)!.variables).toEqual({ cue: 'start', message: 'Zones! 25 minutes, girls.', music: 'Sam anthem' });
  expect(v.session.house).toEqual({ lights: 'ok', voice: 'ok', music: 'ok' });
  await h.control('stop');
  await h.call('Sam', '/api/m/tasks/zone-mode/settings', 'PATCH', { music: '' });
  expect((await (await h.call('Sam', '/api/m/tasks/zone-mode/settings')).json() as any).music).toBeNull();
  v = (await (await h.control('start')).json() as any).view;
  expect(h.cues().at(-1)!.variables).toEqual({ cue: 'start', message: 'Zones! 25 minutes, girls.' });
  expect(v.session.house).toEqual({ lights: 'ok', voice: 'ok', music: 'off' });
});
