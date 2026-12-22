// The daily review task while the kids switch is off: on the cards the house studies now, and after the switch
// to the new card store for everyone who takes part. With kids on, both are as shipped.
import { afterEach, describe, expect, test } from 'bun:test';
import { Rating } from 'ts-fsrs';
import { setHouseSettings } from '../server/house-settings.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { reviewHabits } from '../server/modules/scriptorium/review-habit.ts';
import { setPrefs } from '../server/modules/scriptorium/prefs.ts';
import { dueCount, gradeCard, undoLast } from '../server/modules/scriptorium/queue.ts';
import { listFor } from '../server/modules/tasks/model.ts';
import { userId } from '../server/seed.ts';
import { taskHouse } from './fixtures/remembrall-task.ts';
import { cleanupTasks } from './fixtures/tasks.ts';

afterEach(cleanupTasks);

const SAM = userId('Sam'), MAYA = userId('Maya'), ALEX = userId('Alex');
const TODAY = '2026-10-24';

/** The house before the switch: one deck of `cards` plain cards, studied by `members`. */
function before(cards: number, members = [SAM], kids: 'on' | 'off' = 'off') {
  const h = taskHouse({ switched: false });
  setHouseSettings(h.db, { kids });
  const at = new Date('2026-10-01T12:00:00Z').toISOString();
  h.db.query("INSERT INTO decks (id, slug, name, created_at) VALUES ('deck_a', 'capitals', 'Capitals', ?)").run(at);
  for (const m of members) h.db.query("INSERT INTO deck_members (deck_id, user_id, added_at) VALUES ('deck_a', ?, ?)").run(m, at);
  for (let i = 0; i < cards; i++) {
    h.db.query("INSERT INTO notes (id, deck_id, kind, prompt, text, sort, created_at, updated_at) VALUES (?, 'deck_a', 'basic', ?, 'A', ?, ?, ?)").run(`note_${i}`, `Q${i}`, i, at, at);
    h.db.query("INSERT INTO cards (id, note_id, template, ord, created_at) VALUES (?, ?, 'basic', 0, ?)").run(`card_${i}`, `note_${i}`, at);
  }
  const habit = (who = SAM, day = TODAY) => reviewHabits({ db: h.db, userId: who, day, at: Date.now() })[0] ?? null;
  const studied = (who: string, day: string, rating = 3) =>
    h.db.query("INSERT INTO reviews (card_id, user_id, rating, state_before, due_after, reviewed_at) VALUES ('card_0', ?, ?, 2, ?, ?)").run(who, rating, `${day}T18:00:00.000Z`, `${day}T17:00:00.000Z`);
  const answer = (card: string, who = SAM) => { dueCount(h.db, who); gradeCard(h.db, who, card, Rating.Easy); };
  return { ...h, habit, studied, answer };
}

describe('before the switch, kids off', () => {
  test('someone put in a deck who never studied has no task; the first answer brings it, the last ticks it', () => {
    const h = before(2);
    expect(dueCount(h.db, SAM)).toBeGreaterThan(0);
    expect(h.habit()).toBeNull();
    h.answer('card_0');
    expect(h.habit()).toMatchObject({ name: 'Remembrall', done: false, streak: 0, href: '/review' });
    h.answer('card_1');
    expect(dueCount(h.db, SAM)).toBe(0);
    expect(h.habit()).toMatchObject({ done: true, streak: 1 });
    // Taking the last answer back opens the card, and the task with it.
    undoLast(h.db, SAM);
    expect(h.habit()).toMatchObject({ done: false, streak: 0 });
  });

  test('a day with nothing to review and nothing reviewed has no task', () => {
    const h = before(1);
    h.studied(SAM, '2026-10-20');
    dueCount(h.db, SAM);
    h.db.query("UPDATE review_state SET state = 2, reps = 1, due = '2026-11-20T00:00:00.000Z' WHERE user_id = ?").run(SAM);
    expect(h.habit()).toBeNull();
  });

  test('the streak is the days in a row with a review, today counted only once it ticks', () => {
    const h = before(1);
    for (const back of [5, 3, 2, 1]) h.studied(SAM, shiftDay(TODAY, -back));
    expect(h.habit()).toMatchObject({ done: false, streak: 3 });
    h.answer('card_0');
    expect(h.habit()).toMatchObject({ done: true, streak: 4 });
  });

  test('a day whose only work was reading a new verse through still counts, and ticks', () => {
    const h = before(1);
    h.studied(SAM, TODAY, 0);
    expect(h.habit()).toMatchObject({ done: false, streak: 0 });
    h.db.query("UPDATE review_state SET state = 2, reps = 1, due = '2026-11-20T00:00:00.000Z' WHERE user_id = ?").run(SAM);
    expect(h.habit()).toMatchObject({ done: true, streak: 1 });
  });

  test('a card that comes back in a few minutes keeps it open; one put away, held by the limit or due tomorrow does not', () => {
    const h = before(1);
    dueCount(h.db, SAM);
    gradeCard(h.db, SAM, 'card_0', Rating.Good);
    const step = h.db.query<{ state: number; due: string }, [string]>('SELECT state, due FROM review_state WHERE user_id = ?').get(SAM)!;
    expect(step.state).toBe(1);
    expect(Date.parse(step.due)).toBeGreaterThan(Date.now());
    expect(dueCount(h.db, SAM)).toBe(0);
    expect(h.habit()).toMatchObject({ done: false, streak: 0 });

    const set = (sql: string) => h.db.query(`UPDATE review_state SET ${sql} WHERE user_id = ?`).run(SAM);
    set('suspended = 1');
    expect(h.habit()).toMatchObject({ done: true, streak: 1 });
    set('suspended = 0');
    expect(h.habit()).toMatchObject({ done: false });
    setPrefs(h.db, SAM, { max_reviews_per_day: 60 });
    h.db.query('UPDATE scheduler_prefs SET max_reviews_per_day = 0 WHERE user_id = ?').run(SAM); // the day's limit is spent
    expect(h.habit()).toMatchObject({ done: true });
    setPrefs(h.db, SAM, { max_reviews_per_day: 60 });
    expect(h.habit()).toMatchObject({ done: false });
    set("due = '2026-10-26T12:00:00.000Z'");
    expect(h.habit()).toMatchObject({ done: true, streak: 1 });
  });

  test('today only, never a guest or someone disabled, and nothing goes into the new card store', () => {
    const h = before(2);
    h.studied(SAM, shiftDay(TODAY, -1));
    expect(h.habit(SAM, shiftDay(TODAY, -1))).toBeNull();
    expect(h.habit(SAM, shiftDay(TODAY, 1))).toBeNull();
    expect(h.habit()).not.toBeNull();
    expect(h.finishedDays('Sam')).toEqual([]);
    h.db.query("UPDATE users SET role = 'guest' WHERE id = ?").run(SAM);
    expect(h.habit()).toBeNull();
    h.db.query("UPDATE users SET role = 'admin', disabled_at = '2026-10-01' WHERE id = ?").run(SAM);
    expect(h.habit()).toBeNull();
  });

  test('it is one row on the person’s own list, opening the cards, and refuses a Tasks tick', async () => {
    const h = before(2);
    h.studied(SAM, shiftDay(TODAY, -1));
    expect(h.habit(SAM)).toBeTruthy();
    const row = listFor(h.db, SAM).filter((i) => i.id === 'provided:remembrall');
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({ done: false, habit: true, href: '/review' });
    expect((await h.json('Sam', '/api/m/tasks/marks', 'POST', { task_id: 'provided:remembrall', done: true })).status).toBeGreaterThanOrEqual(400);
  });
});

test('before the switch, kids on: nobody has the task, studying or not', () => {
  const h = before(2, [SAM, MAYA], 'on');
  for (const who of [SAM, MAYA]) { h.studied(who, shiftDay(TODAY, -1)); expect(h.habit(who)).toBeNull(); }
});

describe('after the switch', () => {
  test('kids off gives the task to a Keeper who studies a deck; kids on takes it back', async () => {
    const h = taskHouse();
    h.deck('Capitals', ['Sam', 'Maya'], 2);
    expect(await h.habit('Sam')).toBeNull();
    setHouseSettings(h.db, { kids: 'off' });
    expect(await h.habit('Sam')).toMatchObject({ done: false, href: '/remembrall' });
    expect(await h.habit('Maya')).toMatchObject({ done: false });
    expect(await h.habit('Alex')).toBeNull();
    setHouseSettings(h.db, { kids: 'on' });
    expect(await h.habit('Sam')).toBeNull();
  });

  test('the stats page lists the adults who study only while kids are off', async () => {
    const h = taskHouse();
    h.deck('Capitals', ['Sam', 'Maya'], 2);
    const names = async () => ((await h.json('Alex', '/api/m/scriptorium/study/family')).body.girls as { id: string }[]).map((g) => g.id);
    expect(await names()).toEqual([MAYA]);
    setHouseSettings(h.db, { kids: 'off' });
    expect((await names()).sort()).toEqual([MAYA, SAM].sort());
    expect(await names()).not.toContain(ALEX);
  });
});
