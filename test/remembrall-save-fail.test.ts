// An answer that does not save on the new Remembrall (P8a, ISC-34): the screen says it
// was not saved, keeps the same card on its back, and offers Try again. Try again sends the same
// answer id (ISC-125), so an answer that did reach the Burrow, and only lost its reply, is still one
// answer. The real screen in the hook harness against the real app; card text is invented.
import { afterEach, describe, expect, test } from 'bun:test';
import { MAYA } from './fixtures/remembrall-routes.ts';
import { controlsOf, field, studyHouse, textOf } from './fixtures/remembrall-client.ts';

const houses: Array<ReturnType<typeof studyHouse>> = [];
afterEach(() => {
  for (const h of houses.splice(0)) h.restore();
});

function house() {
  const h = studyHouse();
  houses.push(h);
  const deck = h.deck('Family Verses', [MAYA], 'plain', { newPerDay: 3 });
  for (let i = 1; i <= 3; i += 1) h.note(deck.id, 'basic', { front: field(`Front ${i}`), back: field(`Back ${i}`) }, i);
  h.signIn(MAYA);
  return { h, deck };
}

const answerPosts = (h: ReturnType<typeof studyHouse>) => h.sent.filter((s) => s.method === 'POST' && s.path.includes('/study/answer'));

describe('ISC-34 · a failed save keeps the card and offers to try again', () => {
  for (const when of ['before', 'after'] as const) {
    test(`a save lost ${when === 'before' ? 'on the way' : 'on the way back'} keeps the same card, says so, and Try again records one answer`, async () => {
      const { h, deck } = house();
      const s = await h.study(deck.slug);
      const card = s.view().props.view.card.id;
      s.view().props.onReveal();
      await s.settle();
      h.drops.push({ match: (x) => x.path.includes('/study/answer'), when, times: 1 });
      s.view().props.onGrade(3);
      await s.settle();

      // The same card, still on its back, with the line and Try again; nothing moved on.
      const html = s.html();
      expect(s.view().props.view.card.id).toBe(card);
      expect(s.view().props.side).toBe('back');
      expect(textOf(html)).toContain('Not saved: your answer did not reach the Burrow. Try again');
      expect(textOf(html)).toContain('Front 1 Back 1');
      expect(controlsOf(html)).toContain('button:Try again');
      expect(html).toContain('role="alert"');
      expect(h.answers()).toHaveLength(when === 'before' ? 0 : 1);

      // Try again: the same grade and the same answer id; the next card comes up; one answer kept.
      s.view().props.onRetry();
      await s.settle();
      const [first, second] = answerPosts(h);
      expect(second!.body.answer_id).toBe(first!.body.answer_id);
      expect(second!.body.rating).toBe(3);
      expect(second!.reply.duplicate).toBe(when === 'after');
      expect(h.answers()).toEqual([{ answer_id: first!.body.answer_id, card_id: card, rating: 3 }]);
      expect(s.view().props.view.card.id).not.toBe(card);
      expect(s.view().props.side).toBe('front');
      expect(s.html()).not.toContain('Not saved');
    });
  }

  test('a refused save keeps the card too, and the next card gets a new answer id', async () => {
    const { h, deck } = house();
    const s = await h.study(deck.slug);
    s.view().props.onReveal();
    await s.settle();
    s.view().props.onGrade(4);
    await s.settle();
    s.view().props.onReveal();
    await s.settle();
    // The server refuses the second card's answer (a parent suspended it from another phone).
    const second = s.view().props.view.card.id;
    await h.call(MAYA, 'POST', `/study/cards/${second}/act`, { action: 'suspend' });
    s.view().props.onGrade(3);
    await s.settle();
    expect(s.view().props.view.card.id).toBe(second);
    expect(textOf(s.html())).toContain('Not saved');
    const [a, b] = answerPosts(h);
    expect(b!.status).toBe(409);
    expect(b!.body.answer_id).not.toBe(a!.body.answer_id);
  });
});
