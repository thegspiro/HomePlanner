import type { DB } from './db.ts';
import { badRequest } from './lib/http.ts';

export type Perch = {
  letters: number;
  prayers: { count: number; fresh: boolean };
  copywork: { count: number; fresh: boolean };
  devotions: { count: number; fresh: boolean };
};

export type PerchChannel = 'prayer' | 'letters' | 'copywork' | 'devotions';

/**
 * The Perch is a view over family modules, not a new history.
 *
 * Its only stored state is one overwritten read-position per person/channel.
 */
export function perchFor(db: DB, userId: string, at = new Date()): Perch {
  const atIso = at.toISOString();

  const letters =
    db
      .query<{ n: number }, [string, string]>(
        `SELECT COUNT(*) AS n
           FROM owlery_letters
          WHERE audience = ?
            AND deliver_at <= ?
            AND opened_at IS NULL`,
      )
      .get(userId, atIso)?.n ?? 0;

  return {
    letters,
    prayers: { count: 0, fresh: false },
    copywork: { count: 0, fresh: false },
    devotions: { count: 0, fresh: false },
  };
}

export function markSeen(
  db: DB,
  userId: string,
  channel: string,
  at = new Date(),
): void {
  if (
    channel !== 'prayer' &&
    channel !== 'letters' &&
    channel !== 'copywork' &&
    channel !== 'devotions'
  ) {
    throw badRequest('channel must be prayer, letters, copywork, or devotions');
  }
  db.query(
    `INSERT INTO bell_seen (user_id, channel, seen_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, channel) DO UPDATE SET seen_at = excluded.seen_at`,
  ).run(userId, channel, at.toISOString());
}
