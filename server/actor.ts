// The four actor helpers the MODULE TREE needs, kept in a leaf file on purpose.
// `server/auth.ts` imports `MODULES` from `./modules/index.ts`, so any module
// that imported a VALUE from auth.ts closed the ring modules → auth → registry
// → modules, and entering a module file first threw "Cannot access 'x' before
// initialization" at the registry line. Nothing here may import auth.ts or the
// registry as a value — the `Actor`/`User` imports below are type-only, which
// erase at build and create no runtime edge. auth.ts re-exports these, so every
// existing `import { … } from './auth.ts'` keeps working. Do not move them back.

import type { DB } from './db.ts';
import type { Actor, User } from './auth.ts';
import { forbidden } from './lib/http.ts';

export function isAdmin(actor: Actor): boolean {
  if (actor.kind === 'user') return actor.user.role === 'admin';
  return actor.scopes.includes('*') || actor.scopes.includes('admin');
}

/**
 * Is this agent's bound person an enabled Keeper, RIGHT NOW?
 *
 * Deliberately NOT `isAdmin(actor)`: an agent is never admin (the wall above),
 * so asking that of a token always answers no. The question here is about the
 * PERSON the token acts for, and it is a live read, so a Keeper who is demoted
 * or disabled takes her agents down with her on the next request.
 */
export function boundKeeper(db: DB, actor: Actor): boolean {
  if (actor.kind !== 'agent' || !actor.user_id) return false;
  const person = getUser(db, actor.user_id);
  return !!person && !person.disabled_at && person.role === 'admin';
}

/**
 * WHO AN AGENT IS ACTING AS on a person-scoped surface (ISC-530/532).
 *
 * Eight surfaces across five files each took `?user=` from an agent AT FACE
 * VALUE — one line apiece, the same line — so any token holding the scope could
 * read one child's mail, another's prayers, a third's assignments. An agent is
 * not a person: it acts as the person its token is bound to, and an unbound
 * token has nobody to be.
 *
 * `keeperMayName` is the ONLY variation, and it exists so this helper can
 * mirror the surface it guards rather than flatten it: pass it where a Keeper
 * can already name another person through the SAME route as a signed-in user
 * (copywork's assignments), and leave it off where nobody can — mail, prayer,
 * the house map, the home screen, the perch — so the agent lane never grows a
 * reach the person lane does not have.
 */
export function agentPerson(
  db: DB,
  actor: Actor,
  asked: string | null,
  opts: { keeperMayName?: boolean } = {},
): string {
  if (actor.kind !== 'agent') throw forbidden('sign in first');
  const bound = actor.user_id;
  if (!bound) throw forbidden('this token is not bound to a person');
  // `?user=` with nothing after it arrives as the EMPTY STRING, not null. Left
  // as-is it was falsy enough to skip the identity check and truthy enough to
  // survive `??`, so the request proceeded as person '' — a person who owns
  // nothing, which reads as an empty screen rather than as the refusal it is.
  // Normalised here so there is exactly one shape for "did not name anybody".
  const named = asked === null || asked === '' ? null : asked;
  if (named && named !== bound && !(opts.keeperMayName && boundKeeper(db, actor))) {
    throw forbidden('a bound token acts only as its own person');
  }
  return named ?? bound;
}

/**
 * WHICH GROWN-UP is behind this request — a person, or the person an agent is
 * bound to (2026-09-06).
 *
 * The principal's directive is that every control a person can operate is
 * operable through that person's own agent, with the same reach and no more.
 * Handlers that recorded "which Keeper decided this" were reading
 * `actor.user.id`, which meant they had to refuse an agent outright — a
 * Keeper could hide a margin note in the Burrow but could not ask her own
 * agent to hide it. This answers the question the handlers were actually
 * asking, for both kinds of actor.
 *
 * It is NOT a gate on its own account, and it is not `isAdmin`: an agent is
 * never admin, so asking that of a token always answers no. The role read is
 * LIVE on every call, so a Keeper who is demoted or disabled takes her agents
 * down with her on the very next request — the training-v2 lesson, which cost
 * a hardening pass when demotion left bound tokens alive.
 *
 * The AUDIT row is a different question and keeps its own answer: `actorRef`
 * names the AGENT, never the Keeper, so the log always says which mouth the
 * words came out of.
 */
export function keeperPerson(db: DB, actor: Actor): string {
  if (actor.kind === 'user') {
    if (actor.user.role !== 'admin') throw forbidden('that one is for grown-ups');
    return actor.user.id;
  }
  if (actor.kind === 'agent' && actor.user_id && boundKeeper(db, actor)) {
    return actor.user_id;
  }
  throw forbidden('that one is for grown-ups');
}

/**
 * WHICH PERSON is behind this request, for a provenance column, or null when
 * there genuinely isn't one (2026-09-06).
 *
 * Distinct from `keeperPerson` in one important way: this is not a gate and
 * never throws. It is for the `created_by` / `assigned_by` / `set_by` columns
 * that mean "which person did this", which were reading
 * `actor.kind === 'user' ? actor.user.id : null` and so recorded NOBODY the
 * moment a bound agent did the thing on that person's behalf — a null in a
 * column whose whole job is to say who.
 *
 * Also distinct from `actorRef`, which is the AUDIT log's answer and names the
 * agent: the two questions are different, and they keep different answers.
 * Where a column deliberately wants the machine (the Map's `placedBy`, the
 * draft set's `created_by`), leave it alone — this is only for the columns that
 * point at a human.
 */
export function actorPerson(actor: Actor): string | null {
  if (actor.kind === 'user') return actor.user.id;
  if (actor.kind === 'agent') return actor.user_id ?? null;
  return null;
}

export function actorRef(actor: Actor): string {
  if (actor.kind === 'user') return `user:${actor.user.id}`;
  if (actor.kind === 'agent') return `agent:${actor.id}`;
  return 'anon';
}

export function actorVia(actor: Actor): string | null {
  return actor.kind === 'user' && actor.via ? `user:${actor.via.id}` : null;
}

export function getUser(db: DB, id: string): User | null {
  // guests: returns no other person's name: actor lookup; presentation callers mask guest identities
  return db.query<User, [string]>('SELECT * FROM users WHERE id = ?').get(id) ?? null;
}
