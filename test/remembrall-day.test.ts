// ISC-115 (P9; behaviour row AB-41): the deck's day and the Remembrall task's day turn
// over at the same moment, the family day's midnight (Alex's departure from Anki's 4 AM, 13:45).
import { afterEach, expect, test } from 'bun:test';
import { dayOf, instantOf, shiftDay } from '../server/modules/calendar/time.ts';
import { deckCounts } from '../server/modules/scriptorium/study/queue.ts';
import { nextDayAt, todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { REMEMBRALL_HABIT_ID } from '../server/modules/scriptorium/study/habit.ts';
import { listFor } from '../server/modules/tasks/model.ts';
import { userId } from '../server/seed.ts';
import { studyDeck } from './fixtures/remembrall-answers.ts';
import { ZONE } from './fixtures/remembrall-study.ts';
import { taskHouse } from './fixtures/remembrall-task.ts';
import { cleanupTasks } from './fixtures/tasks.ts';

afterEach(cleanupTasks);

const MAYA = userId('Maya');

test("the deck day turns over at the family day's midnight", () => {
  const h = taskHouse();
  // One new card a day: today she learns the first; the second waits for tomorrow.
  const { deckId } = h.deck('Family Verses', ['Maya'], 2, 1);
  const today = todayOf(h.now());
  studyDeck(h.db, MAYA, deckId, h.now(), () => 4);

  const midnight = instantOf(shiftDay(today, 1), '00:00:00', ZONE);
  expect(nextDayAt(h.now())).toBe(midnight);
  const read = (now: number) => {
    const clock = { now, zone: ZONE };
    const task = listFor(h.db, MAYA, dayOf(now, ZONE), now).find((i) => i.id === REMEMBRALL_HABIT_ID)!;
    return { deckDay: todayOf(clock), taskDay: task.day, counts: deckCounts(h.db, MAYA, deckId, clock), done: task.done };
  };

  // The last instant of today: both read today, the deck is finished and the task is done.
  expect(read(midnight - 1)).toEqual({ deckDay: today, taskDay: today, counts: { new: 0, learn: 0, due: 0 }, done: true });
  // The first instant of tomorrow: both read tomorrow, the new card is in and the task is not done.
  const tomorrow = shiftDay(today, 1);
  expect(read(midnight)).toEqual({ deckDay: tomorrow, taskDay: tomorrow, counts: { new: 1, learn: 0, due: 0 }, done: false });
  // Not at 4 AM, as Anki would: an hour before midnight is still today on both.
  expect(read(midnight - 3_600_000)).toMatchObject({ deckDay: today, taskDay: today, done: true });
});
