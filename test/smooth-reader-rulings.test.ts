/**
 * The guards of rulings (i) and (iii) to (vi) that round 2's own tests left unproven (smooth pass; the
 * Sonnet check `evidence/checks/reader-check3-verdict.md`, defect 2, and its scenarios in `reader-check3/`). Each test
 * here is written for one guard: remove the guard and this test fails. Adopted in round 3 in the lane's own words;
 * the guards of ruling (ii) went with the barrier (ISA Decisions 2026-11-12 19:40 S8). Data here is invented.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ApiError, call, isRefusal } from '../client/src/api.ts';
import {
  beginVisit, covers, currentVisit, kept, keepable, keptRecordSizes, keptStats, landed, marksFor, onEarlierCopy, refused, visitReads,
  onRefusedCopy, routedPath, ticket, visitWarm, wrote, type EarlierCopy,
} from '../client/src/kept.ts';
import { STAMP, UNRESOLVED, answer, freshDocument, json, openAs } from './fixtures/smooth-document.ts';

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
const count = (url: string, method = 'GET') => sent.filter((s) => s.url === url && s.method === method).length;
const copyOf = (address: string): unknown => kept(() => call<unknown>(address));
const realError = console.error;

beforeEach(() => { freshDocument(); console.error = () => undefined; });
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; freshDocument(); });

// ── ruling (v): an older answer is never delivered over a newer one ─────────

describe('ruling (v), order', () => {
  test('two reads of one address answered in the order sent: each caller gets its own answer, the store the newer', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    holdFetches();
    const first = call<unknown>('/api/m/grocery/state');
    const second = call<unknown>('/api/m/grocery/state');
    await tick();
    sent[0]!.answer(json({ n: 1 }));
    expect(await first).toEqual({ n: 1 });                                   // nothing newer had landed: its own
    sent[1]!.answer(json({ n: 2 }));
    expect(await second).toEqual({ n: 2 });                                  // a newer send is never handed the older
    expect(copyOf('/api/m/grocery/state')).toEqual({ n: 2 });
  });

  test('an older read that fails after a newer one was delivered raises no earlier-copy line', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    holdFetches();
    const older = call<unknown>('/api/m/grocery/state').catch(() => 'failed');
    const newer = call<unknown>('/api/m/grocery/state');
    await tick();
    sent[1]!.answer(json({ items: ['newer'] }));
    await newer;
    const lines: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => lines.push(copy));
    sent[0]!.answer(json({ message: 'down' }, 502));
    await older;
    stop();
    expect(lines).toEqual([]);
  });

  test('the frozen landed() abandons an older send that a newer answer overtook, rather than delivering it', () => {
    openAs(STAMP.a);
    const older = ticket('/api/m/grocery/state')!;
    const newer = ticket('/api/m/grocery/state')!;
    expect(landed(newer, JSON.stringify({ n: 2 }))).toBe('deliver');
    expect(landed(older, JSON.stringify({ n: 1 }))).toBe('abandon');
  });
});

// ── ruling (i): a refusal voids what was sent before it ─────────────────────

describe('ruling (i), refusals', () => {
  test('an earlier send made void by a refusal stays silent when it fails after a fresh answer', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    holdFetches();
    const voided = call<unknown>('/api/m/grocery/state').catch(() => 'failed');
    const refused = call<unknown>('/api/m/grocery/state').catch(() => 'refused');
    await tick();
    sent[1]!.answer(json({ message: 'no' }, 403));
    await refused;
    const fresh = call<unknown>('/api/m/grocery/state');
    await tick();
    sent[2]!.answer(json({ items: ['access came back'] }));
    await fresh;
    const lines: Array<EarlierCopy | null> = [];
    const stop = onEarlierCopy((copy) => lines.push(copy));
    sent[0]!.answer(json({ message: 'down' }, 502));
    await voided;
    stop();
    expect(lines).toEqual([]);
  });

  test('a refusal of a send from before the document opened again does not void the new document\'s reads', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    holdFetches();
    const outstanding = call<unknown>('/api/m/grocery/state');
    await tick();
    // A refused session read empties the store and moves the epoch: the read above belongs to the old epoch.
    const session = call<unknown>('/api/session').catch(() => 'refused');
    await tick();
    sent[1]!.answer(json({ message: 'no' }, 401, UNRESOLVED));
    await session;
    const confirm = call<unknown>('/api/session');
    await tick();
    sent[2]!.answer(json({ user: { id: 'person-a' } }));
    await confirm;
    const current = call<unknown>('/api/m/grocery/state');
    await tick();
    sent[0]!.answer(json({ message: 'no' }, 403));                           // the old epoch's send is refused late
    expect(await state(outstanding)).toBe('pending');
    sent[3]!.answer(json({ items: ['this epoch'] }));
    expect(await current).toEqual({ items: ['this epoch'] });                // not voided by the stale refusal
    expect(copyOf('/api/m/grocery/state')).toEqual({ items: ['this epoch'] });
  });
});

// ── ruling (iv): a refusal is told apart from a failure, and reaches only what is on screen ──

describe('ruling (iv), the screen', () => {
  test('a 403 whose body is a proxy\'s HTML page is still a refusal to the screen\'s catch', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    globalThis.fetch = (async () => answer('<html>forbidden</html>', { status: 403, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
    let error: unknown;
    try { await call('/api/m/grocery/state'); } catch (caught) { error = caught; }
    expect(error).toBeDefined();
    expect(error instanceof ApiError).toBe(false);                           // the body was not JSON: today's error object
    expect(isRefusal(error)).toBe(true);
  });

  test('the shell\'s own read (the Perch), delivered and then refused, never remounts the page', async () => {
    openAs(STAMP.a);
    beginVisit('/grocery');
    globalThis.fetch = (async () => json({ letters: 1 })) as unknown as typeof fetch;
    await call('/api/perch');
    let remounts = 0;
    const stop = onRefusedCopy(() => { remounts += 1; });
    globalThis.fetch = (async () => json({ message: 'no' }, 403)) as unknown as typeof fetch;
    await expect(call('/api/perch')).rejects.toBeInstanceOf(ApiError);
    stop();
    expect(remounts).toBe(0);
  });
});

// ── ruling (iii): judged by the path the server routes ──────────────────────

describe('ruling (iii), odd spellings', () => {
  test('marksFor and covers judge the routed path', () => {
    for (const odd of ['/api/./m/tasks/tasks/1', '/api//m/tasks/tasks/1', '/api/m/tasks/tasks/1/', '/api/m/tasks/x/../tasks/1']) {
      const marks = marksFor(odd, 'POST');
      expect(marks === 'all' ? [] : marks, odd).toContain('/api/m/tasks/');
    }
    expect(marksFor('/api/./admin/people/x/disable', 'POST')).toBe('all');
    expect(covers(['/api/m/tasks/'], '/api/./m/tasks/today')).toBe(true);
    expect(covers(['/api/m/tasks/'], '/api//m/tasks/today?x=1')).toBe(true);
  });

  test('a write spelled oddly still sends again a read it overtook', async () => {
    openAs(STAMP.a);
    beginVisit('/tasks');
    holdFetches();
    const reading = call<unknown>('/api/m/tasks/today');
    await tick();
    const writing = call<unknown>('/api/./m/tasks/tasks/1/tick', { method: 'POST', body: '{}' });
    await tick();
    sent[1]!.answer(json({ ok: true }));
    await writing;
    sent[0]!.answer(json({ before: true }));
    await tick();
    expect(count('/api/m/tasks/today')).toBe(2);
    void reading;
  });

  test('a read spelled oddly is sent again when a write to its module overtakes it', async () => {
    openAs(STAMP.a);
    beginVisit('/tasks');
    holdFetches();
    const reading = call<unknown>('/api//m/tasks/today');
    await tick();
    const writing = call<unknown>('/api/m/tasks/tasks/1/tick', { method: 'POST', body: '{}' });
    await tick();
    sent[1]!.answer(json({ ok: true }));
    await writing;
    sent[0]!.answer(json({ before: true }));
    await tick();
    expect(count('/api//m/tasks/today')).toBe(2);
    void reading;
  });

  test('a session read spelled /api/session/, with a query or an empty segment, is never ticketed and its refusal empties the store', async () => {
    for (const spelled of ['/api/session/', '/api/session?x=1', '/api//session']) {
      freshDocument();
      openAs(STAMP.a);
      beginVisit('/grocery');
      expect(ticket(spelled), spelled).toBeNull();
      const t = ticket('/api/m/grocery/state')!;
      expect(landed(t, JSON.stringify({ items: ['kept'] }))).toBe('deliver');
      globalThis.fetch = (async () => json({ message: 'no' }, 401, UNRESOLVED)) as unknown as typeof fetch;
      await expect(call(spelled)).rejects.toBeInstanceOf(ApiError);
      expect(keptStats(), spelled).toMatchObject({ entries: 0, doubt: true });
    }
  });

  test('a session read spelled oddly opens the document like the plain one', async () => {
    globalThis.fetch = (async () => json({ user: { id: 'person-a' } }, 200, STAMP.a)) as unknown as typeof fetch;
    await call('/api//session');
    expect(keptStats().document).toBe('open');
  });

  test('the shell\'s reads spelled oddly never make a visit cold', () => {
    openAs(STAMP.a);
    const v = beginVisit('/');
    ticket('/api//perch');
    ticket('/api/m//christmas/spots/today');
    ticket('/api/m/tasks/zone-mode/');
    expect(visitWarm(v)).toBe(false);                                        // nothing counted: no keepable read yet
    expect(keptRecordSizes().largestVisitRecord).toBe(3);                    // sent, but none counted as the page's
  });

  test('whatever the server would route to a never-kept address is refused, over 20,000 random spellings', () => {
    const concretes = ['/api/session', '/api/perch', '/api/panel', '/api/m/telly/state', '/api/m/telly/keeper', '/api/m/tasks/zone-mode',
      '/api/m/prayer/session/today', '/api/m/prayer/gc', '/api/m/map/state', '/api/m/music/rooms', '/api/m/school/draft', '/api/media',
      '/api/m/calendar/today', '/api/m/scriptorium/queue'];
    const segments = ['', '.', '..', '%2e', '%2E', '%2e%2e', 'x', '\\', '%2F', '%5C', '%252e'];
    let seed = 12345;
    const random = (k: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
    let checked = 0;
    const leaks: string[] = [];
    for (let i = 0; i < 20000; i += 1) {
      const base = concretes[random(concretes.length)]!;
      const out: string[] = [];
      for (const part of base.split('/').filter(Boolean)) {
        if (random(4) === 0) out.push(segments[random(segments.length)]!);
        if (random(6) === 0) out.push('x', '..');
        out.push(random(8) === 0 ? [...part].map((c) => (random(2) ? `%${c.charCodeAt(0).toString(16)}` : c)).join('') : part);
      }
      let address = '/' + out.join(random(5) === 0 ? '//' : '/') + ['', '/', '?q=1', '#h', '/?a=/b'][random(5)];
      if (random(10) === 0) address = address.replace(/\//g, '\\');
      let pathname: string;
      try { pathname = new URL(address, 'http://burrow.invalid/').pathname; } catch { continue; }
      const serverView = '/' + pathname.split('/').filter(Boolean).join('/');   // matchPath drops empty segments
      checked += 1;
      if ((concretes.includes(serverView) || concretes.some((c) => serverView.startsWith(c + '/'))) && keepable(address)) leaks.push(address);
    }
    expect(checked).toBeGreaterThan(15000);
    expect(leaks).toEqual([]);
    expect(routedPath('/api//m/telly/state/')).toBe('/api/m/telly/state');
    expect(routedPath('/api/m/telly%2Fstate')).toBe('/api/m/telly/state');   // decoding more than the server: the safe side
  });
});

// ── ruling (vi): bounded records ────────────────────────────────────────────

describe('ruling (vi), bounds', () => {
  test('a visit that reached its record bound is never warm, even when every read it sent had a copy', () => {
    openAs(STAMP.a);
    const v = beginVisit('/wall');
    for (let i = 0; i < 70; i += 1) {
      const t = ticket(`/api/m/calendar/range?from=${i}`)!;
      expect(landed(t, JSON.stringify({ i }))).toBe('deliver');
    }
    for (let i = 0; i < 70; i += 1) kept(() => call<unknown>(`/api/m/calendar/range?from=${i}`));
    expect(currentVisit()).toBe(v);
    expect(visitWarm(v)).toBe(false);
  });

  test('a mark older than every open send is spent and dropped', () => {
    openAs(STAMP.a);
    for (let i = 0; i < 100; i += 1) wrote(`/api/m/module-${i}/thing`, 'POST');
    expect(keptRecordSizes().markedAt).toBeLessThanOrEqual(7);              // the six aggregates and the newest module
  });
});

describe('round 3: the guards the mutant pass found unproven', () => {
  test('the frozen refused(): a refusal of a send from an earlier epoch voids nothing sent since', () => {
    openAs(STAMP.a);
    const stale = ticket('/api/m/grocery/state')!;
    globalThis.fetch = (async () => json({ message: 'no' }, 401, UNRESOLVED)) as unknown as typeof fetch;
    return call('/api/session').catch(() => undefined).then(() => {
      const current = ticket('/api/m/grocery/state')!;
      refused(stale, '/api/m/grocery/state', 403);
      expect(landed(current, JSON.stringify({ items: ['current'] }))).toBe('deliver');
    });
  });

  test('an escaped slash at the start of a segment is classified on the safe side, as the segment after it', () => {
    expect(routedPath('/api/m/telly/%2Fstate')).toBe('/api/m/telly/state');
    expect(keepable('/api/m/telly/%2Fstate')).toBe(false);
  });

  test('the shell\'s own reads spelled oddly are not the page\'s: none counted, none outstanding', () => {
    openAs(STAMP.a);
    const v = beginVisit('/');
    ticket('/api//perch');
    ticket('/api/m//christmas/spots/today');
    ticket('/api/m/tasks/zone-mode/');
    expect(visitReads(v)).toMatchObject({ outstanding: 0 });
    expect(visitReads(v).neverKept.size + visitReads(v).keepable.size).toBe(0);
  });

  test('a visit whose sent reads passed the bound is never warm, even if every read still recorded had a copy', () => {
    openAs(STAMP.a);
    const v = beginVisit('/wall');
    for (let i = 0; i < 70; i += 1) {
      expect(landed(ticket(`/api/m/calendar/range?from=${i}`)!, JSON.stringify({ i }))).toBe('deliver');
    }
    for (let i = 6; i < 70; i += 1) kept(() => call<unknown>(`/api/m/calendar/range?from=${i}`));   // the 64 still recorded
    expect(visitWarm(v)).toBe(false);
  });
});
