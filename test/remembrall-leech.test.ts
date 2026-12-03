// Leeches on the new Remembrall (P4b): a card failed eight times is marked a leech and,
// with the deck file's own action (tag only), stays in the queue (ISC-46; Anki `leechFails` 8,
// `leechAction` 1).
import { describe, expect, test } from 'bun:test';
import { nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { getCardState } from '../server/modules/scriptorium/study/store.ts';
import { grade, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, studyDb } from './fixtures/remembrall-study.ts';
import type { DeckOptions } from '../server/modules/scriptorium/study/store.ts';

const MIN = 60_000;

/** Learn the card, then fail it on each of its review days until it has `lapses` lapses. */
function failUntil(options: Partial<DeckOptions>, lapses: number) {
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, { name: 'Leech deck', options });
  const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
  let clock = at('2026-08-03', '09:00:00');
  grade(db, MAYA, cardId!, 3, clock);
  grade(db, MAYA, cardId!, 3, later(clock, 11 * MIN));
  const marks: number[] = [];
  for (let lapse = 1; lapse <= lapses; lapse += 1) {
    const due = getCardState(db, cardId!, MAYA)!.due_day!;
    clock = at(due, '09:00:00');
    expect(nextCard(db, MAYA, deckId, clock).card?.cardId).toBe(cardId!);
    grade(db, MAYA, cardId!, 1, clock); // Again on the review: one more lapse, relearning for 10 minutes
    const state = getCardState(db, cardId!, MAYA)!;
    expect(state.lapses).toBe(lapse);
    marks.push(state.leech);
    if (state.suspended === 1) break;
    // Its relearning step up, Good takes it back to review.
    const back = later(clock, 16 * MIN);
    expect(nextCard(db, MAYA, deckId, back).card?.cardId).toBe(cardId!);
    grade(db, MAYA, cardId!, 3, back);
  }
  return { db, deckId, cardId: cardId!, clock, marks };
}

describe('ISC-46 · a card failed eight times is a leech and stays in the queue', () => {
  test('the eighth lapse marks the card a leech and keeps it in the queue', () => {
    const db = studyDb();
    switchOn(db);
    const deckId = makeDeck(db, { name: 'Eight', options: {} });
    const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    let clock = at('2026-08-03', '09:00:00');
    grade(db, MAYA, cardId!, 3, clock);
    grade(db, MAYA, cardId!, 3, later(clock, 11 * MIN));
    for (let lapse = 1; lapse <= 8; lapse += 1) {
      clock = at(getCardState(db, cardId!, MAYA)!.due_day!, '09:00:00');
      grade(db, MAYA, cardId!, 1, clock);
      const state = getCardState(db, cardId!, MAYA)!;
      expect(state.lapses).toBe(lapse);
      expect(state.leech).toBe(lapse >= 8 ? 1 : 0);
      if (lapse < 8) grade(db, MAYA, cardId!, 3, later(clock, 16 * MIN));
    }
    // Marked, not removed: still relearning, not suspended, and served when its step is up.
    const leech = getCardState(db, cardId!, MAYA)!;
    expect(leech).toMatchObject({ leech: 1, suspended: 0, type: 3 });
    const back = later(clock, 16 * MIN);
    expect(nextCard(db, MAYA, deckId, back).card?.cardId).toBe(cardId!);
    // And it stays marked after it is passed again.
    grade(db, MAYA, cardId!, 3, back);
    expect(getCardState(db, cardId!, MAYA)!.leech).toBe(1);
  });

  test('a deck whose leech action is suspend suspends the card at its eighth lapse', () => {
    const { db, deckId, cardId, clock, marks } = failUntil({ leechAction: 'suspend' }, 8);
    expect(marks).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(getCardState(db, cardId, MAYA)).toMatchObject({ leech: 1, suspended: 1 });
    expect(nextCard(db, MAYA, deckId, later(clock, 16 * MIN)).card).toBeNull();
  });

  test("the threshold is the deck's own", () => {
    const { marks } = failUntil({ leechThreshold: 3 }, 3);
    expect(marks).toEqual([0, 0, 1]);
  });
});
