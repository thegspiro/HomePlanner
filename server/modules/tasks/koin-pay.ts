/**
 * What a task pays in Burrow Koin, and who earns (run ISA wall-kit
 * F9, ISC-76, ISC-121, ISC-139, ISC-149). Kept apart from `koin.ts` so the task
 * list (`model.ts`) can say what an item pays without the ledger importing it back.
 *
 * `partsKoin` is the one question her list and the tick both ask, so a row on her
 * list never says it pays what the tick will not give (ISC-121).
 */
import type { DB } from '../../db.ts';
import type { Part, Task } from './model.ts';

/** The most one tick of one part can pay. */
export const KOIN_MOST_PAY = 500;

/**
 * What a task's `worth` pays, in whole Koin, or null for nothing. An older
 * export may hold a fraction or a number past the limit (the column was a free
 * REAL before Burrow Koin); such a task restores as it was and pays nothing
 * until a parent sets it again in whole Koin. Nothing is ever rounded.
 */
export function payOf(worth: unknown): number | null {
  return typeof worth === 'number' && Number.isInteger(worth) && worth >= 1 && worth <= KOIN_MOST_PAY ? worth : null;
}

/** A value a parent may set as what a task pays: a whole number 0 to 500, or null. 0 and null both mean it pays nothing. */
export function validPay(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= KOIN_MOST_PAY);
}

/** Whether she earns Koin right now: a parent switched her on, and she is a household member (never a parent, never a guest). */
export function earnsKoin(db: DB, user: string): boolean {
  // guests: returns no other person's name: a yes or no, and only a household member (never a guest) can earn
  return !!db.query<{ ok: number }, [string]>(
    `SELECT 1 AS ok FROM tasks_koin_people k JOIN users u ON u.id = k.user_id
      WHERE k.user_id = ? AND k.earns = 1 AND u.role = 'member' AND u.disabled_at IS NULL`,
  ).get(user);
}

/** What is net-earned for one task, girl, day and part (0, or its latest earn: the table keeps it so), and how many take-backs it has had. */
export function occurrenceKoin(db: DB, task: string, user: string, day: string, part: string): { net: number; takeBacks: number } {
  const row = db.query<{ net: number; backs: number }, [string, string, string, string]>(
    `SELECT COALESCE(SUM(amount), 0) AS net, COUNT(CASE WHEN kind = 'take_back' THEN 1 END) AS backs
       FROM tasks_koin WHERE task_id = ? AND user_id = ? AND day = ? AND part = ? AND kind IN ('earn','take_back')`,
  ).get(task, user, day, part)!;
  return { net: row.net, takeBacks: row.backs };
}

/**
 * How many parts are paid now (net above zero) where this task's room is counted: her own
 * parts that day; a task taking turns, the whole family's parts that day; a one-off, her parts
 * on every day since its anchor, the day this run of it began (the same identity `dueFor` uses,
 * so a one-off a parent runs again from a later day has its room again).
 */
function paidParts(db: DB, task: Pick<Task, 'id' | 'mode' | 'rule' | 'anchor'>, user: string, day: string): number {
  const sameUser = task.mode === 'turns' ? '' : ' AND user_id = ?';
  const once = task.rule.freq === 'once';
  const args: string[] = [task.id, ...(sameUser ? [user] : []), once ? task.anchor : day];
  return db.query<{ n: number }, string[]>(
    `SELECT COUNT(*) AS n FROM (SELECT SUM(amount) AS net FROM tasks_koin
       WHERE task_id = ? AND kind IN ('earn','take_back')${sameUser} AND day ${once ? '>=' : '='} ?
       GROUP BY user_id, day, part HAVING net > 0)`,
  ).get(...args)!.n;
}

/** One part of a task on her day: what is paid for it now, and what a tick that makes it done pays now (null for nothing). */
export type PartKoin = { paid: number; pays: number | null };

/**
 * THE question her list and the tick both ask (ISC-121, ISC-149): for each part of the version
 * of `task` she has on `day`, what is paid for it now and what a tick that makes it done pays.
 *
 * A tick pays the version's pay, in whole Koin, when she earns, the part is not paid already,
 * and the task has room: one task never pays her for more parts in a day than this version has
 * (`paidParts` says where that is counted). When the room is short, because parts were paid
 * under an earlier shape of the task the same day, it goes to her unpaid parts in the day's
 * order (morning, afternoon, evening), so her list can say before she ticks exactly which rows
 * pay, and the tick pays exactly those, whatever order she ticks them in. A part done and
 * unpaid (`done` says which; done while she did not earn, or while it paid nothing) can never be
 * paid by another tick, so it holds no room: the room goes to the parts a tick can still pay.
 */
export function partsKoin(db: DB, task: Task, parts: readonly Part[], user: string, day: string, done: (part: Part) => boolean): Map<Part, PartKoin> {
  const paid = new Map(db.query<{ part: Part; net: number }, [string, string, string]>(
    `SELECT part, SUM(amount) AS net FROM tasks_koin WHERE task_id = ? AND user_id = ? AND day = ? AND kind IN ('earn','take_back') GROUP BY part`,
  ).all(task.id, user, day).map((r) => [r.part, r.net]));
  const paidOf = (part: Part) => paid.get(part) ?? 0;
  const pay = payOf(task.worth);
  const room = pay === null || !earnsKoin(db, user) ? 0 : parts.length - paidParts(db, task, user, day);
  const closed = new Set(parts.filter((part) => paidOf(part) === 0 && done(part)));
  return new Map(parts.map((part) => {
    // The part asked about is always counted, so the tick that has just made it done reads the answer her list gave before.
    const waiting = parts.filter((other) => paidOf(other) === 0 && (other === part || !closed.has(other)));
    return [part, { paid: paidOf(part), pays: waiting.indexOf(part) >= 0 && waiting.indexOf(part) < room ? pay : null }];
  }));
}

/**
 * What a row on her own list says it pays (ISC-121): a done row, what its tick paid (null if
 * nothing); an open row, what ticking it will pay (null if nothing, or if it was paid already).
 */
export function listedPays(koin: PartKoin, done: boolean): number | null {
  return done ? (koin.paid > 0 ? koin.paid : null) : koin.pays;
}
