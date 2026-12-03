// The `_BURROW` agent lane on the new Remembrall (P5): a bound agent reads the same
// numbers its person's deck list shows (ISC-9), acts only as that person unless it is a Keeper's,
// and studies through the same routes the screen does, recorded as the agent (ISC-110).
import { describe, expect, test } from 'bun:test';
// The app (and with it the module registry) loads before any one module's file, as in the server.
import { LEO, MAYA, ALEX, NORA, routeHouse } from './fixtures/remembrall-routes.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { actionsOn, getCardState, putCardState, type CardState } from '../server/modules/scriptorium/study/store.ts';
import { makeDeck, makeNote } from './fixtures/remembrall-study.ts';

const MIN = 60_000;

function house() {
  const h = routeHouse();
  const today = todayOf({ now: Date.now() });
  const verses = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA, LEO] });
  const catechism = makeDeck(h.db, { name: 'Catechism', members: [MAYA], options: { newPerDay: 3 } });
  const seen = (cardId: string, s: Partial<CardState>) =>
    putCardState(h.db, cardId, MAYA, {
      type: 2, due_at: null, due_day: today, interval_days: 2, stability: 3, difficulty: 5, step: 0, reps: 2, lapses: 0,
      last_review_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), last_review_day: today, suspended: 0, buried_on: null,
      buried_kind: null, leech: 0, ...s,
    });
  for (const deckId of [verses, catechism]) {
    const cards = Array.from({ length: 9 }, (_, place) => makeNote(h.db, { deckId, kind: 'basic', place }).cards[0]!);
    seen(cards[0]!, {});
    seen(cards[1]!, {});
    seen(cards[2]!, { type: 1, due_day: null, due_at: new Date(Date.now() - MIN).toISOString(), step: 1 });
    // A review due tomorrow is in no number today.
    seen(cards[3]!, { due_day: '2999-01-01' });
  }
  return { ...h, today, verses, catechism };
}

/** The sum of the deck list's three numbers, as the person's own screen shows them. */
async function deckListSum(h: ReturnType<typeof house>, person: string): Promise<number> {
  const { body } = await h.call(person, 'GET', '/study/decks');
  return body.decks.reduce((n: number, d: any) => n + d.counts.new + d.counts.learn + d.counts.due, 0);
}

describe('ISC-9 · the agent lane\'s due count equals the sum of the deck list numbers', () => {
  test("the agent lane's due count equals the sum of her deck list numbers", async () => {
    const h = house();
    const herAgent = h.token(MAYA, ['scriptorium:read', 'scriptorium:write']);
    const keeper = h.token(ALEX, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper']);

    const expected = await deckListSum(h, MAYA);
    // Family Verses: 5 new (its 5 a day), 1 learning, 2 due; Catechism: 3 new (its 3), 1, 2.
    expect(expected).toBe(8 + 6);
    const lane = await h.call(herAgent, 'GET', '/study/status');
    expect(lane.status).toBe(200);
    expect(lane.body.user).toBe(MAYA);
    expect(lane.body.total).toBe(expected);
    expect(lane.body.counts).toEqual({ new: 8, learn: 2, due: 4 });
    // Deck by deck, too.
    const list = (await h.call(MAYA, 'GET', '/study/decks')).body.decks;
    expect(lane.body.decks).toEqual(list.map((d: any) => ({ slug: d.slug, name: d.name, counts: d.counts })));
    // A Keeper's agent asking about her reads the same number.
    expect((await h.call(keeper, 'GET', `/study/status?user=${MAYA}`)).body.total).toBe(expected);

    // It stays equal while she studies, through the agent lane itself.
    for (let i = 0; i < 6; i += 1) {
      const next = await h.call(herAgent, 'GET', '/study/decks/family-verses/next');
      if (!next.body.card) break;
      const reply = await h.call(herAgent, 'POST', '/study/answer', {
        answer_id: `lane-${i}-${Math.random().toString(36).slice(2, 10)}`,
        card_id: next.body.card.id,
        rating: 3,
      });
      expect(reply.status).toBe(200);
      // The reply's next numbers are the deck list's for that deck at that moment.
      const row = (await h.call(MAYA, 'GET', '/study/decks')).body.decks.find((d: any) => d.slug === 'family-verses');
      expect(reply.body.next.counts).toEqual(row.counts);
      expect((await h.call(herAgent, 'GET', '/study/status')).body.total).toBe(await deckListSum(h, MAYA));
    }
    // A person who studies nothing has nothing due, by both readings.
    expect((await h.call(h.token(NORA, ['scriptorium:read']), 'GET', '/study/status')).body.total).toBe(0);
    expect(await deckListSum(h, NORA)).toBe(0);
  });
});

describe('the agent acts as its person, and is recorded as itself', () => {
  test('a bound agent may not name anyone else; a Keeper\'s agent may, only with the keeper lane', async () => {
    const h = house();
    const herAgent = h.token(MAYA, ['scriptorium:read', 'scriptorium:write']);
    const dadPlain = h.token(ALEX, ['scriptorium:read', 'scriptorium:write']);
    const keeper = h.token(ALEX, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper']);
    expect((await h.call(herAgent, 'GET', `/study/status?user=${LEO}`)).status).toBe(403);
    expect((await h.call(herAgent, 'GET', `/study/decks?user=${LEO}`)).status).toBe(403);
    expect((await h.call(dadPlain, 'GET', `/study/status?user=${MAYA}`)).status).toBe(403);
    expect((await h.call(keeper, 'GET', `/study/status?user=${MAYA}`)).status).toBe(200);
    expect((await h.call(keeper, 'GET', '/study/status?user=nobody')).status).toBe(404);
    // An unbound token has nobody to be.
    const { mintToken } = await import('../server/auth.ts');
    const loose = mintToken(h.db, 'fixture unbound', ['scriptorium:read']);
    const reply = await h.call({ token: loose.token }, 'GET', '/study/status');
    expect(reply.status).toBe(403);
    expect(reply.body.message).toBe('this token is not bound to a person');
    // A girl's session may not name her sister either.
    expect((await h.call(MAYA, 'GET', `/study/status?user=${LEO}`)).status).toBe(403);
  });

  test('answer, card action and undo through the lane are recorded as the agent, on her schedule', async () => {
    const h = house();
    const herAgent = h.token(MAYA, ['scriptorium:read', 'scriptorium:write']);
    const next = (await h.call(herAgent, 'GET', '/study/decks/catechism/next')).body;
    expect(next.card.buttons.map((b: any) => b.label)).toEqual(['Again', 'Hard', 'Good', 'Easy']);
    for (const b of next.card.buttons) expect(typeof b.time).toBe('string');
    expect(next.more.map((m: any) => m.label)).toEqual(['Bury Card', 'Suspend Card', 'Reset Card', 'Set Due Date']);
    const cardId = next.card.id;
    const before = getCardState(h.db, cardId, MAYA);

    const answered = await h.call(herAgent, 'POST', '/study/answer', { answer_id: 'lane-answer-1', card_id: cardId, rating: 3, duration_ms: 3000 });
    expect(answered.status).toBe(200);
    expect(answered.body.duplicate).toBe(false);
    const row = h.db.query<{ user_id: string; by_user: string; by_actor: string }, [string]>(
      'SELECT user_id, by_user, by_actor FROM scriptorium_answers WHERE answer_id = ?',
    ).get('lane-answer-1')!;
    expect(row).toEqual({ user_id: MAYA, by_user: MAYA, by_actor: `agent:${herAgent.id}` });
    // The same id again is the same answer: nothing written, no second audit row.
    const again = await h.call(herAgent, 'POST', '/study/answer', { answer_id: 'lane-answer-1', card_id: cardId, rating: 1 });
    expect(again.body.duplicate).toBe(true);
    const audits = h.db.query<{ actor: string }, []>("SELECT actor FROM audit_log WHERE action = 'scriptorium.study.answer'").all();
    expect(audits).toEqual([{ actor: `agent:${herAgent.id}` }]);

    // Undo puts the card back on screen first, with its schedule as it was.
    const undone = await h.call(herAgent, 'POST', '/study/undo');
    expect(undone.status).toBe(200);
    expect(undone.body.undone).toEqual({ kind: 'answer', card_id: cardId });
    expect(undone.body.next.card.id).toBe(cardId);
    expect(getCardState(h.db, cardId, MAYA)).toEqual(before);
    // Nothing left to undo is no error.
    expect((await h.call(herAgent, 'POST', '/study/undo')).body).toEqual({ undone: null, next: null });

    const bury = await h.call(herAgent, 'POST', `/study/cards/${cardId}/act`, { action: 'bury' });
    expect(bury.status).toBe(200);
    expect(bury.body.action).toBe('bury');
    expect(bury.body.next.card?.id).not.toBe(cardId);
    const act = actionsOn(h.db, MAYA, h.today)[0]!;
    expect([act.kind, act.by_user, act.by_actor]).toEqual(['bury', MAYA, `agent:${herAgent.id}`]);
    expect((await h.call(herAgent, 'POST', `/study/cards/${cardId}/act`, { action: 'explode' })).status).toBe(400);
    // Another girl's card is not hers to grade.
    const leoCard = (await h.call(LEO, 'GET', '/study/decks/family-verses/next')).body.card.id;
    expect((await h.call(herAgent, 'POST', `/study/answer?user=${LEO}`, { answer_id: 'lane-answer-2', card_id: leoCard, rating: 3 })).status).toBe(403);
    // A card of a deck she does not study is refused by the answer path.
    expect((await h.call(h.token(LEO, ['scriptorium:write']), 'POST', '/study/answer', { answer_id: 'lane-answer-3', card_id: cardId, rating: 3 })).status).toBe(403);
    expect((await h.call(LEO, 'GET', '/study/decks/catechism/next')).status).toBe(403);
  });
});
