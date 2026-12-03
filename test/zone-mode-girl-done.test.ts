/**
 * Zone Mode (Phase 48, C47): a parent marks a girl done in one tap.
 *
 * Alex, 2026-11-02: "eli, eli and maya probably won't login and mark
 * theirs complete" → "Parent taps Done for them". POST
 * /zone-mode/girls/:user_id/done ticks every one of her zones still open in the
 * session (the one running, or the one still holding the house lock after its
 * buzzer) through the ordinary Tasks mark, recorded as by that parent. So
 * everything downstream is the normal path: her finish is announced once, the
 * last girl sweeps a running session, and after a buzzer the last girl lifts
 * the lock with 'all_done' and one unlock. Only a parent reaches it.
 */
import { afterEach, expect, test } from 'bun:test';
import { userId } from '../server/seed.ts';
import { cleanupZone, GIRLS, MIN, T0, zoneHouse } from './fixtures/zone.ts';

afterEach(() => { delete process.env.BURROW_ZONE_MODE_LOCK; cleanupZone(); });

type House = ReturnType<typeof zoneHouse>;
const said = (h: House) => h.cues().map(c => c.variables.cue as string);
const lockCues = (h: House) => said(h).filter(c => c === 'lock' || c === 'unlock');
const start = async (h: House, who = 'Sam') => (await (await h.control('start', who)).json() as any).view.session.id as string;
const donePath = (girl: string) => `/api/m/tasks/zone-mode/girls/${girl}/done`;
/** A parent taps Done beside a girl on her home card. */
async function markDone(h: House, girl: string, who = 'Sam', body?: unknown) {
  const res = await h.call(who, donePath(userId(girl)), 'POST', body);
  await h.advance(h.now());
  return res;
}
const girlOf = (view: any, name: string) => view.session.girls.find((g: any) => g.name === name);
const events = (h: House, girl: string) => h.app.db.query<{ task_id: string; part: string; kind: string; done: number; by_person: string; actor: string }, [string]>(
  'SELECT task_id,part,kind,done,by_person,actor FROM tasks_events WHERE user_id=? ORDER BY rowid').all(userId(girl));
const doneAudit = (h: House) => h.app.db.query<{ target: string | null; meta: string }, []>(
  "SELECT target,meta FROM audit_log WHERE action='tasks.zone.done' ORDER BY id").all().map(a => ({ target: a.target, ...JSON.parse(a.meta) }));

test('C47: running, a parent marks Eli done: every open zone ticked by the parent, her finish announced once, the view shows her finished', async () => {
  const h = zoneHouse();
  const id = await start(h);
  const eli = await h.zones('Eli');
  expect(eli.length).toBeGreaterThan(0);
  h.setNow(T0 + 9 * MIN);
  const res = await markDone(h, 'Eli');
  expect(res.status).toBe(200);
  const body = await res.json() as any;
  expect(body.ok).toBe(true);
  expect(body.view.active).toBe(true);
  const g = girlOf(body.view, 'Eli');
  expect(g).toMatchObject({ finished_at: new Date(T0 + 9 * MIN).toISOString(), open: [], done_count: g.total });
  // Through the ordinary mark path: one mark per open zone, as by Sam.
  const marks = events(h, 'Eli');
  expect(marks.map(e => e.task_id).sort()).toEqual([...eli].sort());
  for (const e of marks) expect(e).toMatchObject({ kind: 'mark', done: 1, part: 'morning', by_person: userId('Sam'), actor: `user:${userId('Sam')}` });
  // Her finish moment, once, in Pat's line.
  const finished = h.cues().filter(c => c.variables.cue === 'finished');
  expect(finished.map(c => c.variables.message)).toEqual(['Eli finished their zones!']);
  expect(h.moments(id).filter(m => m.key === `finish:${userId('Eli')}`).map(m => m.result)).toEqual(['ok']);
  // A second tap answers ok and changes nothing: no mark, no second announcement.
  const again = await markDone(h, 'Eli');
  expect(again.status).toBe(200);
  expect((await again.json() as any).ok).toBe(true);
  expect(events(h, 'Eli').length).toBe(marks.length);
  expect(h.cues().filter(c => c.variables.cue === 'finished').length).toBe(1);
  // The other girls are untouched.
  for (const girl of GIRLS.filter(n => n !== 'Eli')) expect(events(h, girl)).toEqual([]);
  expect(doneAudit(h)).toEqual([
    { target: id, via: 'home', label: 'Sam', for: userId('Eli'), ticked: marks.length, result: 'ok' },
    { target: id, via: 'home', label: 'Sam', for: userId('Eli'), ticked: 0, result: 'ok' },
  ]);
  // Each tick also writes the ordinary mark audit row.
  const markAudits = h.app.db.query<{ n: number }, []>("SELECT count(*) n FROM audit_log WHERE action='tasks.mark'").get()!.n;
  expect(markAudits).toBe(marks.length);
});

test('C47: a girl already finished by her own ticks: Done answers ok, no change, no second announcement; a send-back then Done re-finishes her silently', async () => {
  const h = zoneHouse();
  await start(h);
  await h.finish('Eli');
  const before = events(h, 'Eli').length;
  expect(h.cues().filter(c => c.variables.cue === 'finished').map(c => c.variables.message)).toEqual(['Eli finished their zones!']);
  const res = await markDone(h, 'Eli', 'Alex');
  expect((await res.json() as any).ok).toBe(true);
  expect(events(h, 'Eli').length).toBe(before);
  const eli = await h.zones('Eli');
  await h.sendBack('Eli', eli[0]!);
  expect(girlOf(await h.view(), 'Eli').finished_at).toBeNull();
  const back = await (await markDone(h, 'Eli', 'Alex')).json() as any;
  expect(girlOf(back.view, 'Eli').finished_at).not.toBeNull();
  expect(events(h, 'Eli').at(-1)).toMatchObject({ task_id: eli[0], kind: 'mark', done: 1, by_person: userId('Alex') });
  expect(h.cues().filter(c => c.variables.cue === 'finished').length).toBe(1);
});

test('C47: the last girl marked done by a parent sweeps the running session, her name folded into the one sweep line', async () => {
  const h = zoneHouse();
  const id = await start(h);
  for (const girl of GIRLS.filter(n => n !== 'Eli')) await h.finish(girl);
  h.setNow(T0 + 14 * MIN);
  const body = await (await markDone(h, 'Eli')).json() as any;
  expect(body.ok).toBe(true);
  expect(body.view.active).toBe(false);
  expect(body.view.last).toMatchObject({ id, outcome: 'swept', ended_at: new Date(T0 + 14 * MIN).toISOString() });
  expect(said(h).at(-1)).toBe('sweep');
  expect(h.cues().at(-1)!.variables.message).toBe('Eli finished their zones! Every zone is done. Zone mode is over!');
  expect(h.cues().filter(c => c.variables.cue === 'finished').map(c => c.variables.message)).not.toContain('Eli finished their zones!');
  expect(h.moments(id).find(m => m.key === `finish:${userId('Eli')}`)!.result).toBe('folded');
  expect(said(h).filter(c => c === 'sweep').length).toBe(1);
});

test('C47: after a buzzer, Done on each girl still open lifts the lock with all_done on the last one, unlock sent once, recorded as by the parent', async () => {
  const h = zoneHouse();
  process.env.BURROW_ZONE_MODE_LOCK = 'on';
  const id = await start(h);
  for (const girl of GIRLS.filter(n => n !== 'Eli' && n !== 'Maya')) await h.finish(girl);
  await h.advance(T0 + 31 * MIN);
  let v = await h.view();
  expect(v.active).toBe(false);
  expect(v.last.outcome).toBe('buzzer');
  expect(v.lock.state).toBe('locked');
  expect(v.lock.open.map((o: any) => o.name)).toEqual(['Maya', 'Eli']);
  const buzzerCues = said(h).length;
  h.setNow(T0 + 40 * MIN);
  const maya = await (await markDone(h, 'Maya')).json() as any;
  expect(maya.ok).toBe(true);
  expect(maya.view.lock.state).toBe('locked');
  expect(maya.view.lock.open.map((o: any) => o.name)).toEqual(['Eli']);
  // After its session ended nothing is announced: no finish line, no lock cue yet.
  expect(said(h).length).toBe(buzzerCues);
  h.setNow(T0 + 42 * MIN);
  const eli = await (await markDone(h, 'Eli', 'Alex')).json() as any;
  expect(eli.ok).toBe(true);
  expect(eli.view.lock).toMatchObject({ state: 'lifted', reason: 'all_done', lifted_at: new Date(T0 + 42 * MIN).toISOString(), lifted_by_name: 'Alex', open: [] });
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
  expect(said(h).slice(buzzerCues)).toEqual(['unlock']);
  expect(h.app.db.query<any, [string]>('SELECT lock_state,lock_reason,lock_lifted_by FROM tasks_zone_sessions WHERE id=?').get(id))
    .toEqual({ lock_state: 'lifted', lock_reason: 'all_done', lock_lifted_by: userId('Alex') });
  for (const e of events(h, 'Eli')) expect(e.by_person).toBe(userId('Alex'));
  // The buzzer's roll call is untouched: neither finished inside the session.
  expect(eli.view.last.girls.filter((g: any) => !g.finished_at).map((g: any) => g.name)).toEqual(['Maya', 'Eli']);
  // Nothing is running or locked now: a further Done is refused, and nothing is sent.
  expect(await (await markDone(h, 'Eli')).json()).toEqual({ ok: false, result: 'not_running', message: 'Zone mode is not running.' });
  expect(lockCues(h)).toEqual(['lock', 'unlock']);
});

test('C47: only a parent: a girl, a girl\'s wall session, no wall session, a member token and a parent token without tasks:keeper get 403; nothing is ticked', async () => {
  const h = zoneHouse();
  await start(h);
  await h.call('Sam', `/api/m/tasks/people/${userId('Maya')}/pin`, 'POST', { pin: '1234' });
  const girlWall = (await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '1234' })).json() as any).wall_session;
  expect(typeof girlWall).toBe('string');
  const member = h.token('Maya helper', ['tasks:read', 'tasks:write'], 'Maya');
  const noKeeper = h.token('Sam helper', ['tasks:read', 'tasks:write'], 'Sam');
  const eli = userId('Eli');
  const refused = [
    await h.call('Maya', donePath(eli), 'POST'),
    await h.call('Maya', donePath(userId('Maya')), 'POST'),
    await h.panel(`/zone-mode/girls/${eli}/done`, 'POST', {}, { 'x-burrow-wall-session': girlWall }),
    await h.panel(`/zone-mode/girls/${userId('Maya')}/done`, 'POST', {}, { 'x-burrow-wall-session': girlWall }),
    await h.panel(`/zone-mode/girls/${eli}/done`, 'POST', {}),
    await h.bearer(member, donePath(eli), 'POST'),
    await h.bearer(noKeeper, donePath(eli), 'POST'),
  ];
  expect(refused.length).toBe(7);
  for (const res of refused) expect(res.status).toBe(403);
  for (const girl of GIRLS) expect(events(h, girl)).toEqual([]);
  expect(h.cues().filter(c => c.variables.cue === 'finished')).toEqual([]);
});

test('C47: 400 for someone not in the session or not in the family; not_running when nothing runs or is locked; only via is accepted', async () => {
  const h = zoneHouse();
  expect(await (await markDone(h, 'Eli')).json()).toEqual({ ok: false, result: 'not_running', message: 'Zone mode is not running.' });
  await start(h);
  const notInIt = await markDone(h, 'Alex', 'Sam');
  expect(notInIt.status).toBe(400);
  const nobody = await h.call('Sam', donePath('nobody'), 'POST');
  expect(nobody.status).toBe(400);
  const extra = await markDone(h, 'Eli', 'Sam', { via: 'home', user_id: userId('Maya') });
  expect(extra.status).toBe(400);
  for (const girl of GIRLS) expect(events(h, girl)).toEqual([]);
  const audits = doneAudit(h);
  expect(audits.map(a => a.result)).toEqual(['not_running']);
});

test('C47: a parent wall session and Pat (tasks:keeper) mark done too, recorded as wall and voice, the marks as by the parent', async () => {
  const h = zoneHouse();
  const id = await start(h);
  await h.call('Sam', `/api/m/tasks/people/${userId('Sam')}/pin`, 'POST', { pin: '9876' });
  const parentWall = (await (await h.panel('/open', 'POST', { user_id: userId('Maya'), pin: '9876' })).json() as any).wall_session;
  const res = await h.panel(`/zone-mode/girls/${userId('Maya')}/done`, 'POST', {}, { 'x-burrow-wall-session': parentWall });
  await h.advance(h.now());
  expect(res.status).toBe(200);
  const body = await res.json() as any;
  expect(body.ok).toBe(true);
  expect(girlOf(body.view, 'Maya').finished_at).not.toBeNull();
  for (const e of events(h, 'Maya')) expect(e).toMatchObject({ kind: 'mark', done: 1, by_person: userId('Sam') });
  const pat = h.token('Pat', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Alex');
  const voiced = await h.bearer(pat, donePath(userId('Eli')), 'POST');
  await h.advance(h.now());
  expect(voiced.status).toBe(200);
  expect(girlOf((await voiced.json() as any).view, 'Eli').finished_at).not.toBeNull();
  for (const e of events(h, 'Eli')) expect(e).toMatchObject({ kind: 'mark', done: 1, by_person: userId('Alex') });
  expect(h.cues().filter(c => c.variables.cue === 'finished').map(c => c.variables.message)).toEqual(['Maya finished their zones!', 'Eli finished their zones!']);
  expect(doneAudit(h).map(a => ({ via: a.via, label: a.label, for: a.for, result: a.result, target: a.target }))).toEqual([
    { via: 'wall', label: 'Sam', for: userId('Maya'), result: 'ok', target: id },
    { via: 'voice', label: 'Pat (voice)', for: userId('Eli'), result: 'ok', target: id },
  ]);
});
