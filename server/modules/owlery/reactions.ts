/**
 * Reactions to a letter: one tap from someone it was sent to, in place of writing back.
 *
 * Only a reader reacts: the person a letter is for, once they have opened it, or anyone in the family for a letter to
 * everyone once it has landed. The writer never does, and neither does a guest, or a Keeper reading someone else's
 * post. Who sees a reaction is who may read its letter: these rows go out only on a letter that passed `readableBy`,
 * and on the wall only for letters to everyone.
 */
import type { DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { guestVisible, nameFor } from '../../lib/guests.ts';
import { exactKeys, fileText, jsonArray } from '../../lib/restore.ts';
import type { ExportFile, RestorePeople } from '../../module.ts';
import { isLetterReaction, type LetterReactionKey } from '../../../shared/letter-reactions.ts';

export type LetterReaction = { user_id: string; name: string; reaction: LetterReactionKey };
/** A reaction the letter's writer has not been shown yet. */
export type NewReaction = LetterReaction & { letter_id: string; words: string | null };

/** Everyone's reaction to one letter, first to last. */
export function reactionsTo(db: DB, letterId: string, viewer: string | null): LetterReaction[] {
  return db
    // guests: filtered by helper: guest identities are visible only to their own viewer
    .query<LetterReaction, [string]>(
      `SELECT r.user_id, u.name, r.reaction
         FROM owlery_reactions r
         JOIN users u ON u.id = r.user_id
        WHERE r.letter_id = ?
        ORDER BY r.reacted_at, r.user_id`,
    )
    .all(letterId)
    .filter((row) => guestVisible(db, row.user_id, viewer))
    .map((row) => ({ ...row, name: nameFor(db, row.user_id, row.name, viewer) }));
}

/** Reactions to `writer`'s letters they have not been shown, newest first. */
export function newReactions(db: DB, writer: string): NewReaction[] {
  return db
    // guests: filtered by helper: guest identities are visible only to their own viewer
    .query<NewReaction, [string]>(
      `SELECT r.letter_id, r.user_id, u.name, r.reaction, l.body_text AS words
         FROM owlery_reactions r
         JOIN owlery_letters l ON l.id = r.letter_id
         JOIN users u ON u.id = r.user_id
        WHERE l.sender = ? AND r.seen_at IS NULL
        ORDER BY r.reacted_at DESC, r.letter_id, r.user_id`,
    )
    .all(writer)
    .filter((row) => guestVisible(db, row.user_id, writer))
    .map((row) => ({ ...row, name: nameFor(db, row.user_id, row.name, writer) }));
}

/** Set, change or (with null) take back one reader's reaction. Setting the one already there changes nothing. */
export function react(db: DB, userId: string, letterId: string, reaction: unknown, at = new Date()): void {
  if (reaction !== null && !isLetterReaction(reaction)) throw badRequest('choose one of the reactions, or null to take yours back');
  // guests: returns no other person's name: identity or authorization lookup
  const role = db.query<{ role: string }, [string]>('SELECT role FROM users WHERE id = ?').get(userId)?.role;
  const letter = db
    .query<{ sender: string; audience: string; opened_at: string | null }, [string, string, string]>(
      `SELECT sender, audience, opened_at FROM owlery_letters
        WHERE id = ? AND (audience = ? OR audience = 'everyone') AND deliver_at <= ?`,
    )
    .get(letterId, userId, at.toISOString());
  if (!letter || !role || role === 'guest') throw notFound('no such letter');
  if (letter.sender === userId) throw badRequest('this is your own letter');
  if (letter.audience !== 'everyone' && letter.opened_at === null) throw badRequest('open the letter first');
  if (reaction === null) {
    db.query('DELETE FROM owlery_reactions WHERE letter_id = ? AND user_id = ?').run(letterId, userId);
    return;
  }
  db.query(
    `INSERT INTO owlery_reactions (letter_id, user_id, reaction, reacted_at, seen_at) VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT (letter_id, user_id) DO UPDATE
        SET reaction = excluded.reaction, reacted_at = excluded.reacted_at, seen_at = NULL
      WHERE reaction <> excluded.reaction`,
  ).run(letterId, userId, reaction, at.toISOString());
}

/** When the newest reaction this writer has not been shown was given, or null when there is none. */
export function newestReaction(db: DB, writer: string): string | null {
  return db
    .query<{ at: string | null }, [string]>(
      `SELECT max(r.reacted_at) AS at FROM owlery_reactions r JOIN owlery_letters l ON l.id = r.letter_id
        WHERE l.sender = ? AND r.seen_at IS NULL`,
    )
    .get(writer)!.at;
}

/**
 * The writer has been shown the reactions given up to `through`, the time their sent letters came with
 * (`newestReaction`). One given or changed since stays new. Returns how many were marked.
 */
export function seeReactions(db: DB, writer: string, through: unknown, at = new Date()): number {
  if (!isIso(through)) throw badRequest('through is the time the sent letters came with');
  return db
    .query(
      `UPDATE owlery_reactions SET seen_at = ?
        WHERE seen_at IS NULL AND reacted_at <= ? AND letter_id IN (SELECT id FROM owlery_letters WHERE sender = ?)`,
    )
    .run(at.toISOString(), through, writer).changes;
}

const FILE = 'owlery/reactions.json';
/** `by` is a username: a restore gives a person renamed since they joined a new id. */
const FIELDS = ['by', 'letter_id', 'reacted_at', 'reaction', 'seen_at'];

export function exportReactions(db: DB): ExportFile {
  const rows = db
    // guests: export/restore/migration: household-readable durable content preserves authors
    .query<Record<string, string | null>, []>(
      `SELECT r.letter_id, u.username AS "by", r.reaction, r.reacted_at, r.seen_at
         FROM owlery_reactions r JOIN users u ON u.id = r.user_id
        ORDER BY r.letter_id, u.username`,
    )
    .all();
  return { path: FILE, content: JSON.stringify(rows, null, 2) + '\n' };
}

function isIso(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value;
}

/** After the letters. A backup from before reactions has no such file, and restores none. */
export function restoreReactions(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  if (!files.some((file) => file.path === FILE)) return;
  const content = fileText(files, FILE);
  if (content === undefined) throw new Error(`${FILE} is not a plain file`);
  for (const [i, value] of jsonArray(content, FILE).entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${FILE} row ${i} is malformed`);
    const row = value as Record<string, unknown>;
    if (!exactKeys(row, FIELDS)) throw new Error(`${FILE} row ${i} must contain exactly ${FIELDS.join(', ')}`);
    if (
      typeof row.letter_id !== 'string' || !isLetterReaction(row.reaction) ||
      !isIso(row.reacted_at) || !(row.seen_at === null || isIso(row.seen_at))
    ) throw new Error(`${FILE} row ${i} is malformed`);
    const by = people.byUsername(row.by);
    if (!by) throw new Error(`${FILE} row ${i} does not name a restored person`);
    db.query('INSERT INTO owlery_reactions (letter_id, user_id, reaction, reacted_at, seen_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.letter_id, by, row.reaction, row.reacted_at, row.seen_at);
  }
}
