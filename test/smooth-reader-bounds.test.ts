/**
 * Ruling (vi) of fix round 2 (ISA Decisions 2026-11-12 18:40; audit P2-6): every per-address record the kept store
 * keeps beside its payloads is bounded or pruned with them (ISC-37), a day change leaves none behind, and no ticket
 * still outstanding is made unsafe by the pruning.
 *
 * The scenario is the audit's: a wall display paging through Calendar windows all day, one visit, thousands of
 * distinct addresses. `keptRecordSizes()` is the store's own count of every record it keeps, numbers only. Data here is
 * invented.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { call } from '../client/src/api.ts';
import {
  beginVisit, kept, keptRecordSizes, keptStats, landed, ticket, wrote,
} from '../client/src/kept.ts';
import { STAMP, freshDocument, json, openAs } from './fixtures/smooth-document.ts';

const realFetch = globalThis.fetch;
const realError = console.error;

type Held = { readonly url: string; answer(response: Response): void };
let held: Held[] = [];
let sentUrls: string[] = [];
/** Answers at once, except the urls named, which wait for the test. */
function stub(hold: readonly string[]): void {
  held = [];
  sentUrls = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    sentUrls.push(url);
    if (hold.includes(url)) return new Promise<Response>((resolve) => { held.push({ url, answer: resolve }); });
    return Promise.resolve(json({ url }));
  }) as typeof fetch;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const window = (i: number) => `/api/m/calendar/events?from=2026-${String(1 + (i % 12)).padStart(2, '0')}-01&to=${i}`;

beforeEach(() => { freshDocument(); console.error = () => undefined; });
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; freshDocument(); });

describe('bounds', () => {
  test('a wall paging 3000 Calendar windows in one visit keeps every per-address record bounded; outstanding tickets stay safe', async () => {
    let clock = Date.parse('2026-11-12T15:00:00Z');
    freshDocument(() => clock);
    openAs(STAMP.a);
    beginVisit('/calendar');
    stub(['/api/m/tasks/today', '/api/m/owlery/mailbox']);
    const older = call<unknown>('/api/m/tasks/today');                    // sent first, answered after all the paging
    const marked = call<unknown>('/api/m/owlery/mailbox');
    await tick();
    const PAGES = 3000;
    for (let i = 0; i < PAGES; i += 1) {
      await call<unknown>(window(i));
      kept(() => call<unknown>(window(i)));                              // handed back, as a revisit would
      if (i % 500 === 0) wrote('/api/m/margins/notes', 'POST');           // writes elsewhere: marks and refreshes
      clock += 1000;
    }
    const sizes = keptRecordSizes();
    console.log(JSON.stringify(sizes));
    expect(keptStats().entries).toBeLessThanOrEqual(256);
    expect(sizes.handedAt).toBeLessThanOrEqual(256);
    expect(sizes.lastRefreshAt).toBeLessThanOrEqual(256);
    expect(sizes.refreshQueue).toBeLessThanOrEqual(256);
    expect(sizes.markedAt).toBeLessThanOrEqual(64);
    expect(sizes.visits).toBeLessThanOrEqual(8);
    expect(sizes.largestVisitRecord).toBeLessThanOrEqual(64);
    expect(sizes.openTickets).toBe(2);                                    // the two held reads, nothing else
    expect(sizes.perAddressTotal).toBeLessThan(2000);

    // The ticket sent before all of it is still ordered against a newer send of its own address.
    const newer = call<unknown>('/api/m/tasks/today');
    await tick();
    held.find((h) => h.url === '/api/m/tasks/today' && h !== held[0])!.answer(json({ n: 'newer' }));
    expect(await newer).toEqual({ n: 'newer' });
    held[0]!.answer(json({ n: 'older' }));
    expect(await Promise.race([older, Bun.sleep(50).then(() => 'pending')])).toEqual({ n: 'newer' });
    // And a write that marks its address still sends it again.
    wrote('/api/m/owlery/letters', 'POST');
    held.find((h) => h.url === '/api/m/owlery/mailbox')!.answer(json({ letters: ['before the write'] }));
    await tick();
    expect(sentUrls.filter((u) => u === '/api/m/owlery/mailbox').length).toBe(2);
    held.filter((h) => h.url === '/api/m/owlery/mailbox').pop()!.answer(json({ letters: ['after'] }));
    expect(await marked).toEqual({ letters: ['after'] });
  });

  test('the refresh queue grows no larger than the hand-out record it depends on, across writes that come faster than it drains (round 3)', () => {
    // Round 2 left this growth open (`reader-read-sol-2.md` P2-7): writes inside the 250 ms debounce each queued what
    // they dropped, the hand-out record evicted its oldest addresses at 256, and the queue kept every one of them.
    openAs(STAMP.a);
    beginVisit('/calendar');
    const ROUNDS = 3;
    for (let round = 0; round < ROUNDS; round += 1) {
      for (let i = 0; i < 256; i += 1) {
        const address = window(round * 256 + i);
        const t = ticket(address)!;
        expect(landed(t, JSON.stringify({ round, i }))).toBe('deliver');
        expect(kept(() => call<unknown>(address))).toEqual({ round, i });  // handed out: eligible for a refresh
      }
      wrote('/api/m/calendar/feeds/1/sync', 'POST');                       // drops all 256 and queues them, no timer yet
      const sizes = keptRecordSizes();
      expect(sizes.handedAt, `round ${round}`).toBeLessThanOrEqual(256);
      expect(sizes.refreshQueue, `round ${round}`).toBeLessThanOrEqual(sizes.handedAt);
    }
    const sizes = keptRecordSizes();
    console.log(JSON.stringify({ rounds: ROUNDS, handedAt: sizes.handedAt, refreshQueue: sizes.refreshQueue }));
    expect(sizes.refreshQueue).toBe(256);                                 // the corpus is real: the last round is queued
  });

  test('a queued refresh for an address that aged out of the ten-minute window goes with it', () => {
    let clock = Date.parse('2026-11-12T15:00:00Z');
    freshDocument(() => clock);
    openAs(STAMP.a);
    beginVisit('/calendar');
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 100; i += 1) {
        const address = window(round * 100 + i);
        expect(landed(ticket(address)!, JSON.stringify({ round, i }))).toBe('deliver');
        kept(() => call<unknown>(address));
      }
      wrote('/api/m/calendar/feeds/1/sync', 'POST');
      const sizes = keptRecordSizes();
      expect(sizes.refreshQueue, `round ${round}`).toBeLessThanOrEqual(sizes.handedAt);
      clock += 11 * 60 * 1000;                                            // past the window before the next round
    }
    expect(keptRecordSizes().refreshQueue).toBe(100);
  });

  test('a day change leaves no per-address record behind but what the screen shows now', async () => {
    let clock = Date.parse('2026-11-13T05:00:00Z');                       // 23:00 in Chicago
    freshDocument(() => clock);
    openAs(STAMP.a);
    stub([]);
    for (let v = 0; v < 6; v += 1) {
      beginVisit(`/door-${v}`);
      for (let i = 0; i < 40; i += 1) {
        await call<unknown>(window(v * 100 + i));
        kept(() => call<unknown>(window(v * 100 + i)));
      }
    }
    wrote('/api/m/grocery/items', 'POST');
    expect(keptRecordSizes().perAddressTotal).toBeGreaterThan(100);       // the corpus is not empty
    clock = Date.parse('2026-11-13T06:30:00Z');                           // 00:30 the next house day; no timer ran
    await call<unknown>('/api/m/grocery/state');                         // the first read of the new day
    const sizes = keptRecordSizes();
    console.log(JSON.stringify(sizes));
    expect(keptStats().entries).toBe(1);
    expect(sizes).toMatchObject({ handedAt: 0, lastRefreshAt: 0, refreshQueue: 0, markedAt: 0, visits: 1 });
    expect(sizes.shownOnScreen).toBeLessThanOrEqual(41);                  // the current door's answers on screen, and the new one
    // What the screen shows, plus the new day's one read: its entry, its send, its keepable mark. Nothing else.
    expect(sizes.perAddressTotal).toBe(sizes.shownOnScreen + 3);
  });
});
