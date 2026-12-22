/**
 * The wall's own rows (F7): which events it
 * added, the parents' switch, and the last two hours of its writes.
 *
 * `calendar_wall_events` holds ids, the adder, the via and a state, never a
 * title, a day, a time or an address. Rows are never deleted, except a
 * `pending` row whose save got a definite no before anything was sent.
 */

import type { DB } from '../../../db.ts';
import { KEPT_HERE } from '../sources.ts';
import type { EventRow } from '../sync.ts';
import type { CalendarFeedState } from '../types.ts';

export type Via = 'wall' | 'voice';
export type WallState = 'pending' | 'saved' | 'removed' | 'abandoned';
export type WallRow = { google_id: string; added_by: string; via: Via; state: WallState };
export type WriteRow = {
  seq: number;
  google_id: string;
  op: 'add' | 'change' | 'remove';
  via: Via | 'undo';
  fingerprint: string | null;
  started_at: number;
  answered_at: number | null;
  outcome: 'in_flight' | 'done' | 'refused' | 'not_sure';
};

/** At most this many adds an hour, wall and voice together (ISC-126). */
export const ADDS_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;
/** Write rows answered longer ago than this are pruned, unless their add is still not sure. */
export const KEEP_WRITES_MS = 2 * HOUR_MS;

export function wallRow(db: DB, id: string): WallRow | null {
  return db.query<WallRow, [string]>('SELECT google_id, added_by, via, state FROM calendar_wall_events WHERE google_id = ?').get(id) ?? null;
}

/**
 * True for a saved event The Burrow keeps itself, added with no Google account
 * (`add.ts` stamps it `+00:00`). Google never held it, so its 404 says nothing:
 * such an event is changed and removed here, whatever the house uses now.
 */
export function keptHere(db: DB, id: string): boolean {
  return db.query<{ id: string }, [string]>(`SELECT id FROM calendar_events WHERE id = ? AND ${KEPT_HERE}`).get(`family:${id}`) !== null;
}

export function newestWrite(db: DB, id: string): WriteRow | null {
  return db
    .query<WriteRow, [string]>(
      `SELECT seq, google_id, op, via, fingerprint, started_at, answered_at, outcome
         FROM calendar_wall_writes WHERE google_id = ? ORDER BY seq DESC LIMIT 1`,
    )
    .get(id) ?? null;
}

export function addsAllowed(db: DB): boolean {
  return db.query<{ allow_adds: number }, []>('SELECT allow_adds FROM calendar_wall_setting WHERE id = 1').get()?.allow_adds === 1;
}

export function setAddsAllowed(db: DB, on: boolean): void {
  db.query('INSERT INTO calendar_wall_setting (id, allow_adds) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET allow_adds = excluded.allow_adds').run(on ? 1 : 0);
}

export function familyState(db: DB): CalendarFeedState | null {
  return db.query<{ state: CalendarFeedState }, []>("SELECT state FROM calendar_feeds WHERE id = 'family'").get()?.state ?? null;
}

/**
 * The hour's adds: every add still not sure for its first hour, and every add
 * confirmed in the last hour (the lead's call on review finding 3: an unsure add
 * older than an hour no longer holds the wall shut). A retry of one key is one
 * row; a definite no and a change or removal do not count. `reopensAt` is when
 * the oldest counted add leaves the hour.
 */
export function capUse(db: DB, at: number): { used: number; unsure: number; reopensAt: number | null } {
  const unsure = db
    .query<{ n: number; oldest: number | null }, [number]>(
      `SELECT COUNT(*) AS n, MIN(s.started) AS oldest FROM (
         SELECT MIN(w.started_at) AS started FROM calendar_wall_events e JOIN calendar_wall_writes w ON w.google_id = e.google_id
          WHERE e.state = 'pending' AND w.op = 'add' GROUP BY e.google_id) s
        WHERE s.started > ?`,
    )
    .get(at - HOUR_MS)!;
  const done = db
    .query<{ n: number; oldest: number | null }, [number]>(
      `SELECT COUNT(DISTINCT w.google_id) AS n, MIN(w.answered_at) AS oldest
         FROM calendar_wall_writes w JOIN calendar_wall_events e ON e.google_id = w.google_id
        WHERE w.op = 'add' AND w.outcome = 'done' AND w.answered_at > ? AND e.state <> 'pending'`,
    )
    .get(at - HOUR_MS)!;
  const oldest = [unsure.oldest, done.oldest].filter((t): t is number => t !== null);
  return { used: unsure.n + done.n, unsure: unsure.n, reopensAt: oldest.length ? Math.min(...oldest) + HOUR_MS : null };
}

/** An abandoned add's write row is kept this long from the add, so settling can still date it and ask about it. */
export const KEEP_ABANDONED_MS = 7 * 24 * HOUR_MS;

export function pruneWrites(db: DB, at: number): void {
  db.query(
    `DELETE FROM calendar_wall_writes
      WHERE answered_at IS NOT NULL AND answered_at < ?
        AND google_id NOT IN (SELECT google_id FROM calendar_wall_events WHERE state = 'pending')
        AND NOT (started_at > ? AND google_id IN (SELECT google_id FROM calendar_wall_events WHERE state = 'abandoned'))`,
  ).run(at - KEEP_WRITES_MS, at - KEEP_ABANDONED_MS);
}

export function notSureCount(db: DB): number {
  return db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM calendar_wall_events WHERE state = 'pending'").get()!.n;
}

export function setWallState(db: DB, id: string, state: WallState): void {
  db.query('UPDATE calendar_wall_events SET state = ? WHERE google_id = ?').run(state, id);
}

/** The open add of an id (in flight or not sure) is answered. */
export function answerAdd(db: DB, id: string, outcome: WriteRow['outcome'], at: number): void {
  db.query(
    `UPDATE calendar_wall_writes SET outcome = ?, answered_at = ?
      WHERE seq = (SELECT MAX(seq) FROM calendar_wall_writes WHERE google_id = ? AND op = 'add')
        AND outcome IN ('in_flight', 'not_sure')`,
  ).run(outcome, at, id);
}

/** One mirror row, written only while the family feed is not paused. */
export function writeMirrorRow(db: DB, row: EventRow): boolean {
  if (familyState(db) === 'paused') return false;
  db.query(
    `INSERT OR REPLACE INTO calendar_events
       (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.feed_id, row.title, row.location, row.all_day, row.start_at, row.end_at, row.start_date, row.end_date, row.updated_at);
  return true;
}

export function deleteMirrorRow(db: DB, id: string): void {
  db.query('DELETE FROM calendar_events WHERE id = ?').run(`family:${id}`);
}
