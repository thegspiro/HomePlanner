// Which weights schedule an answer on the new Remembrall (P4b): the deck's starting
// weights, or a person's fit made after the switch from answers given after it; never a fit the old
// Remembrall made (ISC-107).
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { answersOnLiveCards, weightsFor } from '../server/modules/scriptorium/study/answer.ts';
import { FSRS6_DEFAULT_WEIGHTS, FAMILY_VERSES_WEIGHTS, nextMemory } from '../server/modules/scriptorium/study/sched.ts';
import { insertParams } from '../server/modules/scriptorium/study/store.ts';
import { undoLast } from '../server/modules/scriptorium/study/undo.ts';
import { SWITCHED_AT, grade, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, makeVerse, studyDb } from './fixtures/remembrall-study.ts';

/** An old Remembrall fit for Maya, adopted and in force on the old scheduler. */
function oldFit(db: ReturnType<typeof studyDb>): void {
  const weights = FSRS6_DEFAULT_WEIGHTS.map((w, i) => (i < 4 ? w * 3 : w));
  db.query(
    `INSERT INTO scheduler_params (id, user_id, weights, reviews, adopted, created_at) VALUES ('old_fit', ?, ?, 900, 1, '2025-12-01T00:00:00.000Z')`,
  ).run(MAYA, JSON.stringify(weights));
  db.query(
    `INSERT INTO scheduler_prefs (user_id, params_id, updated_at) VALUES (?, 'old_fit', '2025-12-01T00:00:00.000Z')
     ON CONFLICT(user_id) DO UPDATE SET params_id = 'old_fit'`,
  ).run(MAYA);
}

function house() {
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, { name: 'Fit deck', options: { newPerDay: 20 } });
  const cards = [0, 1, 2, 3].map((place) => makeNote(db, { deckId, kind: 'basic', place }).cards[0]!);
  return { db, deckId, cards };
}

const firstGood = (weights: readonly number[]) => nextMemory(null, 0, 3, weights, 0.9).stability;

describe('ISC-107 · only post-switch fits, or the starting weights, schedule an answer', () => {
  test('an old fit is never applied after the switch', () => {
    const { db, deckId, cards } = house();
    oldFit(db);
    const noon = at('2026-09-07', '12:00:00');
    const result = grade(db, MAYA, cards[0]!, 3, noon);
    // The deck's starting weights (the deck file's own), not the old fit.
    expect(weightsFor(db, MAYA, deckId)).toEqual({ weights: FAMILY_VERSES_WEIGHTS, paramsId: null });
    expect(result.answer.stability_after).toBe(firstGood(FAMILY_VERSES_WEIGHTS));
    expect(result.answer.params_id).toBeNull();
    expect(firstGood(FAMILY_VERSES_WEIGHTS)).not.toBe(firstGood(FSRS6_DEFAULT_WEIGHTS.map((w, i) => (i < 4 ? w * 3 : w))));
  });

  test('a fit made after the switch from answers given after it is used, and named on the answer', () => {
    const { db, deckId, cards } = house();
    const noon = at('2026-09-07', '12:00:00');
    const seed = grade(db, MAYA, cards[0]!, 3, noon);
    const id = insertParams(db, { userId: MAYA, deckId, weights: [...FSRS6_DEFAULT_WEIGHTS], firstAnswerRow: seed.answer.id, at: '2026-09-07T18:00:00.000Z' });
    expect(weightsFor(db, MAYA, deckId)).toEqual({ weights: [...FSRS6_DEFAULT_WEIGHTS], paramsId: id });
    const result = grade(db, MAYA, cards[1]!, 3, later(noon, 60_000));
    expect(result.answer.params_id).toBe(id);
    expect(result.answer.stability_after).toBe(firstGood(FSRS6_DEFAULT_WEIGHTS));
  });

  test('a fit made before the switch, or on answers from before it, is not in use', () => {
    const { db, deckId, cards } = house();
    const noon = at('2026-09-07', '12:00:00');
    const seed = grade(db, MAYA, cards[0]!, 3, noon);
    insertParams(db, { userId: MAYA, deckId, weights: [...FSRS6_DEFAULT_WEIGHTS], firstAnswerRow: seed.answer.id, at: '2025-12-31T00:00:00.000Z' });
    expect(weightsFor(db, MAYA, deckId).paramsId).toBeNull();

    // A fit whose input begins with an answer dated before the switch.
    db.query(
      `INSERT INTO scriptorium_answers (answer_id, card_id, user_id, by_user, by_actor, rating, type_before, type_after,
         interval_before, interval_after, stability_after, difficulty_after, due_after, answered_at, day)
       VALUES ('early-answer-0001', ?, ?, ?, ?, 3, 0, 1, 0, 0, 2.3, 5, '2025-12-20T00:10:00.000Z', '2025-12-20T00:00:00.000Z', '2025-12-19')`,
    ).run(cards[1]!, MAYA, MAYA, `user:${MAYA}`);
    const early = db.query<{ id: number }, []>("SELECT id FROM scriptorium_answers WHERE answer_id = 'early-answer-0001'").get()!.id;
    insertParams(db, { userId: MAYA, deckId, weights: [...FSRS6_DEFAULT_WEIGHTS], firstAnswerRow: early, at: '2026-09-08T00:00:00.000Z' });
    expect(weightsFor(db, MAYA, deckId).paramsId).toBeNull();
    // A fit made from someone else's answers is not hers either.
    insertParams(db, { userId: MAYA, deckId, weights: [...FSRS6_DEFAULT_WEIGHTS], firstAnswerRow: 999_999, at: '2026-09-09T00:00:00.000Z' });
    expect(weightsFor(db, MAYA, deckId).paramsId).toBeNull();
    expect(grade(db, MAYA, cards[2]!, 3, later(noon, 60_000)).answer.stability_after).toBe(firstGood(FAMILY_VERSES_WEIGHTS));
  });

  test("a fit's input is her answers given after the switch on live cards, undone ones left out", () => {
    const { db, deckId, cards } = house();
    const noon = at('2026-09-07', '12:00:00');
    const kept = grade(db, MAYA, cards[0]!, 3, noon);
    grade(db, MAYA, cards[1]!, 3, later(noon, 1000));
    undoLast(db, MAYA, later(noon, 2000));
    // An answer on a card id the new store does not hold (an old card's id) is not a live card's.
    db.query(
      `INSERT INTO scriptorium_answers (answer_id, card_id, user_id, by_user, by_actor, rating, type_before, type_after,
         interval_before, interval_after, stability_after, difficulty_after, due_after, answered_at, day)
       VALUES ('stray-answer-0001', 'card_old_one', ?, ?, ?, 3, 0, 1, 0, 0, 2.3, 5, '2026-09-07T17:10:00.000Z', '2026-09-07T17:00:00.000Z', '2026-09-07')`,
    ).run(MAYA, MAYA, `user:${MAYA}`);
    expect(answersOnLiveCards(db, MAYA, deckId).map((a) => a.id)).toEqual([kept.answer.id]);
    expect(SWITCHED_AT < kept.answer.answered_at).toBe(true);
  });

  test("a verse that is no longer live drops its answers from a fit's input, as study refuses its cards", () => {
    const { db, deckId, cards } = house();
    const noon = at('2026-09-07', '12:00:00');
    const verse = makeVerse(db, { deckId, reference: 'Psalm 23:1', position: 0, pile: { words: 1, whole: true } });
    const plain = grade(db, MAYA, cards[0]!, 3, noon);
    grade(db, MAYA, verse.cards[0]!, 3, later(noon, 1000));
    expect(answersOnLiveCards(db, MAYA, deckId)).toHaveLength(2);
    db.query("UPDATE scriptorium_verses SET status = 'waiting' WHERE id = ?").run(verse.verseId);
    expect(answersOnLiveCards(db, MAYA, deckId).map((a) => a.id)).toEqual([plain.answer.id]);
  });

  test('the new study code never reads the old fits', () => {
    const dir = join(import.meta.dir, '../server/modules/scriptorium/study');
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source).not.toMatch(/(FROM|JOIN|INTO|UPDATE)\s+scheduler_(params|prefs)/i);
      expect(source).not.toMatch(/from '\.\.\/(scheduler|prefs|optimize|queue)\.ts'/);
    }
  });
});
