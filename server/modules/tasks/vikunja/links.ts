/**
 * ONE VIKUNJA TASK, ONE TASK HERE: the pairs, and how the two sides are brought to agree.
 *
 * A pair remembers what both sides last held in common (`agreed`). A side that differs from it has changed; when both
 * have changed the same thing, the newer change wins, field by field. Nothing here reaches the network: `sync.ts` reads
 * and writes Vikunja, and calls these inside a transaction of its own.
 */
import type { Actor } from '../../../auth.ts';
import { audit } from '../../../audit.ts';
import type { DB } from '../../../db.ts';
import { dayOf, instantOf, offsetAt, shiftDay } from '../../calendar/time.ts';
import type { TaskRule } from '../../../../shared/tasks-words.ts';
import { settleKoin } from '../koin.ts';
import {
  assigned, dueFor, editedTask, eventsFor, family, folded, occurrenceVersion, onceDoneBefore, saveTask, taskById, taskParts, todayKey, type Task,
} from '../model.ts';
import type { VikunjaPatch, VikunjaTask } from './client.ts';
import { vikunjaRows, type VikunjaRow } from './connection.ts';

export type LinkState = 'open' | 'done' | 'away' | 'removed' | 'kept';
export type View = { name: string; date: string | null; done: boolean };
export type Agreed = View & { who: string[] };
export type Link = {
  server: string; vikunja_id: number; project_id: number; task_id: string; user_id: string | null; state: LinkState;
  agreed: Agreed; due_at: string | null; local_at: string | null; changed_at: string;
};
type LinkRow = Omit<Link, 'agreed'> & { agreed: string };

/** The sync itself, in the audit log and on nobody's behalf. */
const CLOCK: Actor = { kind: 'anon', scopes: [] };
const NAME_MAX = 120;
/** How far ahead the next day of a repeating task is looked for. */
const AHEAD_DAYS = 800;

const unpackLink = (row: LinkRow): Link => ({ ...row, agreed: JSON.parse(row.agreed) as Agreed });

export function linkOf(db: DB, server: string, vikunjaId: number): Link | null {
  const row = db.query<LinkRow, [string, number]>('SELECT * FROM tasks_vikunja_links WHERE server = ? AND vikunja_id = ?').get(server, vikunjaId);
  return row ? unpackLink(row) : null;
}

export function linksOf(db: DB, server: string): Link[] {
  return db.query<LinkRow, [string]>('SELECT * FROM tasks_vikunja_links WHERE server = ? ORDER BY vikunja_id').all(server).map(unpackLink);
}

export function saveLink(db: DB, link: Link): void {
  db.query(
    `INSERT INTO tasks_vikunja_links (server, vikunja_id, project_id, task_id, user_id, state, agreed, due_at, local_at, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (server, vikunja_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, agreed = excluded.agreed,
       due_at = excluded.due_at, local_at = excluded.local_at, changed_at = excluded.changed_at`,
  ).run(link.server, link.vikunja_id, link.project_id, link.task_id, link.user_id, link.state, JSON.stringify(link.agreed), link.due_at, link.local_at, link.changed_at);
}

// ── the two sides, said the same way ────────────────────────────────────────

/** Vikunja's title as a task's name here: one line, cut to what a name may hold. */
export function nameFrom(title: string): string {
  let name = title.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (name.length > NAME_MAX) {
    const kept = [...name];
    while (kept.join('').length > NAME_MAX) kept.pop();
    name = kept.join('').trim();
  }
  return name || 'Untitled task';
}

export const remoteView = (task: VikunjaTask): View => ({ name: nameFrom(task.title), date: task.due ? dayOf(Date.parse(task.due)) : null, done: task.done });

const onceRule = (date: string | null): TaskRule => (date === null ? { freq: 'once', someday: true } : { freq: 'once', date });

/** The first day from today a repeating task is due and not done for any of these people, or null. */
function nextOccurrence(db: DB, task: Task, people: readonly string[], today: string): string | null {
  for (let day = today, i = 0; i < AHEAD_DAYS; i++, day = shiftDay(day, 1)) {
    if (task.rule.freq !== 'once' && task.rule.until && day > task.rule.until) return null;
    if (people.some((p) => assigned(task, p, day) && dueFor(db, task, p, day) && !doneOn(db, task, p, day))) return day;
  }
  return null;
}

const doneOn = (db: DB, task: Task, user: string, day: string): boolean =>
  taskParts(task).every((part) => folded(task, eventsFor(db, task, user, day, part)).done);

/** Who, on the task, has finished this one-time task as it now stands. */
const finishers = (db: DB, task: Task, today: string): string[] =>
  task.who.filter((p) => onceDoneBefore(db, task, p, shiftDay(today, 1)));

/** This side. A repeating task is one task in Vikunja, dated its next day: it is done there only once its schedule has run out. */
export function localView(db: DB, task: Task, today: string): View {
  if (task.rule.freq !== 'once') {
    const date = nextOccurrence(db, task, task.who, today);
    return { name: task.name, date, done: date === null };
  }
  return { name: task.name, date: task.rule.someday ? null : task.rule.date ?? task.anchor, done: finishers(db, task, today).length > 0 };
}

/** A day as Vikunja's due instant: the time of day it had before, or the end of the day. */
export function dueInstant(date: string | null, before: string | null): string | null {
  if (date === null) return null;
  let time = '23:59:00';
  if (before) {
    const ms = Date.parse(before);
    time = new Date(ms + offsetAt(ms)).toISOString().slice(11, 19);
  }
  return new Date(instantOf(date, time)).toISOString();
}

// ── who it is for ───────────────────────────────────────────────────────────

/**
 * The people here a Vikunja task shows for: those who ticked its project, and of them only its assignees when it has
 * any. Someone who removed their connection keeps what they had: removing one takes nothing away.
 */
export function peopleFor(db: DB, server: string, task: VikunjaTask, before: readonly string[] = []): string[] {
  const rows = vikunjaRows(db).filter((r) => r.server === server);
  const ticked = rows.filter((r) => r.projects.some((p) => p.id === task.project_id));
  const theirs = task.assignees.length ? ticked.filter((r) => task.assignees.includes(r.account_id)) : ticked;
  const connected = new Set(rows.map((r) => r.user_id));
  const wanted = new Set([...theirs.map((r) => r.user_id), ...before.filter((p) => !connected.has(p))]);
  return family(db).map((p) => p.id).filter((id) => wanted.has(id));
}

const sameWho = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

// ── changing this side ──────────────────────────────────────────────────────

/** Saves an edit the sync made. */
function edit(db: DB, task: Task, change: Record<string, unknown>): Task {
  const next = editedTask(db, change, task);
  saveTask(db, next);
  return next;
}

/** Ticks or unticks every part of one person's day, as that person, and settles what it pays. */
function setDone(db: DB, task: Task, user: string, day: string, done: boolean): void {
  const version = occurrenceVersion(db, task, user, day);
  if (!version) return;
  for (const part of taskParts(version.task)) {
    if (folded(version.task, eventsFor(db, version.task, user, day, part)).done === done) continue;
    const event = Number(db.query('INSERT INTO tasks_events(task_id,version_seq,user_id,day,part,kind,step_id,done,note,by_person,actor,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(task.id, version.seq, user, day, part, 'mark', null, Number(done), null, user, `user:${user}`, new Date().toISOString()).lastInsertRowid);
    settleKoin(db, { task: version.task, user, day, part, eventSeq: event, by: user, actor: `user:${user}`, via: 'phone' });
  }
}

/**
 * Finished in Vikunja. A task one person has is ticked for them, on the day they finished it. One that two people share
 * is taken off both lists with nobody's tick, because Vikunja does not say who finished it.
 */
function finishHere(db: DB, task: Task, link: Link, remote: VikunjaTask, today: string): Task {
  if (task.rule.freq !== 'once') {
    const agreed = link.agreed.date;
    const [user] = task.who;
    const day = agreed && user && dueFor(db, task, user, agreed) && !doneOn(db, task, user, agreed) ? agreed : localView(db, task, today).date;
    if (day) for (const p of task.who) if (dueFor(db, task, p, day)) setDone(db, task, p, day, true);
    return task;
  }
  if (task.who.length === 1) {
    const at = remote.done_at ? dayOf(Date.parse(remote.done_at)) : today;
    setDone(db, task, task.who[0]!, at < task.anchor ? task.anchor : at > today ? today : at, true);
    return task;
  }
  return archive(db, task);
}

function reopenHere(db: DB, task: Task, today: string): Task {
  for (const user of finishers(db, task, today)) {
    const days = db.query<{ day: string }, [string, string, string]>('SELECT DISTINCT day FROM tasks_events WHERE task_id = ? AND user_id = ? AND day >= ?').all(task.id, user, task.anchor);
    for (const { day } of days) setDone(db, task, user, day, false);
  }
  return task;
}

function archive(db: DB, task: Task): Task {
  const next = { ...task, archived_at: new Date().toISOString() };
  saveTask(db, next);
  return next;
}
function unarchive(db: DB, task: Task): Task {
  const next = { ...task, archived_at: null };
  saveTask(db, next);
  return next;
}

// ── bringing them to agree ──────────────────────────────────────────────────

/** What is to be told to Vikunja after one look at both sides. */
export type Outcome = { patch: Partial<View> | null; trash: boolean };
const NOTHING: Outcome = { patch: null, trash: false };

/** Which side's value stands for one field, or `same` when neither moved or both moved alike. */
function winner(field: keyof View, local: View, remote: View, link: Link, updated: string): 'local' | 'remote' | 'same' {
  const here = local[field] !== link.agreed[field];
  const there = remote[field] !== link.agreed[field];
  if (local[field] === remote[field] || (!here && !there)) return 'same';
  if (here !== there) return here ? 'local' : 'remote';
  // Vikunja's `updated` holds whole seconds, so a change here in the same second is the newer one.
  return link.local_at !== null && Date.parse(link.local_at) >= Date.parse(updated) ? 'local' : 'remote';
}

/** Brings in a Vikunja task that has no pair yet. False when it is nobody's here. */
export function bringIn(db: DB, server: string, remote: VikunjaTask): boolean {
  const who = peopleFor(db, server, remote);
  if (!who.length) return false;
  const view = remoteView(remote);
  const task = editedTask(db, { name: view.name, rule: onceRule(view.date), who });
  saveTask(db, task);
  saveLink(db, {
    server, vikunja_id: remote.id, project_id: remote.project_id, task_id: task.id, user_id: null, state: 'open', agreed: { ...view, who },
    due_at: remote.due, local_at: null, changed_at: new Date().toISOString(),
  });
  audit(db, CLOCK, 'tasks.vikunja.bring_in', task.id, {});
  return true;
}

/**
 * One look at both sides of a pair: takes in what changed in Vikunja, and answers what changed here. Call it inside an
 * IMMEDIATE transaction, with the task as Vikunja has just given it.
 */
export function reconcile(db: DB, server: string, remote: VikunjaTask): Outcome {
  const found = linkOf(db, server, remote.id);
  if (!found || found.state === 'kept') return NOTHING;
  const today = todayKey();
  const link: Link = { ...found, agreed: { ...found.agreed } };
  let task = taskById(db, link.task_id);
  const who = peopleFor(db, server, remote, link.agreed.who);
  const settle = (state: LinkState, local_at: string | null): void => {
    const next: Link = { ...link, project_id: remote.project_id, due_at: remote.due, state, local_at };
    if (JSON.stringify({ ...next, changed_at: '' }) !== JSON.stringify({ ...found, changed_at: '' })) saveLink(db, { ...next, changed_at: new Date().toISOString() });
  };

  // Archived here by a person while it was open: it goes to Vikunja's trash. A finished one stays finished there.
  if (task.archived_at && link.state === 'open' && !remote.done) return { patch: null, trash: true };
  if (task.archived_at) {
    // Open in Vikunja again: restored from its trash, reopened, or back in a ticked project.
    if (remote.done || !who.length) { settle('removed', null); return NOTHING; }
    task = unarchive(db, task);
    audit(db, CLOCK, 'tasks.vikunja.bring_in', task.id, { again: true });
  } else if (!who.length) {
    // Given to someone else, or no longer in a project anyone here ticked.
    archive(db, task);
    audit(db, CLOCK, 'tasks.vikunja.away', task.id, {});
    settle('away', null);
    return NOTHING;
  }

  const there = remoteView(remote);
  const here = localView(db, task, today);
  const repeats = task.rule.freq !== 'once';
  const change: Record<string, unknown> = {};
  const name = winner('name', here, there, link, remote.updated);
  if (name === 'remote') change.name = there.name;
  if (name !== 'local') link.agreed.name = there.name;
  // A repeating task's day is this side's: it follows the schedule set here.
  const date = repeats ? (here.date === there.date ? 'same' : 'local') : winner('date', here, there, link, remote.updated);
  if (date === 'remote') change.rule = onceRule(there.date);
  if (date !== 'local') link.agreed.date = there.date;
  // Who has it follows Vikunja only when it changed there, so a change of hands made here stays.
  if (!sameWho(who, link.agreed.who)) { change.who = who; link.agreed.who = who; }
  const done = winner('done', here, there, link, remote.updated);
  if (Object.keys(change).length) {
    task = edit(db, task, change);
    audit(db, CLOCK, 'tasks.vikunja.edit', task.id, { fields: Object.keys(change).sort() });
  }
  if (done === 'remote') {
    task = there.done ? finishHere(db, task, link, remote, today) : reopenHere(db, task, today);
    audit(db, CLOCK, there.done ? 'tasks.vikunja.done' : 'tasks.vikunja.reopen', task.id, {});
  }
  if (done !== 'local') link.agreed.done = there.done;

  if (task.archived_at) { settle('removed', null); return NOTHING; }
  if (!repeats) {
    // Shared, and one of them finished it: it leaves the other's list. Reopened, it is on both again.
    const by = finishers(db, task, today);
    const holders = by.length ? (link.agreed.done ? by : task.who) : found.agreed.done ? link.agreed.who : task.who;
    if (!sameWho(holders, task.who)) task = edit(db, task, { who: holders });
  }
  const now = localView(db, task, today);
  // A schedule that has run out is finished, on the day it last had.
  if (repeats && now.done) now.date = link.agreed.date;
  const patch: Partial<View> = {};
  if (now.name !== link.agreed.name) patch.name = now.name;
  if (now.date !== link.agreed.date) patch.date = now.date;
  if (now.done !== link.agreed.done) patch.done = now.done;
  const waiting = Object.keys(patch).length > 0;
  settle(!waiting && link.agreed.done ? 'done' : 'open', waiting ? link.local_at ?? new Date().toISOString() : null);
  return waiting ? { patch, trash: false } : NOTHING;
}

/** The change as Vikunja's own fields. */
export function vikunjaPatch(patch: Partial<View>, link: Link): VikunjaPatch {
  return {
    ...(patch.name === undefined ? {} : { title: patch.name }),
    ...(patch.done === undefined ? {} : { done: patch.done }),
    ...(patch.date === undefined ? {} : { due_date: dueInstant(patch.date, link.due_at) }),
  };
}

/**
 * Vikunja took a change made here: what was sent is now agreed. A task Vikunja repeats by itself opens again on its
 * next date as soon as it is finished, so the tick stays on today and the task moves to that date.
 */
export function sent(db: DB, server: string, patch: Partial<View>, sentAt: string | null, answer: VikunjaTask): void {
  const link = linkOf(db, server, answer.id);
  if (!link) return;
  const agreed: Agreed = { ...link.agreed, ...patch };
  const task = taskById(db, link.task_id);
  let local_at = link.local_at === sentAt ? null : link.local_at;
  if (patch.done && !answer.done && task.rule.freq === 'once') {
    const next = remoteView(answer);
    agreed.done = false;
    agreed.date = next.date;
    const today = todayKey();
    const now = localView(db, task, today);
    if (now.done) {
      const moved = editedTask(db, { rule: onceRule(next.date) }, task);
      // With no date to move to, a new start is what tells the next round from the one just finished.
      saveTask(db, now.date === next.date ? { ...moved, anchor: task.anchor === today ? shiftDay(today, 1) : today } : moved);
      local_at = null;
    }
  }
  saveLink(db, { ...link, agreed, due_at: answer.due, local_at, changed_at: new Date().toISOString() });
}

/** Archived here, and now in Vikunja's trash. */
export function trashed(db: DB, server: string, id: number): void {
  const link = linkOf(db, server, id);
  if (link) saveLink(db, { ...link, state: 'removed', local_at: null, changed_at: new Date().toISOString() });
}

/** Gone from Vikunja, or no longer ours to see there: archived here. A finished one stays as it was. */
export function gone(db: DB, server: string, id: number): void {
  const link = linkOf(db, server, id);
  if (!link || link.state === 'kept') return;
  const task = taskById(db, link.task_id);
  if (!task.archived_at && !localView(db, task, todayKey()).done) {
    archive(db, task);
    audit(db, CLOCK, 'tasks.vikunja.away', task.id, {});
  }
  saveLink(db, { ...link, state: task.archived_at ? 'removed' : 'away', local_at: null, changed_at: new Date().toISOString() });
}

/** Vikunja will not take a change made here (a read-only project): the task stays as it is here and stops following. */
export function keepHere(db: DB, server: string, id: number): void {
  const link = linkOf(db, server, id);
  if (!link) return;
  saveLink(db, { ...link, state: 'kept', local_at: null, changed_at: new Date().toISOString() });
  audit(db, CLOCK, 'tasks.vikunja.kept', link.task_id, {});
}

/** How long a finished Vikunja task stays among the tasks here; its record is kept after that. */
export const FINISHED_DAYS = 14;

/** Archives tasks from Vikunja finished more than FINISHED_DAYS ago, so years of finished ones never slow the lists. */
export function tidyFinished(db: DB, server: string, now = Date.now()): void {
  const before = new Date(now - FINISHED_DAYS * 86_400_000).toISOString();
  const rows = db.query<LinkRow, [string, string]>("SELECT * FROM tasks_vikunja_links WHERE server = ? AND state = 'done' AND local_at IS NULL AND changed_at < ?").all(server, before);
  for (const link of rows.map(unpackLink)) {
    const task = taskById(db, link.task_id);
    if (!task.archived_at) archive(db, task);
    saveLink(db, { ...link, state: 'removed', local_at: null });
  }
}

// ── what the lists and the page read ────────────────────────────────────────

/** How many changes made here one person's Vikunja has not been told about. */
export function waitingFor(db: DB, row: Pick<VikunjaRow, 'server' | 'user_id'>): number {
  return db.query<{ n: number }, [string, string]>(
    `SELECT COUNT(*) AS n FROM tasks_vikunja_links l WHERE l.server = ? AND l.local_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM json_each(l.agreed, '$.who') w WHERE w.value = ?)`,
  ).get(row.server, row.user_id)!.n;
}
