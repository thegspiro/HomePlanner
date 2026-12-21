// Smooth pass merge (reader + shell): sign-out is right in every outcome (ISA Decisions 2026-11-12 19:40 S4 and S9,
// 19:50 A3). Driven through the real `api.signOut`, the real `call` and the real kept store, with a fetch that answers
// the way the server stamps: a successful sign-out retires an open document and never settles, so the shell draws
// nothing more; a refused or failed one leaves the person signed in and says so; only a document that never opened is
// signed out in place.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api } from '../client/src/api.ts';
import { afterSignOut } from '../client/src/App.tsx';
import { documentState, keptStats, onRetired } from '../client/src/kept.ts';
import { STAMP, NOBODY, UNRESOLVED, freshDocument, json, openAs } from './fixtures/smooth-document.ts';

const ROOT = join(import.meta.dir, '..');
const realFetch = globalThis.fetch;
const retiredTo: (string | null)[] = [];
onRetired((to) => { retiredTo.push(to); });

type Seen = { inPlace: number; stillSignedIn: number };
const ticks = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };

async function signOutWith(answer: () => Response | Promise<Response>): Promise<Seen & { sent: string[] }> {
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(`${(init?.method ?? 'GET').toUpperCase()} ${String(input)}`);
    return answer();
  }) as typeof fetch;
  const seen: Seen = { inPlace: 0, stillSignedIn: 0 };
  afterSignOut(api.signOut(), () => { seen.inPlace += 1; }, () => { seen.stillSignedIn += 1; });
  await ticks();
  return { ...seen, sent };
}

beforeEach(() => {
  freshDocument();
  retiredTo.length = 0;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('an open document (a stamped session read was answered)', () => {
  test('a 2xx sign-out retires it to "/" and never settles: nothing is drawn in place, the store is empty', async () => {
    for (const stamp of [STAMP.a, NOBODY, UNRESOLVED, null]) {
      freshDocument();
      retiredTo.length = 0;
      openAs(STAMP.a);
      const seen = await signOutWith(() => json({ ok: true }, 200, stamp));
      expect(seen.sent).toEqual(['DELETE /api/session']);
      expect({ stamp, inPlace: seen.inPlace, stillSignedIn: seen.stillSignedIn }).toEqual({ stamp, inPlace: 0, stillSignedIn: 0 });
      expect(documentState()).toBe('retired');
      expect(retiredTo).toEqual(['/']);
      expect(keptStats().entries).toBe(0);
    }
  });

  test('a refused sign-out (4xx, any stamp the document can still hold) leaves it open and signed in, and says so', async () => {
    for (const [status, stamp] of [[403, UNRESOLVED], [403, STAMP.a], [401, STAMP.a], [409, null], [400, STAMP.a]] as const) {
      freshDocument();
      retiredTo.length = 0;
      openAs(STAMP.a);
      const seen = await signOutWith(() => json({ error: 'no' }, status, stamp));
      expect({ status, stamp, inPlace: seen.inPlace, stillSignedIn: seen.stillSignedIn }).toEqual({ status, stamp, inPlace: 0, stillSignedIn: 1 });
      expect(documentState()).toBe('open');
      expect(retiredTo).toEqual([]);
    }
  });

  test('a failed sign-out (5xx, a network error, an unreadable body) leaves it open and signed in, and says so', async () => {
    const cases: [string, () => Response | Promise<Response>][] = [
      ['500 stamped', () => json({ error: 'boom' }, 500, STAMP.a)],
      ['502 from a proxy, no stamp', () => new Response('<html>bad gateway</html>', { status: 502 })],
      ['network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ];
    for (const [name, answer] of cases) {
      freshDocument();
      retiredTo.length = 0;
      openAs(STAMP.a);
      const seen = await signOutWith(answer);
      expect({ name, inPlace: seen.inPlace, stillSignedIn: seen.stillSignedIn }).toEqual({ name, inPlace: 0, stillSignedIn: 1 });
      expect(documentState()).toBe('open');
    }
  });

  test('an answer for somebody else retires it like any other answer (S3), and nothing is drawn in place', async () => {
    openAs(STAMP.a);
    const seen = await signOutWith(() => json({ error: 'no' }, 401, NOBODY));
    expect({ inPlace: seen.inPlace, stillSignedIn: seen.stillSignedIn }).toEqual({ inPlace: 0, stillSignedIn: 0 });
    expect(documentState()).toBe('retired');
    expect(retiredTo).toEqual(['/']);
  });
});

describe('a document that never opened (no stamped session answer: an older server, a header stripped)', () => {
  test('a 2xx sign-out is signed out in place, exactly once', async () => {
    const seen = await signOutWith(() => json({ ok: true }, 200, null));
    expect({ inPlace: seen.inPlace, stillSignedIn: seen.stillSignedIn }).toEqual({ inPlace: 1, stillSignedIn: 0 });
    expect(documentState()).toBe('unopened');
  });

  test('a refused or failed sign-out stays signed in and says so', async () => {
    for (const answer of [() => json({ error: 'no' }, 403, null), () => json({ error: 'boom' }, 500, null), () => Promise.reject(new TypeError('x'))]) {
      freshDocument();
      const seen = await signOutWith(answer);
      expect({ inPlace: seen.inPlace, stillSignedIn: seen.stillSignedIn }).toEqual({ inPlace: 0, stillSignedIn: 1 });
    }
  });
});

describe('App wiring', () => {
  const app = readFileSync(join(ROOT, 'client/src/App.tsx'), 'utf8');
  const body = (from: string, to: string) => {
    const start = app.indexOf(from);
    expect(start, from).toBeGreaterThan(0);
    return app.slice(start, app.indexOf(to, start + from.length));
  };

  test('signOut goes through afterSignOut with the real request, and no outcome of it is a `finally`', () => {
    const signOut = body('  function signOut() {', '\n  }\n');
    expect(signOut).toContain('afterSignOut(api.signOut(), signedOutInPlace, ');
    expect(signOut).not.toContain('.finally(');
    expect(signOut).not.toContain('push(');
    expect(signOut).not.toContain('setMe(null)');
    expect(signOut).not.toContain('identify(');
  });

  test('signing out in place forgets the person first, then pushes "/" and shows sign-in', () => {
    const inPlace = body('  function signedOutInPlace() {', '\n  }\n');
    expect(inPlace.indexOf('identify(null);')).toBeGreaterThan(0);
    expect(inPlace.indexOf('identify(null);')).toBeLessThan(inPlace.indexOf('push(\'/\''));
    expect(inPlace).toContain('setMe(null);');
  });

  test('the refusal says so in words on the shell, and asks the server who this is', () => {
    const signOut = body('  function signOut() {', '\n  }\n');
    expect(signOut).toMatch(/\(\) => \{ setSignOutFailed\(true\); void loadSession\(\); \}/);
    expect(app).toContain("{signOutFailed ? <p className=\"signout-failed\" role=\"alert\">{houseWords().house.name} couldn't sign you out. You're still signed in.</p> : null}");
    expect(app).toContain('useEffect(() => setSignOutFailed(false), [path]);');
  });
});
