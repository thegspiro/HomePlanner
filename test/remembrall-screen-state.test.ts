// Review of P8b (2026-11-15): a screen kept one deck's or one person's state when the address moved
// to another, so Save could send the first deck's draft to the second deck's slug; and Deck options
// stayed editable while saving, so a change made then was overwritten by the reload.
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { ALEX } from './fixtures/remembrall-routes.ts';
import { studyHouse } from './fixtures/remembrall-client.ts';
import { RemembrallRouter, REMEMBRALL_PATHS } from '../client/src/screens/remembrall/Router.tsx';
import { DeckOptionsView, draftOf } from '../client/src/screens/remembrall/DeckOptions.tsx';

const me = { id: ALEX } as never;
const el = (path: string) => {
  const [p, q = ''] = path.split('?');
  return RemembrallRouter({ me, path: p!, search: q ? `?${q}` : '', go: () => {} }) as ReactElement;
};

describe('a Remembrall screen starts fresh when its deck, person or card changes', () => {
  test('each screen that reads a deck, a person or a note is keyed by it', () => {
    const pairs: Array<[string, string]> = [
      [REMEMBRALL_PATHS.study('a'), REMEMBRALL_PATHS.study('b')],
      [REMEMBRALL_PATHS.study('a', 'maya'), REMEMBRALL_PATHS.study('a', 'leo')],
      [REMEMBRALL_PATHS.decks('maya'), REMEMBRALL_PATHS.decks('leo')],
      [REMEMBRALL_PATHS.browse('maya'), REMEMBRALL_PATHS.browse('leo')],
      [REMEMBRALL_PATHS.options('a'), REMEMBRALL_PATHS.options('b')],
      [REMEMBRALL_PATHS.order('a'), REMEMBRALL_PATHS.order('b')],
      [REMEMBRALL_PATHS.add('a'), REMEMBRALL_PATHS.add('b')],
      [REMEMBRALL_PATHS.waiting('a'), REMEMBRALL_PATHS.waiting('b')],
      [REMEMBRALL_PATHS.edit('n1', 'a'), REMEMBRALL_PATHS.edit('n2', 'a')],
    ];
    for (const [one, two] of pairs) {
      const a = el(one);
      const b = el(two);
      expect(a.type, one).toBe(b.type);
      expect(a.key, `${one} has no key`).not.toBeNull();
      expect(a.key, `${one} and ${two} share a key`).not.toBe(b.key);
    }
  });
});

describe('Deck options cannot be changed while a Save is on its way', () => {
  test('every field is disabled while sending, and none is otherwise', async () => {
    const h = studyHouse();
    try {
      const deck = h.deck('Family Verses', [ALEX], 'verses');
      const got = await h.call(ALEX, 'GET', `/study/decks/${deck.slug}/options`);
      expect(got.status).toBe(200);
      const reply = got.body;
      const view = (state: 'sending' | 'dirty') =>
        renderToStaticMarkup(
          DeckOptionsView({ reply, draft: draftOf(reply), state, go: () => {}, onField: () => {}, onPerson: () => {}, onSave: () => {} }),
        );
      const sending = view('sending');
      expect(sending).toMatch(/<fieldset[^>]*disabled/);
      const inputs = sending.match(/<(input|select)\b/g) ?? [];
      expect(inputs.length).toBeGreaterThan(3);
      expect(view('dirty')).not.toMatch(/<fieldset[^>]*disabled/);
    } finally {
      h.restore();
    }
  });
});
