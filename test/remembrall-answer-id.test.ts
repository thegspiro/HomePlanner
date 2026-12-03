// One answer per answer id on the new Remembrall (P4b): the id the study screen makes
// for each card it shows decides what is one answer (ISC-125). Also the button times: the preview
// and the answer use the same fuzz number and load, so a button's time is the time its grade
// writes (ISC-22, on P2b's balancer).
import { describe, expect, test } from 'bun:test';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { answer, loadFor, previewCard } from '../server/modules/scriptorium/study/answer.ts';
import { intervalOf, todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { cardStateRaw, getCardState, putCardState } from '../server/modules/scriptorium/study/store.ts';
import { answerId, grade, own, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, studyDb } from './fixtures/remembrall-study.ts';

const count = (db: ReturnType<typeof studyDb>) =>
  db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_answers').get()!.n;

function house() {
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, { name: 'Ids deck', options: { newPerDay: 20 } });
  const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
  return { db, deckId, cardId: cardId! };
}

describe('ISC-125 · each answer carries an id made by the screen', () => {
  test('two answers with two ids inside two seconds are two rows', () => {
    const { db, cardId } = house();
    const noon = at('2026-05-04', '12:00:00');
    const first = answer(db, { answerId: answerId(), owner: MAYA, cardId, rating: 1, presser: own(MAYA), clock: noon });
    const second = answer(db, { answerId: answerId(), owner: MAYA, cardId, rating: 3, presser: own(MAYA), clock: later(noon, 400) });
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(false);
    expect(count(db)).toBe(2);
    expect(getCardState(db, cardId, MAYA)?.reps).toBe(2);
  });

  test('the same answer id twice is one row', () => {
    const { db, cardId } = house();
    const noon = at('2026-05-04', '12:00:00');
    const id = answerId();
    const first = answer(db, { answerId: id, owner: MAYA, cardId, rating: 3, presser: own(MAYA), clock: noon });
    const raw = cardStateRaw(db, cardId, MAYA);
    // A retry minutes later, after a lost reply, is still the same answer.
    const again = answer(db, { answerId: id, owner: MAYA, cardId, rating: 3, presser: own(MAYA), clock: later(noon, 5 * 60_000) });
    expect(again.duplicate).toBe(true);
    expect(again.answer).toEqual(first.answer);
    expect(count(db)).toBe(1);
    expect(cardStateRaw(db, cardId, MAYA)).toEqual(raw);
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_undo').get()!.n).toBe(1);
  });

  test('an answer id already used for another card is refused', () => {
    const { db, deckId, cardId } = house();
    const [other] = makeNote(db, { deckId, kind: 'basic', place: 1 }).cards;
    const noon = at('2026-05-04', '12:00:00');
    const id = answerId();
    answer(db, { answerId: id, owner: MAYA, cardId, rating: 3, presser: own(MAYA), clock: noon });
    expect(() => answer(db, { answerId: id, owner: MAYA, cardId: other!, rating: 3, presser: own(MAYA), clock: noon })).toThrow(
      'another card',
    );
    expect(getCardState(db, other!, MAYA)).toBeNull();
    expect(() => answer(db, { answerId: 'short', owner: MAYA, cardId, rating: 3, presser: own(MAYA), clock: noon })).toThrow('answer id');
    expect(() => answer(db, { answerId: answerId(), owner: MAYA, cardId, rating: 5 as 4, presser: own(MAYA), clock: noon })).toThrow('grade');
    expect(count(db)).toBe(1);
  });

  test('a suspended or buried card cannot be answered', () => {
    const { db, cardId } = house();
    const noon = at('2026-05-04', '12:00:00');
    grade(db, MAYA, cardId, 3, noon);
    const s = getCardState(db, cardId, MAYA)!;
    putCardState(db, cardId, MAYA, { ...s, suspended: 1 });
    expect(() => grade(db, MAYA, cardId, 3, noon)).toThrow('not in the queue');
    putCardState(db, cardId, MAYA, { ...s, buried_on: todayOf(noon), buried_kind: 'manual' });
    expect(() => grade(db, MAYA, cardId, 3, noon)).toThrow('not in the queue');
    expect(count(db)).toBe(1);
  });
});

describe('ISC-22 · the preview and the answer use the same fuzz number and load', () => {
  test("each button's time is the time its grade writes, with the load balancer weighing her own days", () => {
    const db = studyDb();
    switchOn(db);
    const deckId = makeDeck(db, { name: 'Balanced', options: { newPerDay: 200 } });
    const start = at('2026-05-04', '08:00:00');
    const today = todayOf(start);
    // A background of her own review cards on the days ahead, so the balancer has days to weigh.
    for (let d = 1; d <= 60; d += 1) {
      for (let k = 0; k < (d * 7) % 4; k += 1) {
        const [bg] = makeNote(db, { deckId, kind: 'basic', place: 1000 + d * 10 + k }).cards;
        putCardState(db, bg!, MAYA, {
          type: 2, due_at: null, due_day: shiftDay(today, d), interval_days: d, stability: d, difficulty: 5, step: 0,
          reps: 3, lapses: 0, last_review_at: null, last_review_day: today, suspended: 0, buried_on: null, buried_kind: null, leech: 0,
        });
      }
    }
    const cards = Array.from({ length: 40 }, (_, i) => makeNote(db, { deckId, kind: 'basic', place: i }).cards[0]!);
    let checked = 0;
    let balancedReviews = 0;
    for (let day = 0; day < 40; day += 1) {
      const clock = at(shiftDay(today, day), '08:00:00');
      for (const [i, cardId] of cards.entries()) {
        const state = getCardState(db, cardId, MAYA);
        const due = state === null || state.type !== 2 ? day === 0 : state.due_day === todayOf(clock);
        if (!due) continue;
        const rating = (((i + day) % 5) + 1 > 4 ? 3 : ((i + day) % 5) + 1) as 1 | 2 | 3 | 4;
        let now = clock;
        // Through the learning steps on the first day, then one review on each due day.
        for (let k = 0; k < 4; k += 1) {
          const preview = previewCard(db, MAYA, cardId, now);
          const load = loadFor(db, MAYA, deckId, db.query<{ note_id: string }, [string]>('SELECT note_id FROM scriptorium_cards WHERE id = ?').get(cardId)!.note_id, now);
          if (load.dueByDay.some((n) => n > 0)) balancedReviews += 1;
          const r = k === 0 ? rating : 3;
          const written = grade(db, MAYA, cardId, r, now);
          expect(written.label).toBe(preview.labels[r - 1]!);
          const shown = intervalOf(preview.states[(['again', 'hard', 'good', 'easy'] as const)[r - 1]!], now);
          if ('days' in shown) {
            const after = written.state!;
            const dueDay = after.due_day ?? todayOf({ now: Date.parse(after.due_at!), zone: now.zone });
            expect(dueDay).toBe(shiftDay(todayOf(now), shown.days));
          }
          checked += 1;
          if (written.state!.type === 2) break;
          now = later(now, 11 * 60_000);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(balancedReviews).toBeGreaterThan(50);
  });
});
