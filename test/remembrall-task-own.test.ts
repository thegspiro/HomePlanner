// ISC-130 (P9): her Remembrall task ticks only when her day's cards were cleared by her
// own answers. A card she buried, suspended or moved to a later day, or left by stopping a deck,
// counts as a card left, whichever order the day went in.
import { afterEach, describe, expect, test } from 'bun:test';
import { cardAction } from '../server/modules/scriptorium/study/actions.ts';
import { getDeck } from '../server/modules/scriptorium/study/store.ts';
import { userId } from '../server/seed.ts';
import { grade, own } from './fixtures/remembrall-answers.ts';
import { taskHouse } from './fixtures/remembrall-task.ts';
import { cleanupTasks } from './fixtures/tasks.ts';

afterEach(cleanupTasks);

const MAYA = userId('Maya');
type House = ReturnType<typeof taskHouse>;

/** Two decks of two cards each, hers alone. */
function day() {
  const h = taskHouse();
  return { h, a: h.deck('Family Verses', ['Maya'], 2), b: h.deck('Catechism', ['Maya'], 2) };
}

const act = (h: House, cardId: string, action: 'bury' | 'suspend' | 'set_due') =>
  cardAction(h.db, { owner: MAYA, cardId, action, days: action === 'set_due' ? 3 : undefined, presser: own(MAYA), clock: h.now() });

const stopStudying = async (h: House, deckId: string) => {
  const reply = await h.json('Maya', `/api/m/scriptorium/study/decks/${getDeck(h.db, deckId)!.slug}/members`, 'POST', { studying: false });
  expect(reply.status).toBe(200);
};

async function nothingLeft(h: House) {
  const { body } = await h.json('Maya', '/api/m/scriptorium/study/decks');
  expect(body.decks.every((d: any) => d.counts.new + d.counts.learn + d.counts.due === 0)).toBe(true);
}

describe("ISC-130 · a girl's day finished by answers vs. by bury, suspend, set due or stop-studying", () => {
  test('ticks when every card was cleared by her own answers', async () => {
    const { h, a, b } = day();
    for (const card of [...a.cards, ...b.cards]) grade(h.db, MAYA, card, 4, h.now());
    await nothingLeft(h);
    expect(await h.habit('Maya')).toMatchObject({ done: true, streak: 1 });
    expect(h.finishedDays('Maya').map((r) => r.kind)).toEqual(['finished']);
  });

  for (const action of ['bury', 'suspend', 'set_due'] as const) {
    test(`does not tick when the last card was left by ${action}`, async () => {
      const { h, a, b } = day();
      for (const card of [...a.cards, b.cards[0]!]) grade(h.db, MAYA, card, 4, h.now());
      act(h, b.cards[1]!, action);
      await nothingLeft(h);
      expect(await h.habit('Maya')).toMatchObject({ done: false, streak: 0 });
      expect(h.finishedDays('Maya')).toEqual([]);
    });

    test(`does not tick when a card was left by ${action} before her last answer`, async () => {
      const { h, a, b } = day();
      act(h, b.cards[1]!, action);
      for (const card of [...a.cards, b.cards[0]!]) grade(h.db, MAYA, card, 4, h.now());
      await nothingLeft(h);
      expect((await h.habit('Maya')).done).toBe(false);
      expect(h.finishedDays('Maya')).toEqual([]);
    });
  }

  test('does not tick when she stopped studying a deck with cards left', async () => {
    const { h, a, b } = day();
    await stopStudying(h, b.deckId);
    for (const card of a.cards) grade(h.db, MAYA, card, 4, h.now());
    await nothingLeft(h);
    // She still studies Family Verses, so the task is hers, and it is not done.
    expect(await h.habit('Maya')).toMatchObject({ done: false });
    expect(h.finishedDays('Maya')).toEqual([]);
  });

  test('does not tick on a quiet day after she stopped a deck', async () => {
    const { h, a, b } = day();
    // Family Verses has nothing left (answered yesterday); stopping Catechism today leaves its cards.
    const yesterday = { ...h.now(), now: Date.now() - 86_400_000 };
    for (const card of a.cards) grade(h.db, MAYA, card, 4, yesterday);
    await stopStudying(h, b.deckId);
    await nothingLeft(h);
    expect((await h.habit('Maya')).done).toBe(false);
    expect(h.finishedDays('Maya').map((r) => r.kind)).toEqual([]);
  });
});
