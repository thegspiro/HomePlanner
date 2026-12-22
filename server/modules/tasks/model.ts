import type { DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { rid } from '../../lib/ids.ts';
import { dayOf, shiftDay, instantOf } from '../calendar/time.ts';
import { parseRule, validateRule, ruleWords, ruleSignature, type TaskRule } from '../../../shared/tasks-words.ts';
import { pictureFor, taskPictureToStore } from '../../../shared/tasks-pictures.ts';
import { isDue, dueDayCount } from './rules.ts';
import { turnFor } from './turns.ts';
import { providedHabits } from '../../daily-habits.ts';
import { vikunjaLabels } from './vikunja/labels.ts';
import { touchVikunja } from './vikunja/touch.ts';
import { listedPays, partsKoin, validPay } from './koin-pay.ts';
export const PARTS = ['morning', 'afternoon', 'evening'] as const;
export type Part = typeof PARTS[number] | 'anytime';
export type Step = {
  id: string;
  name: string;
};
export type Task = {
  id: string;
  name: string;
  picture: string;
  parts: number;
  rule: TaskRule;
  anchor: string;
  mode: 'each' | 'turns';
  who: string[];
  steps: Step[];
  habit: boolean;
  worth: number | null;
  turn_anchor: string;
  turn_offset: number;
  archived_at: string | null;
  created_at: string;
};
type Row = Omit<Task, 'rule' | 'who' | 'steps' | 'habit'> & {
  rule: string;
  who: string;
  steps: string;
  habit: number;
};
export type Event = {
  seq: number;
  version_seq: number;
  task_id: string;
  user_id: string;
  day: string;
  part: Part;
  kind: 'mark' | 'step' | 'send_back';
  step_id: string | null;
  done: number;
  note: string | null;
  by_person: string;
  actor: string;
  at: string;
};
export const todayKey = () => dayOf(Date.now());
export const taskParts = (task: Task): Part[] => task.parts ? PARTS.filter((_, i) => task.parts & (1 << i)) : ['anytime'];
export function currentPart(at = Date.now()): Part {
  const day = dayOf(at);
  return at < instantOf(day, '12:00:00') ? 'morning' : at < instantOf(day, '17:00:00') ? 'afternoon' : 'evening';
}
export function family(db: DB) {
  // guests: filtered by helper: household-only; every payload names these people through namePeople
  return db.query<{
    id: string;
    name: string;
    glyph: string;
    role: string;
    username: string;
  }, [
  ]>("SELECT id,name,glyph,role,username FROM users WHERE role <> 'guest' AND disabled_at IS NULL ORDER BY sort,name").all();
}
export function person(db: DB, id: unknown): string {
  if (typeof id !== 'string' || !family(db).some(p => p.id === id))
    throw badRequest('choose someone in the family');
  return id;
}
export function unpack(row: Row): Task { return { ...row, rule: JSON.parse(row.rule), who: JSON.parse(row.who), steps: JSON.parse(row.steps), habit: !!row.habit }; }
export function tasksIn(db: DB): Task[] { return db.query<Row, [
]>('SELECT * FROM tasks_tasks ORDER BY created_at,id').all().map(unpack); }
export function taskById(db: DB, id: string): Task {
  const row = db.query<Row, [
    string
  ]>('SELECT * FROM tasks_tasks WHERE id = ?').get(id);
  if (!row)
    throw notFound('no such task');
  return unpack(row);
}
export function definitionOn(db: DB, task: Task, day: string): Task | null {
  const row = db.query<{
    definition: string;
  }, [
    string,
    string
  ]>('SELECT definition FROM tasks_versions WHERE task_id = ? AND day <= ? ORDER BY day DESC,seq DESC LIMIT 1').get(task.id, day);
  return row ? JSON.parse(row.definition) : null;
}
/** The event's exact definition survives later edits made on the same day. */
export function occurrenceVersion(db:DB,task:Task,user:string,day:string,preferEvent=false):{seq:number;task:Task}|null {
  const event=preferEvent||task.rule.freq==='once'?db.query<{seq:number;definition:string},[string,string,string]>(`SELECT v.seq,v.definition FROM tasks_events e JOIN tasks_versions v ON v.seq=e.version_seq WHERE e.task_id=? AND e.user_id=? AND e.day=? ORDER BY e.seq DESC LIMIT 1`).get(task.id,user,day):null;
  const worked:Task|null=event?JSON.parse(event.definition):null;
  const sameOnce=task.rule.freq==='once'&&worked?.anchor===task.anchor&&ruleSignature(worked.rule)===ruleSignature(task.rule);
  const row=event&&(preferEvent||sameOnce)?event:db.query<{seq:number;definition:string},[string,string]>('SELECT seq,definition FROM tasks_versions WHERE task_id=? AND day<=? ORDER BY day DESC,seq DESC LIMIT 1').get(task.id,day);
  return row?{seq:row.seq,task:JSON.parse(row.definition)}:null;
}
export function occurrenceDefinition(db:DB,task:Task,user:string,day:string):Task|null {
  return occurrenceVersion(db,task,user,day,day<todayKey()||!!task.archived_at)?.task??null;
}
export function saveTask(db: DB, task: Task, day = todayKey()): void {
  db.query(`INSERT INTO tasks_tasks (id,name,picture,parts,rule,anchor,mode,who,steps,habit,worth,turn_anchor,turn_offset,archived_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,picture=excluded.picture,parts=excluded.parts,rule=excluded.rule,anchor=excluded.anchor,mode=excluded.mode,who=excluded.who,steps=excluded.steps,habit=excluded.habit,worth=excluded.worth,turn_anchor=excluded.turn_anchor,turn_offset=excluded.turn_offset,archived_at=excluded.archived_at`).run(task.id, task.name, task.picture, task.parts, JSON.stringify(task.rule), task.anchor, task.mode, JSON.stringify(task.who), JSON.stringify(task.steps), Number(task.habit), task.worth, task.turn_anchor, task.turn_offset, task.archived_at, task.created_at);
  db.query('INSERT INTO tasks_versions(task_id,day,definition) VALUES (?,?,?)').run(task.id, day, JSON.stringify(task));
  touchVikunja(db, task.id);
}
export function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw badRequest('a task decision is required');
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw badRequest(`${label} is required (up to ${max} characters)`);
  return value.trim();
}
export function editedTask(db: DB, b: Record<string, unknown>, old?: Task): Task {
  const allowed = ['name', 'picture', 'parts', 'rule', 'who', 'mode', 'steps', 'habit', 'worth', 'start_person'];
  if (Object.keys(b).some(k => !allowed.includes(k)))
    throw badRequest('unknown task field');
  const day = todayKey();
  const name = b.name === undefined && old ? old.name : text(b.name, 'name', 120);
  let rule: TaskRule;
  try {
    rule = b.rule === undefined ? old?.rule ?? { freq: 'daily', interval: 1 } : typeof b.rule === 'string' ? parseRule(b.rule) : validateRule(b.rule);
  }
  catch (e) {
    throw badRequest((e as Error).message);
  }
  const parts = b.parts === undefined ? old?.parts ?? 0 : b.parts;
  if (!Number.isInteger(parts) || Number(parts) < 0 || Number(parts) > 7)
    throw badRequest('parts must be 0 to 7');
  const mode = b.mode === undefined ? old?.mode ?? 'each' : b.mode;
  if (mode !== 'each' && mode !== 'turns')
    throw badRequest('choose each or turns');
  const who = b.who === undefined ? old?.who ?? [] : b.who;
  if (!Array.isArray(who) || who.length > 32 || new Set(who).size !== who.length)
    throw badRequest('choose a unique family roster');
  const roster = who.map(id => person(db, id));
  let steps = old?.steps ?? [];
  if (b.steps !== undefined) {
    if (!Array.isArray(b.steps) || b.steps.length > 30)
      throw badRequest('choose up to 30 steps');
    steps = b.steps.map(s => {
      if (typeof s === 'string') {
        const name = text(s, 'step', 120);
        return { id: old?.steps.find(x => x.name === name)?.id ?? rid('step'), name };
      }
      const entry = objectBody(s);
      if (Object.keys(entry).some(k => !['id', 'name'].includes(k)) || typeof entry.id !== 'string' || !old?.steps.some(x => x.id === entry.id))
        throw badRequest('unknown step');
      return { id: entry.id, name: text(entry.name, 'step', 120) };
    });
    if (new Set(steps.map(s => s.id)).size !== steps.length)
      throw badRequest('duplicate steps');
  }
  const habit = b.habit === undefined ? old?.habit ?? false : b.habit;
  if (typeof habit !== 'boolean' || (habit && rule.freq === 'once'))
    throw badRequest('a habit needs a repeating schedule');
  // What a task pays is whole Burrow Koin, 0 to 500 (ISC-76). An older fraction already stored is kept as
  // it is until a parent sets it again; it pays nothing meanwhile (koin-pay.ts).
  if (b.worth !== undefined && b.worth !== null && !validPay(b.worth))
    throw badRequest('what a task pays is a whole number of Koin from 0 to 500');
  const worth: number | null = b.worth === undefined ? old?.worth ?? null : b.worth === 0 || b.worth === null ? null : b.worth;
  // A write stores a key of the painted set, never a glyph (wall beats ISC-71, ISC-120): an old glyph becomes its key,
  // anything else the keyword pick of the name. A task that keeps its old picture keeps it as stored.
  const picture = b.picture === undefined ? old?.picture ?? pictureFor(name) : taskPictureToStore(text(b.picture, 'picture', 16), name);
  const changed = !!old && (old.mode !== mode || JSON.stringify(old.who) !== JSON.stringify(roster) || ruleSignature(old.rule) !== ruleSignature(rule));
  const anchor = old && ruleSignature(old.rule) === ruleSignature(rule) ? old.anchor : day;
  let turn_offset = old?.turn_offset ?? 0;
  if (changed) {
    const current = old.mode === 'turns' ? turnFor(old, day) : null;
    turn_offset = current && roster.includes(current) ? roster.indexOf(current) : 0;
    // Off-day edits start at the next unserved turn, not the last due day's
    // person. Before the first due day there is no served turn to advance.
    if(current && roster.includes(current) && dueDayCount(old.rule,old.anchor,old.turn_anchor,day) &&
      (!isDue(old.rule,old.anchor,day) || !isDue(rule,anchor,day)))
      turn_offset=(turn_offset+1)%roster.length;
  }
  if (b.start_person !== undefined) {
    const i = roster.indexOf(String(b.start_person));
    if (i < 0)
      throw badRequest('the starting person must be on the roster');
    turn_offset = i;
  }
  return { id: old?.id ?? rid('task'), name, picture, parts: Number(parts), rule, anchor, mode, who: roster, steps, habit, worth, turn_anchor: changed || !old || b.start_person !== undefined ? day : old.turn_anchor, turn_offset, archived_at: old?.archived_at ?? null, created_at: old?.created_at ?? new Date().toISOString() };
}
export function eventsFor(db: DB, task: Task, user: string, day: string, part: Part): Event[] {
  return db.query<Event, [
    string,
    string,
    string,
    string
  ]>('SELECT * FROM tasks_events WHERE task_id=? AND user_id=? AND day=? AND part=? ORDER BY seq').all(task.id, user, day, part);
}
export function folded(task: Task, events: readonly Event[]) {
  let done = false, sent_back = false, note: string | null = null;
  const steps = new Set<string>();
  for (const e of events) {
    if (e.kind === 'mark') {
      done = !!e.done;
      sent_back = false;
      steps.clear();
      if (done)
        task.steps.forEach(s => steps.add(s.id));
    }
    if (e.kind === 'step') {
      if (e.done)
        steps.add(e.step_id!);
      else
        steps.delete(e.step_id!);
      done = task.steps.length > 0 && task.steps.every(s => steps.has(s.id));
      if (done)
        sent_back = false;
    }
    if (e.kind === 'send_back') {
      done = false;
      sent_back = true;
      note = e.note;
      if (e.step_id)
        steps.delete(e.step_id);
      else
        steps.clear();
    }
  }
  return { done, sent_back, note, steps: task.steps.map(s => ({ ...s, done: steps.has(s.id) })) };
}
export function assigned(task: Task, user: string, day: string): boolean { return task.mode === 'each' ? task.who.includes(user) : turnFor(task, day) === user; }
/** Whether this person finished this one-time task, as it now stands, on a day before `day`. */
export function onceDoneBefore(db: DB, task: Task, user: string, day: string): boolean {
  return db.query<{
    day: string;
  }, [
    string,
    string,
    string
  ]>('SELECT DISTINCT day FROM tasks_events WHERE task_id=? AND user_id=? AND day < ?').all(task.id, user, day).some(d => {
    if(d.day<task.anchor)return false;
    const version=occurrenceVersion(db,task,user,d.day,true)?.task;
    return version?.rule.freq==='once'&&version.anchor===task.anchor&&ruleSignature(version.rule)===ruleSignature(task.rule)&&taskParts(version).every(p=>folded(version,eventsFor(db,version,user,d.day,p)).done);
  });
}
/**
 * Moves a one-time task to another day for those who still have it. An edit of the day starts a new round for everyone;
 * a move does not: someone other than the mover who has finished it stays finished, on the day they finished it, by a
 * mark under the new day that pays nothing. Call it inside a transaction.
 */
export function moveTask(db: DB, old: Task, rule: TaskRule, by: string, actor: string): Task {
  const moved = editedTask(db, { rule }, old);
  const tomorrow = shiftDay(todayKey(), 1);
  const finished = ruleSignature(moved.rule) === ruleSignature(old.rule) ? [] : old.who.filter(p => p !== by && onceDoneBefore(db, old, p, tomorrow));
  const days = finished.map(user => ({ user, day: db.query<{ day: string }, [string, string, string]>('SELECT DISTINCT day FROM tasks_events WHERE task_id=? AND user_id=? AND day>=? ORDER BY day DESC')
    .all(old.id, user, old.anchor).map(d => d.day).find(day => onceDoneBefore(db, old, user, shiftDay(day, 1)) && !onceDoneBefore(db, old, user, day))! }));
  // The day they finished it on is part of the same round, so the round keeps its start.
  const task = days.length ? { ...moved, anchor: old.anchor } : moved;
  saveTask(db, task);
  const seq = db.query<{ seq: number }, [string]>('SELECT MAX(seq) AS seq FROM tasks_versions WHERE task_id=?').get(task.id)!.seq;
  for (const { user, day } of days) for (const part of taskParts(task))
    db.query('INSERT INTO tasks_events(task_id,version_seq,user_id,day,part,kind,step_id,done,note,by_person,actor,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(task.id, seq, user, day, part, 'mark', null, 1, null, by, actor, new Date().toISOString());
  return task;
}
export function dueFor(db: DB, task: Task, user: string, day: string): boolean {
  if ((task.archived_at && day>dayOf(Date.parse(task.archived_at))) || !assigned(task, user, day))
    return false;
  // A one-time task ticked before its day (or with no date) belongs to the day it was ticked, and stays there when it
  // is sent back, so the note is read. A plain untick returns it to its group.
  if (!isDue(task.rule, task.anchor, day))
    return task.rule.freq === 'once' && day >= task.anchor && taskParts(task).some(part => { const state = folded(task, eventsFor(db, task, user, day, part)); return state.done || state.sent_back; });
  if (task.rule.freq === 'once') {
    // One-off completion belongs to its completion day; earlier days stay in the record.
    if (onceDoneBefore(db, task, user, day))
      return false;
  }
  return true;
}
export function streakFor(db: DB, task: Task, user: string, day: string): number {
  if (!task.habit)
    return 0;
  const first = db.query<{
    day: string | null;
  }, [
    string
  ]>('SELECT MIN(day) AS day FROM tasks_versions WHERE task_id=?').get(task.id)?.day;
  if (!first)
    return 0;
  let streak=0;
  for (let d = day; d >= first; d = shiftDay(d, -1)) {
    const version = occurrenceDefinition(db, task, user, d);
    if (!version || !dueFor(db, version, user, d))
      continue;
    const pardoned=db.query('SELECT 1 FROM tasks_pardons WHERE task_id=? AND user_id=? AND day=?').get(task.id,user,d);
    if(pardoned || taskParts(version).every(part=>folded(version,eventsFor(db,version,user,d,part)).done))
      streak++;
    else if(d!==day)
      break;
  }
  return streak;
}
/**
 * The habits other modules keep for her (the contract's `dailyHabits`, the Remembrall task): one
 * anytime item each, shaped like a written habit, with the module's own done and streak and the
 * place tapping it goes (`href`). Nothing here reads or writes a Tasks mark.
 */
function providedItems(db: DB, user: string, day: string, at: number, board: boolean) {
  return providedHabits({ db, userId: user, day, at }).map(h => ({ id: h.id as string, name: h.name, picture: h.picture, part: 'anytime' as Part, day, done: h.done, state: h.done ? 'done' as const : 'to_do' as const, steps: [] as (Step & { done: boolean })[], note: null as string | null, habit: true, ...(board ? { flame: h.streak > 0 } : { streak: h.streak as number | null }), your_turn: false, repeat: 'every day', href: h.href as string | undefined }));
}
export function listFor(db: DB, user: string, day = todayKey(), at = Date.now(), board = false) {
  const current = currentPart(at);
  // Which Vikunja project a task follows; on their own list only.
  const following = board ? null : vikunjaLabels(db);
  // Her own list says what each row pays her in whole Burrow Koin (ISC-121), from the same question the
  // tick asks (`partsKoin`), so it never promises pay the tick will not give: an open row, what ticking
  // it pays; a done row, what its tick paid; null for nothing. The login-free board carries no pay
  // and no send-back note: a parent's words to her are read behind her PIN.
  return [...tasksIn(db).flatMap(task => {
    if(task.archived_at||!assigned(task,user,day))return [];
    const version = occurrenceDefinition(db, task, user, day);
    if (!version || !dueFor(db, version, user, day))
      return [];
    const streak = streakFor(db, task, user, dayOf(at));
    // Her own list says which day an overdue one-time task was for; the login-free board does not.
    const late = !board && version.rule.freq === 'once' && version.rule.date && version.rule.date < day ? { overdue_since: version.rule.date } : {};
    const koin = board ? null : partsKoin(db, version, taskParts(version), user, day, part => folded(version, eventsFor(db, version, user, day, part)).done);
    return taskParts(version).map(part => {
      const state = folded(version, eventsFor(db, version, user, day, part));
      const pays = koin ? { pays: listedPays(koin.get(part)!, state.done) } : {};
      return { id: task.id, name: version.name, picture: version.picture, part, day, done: state.done, state: state.done ? 'done' as const : state.sent_back ? 'sent_back' as const : 'to_do' as const, steps: state.steps, note: board ? null : state.note, habit: version.habit, ...(board ? { flame: version.habit && streak > 0 } : { streak: version.habit ? streak : null }), your_turn: version.mode === 'turns', repeat: ruleWords(version.rule), href: undefined as string | undefined, ...pays, ...late, ...(following?.has(task.id) ? { from: following.get(task.id)! } : {}) };
    });
  }), ...providedItems(db, user, day, at, board).map(item => ({ ...item, ...(board ? {} : { pays: null }) }))].sort((a, b) => board
    ? Number(b.part === current) - Number(a.part === current) || Number(a.done) - Number(b.done)
    : Number(a.done) - Number(b.done) || Number(b.part === current) - Number(a.part === current));
}
