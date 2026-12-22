/**
 * What waits behind an adult's day (spec docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md): Tomorrow, Later
 * and No date, so long-term and undated tasks never fill today. Today itself is `listFor`, and nothing here is on it.
 *
 * Tomorrow also names a repeating task due tomorrow, unless it is on today too: a daily task there would say nothing.
 * Later and No date hold one-time tasks only.
 */
import { getUser } from '../../actor.ts';
import type { DB } from '../../db.ts';
import { shiftDay } from '../calendar/time.ts';
import { ruleWords } from '../../../shared/tasks-words.ts';
import { assigned, dueFor, eventsFor, folded, onceDoneBefore, taskParts, tasksIn, type Part, type Task } from './model.ts';
import { isDue } from './rules.ts';
import { vikunjaLabels } from './vikunja/labels.ts';

export type AheadItem = {
  id: string;
  name: string;
  picture: string;
  /** The day it is for; null with no date. */
  date: string | null;
  repeat: string;
  /** A one-time task: it can move to another day. */
  once: boolean;
  /** The part a tick marks when it can be finished early; null when it cannot be ticked from here. */
  part: Part | null;
  /** "Vikunja, Home", when the task follows one in Vikunja. */
  from?: string;
};
export type TasksAhead = { tomorrow: AheadItem[]; later: AheadItem[]; no_date: AheadItem[] };

export function isAdult(db: DB, user: string): boolean {
  const person = getUser(db, user);
  return !!person && !person.disabled_at && person.role === 'admin';
}

/** An adult can finish a one-time task before its day, or one with no date. */
export function canTickEarly(db: DB, task: Task, user: string, day: string): boolean {
  return task.rule.freq === 'once' && !isDue(task.rule, task.anchor, day) && isAdult(db, user) && assigned(task, user, day)
    && !onceDoneBefore(db, task, user, day);
}

export function aheadFor(db: DB, user: string, day: string): TasksAhead {
  const tomorrow = shiftDay(day, 1);
  const following = vikunjaLabels(db);
  const out: TasksAhead = { tomorrow: [], later: [], no_date: [] };
  for (const task of tasksIn(db)) {
    if (task.archived_at) continue;
    const parts = taskParts(task);
    const once = task.rule.freq === 'once';
    const item = (date: string | null): AheadItem => ({ id: task.id, name: task.name, picture: task.picture, date, repeat: ruleWords(task.rule), once,
      part: once && parts.length === 1 ? parts[0]! : null, ...(following.has(task.id) ? { from: following.get(task.id)! } : {}) });
    if (task.rule.freq !== 'once') {
      const today = isDue(task.rule, task.anchor, day) && assigned(task, user, day);
      if (!today && isDue(task.rule, task.anchor, tomorrow) && assigned(task, user, tomorrow)) out.tomorrow.push(item(tomorrow));
      continue;
    }
    // Finished today, or begun or sent back today, it stands on today instead. Finished today and then given a new day
    // by an edit, it is both: today's Done, and a new round here.
    const begun = dueFor(db, task, user, day) && !parts.every((part) => folded(task, eventsFor(db, task, user, day, part)).done);
    if (isDue(task.rule, task.anchor, day) || !assigned(task, user, day) || begun || onceDoneBefore(db, task, user, tomorrow)) continue;
    const date = task.rule.someday ? null : task.rule.date ?? task.anchor;
    (date === null ? out.no_date : date === tomorrow ? out.tomorrow : out.later).push(item(date));
  }
  out.later.sort((a, b) => a.date!.localeCompare(b.date!));
  return out;
}
