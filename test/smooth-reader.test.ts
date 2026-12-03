/**
 * The kept store and `call` (smooth pass, repo Phase 52; CONTRACT.md §1.1, §1.2, §2, §5).
 *
 * Each block is the one failing test for one thing that must never happen (CONTRACT.md §2): a never-stale value
 * kept (ISC-31, ISC-86), a page crossing people (ISC-32, ISC-33), a page crossing house days (ISC-34), the store
 * past its cap (ISC-37), an answer requested before a change landing after it (ISC-93), a refused copy kept or shown
 * as an earlier copy (ISC-94), a withheld field kept (ISC-85), a page under the wrong query (ISC-87), and a failed
 * re-read blanking content or the line not appearing (ISC-36).
 *
 * Every test drives the real `call` from client/src/api.ts against a fetch stub, so the store is proven through the
 * one seam every screen uses, not through its internals. Data here is invented.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { ApiError, StaleReadError, api, call } from '../client/src/api.ts';
import {
  EARLIER_AFTER_MS, KEPT_CAP, QUIET_PENDING, WITHHELD, beginVisit, currentVisit, documentState, houseDay, identify,
  identityEpoch, kept, keepable, keptPage, keptStats, landed, onEarlierCopy, onRefusedCopy, ticket,
  visitReads, visitSettled, visitWarm, wrote, type EarlierCopy, type Identity,
} from '../client/src/kept.ts';
import { NOBODY, STAMP, answer, freshDocument, json, openAs } from './fixtures/smooth-document.ts';

const ROOT = join(import.meta.dir, '..');
const A: Identity = { person: 'person-a', viewedAs: null, role: 'member' };

// ── a controllable fetch ────────────────────────────────────────────────────

type Sent = { readonly url: string; readonly init?: RequestInit; answer(response: Response): void; fail(error: unknown): void };
const realFetch = globalThis.fetch;
let sent: Sent[] = [];
/** Every fetch waits until the test answers it. */
function holdFetches(): void {
  sent = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    sent.push({ url: String(input), init, answer: resolve, fail: reject });
  })) as typeof fetch;
}
/** Every fetch is answered at once from the table (a function gets the url and the method). */
function answerFetches(answer: (url: string, method: string) => Response): void {
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, init, answer: () => undefined, fail: () => undefined });
    return answer(url, (init?.method ?? 'GET').toUpperCase());
  }) as typeof fetch;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function state(promise: Promise<unknown>, ms = 25): Promise<'resolved' | 'rejected' | 'pending'> {
  return Promise.race([
    promise.then(() => 'resolved' as const, () => 'rejected' as const),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms)),
  ]);
}
/** Lands a copy through the store's own seam, as `call` would after a 2xx. */
function land(address: string, value: unknown): void {
  const t = ticket(address);
  expect(t, `a ticket for ${address}`).not.toBeNull();
  expect(landed(t!, JSON.stringify(value))).toBe('deliver');
}
/** The kept copy for one address, through a seed thunk that reaches exactly that GET. */
function copyOf(address: string): unknown {
  return kept(() => call<unknown>(address));
}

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

// ── never-stale (ISC-31) ─────────────────────────────────────────────────────

type Rule = { path?: string; prefix?: string; suffix?: string };

/** NEVER_KEPT as written in kept.ts, read with the TypeScript parser (it is deliberately not exported). */
function neverKeptInSource(): Rule[] {
  const file = join(ROOT, 'client/src/kept.ts');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let rules: Rule[] | null = null;
  source.forEachChild(function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'NEVER_KEPT' && node.initializer
      && ts.isArrayLiteralExpression(node.initializer)) {
      rules = node.initializer.elements.map((element) => {
        if (!ts.isObjectLiteralExpression(element)) throw new Error('NEVER_KEPT holds a non-literal rule');
        const rule: Rule = {};
        for (const property of element.properties) {
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || !ts.isStringLiteral(property.initializer)) {
            throw new Error('NEVER_KEPT holds a rule that is not plain strings');
          }
          (rule as Record<string, string>)[property.name.text] = property.initializer.text;
        }
        return rule;
      });
    }
    node.forEachChild(visit);
  });
  if (!rules) throw new Error('NEVER_KEPT not found in kept.ts');
  return rules;
}

const fixture = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/smooth-never-stale.json'), 'utf8')) as { rules: Array<Rule & { why: string }> };

/** Addresses each rule must refuse: the path itself, with a query, and under a prefix. */
function samples(rule: Rule): string[] {
  if (rule.path) return [rule.path, `${rule.path}?user=x`];
  const middle = `${rule.prefix}some-id`;
  return rule.suffix ? [`${middle}${rule.suffix}`, `${middle}${rule.suffix}?v=1`] : [middle, `${middle}/deeper?v=1`];
}

describe('never-stale', () => {
  test('the frozen list in kept.ts equals the fixture, rule for rule, and the corpus is not empty', () => {
    const inSource = neverKeptInSource();
    const inFixture = fixture.rules.map(({ why: _why, ...rule }) => rule);
    console.log(`never-kept rules: ${inSource.length} in kept.ts, ${inFixture.length} in the fixture`);
    expect(inSource.length).toBeGreaterThan(20);
    expect(inSource).toEqual(inFixture);
  });

  test('every member is refused by keepable() and a seed for it returns undefined and is reported', () => {
    openAs(STAMP.a);
    let checked = 0;
    for (const rule of fixture.rules) {
      for (const address of samples(rule)) {
        expect(keepable(address), address).toBe(false);
        errors.length = 0;
        expect(copyOf(address), address).toBeUndefined();
        expect(errors, address).toEqual([`kept: a seed reached the never-kept ${address}`]);
        checked += 1;
      }
    }
    console.log(`never-kept addresses checked: ${checked}`);
    expect(checked).toBeGreaterThan(40);
  });

  test('an answer for a never-kept address is delivered and never stored', async () => {
    openAs(STAMP.a);
    answerFetches(() => json({ minutes_left: 30 }));
    expect(await call<unknown>('/api/m/telly/state')).toEqual({ minutes_left: 30 });
    expect(await call<unknown>('/api/m/music/rooms')).toEqual({ minutes_left: 30 });
    expect(keptStats().entries).toBe(0);
  });

  test('near misses stay keepable: the gate names data, not whole modules', () => {
    for (const address of ['/api/home', '/api/m/tasks/zone-mode/settings', '/api/m/prayer/book/audio', '/api/m/telly/history?days=7',
      '/api/m/scriptorium/ladder?user=x', '/api/m/map/rooms', '/api/m/grocery/state', '/api/people']) {
      expect(keepable(address), address).toBe(true);
    }
  });
});

// ── session and perch (ISC-86) ───────────────────────────────────────────────

describe('session and perch', () => {
  test('the session read is never ticketed or stored; the Perch is never stored or seeded', async () => {
    openAs(STAMP.a);
    expect(ticket('/api/session')).toBeNull();
    expect(keepable('/api/session')).toBe(false);
    expect(keepable('/api/perch')).toBe(false);
    answerFetches((url) => json(url === '/api/session' ? { user: { id: 'person-a' } } : { letters: 2 }));
    expect(await call<unknown>('/api/session')).toEqual({ user: { id: 'person-a' } });
    expect(await api.perch()).toEqual({ letters: 2 } as never);
    expect(keptStats().entries).toBe(0);
    expect(kept(() => api.session())).toBeUndefined();
    expect(kept(() => api.perch())).toBeUndefined();
    expect(errors).toEqual(['kept: a seed reached the never-kept /api/session', 'kept: a seed reached the never-kept /api/perch']);
  });
});

// ── identity (ISC-32, ISC-33) ────────────────────────────────────────────────

describe('identity', () => {
  test('closed until a session read opens it: no seed thunk runs, no ticket, a write marks nothing', () => {
    let ran = 0;
    expect(kept(() => { ran += 1; return call('/api/m/grocery/state'); })).toBeUndefined();
    expect(keptPage(() => { ran += 1; return call('/api/home'); })).toBeUndefined();
    expect(ran).toBe(0);
    expect(ticket('/api/m/grocery/state')).toBeNull();
    wrote('/api/m/grocery/items', 'POST');
    expect(keptStats()).toMatchObject({ open: false, entries: 0, document: 'unopened' });
  });

  test("an answer stamped for another person empties everything at once and retires; the same person again changes nothing", async () => {
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: ['a'] });
    land('/api/people', [{ id: 'person-a' }]);
    const epoch = identityEpoch();
    identify(A);                                                        // the shell names who opened it: nothing moves
    identify({ ...A });
    expect(identityEpoch()).toBe(epoch);
    answerFetches(() => json({ items: ['a, again'] }));
    expect(await call<unknown>('/api/m/grocery/state')).toEqual({ items: ['a, again'] });
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['a, again'] });
    answerFetches(() => json([{ id: 'person-b' }], 200, STAMP.b));
    expect(await state(call<unknown>('/api/people'))).toBe('pending');  // never delivered
    expect(identityEpoch()).toBe(epoch + 1);
    expect(keptStats()).toMatchObject({ entries: 0, open: false, document: 'retired' });
    expect(copyOf('/api/m/grocery/state')).toBeUndefined();
    expect(copyOf('/api/people')).toBeUndefined();
  });

  test("A's answer still in flight when another answer says B is abandoned: never stored, never delivered", async () => {
    openAs(STAMP.a);
    holdFetches();
    const late = call('/api/m/grocery/state');
    const other = call('/api/m/owlery/mailbox');
    await tick();
    sent[1]!.answer(json({ letters: [] }, 200, STAMP.b));
    sent[0]!.answer(json({ items: ['A only'] }));
    expect(await state(late)).toBe('pending');
    expect(await state(other)).toBe('pending');
    expect(keptStats().entries).toBe(0);
    expect(documentState()).toBe('retired');
    expect(copyOf('/api/m/grocery/state')).toBeUndefined();
  });

  test('view-as start and end each empty the store before the next paint, a failed end included', async () => {
    openAs(STAMP.parent);
    land('/api/m/tasks/today', { tasks: ['parent row'] });
    answerFetches(() => json({ ok: true }));                            // start view-as: answered 200, as the parent
    expect(await state(api.impersonate('person-a'))).toBe('pending');
    expect(keptStats()).toMatchObject({ entries: 0, document: 'retired' });
    freshDocument();
    openAs(STAMP.asGirl);
    land('/api/m/tasks/today', { tasks: ['girl row'] });
    answerFetches(() => json({ ok: true }));                            // end view-as: answered 200, as the girl viewed
    expect(await state(api.endImpersonation())).toBe('pending');
    expect(keptStats()).toMatchObject({ entries: 0, document: 'retired' });
    expect(copyOf('/api/m/tasks/today')).toBeUndefined();
    // A failed end: the DELETE answers 500 and the session still says view-as; the write alone empties the store.
    freshDocument();
    openAs(STAMP.asGirl);
    land('/api/m/tasks/today', { tasks: ['girl row'] });
    answerFetches(() => json({ message: 'no' }, 500));
    await expect(api.endImpersonation()).rejects.toBeInstanceOf(ApiError);
    expect(keptStats()).toMatchObject({ entries: 0, document: 'open' });
  });
});

// ── house day (ISC-34) ───────────────────────────────────────────────────────

describe('house day', () => {
  // 2026-11-12 23:59:30 in Chicago (CST, UTC-6) and one minute later, past Chicago midnight.
  const BEFORE = Date.parse('2026-11-13T05:59:30Z');
  const AFTER = Date.parse('2026-11-13T06:00:30Z');

  test('a copy from an earlier house day is never handed out, with no timer firing between', () => {
    let clock = BEFORE;
    freshDocument(() => clock);
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: ['yesterday'] });
    expect(houseDay()).toBe('2026-11-12');
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['yesterday'] });
    clock = AFTER;                                                      // the clock moves; nothing ran in between
    expect(houseDay()).toBe('2026-11-13');
    expect(copyOf('/api/m/grocery/state')).toBeUndefined();
    expect(keptStats().entries).toBe(0);
  });

  test('a read sent before Chicago midnight and answered after it is sent again, never stored for the new day', async () => {
    let clock = BEFORE;
    freshDocument(() => clock);
    openAs(STAMP.a);
    holdFetches();
    const reading = call('/api/m/grocery/state');
    await tick();
    clock = AFTER;
    sent[0]!.answer(json({ items: ['yesterday'] }));
    await tick();
    expect(sent.length).toBe(2);
    sent[1]!.answer(json({ items: ['today'] }));
    expect(await reading).toEqual({ items: ['today'] });
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['today'] });
  });

  test('with the device set to Pacific time, the day is still Chicago\'s', () => {
    const script = `
      const { houseDay, ticket, landed, kept } = await import('./client/src/kept.ts');
      const { freshDocument, openAs, STAMP } = await import('./test/fixtures/smooth-document.ts');
      const { call } = await import('./client/src/api.ts');
      let clock = Date.parse('2026-11-13T05:59:30Z');                 // Pacific: 21:59:30 on 11-12
      freshDocument(() => clock);
      openAs(STAMP.a);
      const t = ticket('/api/m/grocery/state');
      landed(t, JSON.stringify({ items: ['yesterday'] }));
      clock = Date.parse('2026-11-13T06:30:00Z');                     // Chicago 00:30 on 11-13, Pacific 22:30 on 11-12
      const local = new Date(clock).toLocaleDateString('en-CA');
      console.log(JSON.stringify({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, local, house: houseDay(),
        copy: kept(() => call('/api/m/grocery/state')) ?? null }));
    `;
    const run = Bun.spawnSync(['bun', '--eval', script], { cwd: ROOT, env: { ...process.env, TZ: 'America/Los_Angeles' }, timeout: 15000 });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const out = JSON.parse(run.stdout.toString().trim().split('\n').pop()!);
    expect(out).toEqual({ zone: 'America/Los_Angeles', local: '2026-11-12', house: '2026-11-13', copy: null });
  });
});

// ── cap (ISC-37) ─────────────────────────────────────────────────────────────

describe('cap', () => {
  test('at 256 entries the one stored longest ago goes first; storing again makes an entry newest', () => {
    openAs(STAMP.a);
    expect(KEPT_CAP.entries).toBe(256);
    for (let i = 0; i < KEPT_CAP.entries; i += 1) land(`/api/m/margins/note/${i}`, { i });
    expect(keptStats().entries).toBe(256);
    land('/api/m/margins/note/0', { i: 0, again: true });               // 0 is now the newest
    land('/api/m/margins/note/256', { i: 256 });                        // the cap: 1 goes, not 0
    expect(keptStats()).toMatchObject({ entries: 256, highWater: 256 });
    expect(copyOf('/api/m/margins/note/1')).toBeUndefined();
    expect(copyOf('/api/m/margins/note/0')).toEqual({ i: 0, again: true });
    expect(copyOf('/api/m/margins/note/2')).toEqual({ i: 2 });
    expect(copyOf('/api/m/margins/note/256')).toEqual({ i: 256 });
  });

  test('at 8 MiB of text the oldest entry goes; an answer larger than the cap is never kept', () => {
    openAs(STAMP.a);
    const third = 'x'.repeat(Math.floor(KEPT_CAP.bytes / 3));
    land('/api/m/a/1', { t: third });
    land('/api/m/a/2', { t: third });
    land('/api/m/a/3', { t: third });                                   // over 8 MiB: 1 goes
    expect(keptStats().entries).toBe(2);
    expect(keptStats().bytes).toBeLessThanOrEqual(KEPT_CAP.bytes);
    expect(copyOf('/api/m/a/1')).toBeUndefined();
    land('/api/m/a/huge', { t: 'y'.repeat(KEPT_CAP.bytes) });
    expect(copyOf('/api/m/a/huge')).toBeUndefined();
  });
});

// ── late answers (ISC-93) ────────────────────────────────────────────────────

describe('late answers', () => {
  test('a read answered after a write that marks it is sent again; the page and the store get the newer answer', async () => {
    openAs(STAMP.a);
    holdFetches();
    const reading = call('/api/m/grocery/state');
    await tick();
    const writing = call('/api/m/grocery/items', { method: 'POST', body: '{}' });
    await tick();
    sent[1]!.answer(json({ ok: true }));
    await writing;
    sent[0]!.answer(json({ items: ['before the write'] }));
    await tick();
    expect(sent.map((s) => s.url)).toEqual(['/api/m/grocery/state', '/api/m/grocery/items', '/api/m/grocery/state']);
    sent[2]!.answer(json({ items: ['after the write'] }));
    expect(await reading).toEqual({ items: ['after the write'] });
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['after the write'] });
    expect(keptStats().resent).toBe(1);
  });

  test('a read in another module is not sent again for that write, but Today is', async () => {
    openAs(STAMP.a);
    holdFetches();
    const owlery = call('/api/m/owlery/mailbox');
    const home = call('/api/home');
    await tick();
    wrote('/api/m/grocery/items', 'POST');
    sent[0]!.answer(json({ letters: [] }));
    sent[1]!.answer(json({ widgets: {} }));
    expect(await owlery).toEqual({ letters: [] });
    await tick();
    expect(sent.length).toBe(3);
    sent[2]!.answer(json({ widgets: { fresh: true } }));
    expect(await home).toEqual({ widgets: { fresh: true } });
  });

  test('a failed write marks exactly as a successful one', async () => {
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: ['old'] });
    answerFetches(() => json({ message: 'no' }, 500));
    await expect(call('/api/m/grocery/items', { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(ApiError);
    expect(copyOf('/api/m/grocery/state')).toBeUndefined();
  });

  test('answers that land after sign-out, sign-in or a view-as change never settle and are never stored', async () => {
    // The change is whatever the server says next: nobody (signed out), another girl (signed in elsewhere), the girl
    // viewed (view-as started), the parent again (view-as ended). Every answer after it, of any status, goes nowhere.
    for (const [from, to] of [[STAMP.a, NOBODY], [STAMP.a, STAMP.b], [STAMP.parent, STAMP.asGirl], [STAMP.asGirl, STAMP.parent]] as const) {
      freshDocument();
      openAs(from);
      holdFetches();
      const late = call('/api/m/grocery/state');
      const lateFail = call('/api/m/owlery/mailbox');
      const lateRefused = call('/api/people');
      const change = call('/api/home');
      await tick();
      sent[3]!.answer(json({ widgets: {} }, 200, to));
      sent[0]!.answer(json({ items: ['from before'] }));
      sent[1]!.answer(json({ message: 'down' }, 500));
      sent[2]!.answer(json({ message: 'no' }, 401));
      for (const promise of [late, lateFail, lateRefused, change]) expect(await state(promise)).toBe('pending');
      expect(keptStats()).toMatchObject({ entries: 0, document: 'retired' });
    }
  });

  test('two reads of one address answered out of order: the store keeps the one sent last, and so does the screen', async () => {
    openAs(STAMP.a);
    holdFetches();
    const first = call('/api/m/grocery/state');
    const second = call('/api/m/grocery/state');
    await tick();
    sent[1]!.answer(json({ n: 2 }));
    expect(await second).toEqual({ n: 2 });
    sent[0]!.answer(json({ n: 1 }));
    expect(await first).toEqual({ n: 2 });                              // ruling (v): the older send gets the newer answer
    expect(copyOf('/api/m/grocery/state')).toEqual({ n: 2 });
  });

  test('a read overtaken three times rejects with StaleReadError', async () => {
    openAs(STAMP.a);
    holdFetches();
    // The outcome is taken at once, so a tighter bound that rejects mid-loop fails on the assertions below rather than
    // as an unhandled rejection; the bounded wait means a looser bound, whose fourth read the held stub never answers,
    // fails on them too instead of hanging.
    const outcome = call('/api/m/grocery/state').then(() => 'resolved' as const, (error: unknown) => error);
    for (let round = 0; round < 3; round += 1) {
      await tick();
      wrote('/api/m/grocery/items', 'POST');
      sent[sent.length - 1]!.answer(json({ round }));
    }
    const settled = await Promise.race([outcome, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 200))]);
    expect(sent.length).toBe(3);
    expect(settled).toBeInstanceOf(StaleReadError);
    expect(keptStats().entries).toBe(0);
  });
});

// ── lost authorization (ISC-94) ──────────────────────────────────────────────

/** `call` as it stood at base 9cc9d800, so "the caller's error is today's" is compared, not assumed. */
async function baseCall(path: string, response: Response): Promise<unknown> {
  const res = response;
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, body?.message ?? 'something went wrong', body?.error, body);
  return body;
}
function bodies(status: number): Array<[string, () => Response]> {
  return [
    ['a JSON body', () => json({ message: 'sign in again', error: 'auth' }, status)],
    ['an HTML body', () => answer('<html><body>Access</body></html>', { status, headers: { 'content-type': 'text/html' } })],
    ['an empty body', () => answer('', { status })],
    ['a body whose read throws', () => answer(new ReadableStream({ start(controller) { controller.error(new Error('the body broke')); } }), { status })],
  ];
}
async function outcome(promise: Promise<unknown>): Promise<string> {
  try { await promise; return 'resolved'; } catch (error) {
    return `${(error as Error)?.constructor?.name}:${(error as Error)?.message}:${(error as ApiError).status ?? ''}`;
  }
}

describe('lost authorization', () => {
  for (const status of [401, 403] as const) {
    for (const [what, make] of bodies(status)) {
      test(`a ${status} re-read with ${what}: the copy goes, the page remounts, no earlier-copy line, today's error`, async () => {
        openAs(STAMP.a);
        beginVisit('/grocery');
        land('/api/m/grocery/state', { items: ['kept'] });
        expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['kept'] });   // handed to the visit on screen
        const earlier: Array<EarlierCopy | null> = [];
        let remounts = 0;
        const stopEarlier = onEarlierCopy((copy) => earlier.push(copy));
        const stopRefused = onRefusedCopy(() => { remounts += 1; });
        try {
          answerFetches(() => make());
          const got = await outcome(call('/api/m/grocery/state'));
          expect(got).toBe(await outcome(baseCall('/api/m/grocery/state', make())));
          expect(copyOf('/api/m/grocery/state')).toBeUndefined();
          expect(remounts).toBe(1);
          expect(earlier.filter((copy) => copy !== null)).toEqual([]);
        } finally { stopEarlier(); stopRefused(); }
      });
    }
  }

  test('a refused session read empties the store', async () => {
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: ['kept'] });
    land('/api/people', []);
    answerFetches(() => json({ message: 'signed out' }, 401));
    await expect(call('/api/session')).rejects.toBeInstanceOf(ApiError);
    expect(keptStats().entries).toBe(0);
  });

  test('a refused read of a page not on screen drops its copy and remounts nothing', async () => {
    openAs(STAMP.a);
    land('/api/m/owlery/mailbox', { letters: [] });
    beginVisit('/grocery');                                             // landed on an earlier door: not on this screen
    let remounts = 0;
    const stop = onRefusedCopy(() => { remounts += 1; });
    answerFetches(() => json({ message: 'no' }, 403));
    await expect(call('/api/m/owlery/mailbox')).rejects.toBeInstanceOf(ApiError);
    stop();
    expect(remounts).toBe(0);
    expect(copyOf('/api/m/owlery/mailbox')).toBeUndefined();
  });
});

// ── withheld (ISC-85) ────────────────────────────────────────────────────────

describe('withheld', () => {
  const home = { nav: [], widgets: { telly: { line: '30 min' }, calendar: { line: 'free' }, music: { playing: true }, scriptorium: { due: 4 } } };

  test('a kept /api/home holds none of the three never-stale fields; the screen still gets the whole answer', async () => {
    openAs(STAMP.a);
    answerFetches(() => json(home));
    expect(await api.home()).toEqual(home as never);
    const page = keptPage(() => api.home());
    expect(page).toBeDefined();
    expect([...page!.withheld].sort()).toEqual([...WITHHELD['/api/home']].sort());
    expect(page!.value).toEqual({ nav: [], widgets: { scriptorium: { due: 4 } } } as never);
    expect(JSON.stringify(page!.value)).not.toMatch(/30 min|free|playing/);
  });

  test('a field absent from the real answer is not reported as withheld', () => {
    openAs(STAMP.a);
    land('/api/home', { nav: [], widgets: { calendar: { line: 'busy' }, scriptorium: { due: 1 } } });
    const page = keptPage(() => api.home());
    expect([...page!.withheld]).toEqual(['widgets.calendar']);
  });
});

// ── query key (ISC-87) ───────────────────────────────────────────────────────

describe('query key', () => {
  test('the same path under two queries is two pages, and neither seeds the other', () => {
    openAs(STAMP.parent);
    land('/api/m/tasks/keeper?user=girl-a', { rows: ['a'] });
    expect(copyOf('/api/m/tasks/keeper?user=girl-b')).toBeUndefined();
    expect(kept(() => api.tasksKeeper('girl-a'))).toEqual({ rows: ['a'] } as never);
    land('/api/m/tasks/keeper?user=girl-b', { rows: ['b'] });
    expect(kept(() => api.tasksKeeper('girl-b'))).toEqual({ rows: ['b'] } as never);
    expect(kept(() => api.tasksKeeper('girl-a'))).toEqual({ rows: ['a'] } as never);
    expect(copyOf('/api/m/tasks/keeper')).toBeUndefined();
  });
});

// ── earlier copy (ISC-36) ────────────────────────────────────────────────────

describe('earlier copy', () => {
  test('a failed re-read keeps the copy and reports it as earlier at once; the next good answer clears it', async () => {
    let clock = Date.parse('2026-11-12T15:00:00Z');
    freshDocument(() => clock);
    openAs(STAMP.a);
    beginVisit('/grocery');
    land('/api/m/grocery/state', { items: ['kept'] });
    const storedAt = clock;
    clock += 60_000;
    const heard: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => heard.push(copy));
    try {
      expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['kept'] });
      answerFetches(() => json({ message: 'down' }, 502));
      await expect(call('/api/m/grocery/state')).rejects.toBeInstanceOf(ApiError);
      expect(heard).toEqual([{ since: storedAt, why: 'failed' }]);
      expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['kept'] });   // the copy stays
      globalThis.fetch = (async () => { throw new TypeError('Load failed'); }) as unknown as typeof fetch;
      await expect(call('/api/m/grocery/state')).rejects.toBeInstanceOf(TypeError);
      expect(heard.length).toBe(1);                                       // the same copy, said once
      answerFetches(() => json({ items: ['fresh'] }));
      await call<unknown>('/api/m/grocery/state');
      expect(heard).toEqual([{ since: storedAt, why: 'failed' }, null]);
    } finally { stop(); }
  });

  test('a re-read overdue by EARLIER_AFTER_MS reports the copy as slow; a new visit clears the line', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    land('/api/m/grocery/state', { items: ['kept'] });
    const heard: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => heard.push(copy));
    try {
      expect(copyOf('/api/m/grocery/state')).toBeDefined();
      holdFetches();
      void call('/api/m/grocery/state').catch(() => undefined);
      await Bun.sleep(EARLIER_AFTER_MS - 300);
      expect(heard).toEqual([]);
      await Bun.sleep(450);
      expect(heard.length).toBe(1);
      expect(heard[0]!.why).toBe('slow');
      beginVisit('/owlery');
      expect(heard[1]).toBeNull();
    } finally { stop(); }
  }, 5000);

  test('a failed read with no copy on screen raises no line: the page shows its own error', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    const heard: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => heard.push(copy));
    answerFetches(() => json({ message: 'down' }, 500));
    await expect(call('/api/m/grocery/state')).rejects.toBeInstanceOf(ApiError);
    stop();
    expect(heard).toEqual([]);
  });
});

// ── visits, seeds and the background refresh ───────────────────────────────

describe('visits', () => {
  test('warm only when every keepable read had a copy and no never-kept read is out (§6.1)', async () => {
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: [] });
    holdFetches();
    const v1 = beginVisit('/grocery');
    copyOf('/api/m/grocery/state');
    void call('/api/m/grocery/state');
    expect(visitWarm(v1)).toBe(true);
    void call('/api/people');                                           // a second keepable read with no copy
    expect(visitWarm(v1)).toBe(false);
    const v2 = beginVisit('/telly');
    void call('/api/m/telly/state');                                    // never kept: always waits
    expect(visitReads(v2)).toMatchObject({ outstanding: 1 });
    expect(visitWarm(v2)).toBe(false);
    const v3 = beginVisit('/');
    void call('/api/m/tasks/zone-mode');                                // QUIET_PENDING: silent, not counted
    void call('/api/m/music/rooms');                                    // quiet on Today only
    void call('/api/perch');                                            // the shell's own read
    expect(visitReads(v3).outstanding).toBe(0);
    const v4 = beginVisit('/music');
    void call('/api/m/music/rooms');                                    // the door's own content on /music
    expect(visitReads(v4).neverKept.has('/api/m/music/rooms')).toBe(true);
    expect(QUIET_PENDING.length).toBe(3);
  });

  test('visitSettled resolves when the visit\'s counted reads settle, or at the cap', async () => {
    openAs(STAMP.a);
    holdFetches();
    const v = beginVisit('/grocery');
    void call('/api/m/grocery/state');
    void call('/api/m/owlery/mailbox').catch(() => undefined);
    const settled = visitSettled(v, 300, Date.now());
    sent[0]!.answer(json({}));
    await tick();
    expect(await state(settled)).toBe('pending');
    sent[1]!.answer(json({}, 500));
    expect(await settled).toBe('settled');
    const v2 = beginVisit('/owlery');
    void call('/api/m/owlery/mailbox');
    const started = performance.now();
    expect(await visitSettled(v2, 60, performance.now())).toBe('cap');
    expect(performance.now() - started).toBeGreaterThanOrEqual(50);
    expect(await visitSettled(beginVisit('/x'), 300, Date.now())).toBe('settled');
  });

  test('an aborted read settles its visit at once', async () => {
    openAs(STAMP.a);
    holdFetches();
    const v = beginVisit('/pensieve');
    const controller = new AbortController();
    const reading = call('/api/m/pensieve/years', { signal: controller.signal });
    const settled = visitSettled(v, 5000, Date.now());
    controller.abort();
    sent[0]!.fail(new DOMException('aborted', 'AbortError'));
    await expect(reading).rejects.toBeDefined();
    expect(await settled).toBe('settled');
  });

  test('seeds that cannot be kept are reported, never silently cold', () => {
    openAs(STAMP.a);
    expect(kept(() => Promise.resolve(1))).toBeUndefined();
    expect(kept(() => call('/api/m/grocery/items', { method: 'POST' }))).toBeUndefined();
    expect(kept(() => { void call('/api/people'); return call('/api/home'); })).toBeUndefined();
    expect(kept(async () => (await api.session()) as never)).toBeUndefined();
    expect(errors).toEqual([
      'kept: a seed reached no request',
      'kept: a seed reached a write',
      'kept: a seed reached two requests',
      'kept: a seed reached the never-kept /api/session',
    ]);
    errors.length = 0;
    beginVisit('/grocery');
    copyOf('/api/m/grocery/state');
    holdFetches();
    void call('/api/m/grocery/state?all=1');
    beginVisit('/owlery');
    expect(errors).toEqual(['kept: seed for /api/m/grocery/state but the page read /api/m/grocery/state?all=1']);
    expect(keptStats().seedsReported).toBe(5);
    expect(sent.length).toBe(1);                                        // capture sent nothing
  });

  test('after a write elsewhere, a page handed out recently is re-read once in the background, not counted', async () => {
    openAs(STAMP.a);
    land('/api/m/grocery/state', { items: ['old'] });
    beginVisit('/grocery');
    copyOf('/api/m/grocery/state');
    const v = beginVisit('/owlery');                                    // the person moved on, then wrote elsewhere
    answerFetches(() => json({ items: ['new'] }));
    await call<unknown>('/api/m/owlery/letters', { method: 'POST', body: '{}', }).catch(() => undefined);
    wrote('/api/m/grocery/items', 'POST');
    await Bun.sleep(320);
    expect(sent.filter((s) => s.url === '/api/m/grocery/state').length).toBe(1);
    expect(keptStats().refreshes).toBe(1);
    expect(visitReads(v).keepable.size).toBe(0);
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['new'] });
    expect(currentVisit()).toBe(v);
  });
});
