import type { DB } from '../../db.ts';
import type { DailyHabitsCtx, ProvidedHabit } from '../../module.ts';
import { kidsOff, partaker } from '../../lib/kids.ts';
import { dayOf, shiftDay, startOfDay } from '../calendar/time.ts';
import { usesOldScheduler } from './anki-state.ts';
import { dueCount, planDay } from './queue.ts';
import { REMEMBRALL_HABIT_ID } from './study/habit.ts';

/** The cards themselves, where tapping the task goes. */
const REVIEW_HREF = '/review';

/** Whether this person has ever answered a card, read a new verse through (a rating of 0), or practised a passage, in the store before the switch. */
function everReviewed(db: DB, userId: string): boolean {
  return !!db.query('SELECT 1 FROM reviews WHERE user_id = ? AND undone_at IS NULL LIMIT 1').get(userId)
    || !!db.query('SELECT 1 FROM guided_days WHERE user_id = ? AND spent_ms > 0 LIMIT 1').get(userId);
}

/** Whether this person answered a card, or practised a passage, on that family day in the store before the switch. */
function reviewedOn(db: DB, userId: string, day: string): boolean {
  const from = new Date(startOfDay(day)).toISOString(), to = new Date(startOfDay(shiftDay(day, 1))).toISOString();
  return !!db.query('SELECT 1 FROM reviews WHERE user_id = ? AND undone_at IS NULL AND reviewed_at >= ? AND reviewed_at < ? LIMIT 1').get(userId, from, to)
    || !!db.query('SELECT 1 FROM guided_days WHERE user_id = ? AND day = ? AND spent_ms > 0').get(userId, day);
}

/**
 * Whether a learning step still comes back later that family day ("Good, 10m"). The day's plan at each
 * step's own time decides, so a card the day would not serve (put away, or over the day's limit) holds nothing up.
 */
function stepLaterToday(db: DB, userId: string, at: number): boolean {
  const from = new Date(at).toISOString(), to = new Date(startOfDay(shiftDay(dayOf(at), 1))).toISOString();
  const steps = db
    .query<{ due: string }, [string, string, string]>(
      `SELECT due FROM review_state WHERE user_id = ?1 AND state IN (1, 3) AND suspended = 0 AND due > ?2 AND due < ?3
       UNION
       SELECT due FROM verse_state WHERE user_id = ?1 AND state IN (1, 3) AND suspended = 0 AND due > ?2 AND due < ?3
       ORDER BY due`,
    )
    .all(userId, from, to);
  return steps.some((s) => planDay(db, userId, new Date(s.due)).cards.some((c) => c.state === 1 || c.state === 3));
}

/**
 * The daily Remembrall task (study/habit.ts) before the switch to the new card store, for a house with
 * the kids switch off. Its holders take part, have studied before (the sample decks put every adult in,
 * asked or not), and have a card to review today or reviewed the last of them today. It ticks when none
 * are left and no learning step comes back later today, and its streak is the days in a row with a review, today counted once it ticks. Today only:
 * nothing records what an earlier day had left. It stores nothing: the new card store must stay empty
 * until the switch.
 */
export function reviewHabits({ db, userId, day, at }: DailyHabitsCtx): ProvidedHabit[] {
  if (!kidsOff(db) || day !== dayOf(at) || !partaker(db, userId) || !usesOldScheduler(db, userId)) return [];
  if (!everReviewed(db, userId)) return [];
  const done = dueCount(db, userId, new Date(at)) === 0 && !stepLaterToday(db, userId, at);
  if (done && !reviewedOn(db, userId, day)) return [];
  let streak = done ? 1 : 0;
  for (let d = shiftDay(day, -1); reviewedOn(db, userId, d); d = shiftDay(d, -1)) streak += 1;
  return [{ id: REMEMBRALL_HABIT_ID, name: 'Remembrall', picture: '📖', done, streak, href: REVIEW_HREF }];
}
