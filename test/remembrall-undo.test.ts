// Undo on the new Remembrall (P4b): the stored before-image put back byte for byte,
// for an answer and for every card action and an options change, never a replay (ISC-26, ISC-106).
import { describe, expect, test } from 'bun:test';
import { cardAction, changeDeckOptions } from '../server/modules/scriptorium/study/actions.ts';
import { deckCounts, nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { todayOf, type SchedClock } from '../server/modules/scriptorium/study/sched.ts';
import {
  cardStateRaw,
  deckOptionsRaw,
  getAnswer,
  getCardState,
  getFinishedDay,
} from '../server/modules/scriptorium/study/store.ts';
import { UNDO_LIMIT, undoDepth, undoLast } from '../server/modules/scriptorium/study/undo.ts';
import { SAM, ALEX, answerId, grade, own, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, studyDb } from './fixtures/remembrall-study.ts';
import { answer } from '../server/modules/scriptorium/study/answer.ts';
import type { DB } from '../server/db.ts';

const MIN = 60_000;
const DAY = 86_400_000;

function house() {
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, { name: 'Undo deck', options: { newPerDay: 20 } });
  return { db, deckId };
}

/** A card taken through its learning steps to review, then reviewed once on its due day. */
function reviewed(db: DB, deckId: string, start: SchedClock): { cardId: string; clock: SchedClock } {
  const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
  grade(db, MAYA, cardId!, 3, start);
  grade(db, MAYA, cardId!, 3, later(start, 11 * MIN));
  const due = getCardState(db, cardId!, MAYA)!.due_day!;
  const clock = at(due, '09:00:00');
  grade(db, MAYA, cardId!, 3, clock);
  return { cardId: cardId!, clock: later(clock, 30 * MIN) };
}

describe('ISC-26 · undo returns the last answered card with its schedule as it was', () => {
  test('undo restores the answered card and its schedule row byte for byte', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');

    // A new card: before its first answer the person has no row. Undo removes the row again, the
    // card comes back to the screen first and the New number is as it was.
    const [first] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    makeNote(db, { deckId, kind: 'basic', place: 1 });
    const countsBefore = deckCounts(db, MAYA, deckId, noon);
    expect(nextCard(db, MAYA, deckId, noon).card?.cardId).toBe(first!);
    const result = grade(db, MAYA, first!, 4, noon);
    expect(getCardState(db, first!, MAYA)).not.toBeNull();
    const undone = undoLast(db, MAYA, later(noon, 1000));
    expect(undone?.kind).toBe('answer');
    expect(undone?.cardId).toBe(first!);
    expect(cardStateRaw(db, first!, MAYA)).toBeNull();
    expect(getAnswer(db, result.answer.answer_id)?.undone_at).not.toBeNull();
    expect(nextCard(db, MAYA, deckId, later(noon, 2000)).card?.cardId).toBe(first!);
    expect(deckCounts(db, MAYA, deckId, later(noon, 2000))).toEqual(countsBefore);

    // A review card, a learning card and a relearning card: each row comes back exactly.
    const { cardId, clock } = reviewed(db, deckId, at('2026-03-03', '08:00:00'));
    for (const rating of [1, 2, 3, 4] as const) {
      const raw = cardStateRaw(db, cardId, MAYA);
      expect(raw?.type).toEqual(['integer', '2']);
      grade(db, MAYA, cardId, rating, clock);
      expect(cardStateRaw(db, cardId, MAYA)).not.toEqual(raw);
      undoLast(db, MAYA, clock);
      expect(cardStateRaw(db, cardId, MAYA)).toEqual(raw);
    }
    grade(db, MAYA, cardId, 1, clock); // relearning now
    const relearning = cardStateRaw(db, cardId, MAYA);
    expect(relearning?.type).toEqual(['integer', '3']);
    grade(db, MAYA, cardId, 3, later(clock, 15 * MIN));
    undoLast(db, MAYA, later(clock, 16 * MIN));
    expect(cardStateRaw(db, cardId, MAYA)).toEqual(relearning);
  });

  test('undo goes newest first and stops at an empty stack', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');
    const cards = [0, 1, 2].map((place) => makeNote(db, { deckId, kind: 'basic', place }).cards[0]!);
    grade(db, MAYA, cards[0]!, 3, noon);
    cardAction(db, { owner: MAYA, cardId: cards[1]!, action: 'bury', presser: own(MAYA), clock: noon });
    grade(db, MAYA, cards[2]!, 3, noon);
    expect(undoDepth(db, MAYA, noon)).toBe(3);
    expect(undoLast(db, MAYA, noon)?.cardId).toBe(cards[2]!);
    expect(undoLast(db, MAYA, noon)?.kind).toBe('action');
    expect(undoLast(db, MAYA, noon)?.cardId).toBe(cards[0]!);
    expect(undoLast(db, MAYA, noon)).toBeNull();
    for (const card of cards) expect(getCardState(db, card, MAYA)).toBeNull();
  });
});

describe('ISC-106 · undo restores the stored before-image, never a replay', () => {
  test('undo restores the before-image after bury, suspend, forget and set due date', () => {
    const { db, deckId } = house();
    const { cardId, clock } = reviewed(db, deckId, at('2026-03-03', '08:00:00'));
    const raw = cardStateRaw(db, cardId, MAYA);
    for (const action of ['bury', 'suspend', 'forget', 'set_due'] as const) {
      cardAction(db, { owner: MAYA, cardId, action, days: 5, presser: own(MAYA), clock });
      expect(cardStateRaw(db, cardId, MAYA)).not.toEqual(raw);
      const undone = undoLast(db, MAYA, clock);
      expect(undone?.kind).toBe('action');
      expect(cardStateRaw(db, cardId, MAYA)).toEqual(raw);
    }
    // On a card she has never seen, each action makes a row and undo takes it away again.
    const [fresh] = makeNote(db, { deckId, kind: 'basic', place: 9 }).cards;
    for (const action of ['bury', 'suspend', 'forget', 'set_due'] as const) {
      cardAction(db, { owner: MAYA, cardId: fresh!, action, days: 0, presser: own(MAYA), clock });
      expect(cardStateRaw(db, fresh!, MAYA)).not.toBeNull();
      undoLast(db, MAYA, clock);
      expect(cardStateRaw(db, fresh!, MAYA)).toBeNull();
    }
  });

  test('undo of a deck options change restores the options row byte for byte', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');
    const raw = deckOptionsRaw(db, deckId);
    changeDeckOptions(db, {
      deckId,
      change: { newPerDay: 7, learningSteps: [2, 15], desiredRetention: 0.85 },
      person: ALEX,
      presser: own(ALEX),
      clock: noon,
    });
    expect(deckOptionsRaw(db, deckId)).not.toEqual(raw);
    expect(undoLast(db, ALEX, noon)?.kind).toBe('action');
    expect(deckOptionsRaw(db, deckId)).toEqual(raw);
  });

  test('an options undo is refused once another parent has changed them again', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');
    changeDeckOptions(db, { deckId, change: { newPerDay: 7 }, person: ALEX, presser: own(ALEX), clock: noon });
    changeDeckOptions(db, { deckId, change: { newPerDay: 9 }, person: SAM, presser: own(SAM), clock: later(noon, 1000) });
    expect(() => undoLast(db, ALEX, later(noon, 2000))).toThrow('changed again');
    expect(undoLast(db, SAM, later(noon, 2000))?.kind).toBe('action');
  });

  test('an options undo is refused when another parent changed them in the same millisecond', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');
    changeDeckOptions(db, { deckId, change: { newPerDay: 7 }, person: ALEX, presser: own(ALEX), clock: noon });
    changeDeckOptions(db, { deckId, change: { newPerDay: 9 }, person: SAM, presser: own(SAM), clock: noon });
    expect(() => undoLast(db, ALEX, later(noon, 1000))).toThrow('changed again');
    expect(undoLast(db, SAM, later(noon, 1000))?.kind).toBe('action');
    expect(undoLast(db, ALEX, later(noon, 2000))?.kind).toBe('action');
  });

  test('an answer after Reset Card undoes to the reset card, not to its history', () => {
    const { db, deckId } = house();
    const { cardId, clock } = reviewed(db, deckId, at('2026-03-03', '08:00:00'));
    const review = cardStateRaw(db, cardId, MAYA);
    cardAction(db, { owner: MAYA, cardId, action: 'forget', presser: own(MAYA), clock });
    const reset = cardStateRaw(db, cardId, MAYA);
    expect(reset?.type).toEqual(['integer', '0']);
    expect(reset?.stability).toEqual(['null', null]);
    grade(db, MAYA, cardId, 3, clock);
    undoLast(db, MAYA, clock);
    expect(cardStateRaw(db, cardId, MAYA)).toEqual(reset);
    undoLast(db, MAYA, clock);
    expect(cardStateRaw(db, cardId, MAYA)).toEqual(review);
  });
});

describe('the undo stack: today only, thirty steps, never unticks a day', () => {
  test('keeps thirty steps and starts each family day empty', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');
    const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    for (let i = 0; i < UNDO_LIMIT + 5; i += 1) {
      cardAction(db, { owner: MAYA, cardId: cardId!, action: i % 2 ? 'unsuspend' : 'suspend', presser: own(MAYA), clock: later(noon, i) });
    }
    expect(undoDepth(db, MAYA, noon)).toBe(UNDO_LIMIT);
    const before = db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_undo_state').get()!.n;
    expect(before).toBe(UNDO_LIMIT);
    const tomorrow = later(noon, DAY);
    expect(todayOf(tomorrow)).not.toBe(todayOf(noon));
    expect(undoDepth(db, MAYA, tomorrow)).toBe(0);
    expect(undoLast(db, MAYA, tomorrow)).toBeNull();
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_undo_state').get()!.n).toBe(0);
  });

  test('undo does not untick a finished day', () => {
    const { db, deckId } = house();
    const noon = at('2026-03-02', '12:00:00');
    const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    grade(db, MAYA, cardId!, 4, noon); // Easy: straight to a later day; nothing is left today
    expect(getFinishedDay(db, MAYA, todayOf(noon))?.kind).toBe('finished');
    undoLast(db, MAYA, later(noon, 1000));
    expect(getFinishedDay(db, MAYA, todayOf(noon))?.kind).toBe('finished');
  });

  test('undo and every writer refuse before the switch', () => {
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'Dormant' });
    const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const noon = at('2026-03-02', '12:00:00');
    const refused = (f: () => unknown) => expect(f).toThrow('not switched');
    refused(() => undoLast(db, MAYA, noon));
    refused(() => answer(db, { answerId: answerId(), owner: MAYA, cardId: cardId!, rating: 3, presser: own(MAYA), clock: noon }));
    refused(() => cardAction(db, { owner: MAYA, cardId: cardId!, action: 'bury', presser: own(MAYA), clock: noon }));
    refused(() => changeDeckOptions(db, { deckId, change: { newPerDay: 1 }, person: ALEX, presser: own(ALEX), clock: noon }));
    for (const table of ['scriptorium_card_state', 'scriptorium_answers', 'scriptorium_actions', 'scriptorium_undo']) {
      expect(db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()!.n).toBe(0);
    }
  });
});
