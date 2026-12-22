import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BurrowModule, Ctx, PanelApiCtx } from '../../module.ts';
import type { DB } from '../../db.ts';
import type { Actor } from '../../auth.ts';
import { actorPerson, actorRef, boundKeeper, getUser, keeperPerson } from '../../actor.ts';
import { audit } from '../../audit.ts';
import { namePeople } from '../../lib/guests.ts';
import { badRequest, forbidden, HttpError, json, notFound, matchPath } from '../../lib/http.ts';
import { isProvidedHabit } from '../../daily-habits.ts';
import { now, sha256 } from '../../lib/ids.ts';
import { dayOf, shiftDay } from '../calendar/time.ts';
import { validTaskDay } from './rules.ts';
import { assigned, currentPart, definitionOn, occurrenceDefinition, occurrenceVersion, dueFor, editedTask, eventsFor, family, folded, listFor, moveTask, objectBody, person, saveTask, streakFor, taskById, taskParts, tasksIn, todayKey, type Part } from './model.ts';
import type { TaskRule } from '../../../shared/tasks-words.ts';
import { aheadFor, canTickEarly, isAdult } from './ahead.ts';
import { seedTasks } from './seed.ts';
import { openWall, setPin, wallActor } from './pin.ts';
import { readAloud } from './prefs.ts';
import { narrateTask, taskAudio } from './voice.ts';
import { exportTasks, restoreTasks } from './restore.ts';
import { koinVia, paidNet, settleKoin } from './koin.ts';
import { koinRoutes, refuseAgentKoinArchive, refuseAgentKoinEdit, refuseAgentPin } from './koin-routes.ts';
import { koinBoardOf, koinStory } from './koin-wall.ts';
import { askForItem, parentAsks, wallShop } from './koin-shop.ts';
import { earnsKoin } from './koin-pay.ts';
import { startVikunja } from './vikunja/sync.ts';
import { touchVikunja } from './vikunja/touch.ts';
import { atTheWall, inNets } from '../../lib/nets.ts';
import { kidsOff, partaker, takesPart, wallPinOff } from '../../lib/kids.ts';
import { saveZoneSettings, startZoneClock, zoneAfterMark, zoneBriefly, zoneCaller, zoneControl, zoneGirlOpen, zoneNow, zoneSettings, zoneUnlock, zoneView, type ZoneAction, type ZoneCaller, type ZoneControlResponse, type ZoneGirlOpen } from './zone.ts';
const ZONE_ACTIONS: readonly ZoneAction[] = ['start', 'stop', 'restart', 'extend'];

function parent(ctx: Ctx): string {
  if (ctx.actor.kind === 'agent' && !ctx.actor.scopes.includes('tasks:keeper'))
    throw forbidden('this needs the tasks:keeper scope');
  const id = keeperPerson(ctx.db, ctx.actor), live = getUser(ctx.db, id);
  if (!live || live.disabled_at || live.role !== 'admin')
    throw forbidden('that one is for grown-ups');
  return id;
}
/** A parent, or a parent's bound agent carrying tasks:keeper and tasks:write, can work the zone controls. */
function zoneControllable(ctx: Ctx): boolean {
  if (ctx.actor.kind === 'agent' && !ctx.actor.scopes.includes('tasks:write'))
    return false;
  try { parent(ctx); return true; } catch { return false; }
}
function viewer(ctx: Ctx, asked?: unknown): string {
  const id = actorPerson(ctx.actor);
  if (!id)
    throw forbidden('a family person must be bound to this request');
  person(ctx.db, id);
  if (asked !== undefined && asked !== null && asked !== '' && asked !== id) {
    parent(ctx);
    return person(ctx.db, asked);
  }
  return id;
}
function publicTask(task: ReturnType<typeof taskById>) {
  const { worth: _private, ...rest } = task;
  return rest;
}
/**
 * Her list's read at the wall, behind her PIN, says how many things in the shop she can get now (wall beats F9,
 * the shop door on her card: "4 things you can get"), by the shop's own rule (wallShop's `can`). Only for a girl who
 * earns; the login-free board never carries it.
 */
function shopCount(db: DB, user: string): { shop_can_get?: number } {
  return earnsKoin(db, user) ? { shop_can_get: wallShop(db, user).items.filter((item) => item.can).length } : {};
}
// `ahead` (Tomorrow, Later, No date) is an adult's own; a child's answer has never carried it.
function todayPayload(db: DB, user: string, at = Date.now()) { const day = dayOf(at); return { day, current_part: currentPart(at), user_id: user, read_aloud: readAloud(db, user), items: listFor(db, user, day, at), ...(isAdult(db, user) ? { ahead: aheadFor(db, user, day) } : {}) }; }
function keeperPayload(ctx: Ctx) {
  const keeper = parent(ctx);
  // A household with no children (every person an admin, or the kids switch off) opens the Keeper's own list, not a child's.
  const people = namePeople(ctx.db, family(ctx.db), keeper), user = person(ctx.db, ctx.url.searchParams.get('user') || (kidsOff(ctx.db) ? null : people.find(p => p.role === 'member')?.id) || keeper);
  const today = todayKey();
  return { people: people.map(({ id, name, glyph }) => ({ id, name, glyph })), user_id: user, today: todayPayload(ctx.db, user), week: Array.from({ length: 7 }, (_, i) => { const day = shiftDay(today, i); return { day, items: listFor(ctx.db, user, day) }; }), tasks: tasksIn(ctx.db).map(publicTask), read_aloud: readAloud(ctx.db, user), pin_set: !!ctx.db.query('SELECT 1 FROM tasks_pins WHERE user_id=?').get(user) };
}
function familyPayload(ctx: Ctx) {
  const keeper = parent(ctx);
  const at = Date.now(), day = dayOf(at);
  const all = namePeople(ctx.db, family(ctx.db), keeper).map(({ id, name, glyph, role }) => ({
    id, name, glyph, role, items: listFor(ctx.db, id, day, at),
  }));
  // Children always have a card; a grown-up only when something is on their list today. A household with no
  // children lists every grown-up, so there is always a name to tap (and, behind it, "Add a task"). With the
  // kids switch off everyone has a card, in family order.
  const noChildren = !all.some(p => p.role === 'member');
  const listed = kidsOff(ctx.db) ? all : [...all.filter(p => p.role === 'member'), ...all.filter(p => p.role !== 'member' && (noChildren || p.items.length > 0))];
  return { day, current_part: currentPart(at), lists: listed.map(({ id, name, glyph, items }) => {
    type Item = typeof items[number];
    const isZone = (item: Item) => / zone$/i.test(item.name);
    const group = (selected: Item[]) => {
      const groups = new Map<string, { id: string; name: string; picture: string; parts: { part: Part; state: Item['state'] }[] }>();
      // listFor prioritises open/current parts; restore chronological order within a task.
      for (const part of ['morning', 'afternoon', 'evening', 'anytime'] as const) {
        for (const item of selected.filter(item => item.part === part)) {
          let row = groups.get(item.id);
          if (!row) { row = { id: item.id, name: item.name, picture: item.picture, parts: [] }; groups.set(item.id, row); }
          row.parts.push({ part, state: item.state });
        }
      }
      return [...groups.values()];
    };
    return {
      id, name, glyph, done: items.filter(item => item.done).length, total: items.length,
      habits: group(items.filter(item => item.habit)).map(task => {
        const item = items.find(item => item.id === task.id)!;
        // A habit another module keeps carries where it lives; a parent opens it there, never in the task editor.
        return { ...task, streak: 'streak' in item ? item.streak ?? 0 : 0, href: item.href };
      }),
      zones: group(items.filter(isZone)),
      open: items.filter(item => !item.done && !item.habit && !isZone(item)).map(item => ({ id: item.id, name: item.name, picture: item.picture, part: item.part, sent_back: item.state === 'sent_back' })),
    };
  }) };
}
function recordPayload(ctx: Ctx) {
  parent(ctx);
  const user = person(ctx.db, ctx.url.searchParams.get('user'));
  const days = Array.from({ length: 14 }, (_, i) => shiftDay(todayKey(), i - 13));
  const tasks = tasksIn(ctx.db).map(task => {
    const cells = days.map(day => {
      const version = occurrenceDefinition(ctx.db, task, user, day);
      if (!version || !dueFor(ctx.db, version, user, day))
        return { day, state: 'not_due' as const, parts: [] };
      const parts = taskParts(version).map(part => ({ part, ...folded(version, eventsFor(ctx.db, version, user, day, part)) }));
      const pardon = ctx.db.query<{
        by_person: string;
        at: string;
      }, [
        string,
        string,
        string
      ]>('SELECT by_person,at FROM tasks_pardons WHERE task_id=? AND user_id=? AND day=?').get(task.id, user, day);
      return { day, state: pardon ? 'pardoned' as const : parts.every(p => p.done) ? 'done' as const : parts.some(p => p.sent_back) ? 'sent_back' as const : 'not_done' as const, parts, pardon: pardon ?? null };
    });
    return { id: task.id, name: task.name, picture: task.picture, habit: task.habit, streak: task.habit ? streakFor(ctx.db, task, user, todayKey()) : null, cells };
  }).filter(task => task.cells.some(c => c.state !== 'not_due'));
  return { user_id: user, days, tasks };
}
/**
 * A habit another module keeps (the Remembrall task) ticks itself when its work is done: no tap,
 * PIN, agent or voice may tick, untick, step, send back or pardon it (ISC-94, ISC-112).
 */
function refuseProvided(id: unknown): void {
  if (isProvidedHabit(id))
    throw new HttpError(409, 'this one ticks itself when its work is done', 'ticks_itself');
}
function markTarget(ctx: Ctx, b: Record<string, unknown>, allowPast = false, early = false) {
  refuseProvided(b.task_id);
  const user = viewer(ctx, b.user_id), day = b.day ?? todayKey();
  if (!validTaskDay(day) || day > todayKey() || (!allowPast && day !== todayKey()) || (allowPast && day < shiftDay(todayKey(), -13)))
    throw badRequest(allowPast ? 'choose a day in the two-week record' : 'tick today only');
  const current = taskById(ctx.db, String(b.task_id));
  if(current.archived_at&&!allowPast)throw badRequest('that task is archived');
  if(!allowPast&&!assigned(current,user,day))throw badRequest('that task is not on their list today');
  const occurrence=occurrenceVersion(ctx.db,current,user,day,allowPast),task=occurrence?.task,part=b.part??'anytime';
  if (!task)
    throw badRequest('that task is not on their list that day');
  // A send-back also reaches a part that was paid Burrow Koin under an earlier shape of
  // the task, so that earn can always be taken back (ISC-149).
  const paidPart = allowPast && typeof part === 'string' && paidNet(ctx.db, task.id, user, day, part as Part) > 0;
  if (!(taskParts(task).includes(part as Part) || paidPart) || !(dueFor(ctx.db, task, user, day) || (early && canTickEarly(ctx.db, task, user, day))))
    throw badRequest('that task is not on their list today');
  const by = actorPerson(ctx.actor)!;
  if (b.step_id !== undefined && !task.steps.some(s => s.id === b.step_id))
    throw badRequest('choose a task step');
  return { task, version_seq:occurrence!.seq, user, day, part: part as Part, by };
}
function mark(ctx: Ctx, b: Record<string, unknown>, kind: 'mark' | 'step' | 'send_back') {
  if (kind === 'send_back')
    parent(ctx);
  const { task, version_seq, user, day, part, by } = markTarget(ctx, b, kind === 'send_back', kind === 'mark');
  if (kind === 'step' && typeof b.step_id !== 'string')
    throw badRequest('choose a task step');
  if (kind !== 'send_back' && typeof b.done !== 'boolean')
    throw badRequest('done must be true or false');
  if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 240))
    throw badRequest('keep the note under 240 characters');
  const event = Number(ctx.db.query('INSERT INTO tasks_events(task_id,version_seq,user_id,day,part,kind,step_id,done,note,by_person,actor,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(task.id,version_seq, user, day, part, kind, typeof b.step_id === 'string' ? b.step_id : null, kind === 'send_back' ? 0 : Number(b.done), kind === 'send_back' && typeof b.note === 'string' ? b.note : null, by, actorRef(ctx.actor), now()).lastInsertRowid);
  // Burrow Koin rides the tick, in the same transaction (ISC-77): earned once, taken back exactly.
  settleKoin(ctx.db, { task, user, day, part, eventSeq: event, by, actor: actorRef(ctx.actor), via: koinVia(ctx) });
  touchVikunja(ctx.db, task.id);
  return { user, task_id: task.id, ...todayPayload(ctx.db, user) };
}
/**
 * A parent's Done beside a girl (C47; the API and the wall behind a parent
 * wall session): every zone of hers still open in the session, ticked in one
 * transaction through the same `mark` a girl's own tick uses, as by that
 * parent, each with its ordinary `tasks.mark` audit row; then the same
 * `zoneAfterMark`, so her finish, the sweep and the lock lifting follow as
 * from her own ticks. Nothing open answers ok with no change. The route
 * handler writes the `tasks.zone.done` row itself (ISC-122).
 */
function zoneGirlTick(ctx: Ctx, girl: string): ZoneGirlOpen {
  const result = ctx.db.transaction(() => {
    parent(ctx);
    const target = zoneGirlOpen(ctx.db, girl);
    if (!target.ok) return target;
    for (const item of target.open) {
      const marked = mark(ctx, { task_id: item.task_id, user_id: girl, day: target.day, part: item.part, done: true }, 'mark');
      audit(ctx.db, ctx.actor, 'tasks.mark', marked.task_id, { for: marked.user, day: target.day, part: item.part });
    }
    return target;
  }).immediate();
  if (result.ok && result.open.length)
    zoneAfterMark(ctx.db, ctx.actor);
  return result;
}
const zoneDoneMeta = (caller: ZoneCaller, girl: string, result: ZoneGirlOpen) =>
  ({ via: caller.via, label: caller.label, for: girl, ticked: result.ok ? result.open.length : 0, result: result.ok ? 'ok' : result.result });
async function zoneDoneAnswer(db: DB, result: ZoneGirlOpen): Promise<ZoneControlResponse> {
  if (!result.ok)
    return result;
  await zoneBriefly(db);
  return { ok: true, view: zoneView(db, true) };
}
const routes: BurrowModule['routes'] = [
  { method: 'GET', path: '/today', scope: 'tasks:read', handler: ctx => todayPayload(ctx.db, viewer(ctx, ctx.url.searchParams.get('user'))) },
  { method: 'GET', path: '/keeper', scope: 'tasks:read', admin: true, handler: keeperPayload },
  // Her own Burrow Koin page (ISC-87): herself, or a parent asking for her; behind her PIN at the wall the proxy pins it to her list.
  { method: 'GET', path: '/koin', scope: 'tasks:read', handler: ctx => {
      const before = ctx.url.searchParams.get('before');
      if (before !== null && !/^[1-9][0-9]{0,15}$/.test(before)) throw badRequest('before is a row number');
      return koinStory(ctx.db, viewer(ctx, ctx.url.searchParams.get('user')), before === null ? null : Number(before));
    } },
  { method: 'GET', path: '/family', scope: 'tasks:read', admin: true, handler: familyPayload },
  { method: 'GET', path: '/record', scope: 'tasks:read', admin: true, handler: recordPayload },
  { method: 'POST', path: '/tasks', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const b = objectBody(await ctx.body());
      return ctx.db.transaction(() => { parent(ctx); const task = editedTask(ctx.db, b); refuseAgentKoinEdit(ctx, b, null, task); saveTask(ctx.db, task); audit(ctx.db, ctx.actor, 'tasks.add', task.id, {}); return publicTask(task); }).immediate();
    } },
  { method: 'PATCH', path: '/tasks/:id', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const b = objectBody(await ctx.body());
      return ctx.db.transaction(() => { parent(ctx); const old = taskById(ctx.db, ctx.params.id!), task = editedTask(ctx.db, b, old); refuseAgentKoinEdit(ctx, b, old, task); saveTask(ctx.db, task); audit(ctx.db, ctx.actor, 'tasks.edit', task.id, {}); return publicTask(task); }).immediate();
    } },
  { method: 'POST', path: '/tasks/:id/assign', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const b = objectBody(await ctx.body());
      if (Object.keys(b).some(k => !['who', 'mode', 'start_person'].includes(k)))
        throw badRequest('choose who does it');
      return ctx.db.transaction(() => { parent(ctx); const old = taskById(ctx.db, ctx.params.id!), task = editedTask(ctx.db, b, old); refuseAgentKoinEdit(ctx, b, old, task); saveTask(ctx.db, task); audit(ctx.db, ctx.actor, 'tasks.assign', task.id, {}); return publicTask(task); }).immediate();
    } },
  // Today, Tomorrow, Pick a date or No date for a one-time task, from the Tasks page's groups.
  { method: 'POST', path: '/tasks/:id/when', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const b = objectBody(await ctx.body());
      if (Object.keys(b).some(k => k !== 'date') || (b.date !== null && (!validTaskDay(b.date) || b.date < todayKey())))
        throw badRequest('choose today, a later date or no date');
      const rule: TaskRule = b.date === null ? { freq: 'once', someday: true } : { freq: 'once', date: b.date };
      const user = viewer(ctx);
      return ctx.db.transaction(() => { parent(ctx); const old = taskById(ctx.db, ctx.params.id!);
        if (old.archived_at || old.rule.freq !== 'once') throw badRequest('only an open one-time task can move to another day');
        const task = moveTask(ctx.db, old, rule, user, actorRef(ctx.actor)); refuseAgentKoinEdit(ctx, { rule }, old, task); audit(ctx.db, ctx.actor, 'tasks.when', task.id, { date: b.date }); return todayPayload(ctx.db, user); }).immediate();
    } },
  { method: 'POST', path: '/tasks/:id/archive', scope: 'tasks:write', admin: true, handler: ctx => {
      parent(ctx);
      return ctx.db.transaction(() => { parent(ctx); const old = taskById(ctx.db, ctx.params.id!); refuseAgentKoinArchive(ctx, old); const task = { ...old, archived_at: now() }; saveTask(ctx.db, task); audit(ctx.db, ctx.actor, 'tasks.archive', task.id, {}); return { ok: true }; }).immediate();
    } },
  ...(['mark', 'step', 'send_back'] as const).map(kind => ({ method: 'POST' as const, path: kind === 'mark' ? '/marks' : kind === 'step' ? '/steps' : '/send-backs', scope: 'tasks:write', ...(kind === 'send_back' ? { admin: true } : {}), handler: async (ctx: Ctx) => {
      const b = objectBody(await ctx.body());
      const marked = ctx.db.transaction(() => { const result = mark(ctx, b, kind); audit(ctx.db, ctx.actor, `tasks.${kind}`, result.task_id, { for: result.user, day: b.day ?? todayKey(), part: b.part ?? 'anytime' }); return result; }).immediate();
      // A running Zone Mode hears every check: a finish, an un-finish, or the sweep.
      zoneAfterMark(ctx.db, ctx.actor);
      return marked;
    } })),
  // ── Zone Mode (Phase 48) ──
  { method: 'GET', path: '/zone-mode', scope: 'tasks:read', handler: ctx => { viewer(ctx); return zoneView(ctx.db, zoneControllable(ctx)); } },
  ...ZONE_ACTIONS.map(action => ({ method: 'POST' as const, path: `/zone-mode/${action}`, scope: 'tasks:write', admin: true, handler: async (ctx: Ctx) => {
      const by = parent(ctx), b = objectBody(await ctx.body({ optional: true }));
      if (Object.keys(b).some(k => k !== 'via'))
        throw badRequest('the only zone mode choice is via');
      const caller = zoneCaller(ctx.actor, by, getUser(ctx.db, by)!.name, b.via);
      const result = zoneControl(ctx.db, action, caller);
      audit(ctx.db, ctx.actor, `tasks.zone.${action}`, result.ok ? result.session_id : null, { via: caller.via, label: caller.label, result: result.ok ? 'ok' : result.result });
      if (!result.ok)
        return result;
      await zoneBriefly(ctx.db);
      return { ok: true, view: zoneView(ctx.db, true) };
    } })),
  // The house lock (F6): a parent lifts it, the same parent-only rules and audit as the four controls.
  { method: 'POST', path: '/zone-mode/unlock', scope: 'tasks:write', admin: true, handler: async (ctx: Ctx) => {
      const by = parent(ctx), b = objectBody(await ctx.body({ optional: true }));
      if (Object.keys(b).some(k => k !== 'via'))
        throw badRequest('the only zone mode choice is via');
      const caller = zoneCaller(ctx.actor, by, getUser(ctx.db, by)!.name, b.via);
      const result = zoneUnlock(ctx.db, caller);
      audit(ctx.db, ctx.actor, 'tasks.zone.unlock', result.ok ? result.session_id : null, { via: caller.via, label: caller.label, result: result.ok ? 'ok' : result.result });
      if (!result.ok)
        return result;
      await zoneBriefly(ctx.db);
      return { ok: true, view: zoneView(ctx.db, true) };
    } },
  // A parent marks a girl done (C47): the same parent-only rules, via and audit as the controls.
  { method: 'POST', path: '/zone-mode/girls/:user_id/done', scope: 'tasks:write', admin: true, handler: async (ctx: Ctx) => {
      const by = parent(ctx), b = objectBody(await ctx.body({ optional: true }));
      if (Object.keys(b).some(k => k !== 'via'))
        throw badRequest('the only zone mode choice is via');
      const girl = person(ctx.db, ctx.params.user_id), caller = zoneCaller(ctx.actor, by, getUser(ctx.db, by)!.name, b.via);
      const result = zoneGirlTick(ctx, girl);
      audit(ctx.db, ctx.actor, 'tasks.zone.done', result.ok ? result.session_id : null, zoneDoneMeta(caller, girl, result));
      return zoneDoneAnswer(ctx.db, result);
    } },
  { method: 'GET', path: '/zone-mode/settings', scope: 'tasks:read', admin: true, handler: ctx => { parent(ctx); return zoneSettings(ctx.db); } },
  { method: 'PATCH', path: '/zone-mode/settings', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const b = objectBody(await ctx.body());
      return ctx.db.transaction(() => { parent(ctx); const saved = saveZoneSettings(ctx.db, b, zoneNow(ctx.db)); audit(ctx.db, ctx.actor, 'tasks.zone.settings', null, { via: ctx.actor.kind === 'agent' ? 'agent' : 'home', fields: Object.keys(b).sort() }); return saved; }).immediate();
    } },
  { method: 'POST', path: '/pardons', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      const by = parent(ctx), b = objectBody(await ctx.body());
      refuseProvided(b.task_id);
      const user = person(ctx.db, b.user_id), day = b.day;
      if (!validTaskDay(day) || day > todayKey())
        throw badRequest('choose a due day through today');
      const task = taskById(ctx.db, String(b.task_id)), version = occurrenceDefinition(ctx.db, task, user, day);
      if (!version || !dueFor(ctx.db, version, user, day))
        throw badRequest('choose one of their due days');
      return ctx.db.transaction(() => { parent(ctx); ctx.db.query('INSERT OR IGNORE INTO tasks_pardons(task_id,user_id,day,by_person,at) VALUES (?,?,?,?,?)').run(task.id, user, day, by, now()); audit(ctx.db, ctx.actor, 'tasks.pardon', task.id, { for: user, day }); return { ok: true }; }).immediate();
    } },
  { method: 'DELETE', path: '/pardons', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const b = objectBody(await ctx.body()), user = person(ctx.db, b.user_id);
      if (!validTaskDay(b.day) || b.day > todayKey())
        throw badRequest('choose a past day');
      return ctx.db.transaction(() => { parent(ctx); ctx.db.query('DELETE FROM tasks_pardons WHERE task_id=? AND user_id=? AND day=?').run(String(b.task_id), user, b.day as string); audit(ctx.db, ctx.actor, 'tasks.pardon.undo', String(b.task_id), { for: user, day: b.day }); return { ok: true }; }).immediate();
    } },
  { method: 'POST', path: '/people/:id/pin', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      // A PIN opens a girl's list and her shop: no agent token sets one (ISC-147). A parent's PIN at the wall still does (ISC-134).
      refuseAgentPin(ctx);
      const b = objectBody(await ctx.body());
      await setPin(ctx.db, ctx.params.id!, b.pin, () => parent(ctx));
      audit(ctx.db, ctx.actor, 'tasks.pin.set', ctx.params.id!, {});
      return { ok: true };
    } },
  { method: 'PATCH', path: '/people/:id', scope: 'tasks:write', admin: true, handler: async (ctx) => {
      parent(ctx);
      const user = person(ctx.db, ctx.params.id), b = objectBody(await ctx.body());
      if (typeof b.read_aloud !== 'boolean' || Object.keys(b).length !== 1)
        throw badRequest('set read_aloud to true or false');
      return ctx.db.transaction(() => { parent(ctx); ctx.db.query('INSERT INTO tasks_people(user_id,read_aloud) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET read_aloud=excluded.read_aloud').run(user, Number(b.read_aloud)); audit(ctx.db, ctx.actor, 'tasks.preference', user, {}); return { ok: true }; }).immediate();
    } },
  { method: 'POST', path: '/tasks/:id/narration', scope: 'tasks:read', handler: async (ctx) => {
      const user = viewer(ctx, ctx.url.searchParams.get('user')), task = taskById(ctx.db, ctx.params.id!);
      if (task.archived_at || !readAloud(ctx.db, user) || !dueFor(ctx.db, task, user, todayKey()))
        throw forbidden('read aloud is not on for this list');
      const result = await narrateTask(ctx.db, task.id,user);
      audit(ctx.db, ctx.actor, 'tasks.narration', task.id, {});
      return result.payload;
    } },
  { method: 'GET', path: '/tasks/:id/audio', scope: 'tasks:read', handler: ctx => {
      const user = viewer(ctx, ctx.url.searchParams.get('user')), task = taskById(ctx.db, ctx.params.id!);
      if (task.archived_at || !readAloud(ctx.db, user) || !dueFor(ctx.db, task, user, todayKey()))
        throw forbidden('read aloud is not on for this list');
      return taskAudio(ctx.db, task.id,user);
    } },
];
// `kids: 'off'` tells a wall nobody is signed in at that the kids switch is off, and `keeper` marks whose PIN works
// Zone Mode's controls there; with kids on the answer is as it was.
// Each list carries her Burrow Koin for the home board (koin-wall.ts): her balance and her newest row only when it is an earn.
function board(db: DB, at = Date.now()) { const day = dayOf(at), onBoard = takesPart(db), off = kidsOff(db); return { day, current_part: currentPart(at), lists: namePeople(db, family(db), null).filter(onBoard).map(({ id, name, glyph, role }) => ({ id, name, glyph, items: listFor(db, id, day, at, true), koin: koinBoardOf(db, id), ...(off && role === 'admin' ? { keeper: true as const } : {}) })), ...(off ? { kids: 'off' as const } : {}) }; }
async function panelApi(ctx: PanelApiCtx): Promise<Response | null> {
  if (ctx.method === 'GET' && ctx.subPath === '/today')
    return json(board(ctx.db));
  if (ctx.method === 'POST' && ctx.subPath === '/open') {
    const b = objectBody(await ctx.body());
    const opened = await openWall(ctx.db, person(ctx.db, b.user_id), b.pin);
    audit(ctx.db, { kind: 'anon', scopes: [] }, 'tasks.wall.open', String(b.user_id), { state: opened.state });
    return json(opened);
  }
  // A tick or a reset with no PIN, while the house has the PIN switched off (house setting `pin`, kids off).
  // Only straight from the wall's own networks (no proxy, even a trusted one), only whole tasks, only today, only on the list of the person named: the
  // tick counts as theirs, and the audit row says that nobody proved who tapped.
  if (ctx.method === 'POST' && ctx.subPath === '/tick') {
    if (!atTheWall(ctx.req, ctx.ip)) throw notFound();
    const b = objectBody(await ctx.body());
    if (Object.keys(b).some(k => !['task_id', 'user_id', 'day', 'part', 'done'].includes(k)) || typeof b.task_id !== 'string' || typeof b.user_id !== 'string' || typeof b.day !== 'string' || typeof b.part !== 'string')
      throw badRequest('send the task, whose it is, the day, the part and done');
    const tick = { task_id: b.task_id, user_id: b.user_id, day: b.day, part: b.part, done: b.done };
    const owner = ctx.db.transaction((): Actor => {
      if (!wallPinOff(ctx.db)) throw forbidden('open your list with your PIN');
      if (!partaker(ctx.db, tick.user_id)) throw badRequest('choose someone with a list on the wall');
      const actor: Actor = { kind: 'user', user: getUser(ctx.db, tick.user_id)!, scopes: [] };
      const asOwner: Ctx = { db: ctx.db, actor, req: ctx.req, url: new URL(ctx.req.url), ip: ctx.ip, params: {}, body: async <T>() => tick as T };
      const marked = mark(asOwner, tick, 'mark');
      audit(ctx.db, { kind: 'anon', scopes: [] }, 'tasks.mark', marked.task_id, { for: marked.user, day: tick.day, part: tick.part, done: tick.done, via: 'wall', pin: 'off' });
      return actor;
    }).immediate();
    // A running Zone Mode hears this tick as it hears every other.
    zoneAfterMark(ctx.db, owner);
    return json(board(ctx.db));
  }
  // Zone Mode on the wall: anyone at the wall sees the scoreboard; only a
  // PARENT wall session works the four controls, recorded as via 'wall'.
  const zone = /^\/zone-mode(?:\/(start|stop|restart|extend|unlock))?$/.exec(ctx.subPath);
  if (zone && ctx.method === 'GET' && !zone[1]) {
    let parentHere = false;
    if (ctx.req.headers.get('x-burrow-wall-session')) {
      try { parentHere = wallActor(ctx.db, ctx.req).parent; } catch { parentHere = false; }
    }
    return json(zoneView(ctx.db, parentHere));
  }
  if (zone && ctx.method === 'POST' && zone[1]) {
    const action = zone[1] as ZoneAction | 'unlock', wall = wallActor(ctx.db, ctx.req);
    if (!wall.parent || wall.actor.kind !== 'user' || wall.actor.user.role !== 'admin')
      throw forbidden(kidsOff(ctx.db) ? 'a Keeper opens zone mode on the wall' : 'a parent opens zone mode on the wall');
    const caller = zoneCaller(wall.actor, wall.actor.user.id, wall.actor.user.name, undefined, true);
    const result = action === 'unlock' ? zoneUnlock(ctx.db, caller) : zoneControl(ctx.db, action, caller);
    audit(ctx.db, wall.actor, `tasks.zone.${action}`, result.ok ? result.session_id : null, { via: 'wall', label: caller.label, result: result.ok ? 'ok' : result.result });
    if (!result.ok)
      return json(result);
    await zoneBriefly(ctx.db);
    return json({ ok: true, view: zoneView(ctx.db, true) });
  }
  // A parent wall session marks a girl done (C47), recorded as via 'wall'.
  const girlDone = /^\/zone-mode\/girls\/([^/]+)\/done$/.exec(ctx.subPath);
  if (girlDone && ctx.method === 'POST') {
    const wall = wallActor(ctx.db, ctx.req);
    if (!wall.parent || wall.actor.kind !== 'user' || wall.actor.user.role !== 'admin')
      throw forbidden(kidsOff(ctx.db) ? 'a Keeper opens zone mode on the wall' : 'a parent opens zone mode on the wall');
    const b = objectBody(await ctx.body({ optional: true }));
    if (Object.keys(b).length)
      throw badRequest('a child is marked done with no other choice');
    const girl = person(ctx.db, decodeURIComponent(girlDone[1]!));
    const caller = zoneCaller(wall.actor, wall.actor.user.id, wall.actor.user.name, undefined, true);
    const wallCtx: Ctx = { db: ctx.db, actor: wall.actor, req: ctx.req, url: new URL(ctx.req.url), ip: ctx.ip, params: { user_id: girl }, body: async <T>() => ({}) as T };
    const result = zoneGirlTick(wallCtx, girl);
    audit(ctx.db, wall.actor, 'tasks.zone.done', result.ok ? result.session_id : null, zoneDoneMeta(caller, girl, result));
    return json(await zoneDoneAnswer(ctx.db, result));
  }
  // Burrow Koin's shop behind her PIN (release G4). Asking is the one wall write: it answers only the
  // wall's own networks (BURROW_WALL_NETS, refused while unset; app.ts has already refused the public
  // door), and only her own PIN asks, never a parent's PIN opening her list.
  if (ctx.subPath === '/koin/requests' && ctx.method === 'POST') {
    if (!inNets(ctx.ip, process.env.BURROW_WALL_NETS)) throw notFound();
    const wall = wallActor(ctx.db, ctx.req);
    // With the kids switch off a Keeper has a list and Koin too, and opens it with their own PIN.
    const ownPin = (w: typeof wall) => w.actor.kind === 'user' && w.actor.user.id === w.user && (!w.parent || kidsOff(ctx.db));
    if (!ownPin(wall)) throw forbidden('they ask with their own PIN');
    const b = objectBody(await ctx.body());
    // The ask carries the price she saw, so a price changed under her tap is never held (koin-shop.ts).
    // It carries the name she saw as well, so a thing renamed under her tap at the same price is never held either.
    if (Object.keys(b).some(k => k !== 'item_id' && k !== 'request_key' && k !== 'price' && k !== 'name') || typeof b.item_id !== 'string' || typeof b.request_key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(b.request_key)
      || typeof b.price !== 'number' || !Number.isInteger(b.price) || b.price < 1 || (b.name !== undefined && typeof b.name !== 'string'))
      throw badRequest('send the item, the price you saw and a key for this request');
    const asked = { user: wall.user, item_id: b.item_id, key: b.request_key, price: b.price, name: b.name as string | undefined, actor: actorRef(wall.actor) };
    return json(ctx.db.transaction(() => {
      const fresh = wallActor(ctx.db, ctx.req);
      if (!ownPin(fresh) || fresh.user !== wall.user) throw forbidden('they ask with their own PIN');
      const answer = askForItem(ctx.db, asked);
      audit(ctx.db, wall.actor, 'tasks.koin.request', wall.user, { for: wall.user, item: asked.item_id, ...('seq' in answer ? { seq: answer.seq } : {}), result: answer.state });
      return { ...answer, shop: wallShop(ctx.db, wall.user) };
    }).immediate());
  }
  if (ctx.subPath === '/koin/shop' && ctx.method === 'GET') {
    const wall = wallActor(ctx.db, ctx.req);
    return json({ ...wallShop(ctx.db, wall.user), ...(kidsOff(ctx.db) ? { own: wall.actor.kind === 'user' && wall.actor.user.id === wall.user } : {}) });
  }
  const known = ctx.subPath === '/list' || ctx.subPath === '/touch' || ctx.subPath === '/close' || routes.some(r => r.method === ctx.method && matchPath(r.path, ctx.subPath));
  if (!known)
    return null;
  let wall = wallActor(ctx.db, ctx.req);
  if (ctx.method === 'GET' && ctx.subPath === '/list')
    return json({ ...todayPayload(ctx.db, wall.user), parent: wall.parent, ...shopCount(ctx.db, wall.user) });
  if (ctx.method === 'POST' && ctx.subPath === '/touch') {
    // A transient keepalive carries no family decision to audit.
    return json({ expires_in: 60 });
  }
  if (ctx.method === 'DELETE' && ctx.subPath === '/close') {
    ctx.db.query('DELETE FROM tasks_wall_sessions WHERE token_hash=?').run(sha256(ctx.req.headers.get('x-burrow-wall-session')!));
    audit(ctx.db, wall.actor, 'tasks.wall.close', wall.user, {});
    return json({ ok: true });
  }
  const route = routes.find(r => r.method === ctx.method && matchPath(r.path, ctx.subPath));
  if (!route)
    throw notFound();
  if (route.admin && !wall.parent)
    throw forbidden('a parent opens the editing page');
  const bodyless=route.path==='/tasks/:id/archive'||route.path==='/tasks/:id/narration';
  const b = ctx.method === 'GET' ? {} : objectBody(await ctx.body({optional:bodyless}));
  wall = wallActor(ctx.db, ctx.req);
  if (!wall.parent && typeof b.user_id === 'string' && b.user_id !== wall.user)
    throw forbidden('tick your own list');
  if (!wall.parent && !['/marks', '/steps'].includes(ctx.subPath) && ctx.method !== 'GET' && !ctx.subPath.endsWith('/narration'))
    throw forbidden('open your own list');
  const url = new URL(ctx.req.url);
  if (!wall.parent || ctx.subPath.endsWith('/narration') || ctx.subPath.endsWith('/audio'))
    url.searchParams.set('user', wall.user);
  // PIN-opened identity is the actor; the handler owns the ordinary audit row.
  const result = await route.handler({ db: ctx.db, actor: wall.actor, req: ctx.req, url, ip: ctx.ip, params: matchPath(route.path, ctx.subPath)!, body: async <T>() => ({ ...b, ...(!wall.parent ? { user_id: wall.user } : {}) }) as T });
  if (result instanceof Response)
    return result;
  if (ctx.subPath.endsWith('/narration') && result && typeof result === 'object' && 'audio' in result)
    return json({ ...result, audio: String(result.audio).replace('/api/m/tasks/', '/api/panel/m/tasks/') });
  return json(result);
}
export const tasks: BurrowModule = { id: 'tasks', title: 'Tasks', nav: { label: 'Tasks', glyph: '✅', href: '/tasks', order: 72 }, migrations: [{ name: 'tasks/001_schema.sql', sql: readFileSync(join(import.meta.dir, 'schema.sql'), 'utf8'), afterSchema: db=>{
  // Core 006 owns grants. Legacy rehearsals apply module table SQL before
  // that core migration, so retire its obsolete grants only after the schema.
  db.query("DELETE FROM module_grants WHERE module_id='chores'").run();
  seedTasks(db);
} }, { name: 'tasks/002_zone_mode.sql', sql: readFileSync(join(import.meta.dir, 'zone-schema.sql'), 'utf8') }, { name: 'tasks/003_zone_lock.sql', sql: readFileSync(join(import.meta.dir, 'zone-lock-schema.sql'), 'utf8') },
  // Burrow Koin (wall beats F9): the name held for it in server/modules/reserved-migrations.ts.
  { name: 'tasks/005_koin.sql', sql: readFileSync(join(import.meta.dir, 'koin-schema.sql'), 'utf8') },
  // Each adult's own Vikunja connection (vikunja/connection.ts).
  { name: 'tasks/006_vikunja.sql', sql: readFileSync(join(import.meta.dir, 'vikunja', 'schema.sql'), 'utf8') },
  // Which task here is which task there (vikunja/links.ts).
  { name: 'tasks/007_vikunja_links.sql', sql: readFileSync(join(import.meta.dir, 'vikunja', 'links-schema.sql'), 'utf8') }],
  // Burrow Koin's phone routes are served beside these but are not in `routes`, the list the wall's
  // proxy above searches, so none of them answers through /api/panel (koin-routes.ts, lock 1).
  routes: [...routes, ...koinRoutes], widget: ({ db, userId, today }) => {
    const base = todayPayload(db, userId, today.getTime());
    const u = getUser(db, userId);
    const isParent = !!u && !u.disabled_at && u.role === 'admin';
    return isParent ? { ...base, koin_asks_waiting: parentAsks(db, today.getTime(), kidsOff(db) ? userId : null).waiting.length } : base;
  }, panel: ({ db, today }) => board(db, today.getTime()), panelApi, exportContent: exportTasks, restore: restoreTasks,
  // Zone Mode's clock, rebuilt from the database (C15). Unref'd: it never holds the process open.
  // Then the Vikunja sync, for the adults who connected theirs (vikunja/sync.ts); its timer never does either.
  start: (db: DB) => { startZoneClock(db); startVikunja(db); } };
export type { ZoneModeView, ZoneSettings, ZoneControlResponse } from './zone.ts';
export type TasksKeeperPayload = ReturnType<typeof keeperPayload>;
export type TasksFamilyPayload = ReturnType<typeof familyPayload>;
export type TasksRecordPayload = ReturnType<typeof recordPayload>;
export type SavedTask = ReturnType<typeof publicTask>;
