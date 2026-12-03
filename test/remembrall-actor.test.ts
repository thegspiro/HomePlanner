// Who pressed, on the new Remembrall (P4b): every answer names whose card it was and who
// pressed (ISC-110), and only her own answers can finish her day, the row her task reads (ISC-111,
// ISC-112, ISC-130; the task itself is P9's).
import { describe, expect, test } from 'bun:test';
import type { Actor, User } from '../server/auth.ts';
import { getUser } from '../server/actor.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { cardAction } from '../server/modules/scriptorium/study/actions.ts';
import { answer, dayFinished, isOwnAnswer, OWN_ANSWER_SQL, presserOf } from '../server/modules/scriptorium/study/answer.ts';
import { nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { answersOn, getFinishedDay } from '../server/modules/scriptorium/study/store.ts';
import { undoLast } from '../server/modules/scriptorium/study/undo.ts';
import { ALEX, answerId, grade, own, studyDeck, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeNote, studyDb } from './fixtures/remembrall-study.ts';

const MIN = 60_000;

function actors(db: ReturnType<typeof studyDb>) {
  const maya = getUser(db, MAYA)! as User;
  const alex = getUser(db, ALEX)! as User;
  const girl: Actor = { kind: 'user', user: maya, scopes: [] };
  const parentAsHer: Actor = { kind: 'user', user: maya, scopes: [], via: { id: alex.id, name: alex.name } };
  const parent: Actor = { kind: 'user', user: alex, scopes: [] };
  const agent: Actor = { kind: 'agent', id: 'tok_dad_agent', name: "Dad's agent", scopes: ['scriptorium:keeper'], user_id: ALEX };
  const herAgent: Actor = { kind: 'agent', id: 'tok_maya_agent', name: "Maya's agent", scopes: ['scriptorium:write'], user_id: MAYA };
  return { girl, parentAsHer, parent, agent, herAgent };
}

function house(cards = 3) {
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, { name: 'Her deck', options: { newPerDay: 20 } });
  const ids = Array.from({ length: cards }, (_, place) => makeNote(db, { deckId, kind: 'basic', place }).cards[0]!);
  return { db, deckId, cards: ids };
}

describe('ISC-110 · every answer records who pressed as well as whose card it was', () => {
  test('who pressed is recorded for the girl, a parent and an agent', () => {
    const { db, cards } = house();
    const a = actors(db);
    const noon = at('2026-07-06', '12:00:00');
    const by = [a.girl, a.parentAsHer, a.agent];
    cards.forEach((cardId, i) =>
      answer(db, { answerId: answerId(), owner: MAYA, cardId, rating: 3, presser: presserOf(by[i]!), clock: later(noon, i * 1000) }),
    );
    const rows = answersOn(db, MAYA, todayOf(noon));
    expect(rows.map((r) => [r.user_id, r.by_user, r.by_actor])).toEqual([
      [MAYA, MAYA, `user:${MAYA}`],
      [MAYA, ALEX, `user:${ALEX}`],
      [MAYA, ALEX, 'agent:tok_dad_agent'],
    ]);
    expect(new Set(rows.map((r) => r.by_actor)).size).toBe(3);
    expect(rows.map(isOwnAnswer)).toEqual([true, false, false]);
    // The SQL form agrees row for row.
    const own = db
      .query<{ id: number }, [string]>(`SELECT a.id FROM scriptorium_answers a WHERE a.user_id = ? AND ${OWN_ANSWER_SQL} ORDER BY a.id`)
      .all(MAYA)
      .map((r) => r.id);
    expect(own).toEqual([rows[0]!.id]);
  });

  test('presser of each kind of caller', () => {
    const db = studyDb();
    const a = actors(db);
    expect(presserOf(a.girl)).toEqual({ byUser: MAYA, byActor: `user:${MAYA}` });
    expect(presserOf(a.parentAsHer)).toEqual({ byUser: ALEX, byActor: `user:${ALEX}` });
    expect(presserOf(a.parent)).toEqual({ byUser: ALEX, byActor: `user:${ALEX}` });
    expect(presserOf(a.agent)).toEqual({ byUser: ALEX, byActor: 'agent:tok_dad_agent' });
    // Her own bound agent is still not her own hands.
    expect(presserOf(a.herAgent)).toEqual({ byUser: MAYA, byActor: 'agent:tok_maya_agent' });
    expect(isOwnAnswer({ user_id: MAYA, by_user: MAYA, by_actor: 'agent:tok_maya_agent' })).toBe(false);
    expect(presserOf({ kind: 'agent', id: 'tok_loose', name: 'unbound', scopes: [] })).toEqual({
      byUser: 'agent:tok_loose',
      byActor: 'agent:tok_loose',
    });
    expect(() => presserOf({ kind: 'anon', scopes: [] })).toThrow('sign in');
  });
});

describe('ISC-112 · the answer that finishes her day writes her one finished row', () => {
  test('the answer that finishes her day writes her finished row, once', () => {
    const { db, deckId } = house(3);
    const noon = at('2026-07-06', '12:00:00');
    const today = todayOf(noon);
    const { served } = studyDeck(db, MAYA, deckId, noon, () => 3, { stepMs: 11 * MIN });
    expect(served.length).toBe(6); // three new cards, two learning steps each
    const row = getFinishedDay(db, MAYA, today)!;
    expect(row.kind).toBe('finished');
    const last = answersOn(db, MAYA, today).at(-1)!;
    expect(row.answer_row).toBe(last.id);
    // Before the last answer the day was open.
    expect(answersOn(db, MAYA, today).filter((r) => r.id < last.id).length).toBe(5);
    // Written once: later answers that day leave it as it was (ISC-74).
    makeNote(db, { deckId, kind: 'basic', place: 9 });
    studyDeck(db, MAYA, deckId, later(noon, 3 * 60 * MIN), () => 4);
    expect(getFinishedDay(db, MAYA, today)).toEqual(row);
  });

  test('a learning step due later today keeps her day open', () => {
    const db = studyDb();
    switchOn(db);
    const deckId = makeDeck(db, { name: 'Long steps', options: { learningSteps: [1, 60] } });
    const [cardId] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const noon = at('2026-07-06', '12:00:00');
    grade(db, MAYA, cardId!, 3, noon); // due again in an hour: beyond the 20-minute learn-ahead limit
    expect(nextCard(db, MAYA, deckId, later(noon, 1000)).congratulations).toBe(true);
    expect(dayFinished(db, MAYA, later(noon, 1000))).toBe(false);
    expect(getFinishedDay(db, MAYA, todayOf(noon))).toBeNull();
    // Its step up, she answers it and it leaves learning for a later day: now the day is finished.
    grade(db, MAYA, cardId!, 3, later(noon, 70 * MIN));
    expect(getFinishedDay(db, MAYA, todayOf(noon))?.kind).toBe('finished');
  });
});

describe('ISC-111 / ISC-130 · only her own answers finish her day', () => {
  test("a parent's or an agent's answer on her cards does not finish her day", () => {
    for (const who of ['parentAsHer', 'agent', 'herAgent'] as const) {
      const { db, deckId } = house(2);
      const presser = presserOf(actors(db)[who]);
      const noon = at('2026-07-06', '12:00:00');
      studyDeck(db, MAYA, deckId, noon, () => 4, { presser });
      expect(getFinishedDay(db, MAYA, todayOf(noon))).toBeNull();
    }
    // Even when she gives the last answer herself, a day partly answered by someone else is not hers.
    const { db, deckId, cards } = house(2);
    const noon = at('2026-07-06', '12:00:00');
    answer(db, { answerId: answerId(), owner: MAYA, cardId: cards[0]!, rating: 4, presser: presserOf(actors(db).agent), clock: noon });
    studyDeck(db, MAYA, deckId, later(noon, 1000), () => 4);
    expect(getFinishedDay(db, MAYA, todayOf(noon))).toBeNull();
  });

  test('a card she buried, suspended or moved to a later day today leaves her day unfinished', () => {
    for (const action of ['bury', 'suspend', 'set_due'] as const) {
      const { db, deckId, cards } = house(3);
      const noon = at('2026-07-06', '12:00:00');
      cardAction(db, { owner: MAYA, cardId: cards[0]!, action, days: 4, presser: own(MAYA), clock: noon });
      studyDeck(db, MAYA, deckId, later(noon, 1000), () => 4);
      expect(getFinishedDay(db, MAYA, todayOf(noon))).toBeNull();
    }
    // An undone bury no longer leaves a card: the day is hers again.
    const { db, deckId, cards } = house(3);
    const noon = at('2026-07-06', '12:00:00');
    cardAction(db, { owner: MAYA, cardId: cards[0]!, action: 'bury', presser: own(MAYA), clock: noon });
    undoLast(db, MAYA, noon);
    studyDeck(db, MAYA, deckId, later(noon, 1000), () => 4);
    expect(getFinishedDay(db, MAYA, todayOf(noon))?.kind).toBe('finished');
  });

  test('a stopped deck that day leaves her day unfinished', () => {
    const { db, deckId } = house(2);
    const noon = at('2026-07-06', '12:00:00');
    // P5's members route writes this action when she stops studying a deck.
    db.query(
      `INSERT INTO scriptorium_actions (user_id, card_id, deck_id, kind, by_user, by_actor, day, at, detail)
       VALUES (?, NULL, ?, 'deck_stop', ?, ?, ?, ?, NULL)`,
    ).run(MAYA, deckId, MAYA, `user:${MAYA}`, todayOf(noon), new Date(noon.now).toISOString());
    studyDeck(db, MAYA, deckId, noon, () => 4);
    expect(getFinishedDay(db, MAYA, todayOf(noon))).toBeNull();
    // The next day is a new day.
    const tomorrow = at(shiftDay(todayOf(noon), 1), '12:00:00');
    makeNote(db, { deckId, kind: 'basic', place: 5 });
    studyDeck(db, MAYA, deckId, tomorrow, () => 4);
    expect(getFinishedDay(db, MAYA, todayOf(tomorrow))?.kind).toBe('finished');
  });
});
