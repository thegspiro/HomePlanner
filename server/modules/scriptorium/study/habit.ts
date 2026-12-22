import type { DB } from '../../../db.ts';
import type { DailyHabitsCtx, ProvidedHabit } from '../../../module.ts';
import { partaker } from '../../../lib/kids.ts';
import { shiftDay, tz } from '../../calendar/time.ts';
import { LEAVES_A_CARD, cardsLeftToday } from './answer.ts';
import { deckListCounts } from './queue.ts';
import { todayOf, type SchedClock } from './sched.ts';
import { studySwitched } from './state.ts';
import { actionsOn, answersOn, decksFor, getFinishedDay, recordFinishedDay } from './store.ts';

/**
 * The daily Remembrall task (P9; ISC-72 to 77, 94, 111 to 113, 115, 130).
 *
 * - **Who has it.** Every girl who studies at least one deck on her own account: an enabled person
 *   with the member role and at least one study deck (ISC-72). A parent studies too, but the task is
 *   the girls' (the criteria say "girl"); a guest has none. With the kids switch off a parent has it too.
 * - **Done.** Her day has one `scriptorium_finished_days` row (ISC-112): `finished`, written by the
 *   answer of hers that left her no card (answer.ts, ISC-73, 111, 130), or `nothing_due`, written
 *   here on the first read of a family day on which none of her decks had a card for her and nothing
 *   was answered on her cards or moved off her day (ISC-113). The row is never removed, so a ticked
 *   day stays ticked when cards are added later that day (ISC-74). No Tasks mark is written for it,
 *   and every Tasks mark route refuses its id (ISC-94).
 * - **Streak.** Her consecutive family days with a row, today counted once it ticks and never
 *   breaking the streak before it does: the rule her written habits follow (ISC-76).
 * - **The day.** The family day of the read, the same `dayOf` the deck's day is (ISC-115).
 *
 * Nothing before the switch marker: no task, no row. (A house with the kids
 * switch off then has the task of ../review-habit.ts, on the cards it studies now.)
 */

export const REMEMBRALL_HABIT_ID = 'provided:remembrall' as const;
/** The Remembrall's door, where tapping the task goes (ISC-77). */
export const REMEMBRALL_HREF = '/remembrall';

/** Whether this person has the task: enabled, taking part (lib/kids.ts), with at least one study deck. */
export function hasRemembrallTask(db: DB, userId: string): boolean {
  return partaker(db, userId) && decksFor(db, userId).length > 0;
}

/**
 * Nothing to study today and nothing done to her day: no answer on her cards (hers or anyone's),
 * no card buried, suspended, moved or left by stopping a deck, and no card left in any deck.
 */
function nothingDue(db: DB, userId: string, clock: SchedClock): boolean {
  const today = todayOf(clock);
  if (answersOn(db, userId, today).some((a) => a.undone_at === null)) return false;
  if (actionsOn(db, userId, today).some((a) => a.undone_at === null && LEAVES_A_CARD.has(a.kind))) return false;
  return !cardsLeftToday(db, userId, clock);
}

/** Consecutive family days with a row, ending today once it ticks, else ending yesterday. */
export function remembrallStreak(db: DB, userId: string, today: string): number {
  const days = new Set(
    db
      .query<{ day: string }, [string, string]>('SELECT day FROM scriptorium_finished_days WHERE user_id = ? AND day <= ?')
      .all(userId, today)
      .map((r) => r.day),
  );
  let streak = 0;
  for (let d = days.has(today) ? today : shiftDay(today, -1); days.has(d); d = shiftDay(d, -1)) streak += 1;
  return streak;
}

/** The contract's `dailyHabits` hook for the scriptorium module, after the switch. */
export function remembrallHabits({ db, userId, day, at }: DailyHabitsCtx): ProvidedHabit[] {
  if (!studySwitched(db) || !hasRemembrallTask(db, userId)) return [];
  const clock: SchedClock = { now: at, zone: tz() };
  const today = todayOf(clock);
  let row = getFinishedDay(db, userId, day);
  if (!row && day === today) {
    row = db.transaction(() =>
      nothingDue(db, userId, clock)
        ? recordFinishedDay(db, { userId, day, kind: 'nothing_due', answerRow: null, at: new Date(at).toISOString() }).row
        : getFinishedDay(db, userId, day),
    )();
  }
  return [
    {
      id: REMEMBRALL_HABIT_ID,
      name: 'Remembrall',
      picture: '📖',
      done: row !== null,
      streak: remembrallStreak(db, userId, today),
      href: REMEMBRALL_HREF,
    },
  ];
}

/**
 * The Today page's Remembrall line (ISC-18): the sum of the person's deck list numbers, New, Learn
 * and Due over every deck she studies, from the same queue function the deck list reads.
 */
export function remembrallWaiting(db: DB, userId: string, clock: SchedClock): { decks: number; waiting: number } {
  const rows = deckListCounts(db, userId, clock);
  return { decks: rows.length, waiting: rows.reduce((n, r) => n + r.counts.new + r.counts.learn + r.counts.due, 0) };
}
