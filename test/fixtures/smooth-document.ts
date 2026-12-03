// Smooth pass round 3 fixture: a document opened the way `call` opens one, and answers stamped the way the server
// stamps them (ISA Decisions 2026-11-12 19:40 S1-S3, 19:50 A1-A4). Invented stamps; no expect() here, so the child
// scripts some tests spawn can import it too.
import { admit, resetKeptForTests, sending } from '../../client/src/kept.ts';
import { ANSWERED_AS_HEADER, ANSWERED_AS_NOBODY, ANSWERED_AS_UNRESOLVED } from '../../shared/answered-as.ts';

/** Invented stamps, one per identity the tests talk about. */
export const STAMP = Object.freeze({
  a: 'a'.repeat(32),                  // a girl, person-a
  b: 'b'.repeat(32),                  // another girl, person-b
  parent: 'c'.repeat(32),             // a parent, parent-1
  asGirl: 'd'.repeat(32),             // parent-1 viewing as person-a
  otherParentAsGirl: 'e'.repeat(32),  // parent-2 viewing as person-a
});
export const NOBODY = ANSWERED_AS_NOBODY;
export const UNRESOLVED = ANSWERED_AS_UNRESOLVED;
export const HEADER = ANSWERED_AS_HEADER;

let current: string | null = null;

/** The stamp the fixture's answers carry by default: the one the document was last opened under, or none. */
export function currentStamp(): string | null {
  return current;
}

/** A fresh store (resetKeptForTests) and no default stamp. */
export function freshDocument(clock?: () => number): void {
  resetKeptForTests(clock);
  current = null;
}

/** Opens the document under `as` exactly as `call` does when a signed-in session read is answered: through `admit`.
 *  Answers built after it carry `as` unless told otherwise. Throws if the store would not open. */
export function openAs(as: string): void {
  const sent = sending('/api/session', 'GET');
  if (sent === null) throw new Error('openAs: the document is retired');
  const verdict = admit(sent, as, 200);
  if (verdict !== 'match') throw new Error(`openAs: the store answered ${verdict}, not match`);
  current = as;
}

/** A JSON answer. `as`: the stamp header it carries; the fixture's current stamp by default; null for none at all. */
export function json(value: unknown, status = 200, as: string | null = current): Response {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (as !== null) headers[ANSWERED_AS_HEADER] = as;
  return new Response(JSON.stringify(value), { status, headers });
}

/** Any other answer, stamped like `json`. */
export function answer(body: BodyInit | null, init: ResponseInit = {}, as: string | null = current): Response {
  const headers = new Headers(init.headers);
  if (as !== null) headers.set(ANSWERED_AS_HEADER, as);
  return new Response(body, { ...init, headers });
}

/** The signed-in session answer the server gives for `as`. */
export function sessionAnswer(as: string, user: Record<string, unknown> = { id: 'someone' }): Response {
  return json({ user }, 200, as);
}
