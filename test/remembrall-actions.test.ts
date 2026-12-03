// Anki's four card actions on the new Remembrall (P4b): the More menu's words and what
// each action does to the card's numbers and queue, as the real engine does it (ISC-28).
import { describe, expect, test } from 'bun:test';
import { CARD_ACTIONS, cardAction } from '../server/modules/scriptorium/study/actions.ts';
import { deckCounts, deckQueue, nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { actionsOn, getCardState } from '../server/modules/scriptorium/study/store.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { ALEX, grade, own, studyDeck, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, makeVerse, studyDb } from './fixtures/remembrall-study.ts';

const MIN = 60_000;

function house(newPerDay = 20) {
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, { name: 'Actions deck', options: { newPerDay } });
  return { db, deckId };
}

const act = (db: ReturnType<typeof studyDb>, cardId: string, action: 'bury' | 'suspend' | 'unsuspend' | 'forget' | 'set_due', clock: ReturnType<typeof at>, days?: number) =>
  cardAction(db, { owner: MAYA, cardId, action, days, presser: own(MAYA), clock });

describe('ISC-28 · the More menu offers Anki\'s four card actions under Anki\'s words', () => {
  test('More offers Bury Card, Suspend Card, Reset Card and Set Due Date', () => {
    expect(CARD_ACTIONS.map((a) => a.label)).toEqual(['Bury Card', 'Suspend Card', 'Reset Card', 'Set Due Date']);
    expect(CARD_ACTIONS.map((a) => a.id)).toEqual(['bury', 'suspend', 'forget', 'set_due']);
    // Every menu entry is an action the server carries out.
    const { db, deckId } = house();
    const noon = at('2026-04-06', '12:00:00');
    const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    for (const { id } of CARD_ACTIONS) expect(act(db, cardId!, id, noon, 1).action.kind).toBe(id);
  });

  test("a buried card leaves today's numbers and returns the next family day", () => {
    const { db, deckId } = house();
    const noon = at('2026-04-06', '12:00:00');
    const [a] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const [b] = makeNote(db, { deckId, kind: 'basic', place: 1 }).cards;
    expect(deckCounts(db, MAYA, deckId, noon)).toEqual({ new: 2, learn: 0, due: 0 });
    expect(nextCard(db, MAYA, deckId, noon).card?.cardId).toBe(a!);
    act(db, a!, 'bury', noon);
    expect(deckCounts(db, MAYA, deckId, noon)).toEqual({ new: 1, learn: 0, due: 0 });
    const day = studyDeck(db, MAYA, deckId, noon, () => 4);
    expect(day.served).toEqual([b!]);

    // A review card due today, buried, leaves Due and comes back tomorrow.
    const tomorrow = at(shiftDay(todayOf(noon), 1), '08:00:00');
    expect(nextCard(db, MAYA, deckId, tomorrow).card?.cardId).toBe(a!);
    const dueDay = getCardState(db, b!, MAYA)!.due_day!;
    const onDue = at(dueDay, '09:00:00');
    studyDeck(db, MAYA, deckId, onDue, () => 4);
    const [c] = makeNote(db, { deckId, kind: 'basic', place: 2 }).cards;
    act(db, c!, 'set_due', onDue, 0);
    expect(deckCounts(db, MAYA, deckId, onDue).due).toBe(1);
    act(db, c!, 'bury', onDue);
    expect(deckCounts(db, MAYA, deckId, onDue).due).toBe(0);
    expect(deckQueue(db, MAYA, deckId, onDue).cards.map((q) => q.cardId)).not.toContain(c!);
    const next = at(shiftDay(dueDay, 1), '08:00:00');
    expect(deckQueue(db, MAYA, deckId, next).cards.map((q) => q.cardId)).toContain(c!);
  });

  test('a suspended card is not served until it is unsuspended', () => {
    const { db, deckId } = house();
    const noon = at('2026-04-06', '12:00:00');
    const [a] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const [b] = makeNote(db, { deckId, kind: 'basic', place: 1 }).cards;
    act(db, a!, 'suspend', noon);
    expect(deckCounts(db, MAYA, deckId, noon)).toEqual({ new: 1, learn: 0, due: 0 });
    expect(studyDeck(db, MAYA, deckId, noon, () => 4).served).toEqual([b!]);
    for (let d = 1; d <= 3; d += 1) {
      const day = at(shiftDay(todayOf(noon), d), '09:00:00');
      expect(deckQueue(db, MAYA, deckId, day).cards.map((q) => q.cardId)).not.toContain(a!);
    }
    const later4 = at(shiftDay(todayOf(noon), 4), '09:00:00');
    act(db, a!, 'unsuspend', later4);
    expect(nextCard(db, MAYA, deckId, later4).card?.cardId).toBe(a!);
  });

  test('forget makes the card new again in its original place', () => {
    const db = studyDb();
    switchOn(db);
    const deckId = makeDeck(db, { name: 'Verses', kind: 'verses', options: { newPerDay: 1 } });
    const first = makeVerse(db, { deckId, reference: 'Psalm 1:1', position: 0, pile: { whole: true } }).cards[0]!;
    const second = makeVerse(db, { deckId, reference: 'Psalm 2:1', position: 1, pile: { whole: true } }).cards[0]!;
    makeVerse(db, { deckId, reference: 'Psalm 3:1', position: 2, pile: { whole: true } });
    const day1 = at('2026-04-06', '12:00:00');
    expect(studyDeck(db, MAYA, deckId, day1, () => 3, { stepMs: 11 * MIN }).served[0]).toBe(first);
    const learned = getCardState(db, first, MAYA)!;
    expect(learned.type).toBe(2);

    const day2 = at(shiftDay(todayOf(day1), 1), '12:00:00');
    act(db, first, 'forget', day2);
    const reset = getCardState(db, first, MAYA)!;
    expect(reset).toMatchObject({ type: 0, due_at: null, due_day: null, interval_days: 0, stability: null, difficulty: null, step: 0 });
    // Anki's Reset Card keeps the repetition and lapse counts by default.
    expect(reset.reps).toBe(learned.reps);
    // Back among the new cards in its original place: ahead of the verses after it.
    const queue = deckQueue(db, MAYA, deckId, day2);
    expect(queue.counts.new).toBe(1);
    expect(queue.cards.filter((q) => q.kind === 'new').map((q) => q.cardId)).toEqual([first]);
    expect(queue.cards.map((q) => q.cardId)).not.toContain(second);
  });

  test('set due date makes the card a review due that many days ahead', () => {
    const { db, deckId } = house();
    const noon = at('2026-04-06', '12:00:00');
    const today = todayOf(noon);
    const [a] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const [b] = makeNote(db, { deckId, kind: 'basic', place: 1 }).cards;
    act(db, a!, 'set_due', noon, 3);
    expect(getCardState(db, a!, MAYA)).toMatchObject({ type: 2, due_day: shiftDay(today, 3), due_at: null, interval_days: 3 });
    expect(deckCounts(db, MAYA, deckId, noon)).toEqual({ new: 1, learn: 0, due: 0 });
    expect(deckCounts(db, MAYA, deckId, at(shiftDay(today, 2), '09:00:00')).due).toBe(0);
    expect(deckCounts(db, MAYA, deckId, at(shiftDay(today, 3), '09:00:00')).due).toBe(1);
    // 0 days: in today's Due at once.
    act(db, b!, 'set_due', noon, 0);
    expect(getCardState(db, b!, MAYA)).toMatchObject({ type: 2, due_day: today, interval_days: 1 });
    expect(deckCounts(db, MAYA, deckId, noon)).toEqual({ new: 0, learn: 0, due: 1 });
    // A card she has answered keeps its memory, and its interval counts the days since that answer.
    grade(db, MAYA, b!, 3, noon);
    const answered = getCardState(db, b!, MAYA)!;
    const twoDaysOn = at(shiftDay(today, 2), '09:00:00');
    act(db, b!, 'set_due', twoDaysOn, 5);
    expect(getCardState(db, b!, MAYA)).toMatchObject({
      type: 2,
      due_day: shiftDay(today, 7),
      interval_days: 7,
      stability: answered.stability,
      difficulty: answered.difficulty,
      reps: answered.reps,
    });
    expect(() => act(db, b!, 'set_due', noon, -1)).toThrow('whole number of days');
    expect(() => act(db, b!, 'set_due', noon, 1.5)).toThrow('whole number of days');
  });

  test('each action is recorded with whose card it was and who did it', () => {
    const { db, deckId } = house();
    const noon = at('2026-04-06', '12:00:00');
    const [a] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    act(db, a!, 'bury', noon);
    cardAction(db, { owner: MAYA, cardId: a!, action: 'suspend', presser: own(ALEX), clock: later(noon, 1000) });
    const rows = actionsOn(db, MAYA, todayOf(noon));
    expect(rows.map((r) => [r.kind, r.user_id, r.by_user, r.by_actor, r.card_id, r.deck_id])).toEqual([
      ['bury', MAYA, MAYA, `user:${MAYA}`, a!, deckId],
      ['suspend', MAYA, ALEX, `user:${ALEX}`, a!, deckId],
    ]);
  });

  test('an action on a card she does not study, or no card at all, is refused and writes nothing', () => {
    const { db, deckId } = house();
    const noon = at('2026-04-06', '12:00:00');
    const other = makeDeck(db, { name: 'Not hers', members: [ALEX] });
    const [mine] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const [theirs] = makeNote(db, { deckId: other, kind: 'basic', place: 0 }).cards;
    expect(() => act(db, theirs!, 'bury', noon)).toThrow('does not study');
    expect(() => act(db, 'no-such-card', 'bury', noon)).toThrow('no such card');
    expect(() => cardAction(db, { owner: MAYA, cardId: mine!, action: 'explode' as 'bury', presser: own(MAYA), clock: noon })).toThrow(
      'no such card action',
    );
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_actions').get()!.n).toBe(0);
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_card_state').get()!.n).toBe(0);
  });
});
