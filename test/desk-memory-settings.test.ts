/**
 * The Keeper's Desk after the Remembrall's switch (P10b; run ISA remembrall-study
 * ISC-85, ISC-83): the Desk's Remembrall area has no guided-learning switch, no minutes setting, no
 * old dials and no verse ladders. Before the switch the same Desk, with every copy kept, shows all of
 * them, so the probe is seen to find them. Invented answers only; no family data.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beginVisit, landed, ticket } from '../client/src/kept.ts';
import { Admin } from '../client/src/screens/Admin.tsx';
import { STAMP, freshDocument, openAs } from './fixtures/smooth-document.ts';

const PERSON = 'person-a';
const BUCKET = { reviewed: 4, passed: 3, retention: 0.75 };
const PREFS = { user_id: PERSON, desired_retention: 0.9, new_per_day: 5, new_verses_per_day: 1, max_reviews_per_day: 100, easy_days: [],
  leech_threshold: 8, gate_days: 3, params_id: null };
const ANSWERS: Record<string, unknown> = {
  '/api/m/scriptorium/overview': [{ id: PERSON, name: 'Deskmemory Girl', glyph: '✦', due: 2, mastered: 1, studied_today: { reviews: 0, minutes: 0 },
    leeches: 0, retention: { mature: BUCKET, young: BUCKET, all: BUCKET, learning: BUCKET, relearning: BUCKET }, last_review: null }],
  '/api/m/scriptorium/decks': [],
  [`/api/m/scriptorium/prefs?user=${PERSON}`]: PREFS,
  [`/api/m/scriptorium/prefs?guided=1&user=${PERSON}`]: { ...PREFS, guided_learning: true, guided_minutes: 12 },
  [`/api/m/scriptorium/ladder?user=${PERSON}`]: { ladder: [{
    user: { id: PERSON, name: 'Deskmemory Girl', glyph: '✦' }, passage_key: 'deskmemory-1-1', deck: { id: 'd1', name: 'Deskmemory deck' },
    reference: 'Deskmemory 1:1', note_id: 'n1', level: 2, max_level: 5, started: true, leech: false, due: '2026-11-20', state: 2,
    rungs: [{ index: 0, template: 'read', label: 'Read it', fraction: 0, status: 'done' }, { index: 1, template: 'c1', label: 'One word', fraction: 0.2, status: 'current' }],
  }] },
};

/** The words and fields of the old dials, each a thing the switch takes away. */
const OLD = ['Guided learning', 'guided-settings', 'Minutes a day', 'Save minutes', 'Share of cards to remember', 'Show a card’s next level after',
  'New verses a day', 'How far ', 'kd-ladder', 'Level 2 of 5', 'Study settings, one person at a time'];

const realFetch = globalThis.fetch;
const realStorage = (globalThis as { localStorage?: unknown }).localStorage;
let requests: string[] = [];
beforeEach(() => {
  freshDocument();
  requests = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => { requests.push(String(input)); return new Response('{}'); }) as typeof fetch;
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  openAs(STAMP.a);
  for (const [address, value] of Object.entries(ANSWERS)) {
    const t = ticket(address);
    expect(t, address).not.toBeNull();
    expect(landed(t!, JSON.stringify(value)), address).toBe('deliver');
  }
  beginVisit('/admin');
});
afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { localStorage?: unknown }).localStorage = realStorage;
  freshDocument();
});

describe("the Keeper's Desk memory settings (ISC-85)", () => {
  test('before the switch the Desk shows the guided switch, its minutes and the old dials', () => {
    const markup = renderToStaticMarkup(createElement(Admin));
    // Audit the audit: every word the probe looks for is really on the old Desk.
    for (const word of OLD) expect(markup, word).toContain(word);
    expect(markup).toContain('role="switch"');
    expect(markup).toContain('type="number" min="1" max="60"');
  });

  test('after the switch the Desk has no guided-learning switch, no minutes field, no old dials and no ladder', () => {
    // The Desk as App mounts it once the session says the Remembrall has switched.
    const SwitchedDesk = () => Admin({ remembrall: 'decks' });
    const markup = renderToStaticMarkup(createElement(SwitchedDesk));
    for (const word of OLD) expect(markup, word).not.toContain(word);
    expect(markup).not.toMatch(/minutes? a day/i);
    expect(markup).not.toContain('max="60"');
    expect(markup).not.toContain('aria-label="Guided learning"');
    // The area says where a deck's options and a person's numbers live now.
    expect(markup).toContain('Decks live in the Remembrall now');
    expect(markup).toContain('href="/remembrall"');
    expect(markup).toContain('href="/remembrall/stats"');
    expect(requests).toEqual([]);
  });
});
