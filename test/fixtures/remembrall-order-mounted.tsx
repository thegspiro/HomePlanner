/** Isolated hook harness: exercises Shelf's real click wiring without a DOM dependency. */
import { mock } from 'bun:test';
import * as React from 'react';
import type { Deck, Person } from '../../client/src/api.ts';

const deck: Deck = {
  id: 'deck_order-client-rehearsal', slug: 'order-client-rehearsal',
  name: 'Order-client rehearsal fixture', description: null, created_by: null,
  notes: 3, members: 1, studying: 1, learn_in_order: false,
};
const keeper: Person = {
  id: 'keeper', name: 'Keeper', username: 'keeper', glyph: '✦', role: 'admin', auth_kind: 'password',
};
const slots: unknown[] = [[deck]];
let slot = 0;
function useState<S>(initial: S | (() => S)): [S, React.Dispatch<React.SetStateAction<S>>] {
  const at = slot++;
  if (!(at in slots)) slots[at] = typeof initial === 'function'
    ? (initial as () => S)() : initial;
  return [slots[at] as S, (change) => {
    slots[at] = typeof change === 'function'
      ? (change as (current: S) => S)(slots[at] as S) : change;
  }];
}
mock.module('react', () => ({ ...React, useState, useEffect: () => undefined }));

const { DeckRow, Shelf } = await import('../../client/src/screens/Shelf.tsx');

function find(node: React.ReactNode, wanted: (element: React.ReactElement) => boolean): React.ReactElement | null {
  if (!React.isValidElement(node)) return null;
  if (wanted(node)) return node;
  for (const child of React.Children.toArray((node.props as { children?: React.ReactNode }).children)) {
    const match = find(child, wanted);
    if (match) return match;
  }
  return null;
}

const realFetch = globalThis.fetch;
const sent: string[] = [];
let studyLoads = 0;
let failNextPatch = false;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url === '/api/session') return Response.json({ user: null });
  if (url === '/api/home') {
    studyLoads++;
    return Response.json({ widgets: { scriptorium: {
      due: 4, mastered: 0, verses: 1, studied_today: { reviews: 0, minutes: 0 },
      decks: [{ id: deck.id, name: deck.name, due: 4, fresh: 1 }],
    } } });
  }
  sent.push(`${init?.method} ${url} ${String(init?.body)}`);
  if (failNextPatch) return Response.json({ error: 'fixture refusal' }, { status: 500 });
  return Response.json({ id: deck.id, slug: deck.slug, name: deck.name, description: null, learn_in_order: true });
}) as typeof fetch;

try {
  function orderSwitch() {
    slot = 0;
    const shelf = Shelf({ me: keeper, go: () => undefined });
    const row = find(shelf, (element) => element.type === DeckRow);
    if (!row) throw new Error('Shelf did not render a deck row');
    const renderedRow = DeckRow(row.props as React.ComponentProps<typeof DeckRow>);
    const button = find(renderedRow, (element) => element.type === 'button'
      && (element.props as { className?: string }).className === 'rm-order-switch');
    if (!button) throw new Error('Shelf did not render an order switch');
    return button.props as { 'aria-pressed': boolean; onClick: () => Promise<void> };
  }

  if (orderSwitch()['aria-pressed'] !== false) throw new Error('initial switch is not off');
  await orderSwitch().onClick();
  if (sent.length !== 1 || sent[0] !== 'PATCH /api/m/scriptorium/decks/order-client-rehearsal {"learn_in_order":true}') {
    throw new Error(`Shelf switch did not PATCH the deck: ${sent.join(' | ')}`);
  }
  if (orderSwitch()['aria-pressed'] !== true) throw new Error('Shelf did not display the PATCH response');
  if (studyLoads !== 1) throw new Error(`successful order toggle refreshed study counts ${studyLoads} times`);
  await Bun.sleep(0);
  slot = 0;
  const refreshedShelf = Shelf({ me: keeper, go: () => undefined });
  const studyButton = find(refreshedShelf, (element) => element.type === 'button'
    && (element.props as { children?: React.ReactNode }).children === 'Study everything');
  const studyRows = find(refreshedShelf, (element) => typeof element.type === 'function'
    && element.type.name === 'DeckStudyRows');
  const shownCounts = (studyRows?.props as { decks?: { due: number; fresh: number }[] } | undefined)?.decks;
  if ((studyButton?.props as { disabled?: boolean } | undefined)?.disabled !== false
    || shownCounts?.[0]?.due !== 4 || shownCounts[0]?.fresh !== 1) {
    throw new Error('Shelf did not display the refreshed Study everything and deck counts');
  }
  failNextPatch = true;
  await orderSwitch().onClick();
  if (studyLoads !== 1) throw new Error('failed order toggle refreshed study counts');
  if (orderSwitch()['aria-pressed'] !== true) throw new Error('failed order toggle changed the shown deck setting');
} finally {
  globalThis.fetch = realFetch;
}
