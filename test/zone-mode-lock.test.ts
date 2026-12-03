/**
 * Zone Mode (Phase 48, F6): the house lock. One lock for the whole house,
 * stored on the session: it starts with the session and lifts only when the
 * zones are done (a sweep, or the last open zone ticked after the buzzer), a
 * parent stops the session, or a parent unlocks it. The buzzer alone never
 * lifts it; a newer session takes it over without an unlock in between; a
 * restart puts the house back in step with the newest session's lock only.
 * Home Assistant decides HOW the TV and the computers lock (cues `lock` and
 * `unlock`); the Burrow owns WHETHER the house is locked.
 *
 * The lock is taken only while `BURROW_ZONE_MODE_LOCK` is on, so a house whose
 * script does not yet know the two cues is never sent them.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { configureZoneMode, ZONE_EXPORT_PATH, zoneSettled } from '../server/modules/tasks/zone.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { userId } from '../server/seed.ts';
import { cleanupZone, GIRLS, MIN, T0, zoneHouse } from './fixtures/zone.ts';

afterEach(() => { delete process.env.BURROW_ZONE_MODE_LOCK; cleanupZone(); });

type House = ReturnType<typeof zoneHouse>;
/** A house whose zone script knows the lock and unlock cues. */
function lockedHouse(opts: Parameters<typeof zoneHouse>[0] = {}): House {
  const h = zoneHouse(opts);
  process.env.BURROW_ZONE_MODE_LOCK = 'on';
  return h;
}
const said = (h: House) => h.cues().map(c => c.variables.cue as string);
const lockCues = (h: House) => said(h).filter(c => c === 'lock' || c === 'unlock');
const row = (h: House, id: string) => h.app.db.query<any, [string]>(
  'SELECT lock_state,locked_at,lock_lifted_at,lock_reason,lock_lifted_by,lock_lifted_label FROM tasks_zone_sessions WHERE id=?').get(id);
const start = async (h: House, who = 'Sam') => (await (await h.control('start', who)).json() as any).view.session.id as string;
const unlock = (h: House, who = 'Sam') => h.control('unlock', who);
/** Every girl but the named ones finishes; the buzzer goes with theirs still open. */
async function buzzerWithOpen(h: House, open: string[] = ['Eli']) {
  for (const girl of GIRLS.filter(g => !open.includes(g))) await h.finish(girl);
  await h.advance(h.now() + 31 * MIN);
  const v = await h.view();
  expect(v.active).toBe(false);
  expect(v.last.outcome).toBe('buzzer');
  return v;
}

// ── C44 · when the lock is held and when it lifts ────────────────────────────

test('C44: a session takes the house lock as it starts: lock is sent right after start, and every viewer sees it', async () => {
  const h = lockedHouse();
  const id = await start(h);
  expect(said(h)).toEqual(['start', 'lock']);
  expect(h.cues()[1]!.variables).toEqual({ cue: 'lock', message: '' });
  expect(h.moments(id).map(m => [m.key, m.cue, m.result])).toEqual([['0:lock', 'lock', 'ok'], ['0:start', 'start', 'ok']]);
  expect(row(h, id)).toEqual({ lock_state: 'locked', locked_at: new Date(T0).toISOString(), lock_lifted_at: null, lock_reason: null, lock_lifted_by: null, lock_lifted_label: null });
  const lock = { state: 'locked', since: new Date(T0).toISOString(), lifted_at: null, reason: null, lifted_by_name: null, open: [], house: 'ok' };
  expect((await h.view()).lock).toEqual(lock);
  expect((await h.view('Nora')).lock).toEqual(lock);
  expect((await (await h.panel('/zone-mode')).json() as any).lock).toEqual(lock);
});

test('C44: the buzzer with zones still open keeps the lock; the last tick after it lifts the lock and sends unlock once', async () => {
  const h = lockedHouse();
  const id = await start(h);
  const v = await buzzerWithOpen(h, ['Eli', 'Maya']);
  expect(said(h).at(-1)).toBe('buzzer');
  expect(lockCues(h)).toEqual(['lock']);
  expect(v.lock).toMatchObject({ state: 'locked', reason: null });
  expect(v.lock.open.map((o: any) => o.name)).toEqual(['Maya', 'Eli']);
  for (const o of v.lock.open) { expect(o.zones.length).toBeGreaterThan(0); for (const z of o.zones) expect(z).not.toMatch(/zone$/i); }
  // Long after the buzzer it is still locked: running out the clock never lifts it.
  await h.advance(T0 + 3 * 60 * MIN);
  expect((await h.view()).lock.state).toBe('locked');
  await h.finish('Maya');
  const eli = await h.zones('Eli');
  for (const z of eli.slice(0, -1)) await h.check('Eli', z);
  let lock = (await h.view()).lock;
  expect(lock.state).toBe('locked');
  expect(lock.open).toEqual([{ user_id: userId('Eli'), name: 'Eli', glyph: expect.any(String), zones: expect.any(Array) }]);
  expect(lockCues(h)).toEqual(['lock']);
  h.setNow(T0 + 3 * 60 * MIN + 7 * MIN);
  await h.check('Eli', eli.at(-1)!);
  lock = (await h.view()).lock;
  expect(lock).toMatchObject({ state: 'lifted', reason: 'all_done', lifted_at: new Date(T0 + 187 * MIN).toISOString(), lifted_by_name: 'Eli', open: [] });
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
  expect(h.cues().at(-1)!.variables).toEqual({ cue: 'unlock', message: '' });
  expect(row(h, id)).toMatchObject({ lock_state: 'lifted', lock_reason: 'all_done', lock_lifted_by: userId('Eli'), lock_lifted_label: 'Eli' });
  // Un-ticking and ticking again never re-locks or sends a second unlock.
  await h.check('Eli', eli.at(-1)!, false);
  await h.check('Eli', eli.at(-1)!);
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
  // The buzzer's own record is untouched: Eli did not finish inside the session.
  expect((await h.view()).last.girls.find((g: any) => g.name === 'Eli').finished_at).toBeNull();
  const audit = h.app.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action='tasks.zone.unlocked'").all();
  expect(audit.map(a => JSON.parse(a.meta))).toEqual([{ reason: 'all_done', via: 'mark' }]);
});

test('C44: a send-back after the buzzer keeps the lock: the same finished rule as C9 decides', async () => {
  const h = lockedHouse();
  await start(h);
  await buzzerWithOpen(h, ['Eli', 'Maya']);
  const maya = await h.zones('Maya');
  await h.finish('Maya');
  await h.sendBack('Maya', maya[0]!);
  await h.finish('Eli');
  let lock = (await h.view()).lock;
  expect(lock.state).toBe('locked');
  expect(lock.open.map((o: any) => o.name)).toEqual(['Maya']);
  await h.check('Maya', maya[0]!);
  lock = (await h.view()).lock;
  expect(lock).toMatchObject({ state: 'lifted', reason: 'all_done', lifted_by_name: 'Maya' });
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
});

test('C44: a sweep lifts the lock, and unlock follows the sweep', async () => {
  const h = lockedHouse();
  const id = await start(h);
  for (const girl of GIRLS.slice(0, -1)) await h.finish(girl);
  h.setNow(T0 + 12 * MIN);
  await h.finish('Eli');
  expect(said(h).slice(-2)).toEqual(['sweep', 'unlock']);
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
  expect((await h.view()).lock).toMatchObject({ state: 'lifted', reason: 'swept', lifted_at: new Date(T0 + 12 * MIN).toISOString(), lifted_by_name: 'Eli' });
  expect(row(h, id)).toMatchObject({ lock_state: 'lifted', lock_reason: 'swept' });
});

test('C44: stop lifts the lock, recorded with who stopped it, and unlock follows the stop', async () => {
  const h = lockedHouse();
  const id = await start(h);
  h.setNow(T0 + 7 * MIN);
  const res = await (await h.control('stop', 'Alex')).json() as any;
  expect(res.view.lock).toMatchObject({ state: 'lifted', reason: 'stopped', lifted_at: new Date(T0 + 7 * MIN).toISOString(), lifted_by_name: 'Alex' });
  expect(said(h)).toEqual(['start', 'lock', 'stop', 'unlock']);
  expect(row(h, id)).toMatchObject({ lock_state: 'lifted', lock_reason: 'stopped', lock_lifted_by: userId('Alex'), lock_lifted_label: 'Alex' });
});

test('C44: restart keeps the lock and sends lock again after the restart cue', async () => {
  const h = lockedHouse();
  const id = await start(h);
  await h.advance(T0 + 10 * MIN);
  await h.control('restart');
  expect(said(h)).toEqual(['start', 'lock', 'restart', 'lock']);
  expect(h.moments(id).filter(m => m.cue === 'lock').map(m => [m.key, m.result])).toEqual([['0:lock', 'ok'], ['1:lock', 'ok']]);
  expect(row(h, id)).toMatchObject({ lock_state: 'locked', locked_at: new Date(T0).toISOString() });
});

test('C44: a parent unlocks with POST /zone-mode/unlock; a girl, a girl\'s wall session and a member token get 403', async () => {
  const h = lockedHouse();
  const id = await start(h);
  await buzzerWithOpen(h);
  await h.call('Sam', `/api/m/tasks/people/${userId('Maya')}/pin`, 'POST', { pin: '1234' });
  const girlWall = (await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '1234' })).json() as any).wall_session;
  const member = h.token('Maya helper', ['tasks:read', 'tasks:write'], 'Maya');
  const noKeeper = h.token('Sam helper', ['tasks:read', 'tasks:write'], 'Sam');
  const refused = [
    await h.call('Maya', '/api/m/tasks/zone-mode/unlock', 'POST'),
    await h.panel('/zone-mode/unlock', 'POST', {}, { 'x-burrow-wall-session': girlWall }),
    await h.panel('/zone-mode/unlock', 'POST', {}),
    await h.bearer(member, '/api/m/tasks/zone-mode/unlock', 'POST'),
    await h.bearer(noKeeper, '/api/m/tasks/zone-mode/unlock', 'POST'),
  ];
  expect(refused.length).toBe(5);
  for (const res of refused) expect(res.status).toBe(403);
  expect(row(h, id).lock_state).toBe('locked');
  expect(lockCues(h)).toEqual(['lock']);
  h.setNow(T0 + 40 * MIN);
  const res = await unlock(h, 'Sam');
  expect(res.status).toBe(200);
  const body = await res.json() as any;
  expect(body.ok).toBe(true);
  expect(body.view.lock).toMatchObject({ state: 'lifted', reason: 'parent', lifted_at: new Date(T0 + 40 * MIN).toISOString(), lifted_by_name: 'Sam', open: [] });
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
  expect(row(h, id)).toMatchObject({ lock_reason: 'parent', lock_lifted_by: userId('Sam'), lock_lifted_label: 'Sam' });
  expect(await (await unlock(h, 'Alex')).json()).toEqual({ ok: false, result: 'not_locked', message: 'Nothing is locked.' });
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
  const audit = h.app.db.query<{ actor: string; meta: string }, []>("SELECT actor,meta FROM audit_log WHERE action='tasks.zone.unlock' ORDER BY id").all();
  expect(audit.map(a => JSON.parse(a.meta))).toEqual([{ via: 'home', label: 'Sam', result: 'ok' }, { via: 'home', label: 'Alex', result: 'not_locked' }]);
});

test('C44: a parent wall session and Pat (tasks:keeper) can unlock too, recorded as wall and voice', async () => {
  const h = lockedHouse();
  const one = await start(h);
  await buzzerWithOpen(h);
  await h.call('Sam', `/api/m/tasks/people/${userId('Sam')}/pin`, 'POST', { pin: '9876' });
  const parentWall = (await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '9876' })).json() as any).wall_session;
  const res = await h.panel('/zone-mode/unlock', 'POST', {}, { 'x-burrow-wall-session': parentWall });
  expect(res.status).toBe(200);
  expect((await res.json() as any).view.lock).toMatchObject({ state: 'lifted', reason: 'parent', lifted_by_name: 'Sam' });
  expect(row(h, one).lock_reason).toBe('parent');
  const wallAudit = h.app.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action='tasks.zone.unlock'").get()!;
  expect(JSON.parse(wallAudit.meta)).toMatchObject({ via: 'wall', label: 'Sam', result: 'ok' });
  // A parent can lift the lock while a session still runs; the session keeps running.
  const pat = h.token('Pat', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
  h.setNow(T0 + 60 * MIN);
  const two = (await (await h.bearer(pat, '/api/m/tasks/zone-mode/start', 'POST')).json() as any).view.session.id;
  const lifted = await (await h.bearer(pat, '/api/m/tasks/zone-mode/unlock', 'POST')).json() as any;
  expect(lifted.view.active).toBe(true);
  expect(lifted.view.lock).toMatchObject({ state: 'lifted', reason: 'parent', lifted_by_name: 'Pat (voice)' });
  expect(row(h, two)).toMatchObject({ lock_reason: 'parent', lock_lifted_label: 'Pat (voice)', lock_lifted_by: userId('Sam') });
  // ... and its later stop sends no second unlock.
  await h.bearer(pat, '/api/m/tasks/zone-mode/stop', 'POST');
  expect(lockCues(h)).toEqual(['lock', 'unlock', 'lock', 'unlock']);
});

test('C44: a new session takes over an older lock with no unlock sent in between', async () => {
  const h = lockedHouse();
  const a = await start(h);
  await buzzerWithOpen(h);
  const before = h.cues().length;
  h.setNow(T0 + 50 * MIN);
  const b = await start(h, 'Alex');
  expect(b).not.toBe(a);
  expect(said(h).slice(before)).toEqual(['start', 'lock']);
  expect(row(h, a)).toMatchObject({ lock_state: 'lifted', lock_reason: 'superseded', lock_lifted_at: new Date(T0 + 50 * MIN).toISOString(), lock_lifted_by: userId('Alex'), lock_lifted_label: 'Alex' });
  expect(row(h, b)).toMatchObject({ lock_state: 'locked', locked_at: new Date(T0 + 50 * MIN).toISOString() });
  expect(h.app.db.query("SELECT COUNT(*) AS n FROM tasks_zone_sessions WHERE lock_state='locked'").get()).toEqual({ n: 1 });
  expect((await h.view()).lock).toMatchObject({ state: 'locked', since: new Date(T0 + 50 * MIN).toISOString() });
  // Finishing A's zones now is B's sweep, and only B's lock lifts: one unlock in all.
  for (const girl of GIRLS) await h.finish(girl);
  expect(lockCues(h)).toEqual(['lock', 'lock', 'unlock']);
  expect(row(h, a).lock_reason).toBe('superseded');
  expect(row(h, b).lock_reason).toBe('swept');
});

test('C44: with BURROW_ZONE_MODE_LOCK unset no lock is taken and no lock cue is sent', async () => {
  const h = zoneHouse();
  const id = await start(h);
  expect((await h.view()).lock).toEqual({ state: 'none', since: null, lifted_at: null, reason: null, lifted_by_name: null, open: [], house: 'off' });
  await buzzerWithOpen(h);
  expect(lockCues(h)).toEqual([]);
  expect(row(h, id).lock_state).toBeNull();
  expect(await (await unlock(h)).json()).toMatchObject({ ok: false, result: 'not_locked' });
});

test('C44: the lock and unlock cues are moment rows and wait their turn in the same queue', async () => {
  const answers: ((r: Response) => void)[] = [];
  const h = lockedHouse({ reply: () => new Promise<Response>(resolve => answers.push(resolve)), houseTimeoutMs: 30_000 });
  configureZoneMode(h.app.db, { briefMs: 50 });
  const pending = h.call('Sam', '/api/m/tasks/zone-mode/start', 'POST');
  await new Promise(resolve => setTimeout(resolve, 20));
  // The start is out to the house; the lock waits behind it, and the lights read the start only.
  expect(said(h)).toEqual(['start']);
  answers.shift()!(Response.json([]));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(said(h)).toEqual(['start', 'lock']);
  const view = (await (await pending).json() as any).view;
  expect(view.lock.house).toBe('pending');
  expect(view.session.house).toEqual({ lights: 'ok', voice: 'ok', music: 'off' });
  answers.shift()!(new Response('no', { status: 500 }));
  await zoneSettled(h.app.db);
  const after = await h.view();
  expect(after.lock.house).toBe('failed');
  // A lock that did not answer never marks the lights or the voice as failed.
  expect(after.session.house).toEqual({ lights: 'ok', voice: 'ok', music: 'off' });
}, 20_000);

// ── C46 · a restart puts the house back in step with the newest lock ─────────

async function withFile(run: (path: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'zone-lock-'));
  try { await run(join(dir, 'burrow.sqlite')); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const restart = async (h: House) => { const before = h.cues().length; h.down(); h.up(); await zoneSettled(h.app.db); return h.cues().slice(before).map(c => c.variables); };

test('C46: restart while locked: a lock cue that never reached the house is sent once, silently; a delivered one is not', async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    const id = await start(h);
    await buzzerWithOpen(h);
    expect(await restart(h)).toEqual([]);
    // The process died before the lock reached the house.
    h.app.db.query("UPDATE tasks_zone_moments SET result='pending' WHERE session_id=? AND cue='lock'").run(id);
    expect(await restart(h)).toEqual([{ cue: 'lock', message: '' }]);
    expect(h.moments(id).find(m => m.cue === 'lock')!.result).toBe('ok');
    expect(await restart(h)).toEqual([]);
    // A lock the house refused is not "reached" either.
    h.app.db.query("UPDATE tasks_zone_moments SET result='failed' WHERE session_id=? AND cue='lock'").run(id);
    expect(await restart(h)).toEqual([{ cue: 'lock', message: '' }]);
    // The lock still holds across the restart, and the last tick lifts it.
    expect((await h.view()).lock.state).toBe('locked');
    await h.finish('Eli');
    expect((await h.view()).lock).toMatchObject({ state: 'lifted', reason: 'all_done' });
    expect(lockCues(h).filter(c => c === 'unlock')).toHaveLength(1);
  });
});

test('C46: after a parent unlock whose cue never reached the house, a restart sends unlock once', async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    const id = await start(h);
    await buzzerWithOpen(h);
    await unlock(h);
    h.app.db.query("UPDATE tasks_zone_moments SET result='pending' WHERE session_id=? AND cue='unlock'").run(id);
    expect(await restart(h)).toEqual([{ cue: 'unlock', message: '' }]);
    expect(h.moments(id).find(m => m.cue === 'unlock')!.result).toBe('ok');
    expect(await restart(h)).toEqual([]);
    expect(row(h, id)).toMatchObject({ lock_state: 'lifted', lock_reason: 'parent' });
  });
});

test('C46: a newer session started with the lock switched off never discards an older session\'s owed unlock (review round on a85281c)', async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    const a = await start(h);
    await buzzerWithOpen(h);
    await unlock(h);
    // The unlock is still in flight when the lock is switched off and a new session starts.
    h.app.db.query("UPDATE tasks_zone_moments SET result='pending' WHERE session_id=? AND cue='unlock'").run(a);
    delete process.env.BURROW_ZONE_MODE_LOCK;
    h.setNow(h.now() + 60_000);
    const b = await start(h);
    expect(b).not.toBe(a);
    expect(row(h, b).lock_state ?? null).toBeNull();
    const sent = await restart(h);
    expect(sent.filter(c => c.cue === 'unlock')).toEqual([{ cue: 'unlock', message: '' }]);
    expect(h.moments(a).find(m => m.cue === 'unlock')!.result).toBe('ok');
    expect((await restart(h)).filter(c => c.cue === 'unlock')).toEqual([]);
  });
});

test('C46: a stop whose unlock never reached the house: the stop and then the unlock are each sent once', async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    const id = await start(h);
    await h.control('stop');
    h.app.db.query("UPDATE tasks_zone_moments SET result='pending' WHERE session_id=? AND cue IN ('stop','unlock')").run(id);
    expect(await restart(h)).toEqual([{ cue: 'stop', message: '' }, { cue: 'unlock', message: '' }]);
    expect(await restart(h)).toEqual([]);
  });
});

test("C46: an older session's pending lock or unlock is never replayed; only the newest session's", async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    const a = await start(h);
    await buzzerWithOpen(h);
    await unlock(h);
    h.setNow(T0 + 50 * MIN);
    const b = await start(h);
    // The house was slow: A's unlock and B's lock were both still out when the process died.
    h.app.db.query("UPDATE tasks_zone_moments SET result='pending' WHERE (session_id=? AND cue='unlock') OR (session_id=? AND cue='lock')").run(a, b);
    expect(await restart(h)).toEqual([{ cue: 'lock', message: '' }]);
    expect(h.moments(a).find(m => m.cue === 'unlock')!.result).toBe('failed');
    // The other way round: B (newest) is stopped and its unlock is pending; an older pending lock stays dead.
    await h.control('stop');
    h.app.db.query("UPDATE tasks_zone_moments SET result='pending' WHERE (session_id=? AND cue='unlock') OR (session_id=? AND cue='lock')").run(b, a);
    expect(await restart(h)).toEqual([{ cue: 'unlock', message: '' }]);
    expect(h.moments(a).find(m => m.cue === 'lock')!.result).toBe('failed');
  });
});

test('C46: a superseded lock never sends unlock at a restart', async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    await start(h);
    await buzzerWithOpen(h);
    h.setNow(T0 + 50 * MIN);
    await start(h);
    expect(await restart(h)).toEqual([]);
    expect(lockCues(h)).toEqual(['lock', 'lock']);
  });
});

test('C46: a buzzer found late at a restart keeps the lock', async () => {
  await withFile(async path => {
    const h = lockedHouse({ path });
    const id = await start(h);
    await h.advance(T0 + 20 * MIN);
    h.down(); h.setNow(T0 + 45 * MIN); h.up();
    await zoneSettled(h.app.db);
    const v = await h.view();
    expect(v.last).toMatchObject({ id, outcome: 'buzzer' });
    expect(v.lock).toMatchObject({ state: 'locked' });
    expect(h.cues().at(-1)!.variables).toEqual({ cue: 'buzzer', message: '' });
    expect(lockCues(h)).toEqual(['lock']);
  });
});

// ── the lock exports and restores with its session (C3) ──────────────────────

test('C44: the lock columns export and restore through Tasks; an export from before the lock still restores', async () => {
  const h = lockedHouse();
  await start(h);
  await h.control('stop', 'Alex');
  h.setNow(T0 + 5 * MIN);
  await start(h);
  await buzzerWithOpen(h);
  const files = exportTasks(h.app.db);
  const zone = JSON.parse(files.find(f => f.path === ZONE_EXPORT_PATH)!.content!);
  expect(zone.sessions.map((s: any) => s.lock)).toEqual([
    { state: 'lifted', locked_at: new Date(T0).toISOString(), lifted_at: new Date(T0).toISOString(), reason: 'stopped', lifted_by: 'Alex', lifted_label: 'Alex' },
    { state: 'locked', locked_at: new Date(T0 + 5 * MIN).toISOString(), lifted_at: null, reason: null, lifted_by: null, lifted_label: null },
  ]);
  expect(zone.sessions.flatMap((s: any) => s.moments.map((m: any) => m.cue))).toEqual(expect.arrayContaining(['lock', 'unlock']));
  const target = zoneHouse({ clock: false });
  restoreTasks(target.app.db, files, peopleInDb(target.app.db), new TextNormalization());
  expect(exportTasks(target.app.db)).toEqual(files);
  const cols = (db: typeof h.app.db) => db.query('SELECT id,lock_state,locked_at,lock_lifted_at,lock_reason,lock_lifted_by,lock_lifted_label FROM tasks_zone_sessions ORDER BY id').all();
  expect(cols(target.app.db)).toEqual(cols(h.app.db));
  // A session exported before the lock existed carries no lock key and restores unlocked.
  const old = { ...zone, sessions: zone.sessions.map(({ lock: _lock, ...s }: any) => ({ ...s, moments: s.moments.filter((m: any) => m.cue !== 'lock' && m.cue !== 'unlock') })) };
  const older = files.map(f => f.path === ZONE_EXPORT_PATH ? { ...f, content: JSON.stringify(old, null, 2) + '\n' } : f);
  restoreTasks(target.app.db, older, peopleInDb(target.app.db), new TextNormalization());
  expect(target.app.db.query('SELECT lock_state FROM tasks_zone_sessions').all()).toEqual([{ lock_state: null }, { lock_state: null }]);
  // A malformed lock is refused by name.
  const bad = { ...zone, sessions: zone.sessions.map((s: any) => ({ ...s, lock: { ...s.lock, reason: 'because' } })) };
  expect(() => restoreTasks(target.app.db, files.map(f => f.path === ZONE_EXPORT_PATH ? { ...f, content: JSON.stringify(bad) } : f), peopleInDb(target.app.db), new TextNormalization())).toThrow(ZONE_EXPORT_PATH);
});
