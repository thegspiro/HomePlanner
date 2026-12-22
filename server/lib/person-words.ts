import type { DB } from '../db.ts';
import { badRequest } from './http.ts';
import { kidsOff } from './kids.ts';

/**
 * The words the house uses about a person, beyond their name (Phase 48,
 * tracked issue and #149, 2026-11-02).
 *
 * - Pronouns fill the house prayer's `{her|him}` and `{her|his}` slots. Every
 *   person is her/her unless the Keeper's Desk says him/his (Alex).
 * - The called word is what the kids call a person (Alex: Dad, Sam:
 *   Mom). It is render-only: `calledWord` is read by the one name seam,
 *   `maskGuest` in ./guests.ts, and by nothing that writes a row or an export.
 */

export type Pronoun = 'her' | 'him';
export type Pronouns = { object: 'her' | 'him'; possessive: 'her' | 'his' };

export const PRONOUNS: Record<Pronoun, Pronouns> = {
  her: { object: 'her', possessive: 'her' },
  him: { object: 'him', possessive: 'his' },
};

/**
 * people.md's preamble line saying its people carry these words. An export
 * without it predates Phase 48 (older readers ignore an unknown comment).
 */
export const PERSON_WORDS_MARKER = '<!-- person-words:1 -->';

/**
 * The one-time fill core migration 012 applies to the live database, by
 * username and only where nobody has chosen a value. Kept in step with
 * server/migrations/012_person_words.sql; the restore of a pre-Phase-48
 * export applies the same fill so it comes back as the live house did.
 */
export const PARENT_WORDS = [
  { username: 'alex', pronoun: 'him', called: 'Daddy' },
  { username: 'sam', pronoun: null, called: 'Mommy' },
] as const;

export function fillParentWords(db: DB): void {
  for (const parent of PARENT_WORDS) {
    if (parent.pronoun) {
      db.query("UPDATE users SET pronoun = ? WHERE username = ? AND pronoun = 'her'").run(parent.pronoun, parent.username);
    }
    db.query('UPDATE users SET called = ? WHERE username = ? AND called IS NULL').run(parent.called, parent.username);
  }
}

/** The longest called word the desk accepts ("Grandpa Joe" fits). */
export const CALLED_MAX = 24;

/** A person's pronouns; an unknown id or an unset value reads her/her. */
export function pronounsFor(db: DB, userId: string): Pronouns {
  const row = db
    // guests: returns no other person's name: reads one person's pronoun column only
    .query<{ pronoun: string }, [string]>('SELECT pronoun FROM users WHERE id = ?')
    .get(userId);
  return row?.pronoun === 'him' ? PRONOUNS.him : PRONOUNS.her;
}

/**
 * Does this viewer read the called words? One of the girls: an enabled
 * household member who is not a parent. A signed-in girl, an admin
 * impersonating her, a wall session acting as her and an agent bound to her
 * all arrive here as her id. Parents, guests and nobody (the bare wall) read
 * real names, and so does everyone while the kids switch is off.
 */
export function readsCalledWords(db: DB, viewerId: string | null): boolean {
  if (!viewerId) return false;
  const viewer = db
    // guests: returns no other person's name: role check on the viewer alone
    .query<{ role: string; disabled_at: string | null }, [string]>('SELECT role, disabled_at FROM users WHERE id = ?')
    .get(viewerId);
  return viewer?.role === 'member' && !viewer.disabled_at && !kidsOff(db);
}

/**
 * The word this viewer calls this person by, or null to keep the real name.
 * Only another person's word: a girl's own name and her sisters' names never
 * change, because only the parents carry a called word.
 */
export function calledWord(db: DB, personId: string | null, viewerId: string | null): string | null {
  if (!personId || personId === viewerId) return null;
  if (!readsCalledWords(db, viewerId)) return null;
  const row = db
    // guests: returns no other person's name: the seam's own read of the called word, no name column
    .query<{ called: string | null }, [string]>('SELECT called FROM users WHERE id = ?')
    .get(personId);
  return row?.called?.trim() ? row.called.trim() : null;
}

/** Normalise a desk value: trimmed, one line, at most CALLED_MAX; blank is null. */
export function calledValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw badRequest('called must be text');
  const word = value.trim();
  if (!word) return null;
  if (/[\r\n\u2028\u2029]/.test(word)) throw badRequest('called must be one line');
  if ([...word].length > CALLED_MAX) throw badRequest(`called must be at most ${CALLED_MAX} characters`);
  return word;
}

export function pronounValue(value: unknown): Pronoun {
  if (value !== 'her' && value !== 'him') throw badRequest('pronoun must be her or him');
  return value;
}
