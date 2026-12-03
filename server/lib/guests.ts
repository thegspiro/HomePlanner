import type { DB } from '../db.ts';
import { calledWord } from './person-words.ts';

/**
 * THE ONE NAME SEAM.
 *
 * Every person's name a viewer receives passes through `maskGuest` (or its
 * two conveniences below), which applies two rules in one place:
 *
 * 1. Guests: a guest's identity is hidden from every other viewer.
 * 2. Mom and Dad (Phase 48, 2026-11-02): one of the kids
 *    reads a person's "called by the kids" word in place of the name (Alex:
 *    Dad, Sam: Mom). Render-only: parents, guests, the bare wall and the
 *    export keep real names, and nothing written to a row ever carries it.
 *
 * Named-person Keeper views (copywork ?user= and /ladder?user=) deliberately
 * show the selected guest by the principal's decision, outside these helpers.
 */
export function guestVisible(db: DB, personId: string | null, viewerId: string | null): boolean {
  if (!personId || personId === viewerId) return true;
  // guests: returns no other person's name: role-only check for the shared identity helpers
  return db.query<{ role: string }, [string]>('SELECT role FROM users WHERE id = ?')
    .get(personId)?.role !== 'guest';
}

export function visiblePeople<T extends { id: string | null }>(
  db: DB, people: T[], viewerId: string | null,
): T[] {
  return people.filter((person) => guestVisible(db, person.id, viewerId));
}

/** Keep the surface's shape and content; replace only the identifying fields. */
export function maskGuest<T extends { id: string | null; name: string | null; glyph?: string | null }>(
  db: DB, person: T, viewerId: string | null, fallback = 'Someone',
): T {
  if (!guestVisible(db, person.id, viewerId)) {
    return { ...person, id: '', name: fallback, ...('glyph' in person ? { glyph: '' } : {}) };
  }
  if (person.name === null) return person;
  const called = calledWord(db, person.id, viewerId);
  return called ? { ...person, name: called } : person;
}

/** One name through the seam: the viewer's word for this person. */
export function nameFor(
  db: DB, personId: string | null, name: string, viewerId: string | null, fallback = 'Someone',
): string {
  return maskGuest(db, { id: personId, name }, viewerId, fallback).name ?? name;
}

/**
 * A list of people through the seam: guests dropped, names in the viewer's
 * words. For rosters, which never show a guest to anyone else at all.
 */
export function namePeople<T extends { id: string; name: string }>(
  db: DB, people: T[], viewerId: string | null,
): T[] {
  return visiblePeople(db, people, viewerId).map((person) => maskGuest(db, person, viewerId));
}
