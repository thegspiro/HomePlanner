/**
 * Fix round 2 for the kept store (smooth pass, repo Phase 52; ISA Decisions 2026-11-12 18:40, rulings
 * (i) to (v); the audit `evidence/checks/reader-read-sol.md`). Each block is built on the audit's own scenario and was
 * run red at `8b3e3d89` before the store changed. Ruling (vi), the bounds, is `test/smooth-reader-bounds.test.ts`.
 *
 * Every test drives the real `call` from client/src/api.ts against a fetch stub, through the exported surface only.
 * Data here is invented.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError, api, call } from '../client/src/api.ts';
import {
  beginVisit, kept, keepable, keptPage, keptStats, landed, onEarlierCopy, onRefusedCopy, ticket, type EarlierCopy,
} from '../client/src/kept.ts';
import { STAMP, UNRESOLVED, freshDocument, json, openAs } from './fixtures/smooth-document.ts';
import { makeLatestDeckLoader, makeLatestLadderLoader, makeLatestStudyLoader } from '../client/src/screens/Shelf.tsx';
import type { Deck, LadderPassage, ScriptoriumWidget } from '../client/src/api.ts';

const ROOT = join(import.meta.dir, '..');

type Sent = { readonly url: string; readonly method: string; answer(response: Response): void; fail(error: unknown): void };
const realFetch = globalThis.fetch;
let sent: Sent[] = [];
function holdFetches(): void {
  sent = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    sent.push({ url: String(input), method: (init?.method ?? 'GET').toUpperCase(), answer: resolve, fail: reject });
  })) as typeof fetch;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function state(promise: Promise<unknown>, ms = 25): Promise<'resolved' | 'rejected' | 'pending'> {
  return Promise.race([
    promise.then(() => 'resolved' as const, () => 'rejected' as const),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms)),
  ]);
}
function land(address: string, value: unknown): void {
  const t = ticket(address);
  expect(t, `a ticket for ${address}`).not.toBeNull();
  expect(landed(t!, JSON.stringify(value))).toBe('deliver');
}
const copyOf = (address: string): unknown => kept(() => call<unknown>(address));
/** The one held send for this url and method, newest first, so a test answers exactly the request it means. */
function find(url: string, method = 'GET'): Sent {
  const found = [...sent].reverse().find((s) => s.url === url && s.method === method);
  if (!found) throw new Error(`no ${method} ${url} was sent; sent: ${sent.map((s) => `${s.method} ${s.url}`).join(', ')}`);
  return found;
}
const count = (url: string, method = 'GET') => sent.filter((s) => s.url === url && s.method === method).length;

const errors: string[] = [];
const realError = console.error;
beforeEach(() => {
  freshDocument();
  errors.length = 0;
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
});
afterEach(() => {
  console.error = realError;
  globalThis.fetch = realFetch;
  freshDocument();
});

// ── (i) a refusal invalidates what was sent before it (ISC-94) ───────────────

describe('refusal invalidates earlier sends', () => {
  test("a page's 403, then an earlier send's late 200: neither stored nor delivered (audit P1-1)", async () => {
    openAs(STAMP.a);
    beginVisit('/owlery');
    holdFetches();
    const first = call<unknown>('/api/m/owlery/mailbox');
    await tick();
    const second = call<unknown>('/api/m/owlery/mailbox');
    await tick();
    sent[1]!.answer(json({ message: 'no' }, 403));
    await expect(second).rejects.toBeInstanceOf(ApiError);
    sent[0]!.answer(json({ letters: ['revoked'] }));
    expect(await state(first)).not.toBe('resolved');
    expect(copyOf('/api/m/owlery/mailbox')).toBeUndefined();
    expect(keptStats().entries).toBe(0);
  });

  test('the late earlier send that fails instead raises no earlier-copy line', async () => {
    openAs(STAMP.a);
    beginVisit('/owlery');
    holdFetches();
    const first = call<unknown>('/api/m/owlery/mailbox');
    await tick();
    sent[0]!.answer(json({ letters: ['shown'] }));
    await first;
    const heard: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => heard.push(copy));
    try {
      const older = call<unknown>('/api/m/owlery/mailbox').catch(() => undefined);
      await tick();
      const refused = call<unknown>('/api/m/owlery/mailbox');
      await tick();
      sent[2]!.answer(json({ message: 'no' }, 403));
      await expect(refused).rejects.toBeInstanceOf(ApiError);
      sent[1]!.answer(json({ message: 'down' }, 502));
      await older;
      expect(heard.filter((copy) => copy !== null)).toEqual([]);
    } finally { stop(); }
  });

  test('a refused session read empties the store and abandons every outstanding read (audit P1-1)', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    land('/api/m/people', [{ id: 'person-a' }]);
    holdFetches();
    const page = call<unknown>('/api/m/grocery/state');
    await tick();
    const session = call<unknown>('/api/session');
    await tick();
    find('/api/session').answer(json({ message: 'signed out' }, 401, UNRESOLVED));   // no identity in it: not a retirement
    await expect(session).rejects.toBeInstanceOf(ApiError);
    expect(keptStats()).toMatchObject({ entries: 0, doubt: true });
    find('/api/m/grocery/state').answer(json({ items: ['from before the refusal'] }));
    expect(await state(page)).toBe('pending');
    expect(count('/api/m/grocery/state')).toBe(1);                       // never resent
  });

  test('after a refused session read nothing is stored or handed out until a session read sent after it matches', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    holdFetches();
    const stale = call<{ user: { id: string } }>('/api/session');
    await tick();
    const refused = call<unknown>('/api/session');
    await tick();
    sent[1]!.answer(json({ message: 'signed out' }, 401, UNRESOLVED));
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    sent[0]!.answer(json({ user: { id: 'person-a', role: 'member' } }));   // sent before the refusal
    await stale;
    const page = call<unknown>('/api/m/grocery/state');
    await tick();
    find('/api/m/grocery/state').answer(json({ items: ['delivered, not kept'] }));
    expect(await page).toEqual({ items: ['delivered, not kept'] });
    expect(keptStats()).toMatchObject({ entries: 0, doubt: true });
    const fresh = call<unknown>('/api/session');
    await tick();
    find('/api/session').answer(json({ user: { id: 'person-a', role: 'member' } }));
    await fresh;
    expect(keptStats().doubt).toBe(false);
    const again = call<unknown>('/api/m/grocery/state');
    await tick();
    find('/api/m/grocery/state').answer(json({ items: ['kept again'] }));
    await again;
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['kept again'] });
  });
});

// The identity barrier of round 2 (ruling ii) is gone (ISA Decisions 2026-11-12 19:40 S8) and its tests with it: the
// server's stamp decides, and test/smooth-reader-stamp.test.ts drives every session write in every outcome.

// ── (iii) never-stale by the path the server routes (ISC-31, ISC-85) ─────────

type Rule = { path?: string; prefix?: string; suffix?: string };
const fixture = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/smooth-never-stale.json'), 'utf8')) as { rules: Rule[] };

/** Spellings the server routes to the same handler: trailing slash, empty segment, dot segment, percent-encoding. */
function spellings(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const last = parts.length - 1;
  const encoded = (part: string) => [...part].map((c, i) => (i === 0 && /[a-z]/.test(c) ? `%${c.charCodeAt(0).toString(16)}` : c)).join('');
  return [
    `${path}/`,
    `/${parts.slice(0, 1).join('/')}//${parts.slice(1).join('/')}`,
    `/${parts.slice(0, last).join('/')}/./${parts[last]}`,
    `/${parts.slice(0, last).join('/')}/x/../${parts[last]}`,
    `/${parts.slice(0, last).join('/')}/${encoded(parts[last]!)}`,
    `${path}/?v=1`,
  ];
}
function concrete(rule: Rule): string {
  if (rule.path) return rule.path;
  return `${rule.prefix}some-id${rule.suffix ?? ''}`;
}

describe('routed never-stale', () => {
  test('every never-kept member is refused under every spelling the server routes to it', () => {
    openAs(STAMP.a);
    let checked = 0;
    for (const rule of fixture.rules) {
      for (const address of spellings(concrete(rule))) {
        expect(keepable(address), address).toBe(false);
        errors.length = 0;
        expect(copyOf(address), address).toBeUndefined();
        checked += 1;
      }
    }
    console.log(`never-kept spellings checked: ${checked}`);
    expect(checked).toBeGreaterThan(150);
  });

  test("Telly time left under a trailing slash is never kept, its answer delivered whole (audit P1-3)", async () => {
    openAs(STAMP.a);
    globalThis.fetch = (async () => json({ minutes_left: 30 })) as unknown as typeof fetch;
    expect(await call<unknown>('/api/m/telly/state/')).toEqual({ minutes_left: 30 });
    expect(keptStats().entries).toBe(0);
  });

  test('/api/home loses its never-stale fields under every spelling, and the key is still the full address', async () => {
    openAs(STAMP.a);
    const home = { nav: [], widgets: { telly: { line: '30 min' }, calendar: { line: 'free' }, music: { playing: true }, scriptorium: { due: 4 } } };
    for (const address of ['/api/./home', '/api/home/', '/api//home', '/api/%68ome', '/api/x/../home', '/api/home?fresh=1']) {
      globalThis.fetch = (async () => json(home)) as unknown as typeof fetch;
      expect(await call<unknown>(address), address).toEqual(home);
      const page = keptPage(() => call<typeof home>(address));
      expect(page, address).toBeDefined();
      expect(JSON.stringify(page!.value), address).not.toMatch(/30 min|free|playing/);
      expect([...page!.withheld].sort(), address).toEqual(['widgets.calendar', 'widgets.music', 'widgets.telly']);
    }
    expect(keptPage(() => api.home())).toBeUndefined();                   // '/api/home' itself was never sent: its own key
  });

  test("Calendar Today, which carries the free or busy line, is never kept", async () => {
    openAs(STAMP.a);
    expect(keepable('/api/m/calendar/today')).toBe(false);
    globalThis.fetch = (async () => json({ busy: 'free' })) as unknown as typeof fetch;
    expect(await api.calendarToday()).toEqual({ busy: 'free' } as never);
    expect(keptStats().entries).toBe(0);
    expect(kept(() => api.calendarToday())).toBeUndefined();
  });

  test('near misses stay keepable, spelled oddly or not', () => {
    for (const address of ['/api/m/telly/history/?days=7', '/api//m/tasks/zone-mode/settings', '/api/m/grocery/./state', '/api/m/calendar/events?from=a&to=b']) {
      expect(keepable(address), address).toBe(true);
    }
  });
});

// ── (iv) what is on screen, fresh or seeded (ISC-36, ISC-94) ─────────────────

describe('on screen, opened cold', () => {
  test('a page opened cold: its 403 re-read reaches the mounted screen (audit P1-4)', async () => {
    openAs(STAMP.a);
    beginVisit('/shelf');
    globalThis.fetch = (async () => json([{ id: 'deck' }])) as unknown as typeof fetch;
    expect(await call<unknown>('/api/m/scriptorium/decks')).toEqual([{ id: 'deck' }]);
    let remounts = 0;
    const stop = onRefusedCopy(() => { remounts += 1; });
    try {
      globalThis.fetch = (async () => json({ message: 'no' }, 403)) as unknown as typeof fetch;
      await expect(call('/api/m/scriptorium/decks')).rejects.toBeInstanceOf(ApiError);
      expect(remounts).toBe(1);
      expect(copyOf('/api/m/scriptorium/decks')).toBeUndefined();
    } finally { stop(); }
  });

  test('a page opened cold: a 500 re-read keeps the content and raises the line with the time of the answer showing', async () => {
    let clock = Date.parse('2026-11-12T15:00:00Z');
    freshDocument(() => clock);
    openAs(STAMP.a);
    beginVisit('/shelf');
    globalThis.fetch = (async () => json([{ id: 'deck' }])) as unknown as typeof fetch;
    await call<unknown>('/api/m/scriptorium/decks');
    const answeredAt = clock;
    clock += 90_000;
    const heard: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => heard.push(copy));
    try {
      globalThis.fetch = (async () => json({ message: 'down' }, 500)) as unknown as typeof fetch;
      await expect(call('/api/m/scriptorium/decks')).rejects.toBeInstanceOf(ApiError);
      expect(heard).toEqual([{ since: answeredAt, why: 'failed' }]);
    } finally { stop(); }
  });

  test('a warm visit: a later success moves the time forward, so a failure after it names the newer answer', async () => {
    let clock = Date.parse('2026-11-12T15:00:00Z');
    freshDocument(() => clock);
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: ['seeded'] });
    clock += 60_000;
    beginVisit('/grocery');
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['seeded'] });
    globalThis.fetch = (async () => json({ items: ['fresh'] })) as unknown as typeof fetch;
    await call<unknown>('/api/m/grocery/state');
    const freshAt = clock;
    clock += 60_000;
    const heard: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => heard.push(copy));
    try {
      globalThis.fetch = (async () => json({ message: 'down' }, 503)) as unknown as typeof fetch;
      await expect(call('/api/m/grocery/state')).rejects.toBeInstanceOf(ApiError);
      expect(heard).toEqual([{ since: freshAt, why: 'failed' }]);
    } finally { stop(); }
  });
});

describe("the pilots' own catches keep content only for a failure that is not 401 or 403", () => {
  const decks = [{ id: 'deck_syn', name: 'Synthetic deck' }] as unknown as Deck[];
  const ladder = [{ note_id: 'n', passage_key: 'p' }] as unknown as LadderPassage[];
  const study = { due: 4 } as unknown as ScriptoriumWidget;
  const refusedWith = (status: 401 | 403) => (): Promise<never> => Promise.reject(new ApiError(status, 'no'));
  const failed = (): Promise<never> => Promise.reject(new ApiError(500, 'down'));

  for (const status of [401, 403] as const) {
    test(`Shelf: a ${status} takes the decks, the ladder and the counts down`, async () => {
      const screen: { decks: Deck[] | null } = { decks };
      const setDecks = (u: Deck[] | null | ((was: Deck[] | null) => Deck[] | null)) => { screen.decks = typeof u === 'function' ? u(screen.decks) : u; };
      await makeLatestDeckLoader(refusedWith(status), setDecks).load();
      expect(screen.decks).toEqual([]);
      let shownLadder: LadderPassage[] = ladder;
      await makeLatestLadderLoader(refusedWith(status), (next) => { shownLadder = next; })();
      expect(shownLadder).toEqual([]);
      let shownStudy: ScriptoriumWidget | null = study;
      await makeLatestStudyLoader(refusedWith(status), (next) => { shownStudy = next; })();
      expect(shownStudy).toBeNull();
    });
  }

  test('Shelf: a 500 keeps all three', async () => {
    const screen: { decks: Deck[] | null } = { decks };
    const setDecks = (u: Deck[] | null | ((was: Deck[] | null) => Deck[] | null)) => { screen.decks = typeof u === 'function' ? u(screen.decks) : u; };
    await makeLatestDeckLoader(failed, setDecks).load();
    expect(screen.decks).toEqual(decks);
    let shownLadder: LadderPassage[] = ladder;
    await makeLatestLadderLoader(failed, (next) => { shownLadder = next; })();
    expect(shownLadder).toEqual(ladder);
    let shownStudy: ScriptoriumWidget | null = study;
    await makeLatestStudyLoader(failed, (next) => { shownStudy = next; })();
    expect(shownStudy).toEqual(study);
  });

  test('Grocery and Calendar, mounted with a kept copy: a 403 re-read takes the content down, a 500 keeps it', () => {
    const script = `
      import { mock } from 'bun:test';
      import * as React from 'react';
      let slots = [], refs = [], slot = 0, effects = [];
      mock.module('react', () => ({ ...React,
        useState(initial) { const i = slot++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
          return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
        useEffect(effect) { slot++; effects.push(effect); },
        useLayoutEffect(effect) { slot++; effects.push(effect); },
        useMemo(make) { slot++; return make(); },
        useCallback(fn) { slot++; return fn; },
        useRef(initial) { const i = slot++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
      }));
      const { pilotAnswers } = await import('./test/fixtures/smooth-pilots.ts');
      const kept = await import('./client/src/kept.ts');
      const { Grocery } = await import('./client/src/screens/Grocery.tsx');
      const { Calendar } = await import('./client/src/screens/Calendar.tsx');
      const me = { id: 'person-a', name: 'Synthetic Reader', username: 'synthetic', glyph: '✦', role: 'member', auth_kind: 'password' };
      console.error = () => undefined;
      const out = {};
      for (const [name, Screen, index] of [['Grocery', Grocery, 0], ['Calendar', Calendar, 3]]) {
        for (const status of [403, 500]) {
          const doc = await import('./test/fixtures/smooth-document.ts');
          doc.freshDocument();
          doc.openAs(doc.STAMP.a);
          for (const [address, value] of Object.entries(pilotAnswers())) kept.landed(kept.ticket(address), JSON.stringify(value));
          globalThis.fetch = async () => Response.json({ message: 'no' }, { status });
          kept.beginVisit('/' + name.toLowerCase());
          slots = []; refs = []; slot = 0; effects = [];
          Screen({ me, go: () => undefined });
          const seeded = slots[index] !== null && slots[index] !== undefined;
          for (const effect of effects.splice(0)) { try { effect(); } catch { /* a window-only effect */ } }
          await Bun.sleep(30);
          out[name + ' ' + status] = { seeded, after: slots[index] === null || slots[index] === undefined ? 'down' : 'kept' };
        }
      }
      console.log(JSON.stringify(out));
    `;
    const run = Bun.spawnSync(['bun', '--eval', script], { cwd: ROOT, timeout: 20000 });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const out = JSON.parse(run.stdout.toString().trim().split('\n').pop()!) as Record<string, { seeded: boolean; after: string }>;
    console.log(JSON.stringify(out));
    expect(out).toEqual({
      'Grocery 403': { seeded: true, after: 'down' },
      'Grocery 500': { seeded: true, after: 'kept' },
      'Calendar 403': { seeded: true, after: 'down' },
      'Calendar 500': { seeded: true, after: 'kept' },
    });
  });
});

// ── (v) an older answer is never delivered after a newer one (ISC-39) ────────

describe('out of order', () => {
  test('two Tasks polls answered out of order: the screen and the store both end on the newer answer (audit P2-5)', async () => {
    openAs(STAMP.a);
    beginVisit('/tasks');
    holdFetches();
    let screen: unknown = null;
    const older = call<unknown>('/api/m/tasks/today').then((value) => { screen = value; });
    await tick();
    const newer = call<unknown>('/api/m/tasks/today').then((value) => { screen = value; });
    await tick();
    sent[1]!.answer(json({ ticks: ['a sister just ticked'] }));
    await newer;
    sent[0]!.answer(json({ ticks: [] }));
    await Promise.race([older, Bun.sleep(25)]);
    expect(screen).toEqual({ ticks: ['a sister just ticked'] });
    expect(copyOf('/api/m/tasks/today')).toEqual({ ticks: ['a sister just ticked'] });
  });
});
