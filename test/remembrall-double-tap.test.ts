// A double tap on a grade on the new Remembrall (P4b), the server half: the screen sends
// the shown card's one answer id with each tap, and the server records one answer (ISC-33).
// The client half (P8a): the real study screen sends one answer for a double tap, its buttons stay
// disabled until the reply, and a tap that reaches an older render's button sends nothing.
import { afterEach, describe, expect, test } from 'bun:test';
import { field, studyHouse } from './fixtures/remembrall-client.ts';
import { answer } from '../server/modules/scriptorium/study/answer.ts';
import { deckCounts, nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { cardStateRaw } from '../server/modules/scriptorium/study/store.ts';
import { undoDepth } from '../server/modules/scriptorium/study/undo.ts';
import { answerId, own, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, studyDb } from './fixtures/remembrall-study.ts';

const rows = (db: ReturnType<typeof studyDb>) =>
  db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_answers').get()!.n;

describe('ISC-33 · a double tap on a grade records one answer', () => {
  test('a double tap on a grade records one answer', () => {
    const db = studyDb();
    switchOn(db);
    const deckId = makeDeck(db, { name: 'Taps', options: { newPerDay: 5 } });
    for (const place of [0, 1, 2]) makeNote(db, { deckId, kind: 'basic', place });
    let clock = at('2026-05-11', '12:00:00');
    for (let shown = 0; shown < 6; shown += 1) {
      const card = nextCard(db, MAYA, deckId, clock).card!;
      const id = answerId(); // one id for the card on screen
      const first = answer(db, { answerId: id, owner: MAYA, cardId: card.cardId, rating: 3, presser: own(MAYA), clock });
      const raw = cardStateRaw(db, card.cardId, MAYA);
      const counts = deckCounts(db, MAYA, deckId, clock);
      // The second tap lands 80 ms later, perhaps on the button that slid under the finger (Easy).
      const second = answer(db, { answerId: id, owner: MAYA, cardId: card.cardId, rating: 4, presser: own(MAYA), clock: later(clock, 80) });
      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);
      expect(second.answer).toEqual(first.answer);
      expect(cardStateRaw(db, card.cardId, MAYA)).toEqual(raw);
      expect(deckCounts(db, MAYA, deckId, later(clock, 80))).toEqual(counts);
      expect(rows(db)).toBe(shown + 1);
      clock = later(clock, 11 * 60_000);
    }
    expect(undoDepth(db, MAYA, clock)).toBe(6);
  });
});

describe('ISC-33 · a double tap on a grade (client half)', () => {
  const houses: Array<ReturnType<typeof studyHouse>> = [];
  afterEach(() => {
    for (const h of houses.splice(0)) h.restore();
  });

  test('a double tap on a grade sends one answer from the study screen', async () => {
    const h = studyHouse();
    houses.push(h);
    const deck = h.deck('Taps', [MAYA], 'plain', { newPerDay: 3 });
    for (let i = 1; i <= 3; i += 1) h.note(deck.id, 'basic', { front: field(`Front ${i}`), back: field(`Back ${i}`) }, i);
    h.signIn(MAYA);
    const s = await h.study(deck.slug);
    const posts = () => h.sent.filter((x) => x.method === 'POST' && x.path.includes('/study/answer'));
    for (let shown = 1; shown <= 3; shown += 1) {
      s.view().props.onReveal();
      await s.settle();
      const back = s.view();
      // Two taps in the same moment: Good, then the button that slid under the finger (Easy).
      back.props.onGrade(3);
      back.props.onGrade(4);
      // While the first is out the four buttons are disabled.
      expect(s.html().match(/<button class="ak-grade"[^>]* disabled=""/g)).toHaveLength(4);
      await s.settle();
      // A late tap on the old card's button, after the next card came up, sends nothing either.
      back.props.onGrade(4);
      await s.settle();
      expect(posts()).toHaveLength(shown);
      expect(h.answers()).toHaveLength(shown);
      expect(h.answers().at(-1)!.rating).toBe(3);
    }
    expect(new Set(posts().map((p) => p.body.answer_id)).size).toBe(3);
  });
});
