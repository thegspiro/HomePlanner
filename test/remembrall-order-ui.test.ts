import { describe, expect, test } from 'bun:test';
import { Children, createElement, isValidElement, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Deck, type LadderPassage, type Person, type ScriptoriumWidget } from '../client/src/api.ts';
import {
  DeckRow, makeLatestDeckLoader, makeLatestLadderLoader, makeLatestStudyLoader, mayToggleDeckOrder, saveDeckOrder,
} from '../client/src/screens/Shelf.tsx';
import { LadderPassageRow } from '../client/src/screens/Admin.tsx';

const keeper: Person = {
  id: 'keeper', name: 'Keeper', username: 'keeper', glyph: '✦', role: 'admin', auth_kind: 'password',
};
const child: Person = { ...keeper, id: 'child', name: 'Child', role: 'member' };
const ordered: Deck = {
  id: 'deck_order-client-rehearsal', slug: 'order-client-rehearsal', name: 'Order-client rehearsal fixture',
  description: null, created_by: null, notes: 3, members: 1, studying: 1, learn_in_order: true,
};
const ordinary: Deck = { ...ordered, id: 'deck_other', slug: 'other', name: 'Other deck', learn_in_order: false };
const waiting: NonNullable<LadderPassage['waiting_for']> = {
  note_id: 'note_first', reference: 'She Walks in Beauty · stanza 1', level: 2, needs: 5, reason: 'halfway',
};
const passage: LadderPassage = {
  user: { id: child.id, name: child.name, glyph: child.glyph },
  passage_key: 'stanza-two', deck: { id: ordered.id, name: ordered.name },
  reference: 'She Walks in Beauty · stanza 2', note_id: 'note_second', level: 0, max_level: 8,
  rungs: [{ index: 0, template: 'read', label: 'Read', fraction: 0, status: 'current' }],
  started: false, leech: false, due: '2026-09-28T12:00:00.000Z', state: 0, waiting_for: waiting,
};

function shelfRow(deck: Deck, person: Person, ladder: LadderPassage[] = []) {
  return renderToStaticMarkup(createElement(DeckRow, {
    deck, me: person, first: true, go: () => undefined,
    toggle: () => undefined, toggleOrder: () => undefined, ladder,
  }));
}

function orderButton(node: ReactNode): { props: { onClick: () => void } } | null {
  if (!isValidElement(node)) return null;
  if (node.type === 'button' && (node.props as { className?: string }).className === 'rm-order-switch') {
    return node as { props: { onClick: () => void } };
  }
  for (const child of Children.toArray((node.props as { children?: ReactNode }).children)) {
    const found = orderButton(child);
    if (found) return found;
  }
  return null;
}

describe('Remembrall in-order client', () => {
  test('mounted Shelf switch sends PATCH and displays its returned state', () => {
    const result = Bun.spawnSync([
      process.execPath, join(import.meta.dir, 'fixtures/remembrall-order-mounted.tsx'),
    ], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) {
      throw new Error(result.stdout.toString() + result.stderr.toString());
    }
    expect(result.exitCode).toBe(0);
  });

  test('Keeper gets a real 44px switch on every deck, members get none', () => {
    const on = shelfRow(ordered, keeper);
    const off = shelfRow(ordinary, keeper);
    expect(on).toContain('In order: On');
    expect(on).toContain('Parts open one at a time. The next opens when the one before is halfway learned.');
    expect(on).toMatch(/<button[^>]*aria-pressed="true"[^>]*>In order: On<\/button>/);
    expect(off).toMatch(/<button[^>]*aria-pressed="false"[^>]*>In order: Off<\/button>/);
    expect(off).not.toContain('Parts open one at a time.');
    expect(shelfRow(ordered, child)).not.toContain('In order:');
    const pressed: Deck[] = [];
    const tree = DeckRow({
      deck: ordered, me: keeper, ladder: [], first: true, go: () => undefined,
      toggle: () => undefined, toggleOrder: (deck) => pressed.push(deck),
    });
    orderButton(tree)?.props.onClick();
    expect(pressed).toEqual([ordered]);
    expect(orderButton(DeckRow({
      deck: ordered, me: child, ladder: [], first: true, go: () => undefined,
      toggle: () => undefined, toggleOrder: () => undefined,
    }))).toBeNull();
    const css = readFileSync(new URL('../client/src/app.css', import.meta.url), 'utf8');
    const floors = [...css.matchAll(/\.rm-order-switch\s*\{[^}]*min-height:\s*(\d+)px/g)];
    expect(floors.map((match) => Number(match[1]))).toEqual([44]);
  });

  test('switch writes both settings through the Keeper route and uses the response', async () => {
    const sent: { url: string; method: string; body: unknown }[] = [];
    let current: Deck[] | null = [ordinary, ordered];
    const setDecks: Dispatch<SetStateAction<Deck[] | null>> = (update) => {
      current = typeof update === 'function' ? update(current) : update;
    };
    const pending: ((decks: Deck[]) => void)[] = [];
    const loader = makeLatestDeckLoader(
      () => new Promise((resolve) => pending.push(resolve)), setDecks,
    );
    const staleLoad = loader.load();
    const responses = [true, true, false];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const url = String(input);
      sent.push({ url, method: String(init?.method), body });
      const requestedDeck = url.endsWith('/other') ? ordinary : ordered;
      // The second response deliberately disagrees with its request. One
      // response also changes state, so doing nothing fails this test too.
      return Response.json({ ...requestedDeck, learn_in_order: responses[sent.length - 1] });
    }) as typeof fetch;
    try {
      await saveDeckOrder(ordinary, setDecks, loader.invalidate);
      pending[0]!([ordinary, ordered]);
      await staleLoad;
      expect(current[0]!.learn_in_order).toBe(true);
      await saveDeckOrder(ordered, setDecks, loader.invalidate);
      expect(current[1]!.learn_in_order).toBe(true);
      await saveDeckOrder(current[0]!, setDecks, loader.invalidate);
      expect(sent).toEqual([
        { url: '/api/m/scriptorium/decks/other', method: 'PATCH', body: { learn_in_order: true } },
        { url: '/api/m/scriptorium/decks/order-client-rehearsal', method: 'PATCH', body: { learn_in_order: false } },
        { url: '/api/m/scriptorium/decks/other', method: 'PATCH', body: { learn_in_order: false } },
      ]);
      expect(current.map((deck) => deck.learn_in_order)).toEqual([false, true]);
      expect(shelfRow(current[0]!, keeper)).toContain('aria-pressed="false"');
      expect(shelfRow(current[1]!, keeper)).toContain('aria-pressed="true"');
      const shelfSource = readFileSync(new URL('../client/src/screens/Shelf.tsx', import.meta.url), 'utf8');
      const toggleBody = shelfSource.match(/async function toggleOrder\(deck: Deck\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
      expect(toggleBody).toContain('await saveDeckOrder(deck, setDecks, deckLoader.invalidate)');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('one pending deck does not swallow a press on another deck', () => {
    const busy = new Set([ordered.id]);
    expect(mayToggleDeckOrder(busy, ordered)).toBe(false);
    expect(mayToggleDeckOrder(busy, ordinary)).toBe(true);
  });

  test('a late old ladder response cannot erase the refreshed waiting line', async () => {
    const pending: ((lines: LadderPassage[]) => void)[] = [];
    const shown: LadderPassage[][] = [];
    const load = makeLatestLadderLoader(
      () => new Promise((resolve) => pending.push(resolve)),
      (lines) => shown.push(lines),
    );
    const old = load();
    const refreshed = load();
    pending[1]!([passage]);
    await refreshed;
    pending[0]!([]);
    await old;
    expect(shown).toEqual([[passage]]);
  });

  test('a late old study-count response cannot erase the refreshed counts', async () => {
    const pending: ((value: ScriptoriumWidget | null) => void)[] = [];
    const shown: (ScriptoriumWidget | null)[] = [];
    const load = makeLatestStudyLoader(
      () => new Promise((resolve) => pending.push(resolve)),
      (value) => shown.push(value),
    );
    const stale = load();
    const fresh = load();
    const counts: ScriptoriumWidget = {
      due: 4, mastered: 0, verses: 1, studied_today: { reviews: 0, minutes: 0 },
      decks: [{ id: ordered.id, name: ordered.name, due: 4, fresh: 1 }],
    };
    pending[1]!(counts);
    await fresh;
    pending[0]!(null);
    await stale;
    expect(shown).toEqual([counts]);
  });

  test('a studying in-order deck names its first waiting part, while other rows stay plain', () => {
    const later = { ...passage, note_id: 'note_third', passage_key: 'stanza-three', reference: 'She Walks in Beauty · stanza 3' };
    const html = shelfRow(ordered, child, [passage, later]);
    expect(html).toContain('Next: She Walks in Beauty · stanza 2. Opens when She Walks in Beauty · stanza 1 is halfway learned');
    expect(html).not.toContain('stanza 3. Opens');
    expect(shelfRow(ordinary, child, [passage])).not.toContain('Next:');
    expect(shelfRow(ordered, child, [])).not.toContain('Next:');
    expect(shelfRow({ ...ordered, studying: 0 }, child, [passage])).not.toContain('Next:');
    expect(shelfRow(ordered, child, [{ ...passage, waiting_for: { ...waiting, reason: 'tomorrow' } }]))
      .toContain('Next: She Walks in Beauty · stanza 2. Opens tomorrow');
  });

  test('Keeper ladder substitutes waiting copy and leaves an ordinary level intact', () => {
    const halfway = renderToStaticMarkup(createElement(LadderPassageRow, { passage }));
    expect(halfway).toContain('Opens when She Walks in Beauty · stanza 1 is halfway learned');
    expect(halfway).not.toContain('Level 0 of 8');
    const tomorrow = renderToStaticMarkup(createElement(LadderPassageRow, {
      passage: { ...passage, waiting_for: { ...waiting, reason: 'tomorrow' } },
    }));
    expect(tomorrow).toContain('Opens tomorrow');
    const normal = renderToStaticMarkup(createElement(LadderPassageRow, {
      passage: { ...passage, waiting_for: undefined },
    }));
    expect(normal).toContain('Level 0 of 8 · in progress');
    expect(normal).not.toContain('Opens');
  });
});
