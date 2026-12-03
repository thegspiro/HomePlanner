// One answer changes one schedule row on the new Remembrall (P4b): that card, that
// person, and no other card's and no other person's (ISC-36). Seeded houses where three people share
// decks; every answer and every card action is checked against a dump of every schedule row.
import { describe, expect, test } from 'bun:test';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { cardAction } from '../server/modules/scriptorium/study/actions.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { allStates, changedRows, grade, own, switchOn } from './fixtures/remembrall-answers.ts';
import { LEO, MAYA, NORA, at, between, later, pick, random, randomDeck, someRating, studyDb } from './fixtures/remembrall-study.ts';

const PEOPLE = [MAYA, LEO, NORA];

describe('ISC-36 · an answer changes that card for that person and nothing else', () => {
  test('one answer changes exactly one schedule row', () => {
    let answers = 0;
    let actions = 0;
    let sharedRowsSeen = 0;
    for (let seed = 1; seed <= 16; seed += 1) {
      const rnd = random(seed * 7919);
      const db = studyDb();
      switchOn(db);
      const decks = [0, 1].map((i) => randomDeck(db, rnd, { name: `Deck ${seed}.${i}`, members: PEOPLE }).deckId);
      const start = at('2026-06-01', '08:00:00');
      for (let day = 0; day < 6; day += 1) {
        let clock = at(shiftDay(todayOf(start), day * between(rnd, 1, 3)), '08:00:00');
        for (let turn = 0; turn < 25; turn += 1) {
          const person = pick(rnd, PEOPLE);
          const deckId = pick(rnd, decks);
          const queue = deckQueue(db, person, deckId, clock).cards;
          if (queue.length === 0) continue;
          const card = queue[Math.floor(rnd() * Math.min(queue.length, 3))]!;
          const before = allStates(db);
          const key = `${card.cardId}/${person}`;
          if (rnd() < 0.15) {
            // An action may leave the row as it was (Reset Card on a card that is new already), so
            // it changes at most that one row.
            const action = pick(rnd, ['bury', 'suspend', 'forget', 'set_due'] as const);
            cardAction(db, { owner: person, cardId: card.cardId, action, days: between(rnd, 0, 9), presser: own(person), clock });
            const changed = changedRows(before, allStates(db));
            expect(changed.filter((k) => k !== key)).toEqual([]);
            actions += 1;
          } else {
            grade(db, person, card.cardId, someRating(rnd), clock);
            expect(changedRows(before, allStates(db))).toEqual([key]);
            answers += 1;
          }
          // The others' rows for the same shared card are untouched, and some exist to be touched.
          for (const other of PEOPLE) if (other !== person && before.has(`${card.cardId}/${other}`)) sharedRowsSeen += 1;
          clock = later(clock, between(rnd, 1, 12) * 60_000);
        }
      }
    }
    expect(answers).toBeGreaterThan(800);
    expect(actions).toBeGreaterThan(100);
    expect(sharedRowsSeen).toBeGreaterThan(300);
  }, { timeout: 20_000 });
});
