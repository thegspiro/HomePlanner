/**
 * THE SYNC'S RECONCILE RULE for the wall's own events (F7, ISC-62, ISC-146).
 *
 * A sync replaces the family feed's whole window with what Google listed. For
 * an id the wall tracks (a row in `calendar_wall_events`, or a write in the
 * last two hours) that list can be older than the wall's own write, so:
 *
 *   1. a write answered after the sync began reading (`startedAt`) wins: an
 *      add or a change keeps the local mirror row, a removal keeps none; a
 *      write still in flight, or not sure, keeps whatever row there is now;
 *   2. otherwise Google decides: listed and live is the newest copy by
 *      `updated` (the local row only if it is newer); listed cancelled, or a
 *      get that says cancelled or 410, is gone and the wall's row becomes
 *      `removed`; absent is the get's answer (a 404 is no row this tick and
 *      no change to the wall's row; a failed get keeps the row there is);
 *   3. the sync never makes a row `saved`: it reads with the family key, which
 *      cannot see the wall's mark. Only `settle.ts` can.
 *
 * Every event the wall does not track is untouched.
 */

import type { Actor } from '../../../auth.ts';
import { audit } from '../../../audit.ts';
import type { DB } from '../../../db.ts';
import type { GoogleEvent } from '../google.ts';
import type { EventRow, SyncWindow } from '../sync.ts';
import { newestWrite, setWallState, wallRow } from './store.ts';

/** What one get with the family key said about an id the list left out. */
export type Fetched = { kind: 'live'; row: EventRow } | { kind: 'gone' } | { kind: 'missing' } | { kind: 'failed' };

export type KeepInput = {
  /** Every item Google listed, with its row (null when cancelled or unreadable), in the order listed. */
  listed: readonly { event: GoogleEvent; row: EventRow | null }[];
  /** The moment just before the sync's first read of Google, after its token exchange. */
  startedAt: number;
  /** The days this sync asked Google for: a row outside them is no row (review finding 1). */
  window: SyncWindow;
  fetched: ReadonlyMap<string, Fetched>;
};

const CLOCK: Actor = { kind: 'anon', scopes: [] };
/** Gets per tick, at most, for wall events the list left out. */
export const KEEP_GETS = 10;
/**
 * An `in_flight` write row older than this is presumed interrupted by a crash
 * or restart and stops holding reconciliation back (far past HTTP timeouts).
 */
export const IN_FLIGHT_EXPIRE_MS = 2 * 60_000;

const rawOf = (mirrorId: string) => (mirrorId.startsWith('family:') ? mirrorId.slice('family:'.length) : null);
const ms = (iso: string | undefined) => {
  const value = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isNaN(value) ? 0 : value;
};

/** The wall's live rows (saved or pending) that Google's list left out: each is asked for by id. */
/** Whether a mirror row touches the sync's window: an event outside it is one the list could never show. */
export function inWindow(row: EventRow, window: SyncWindow): boolean {
  if (row.all_day === 1) return row.start_date! <= window.toDay && row.end_date! > window.fromDay;
  return row.start_at! < Date.parse(window.timeMax) && row.end_at! >= Date.parse(window.timeMin);
}

/**
 * The wall's rows that Google's list left out and are worth asking for by id:
 * every pending row, and a saved row whose mirror row is still inside the
 * window (review finding 1). A saved event long past is not asked about every
 * tick for good, and does not crowd out one that moved.
 */
export function missingTracked(db: DB, listed: readonly GoogleEvent[], window: SyncWindow): string[] {
  const seen = new Set(listed.map(({ id }) => id));
  return db
    .query<{ google_id: string; state: string }, []>("SELECT google_id, state FROM calendar_wall_events WHERE state IN ('saved', 'pending') ORDER BY state = 'saved', google_id")
    .all()
    .filter(({ google_id, state }) => {
      if (seen.has(google_id)) return false;
      if (state === 'pending') return true;
      const row = db.query<EventRow, [string]>('SELECT * FROM calendar_events WHERE id = ?').get(`family:${google_id}`);
      return !!row && inWindow(row, window);
    })
    .map(({ google_id }) => google_id)
    .slice(0, KEEP_GETS);
}

function tracked(db: DB): Set<string> {
  const rows = db.query<{ google_id: string }, []>(
    "SELECT google_id FROM calendar_wall_events WHERE state IN ('saved', 'pending') UNION SELECT google_id FROM calendar_wall_writes",
  ).all();
  return new Set(rows.map(({ google_id }) => google_id));
}

function gone(db: DB, id: string): void {
  const state = wallRow(db, id)?.state;
  if (state !== 'saved' && state !== 'pending') return;
  setWallState(db, id, 'removed');
  audit(db, CLOCK, 'calendar.wall.gone', id, { via: 'clock', outcome: 'removed' });
}

// A removed or abandoned row with no recent write behaves exactly as any other event, so it is not tracked.
/** What a tracked id's mirror row should be after this sync; called inside the sync's own transaction. */
function decide(db: DB, id: string, current: EventRow | null, listed: { event: GoogleEvent; row: EventRow | null } | undefined, input: KeepInput): EventRow | null {
  const removedAfter = db
    .query<{ seq: number }, [string, number]>(
      "SELECT seq FROM calendar_wall_writes WHERE google_id = ? AND op = 'remove' AND outcome = 'done' AND answered_at >= ? LIMIT 1",
    )
    .get(id, input.startedAt);
  if (removedAfter) return null;
  const write = newestWrite(db, id);
  if (write) {
    const activeInFlight = write.outcome === 'in_flight' && input.startedAt - write.started_at <= IN_FLIGHT_EXPIRE_MS;
    const after = write.answered_at !== null ? write.answered_at >= input.startedAt : activeInFlight;
    if (write.outcome === 'done' && after) return write.op === 'remove' ? null : current;
    if ((write.outcome === 'in_flight' || write.outcome === 'not_sure') && after) return current;
  }
  if (listed && listed.event.status !== 'cancelled') {
    const row = listed.row;
    return current && row && ms(current.updated_at) > ms(row.updated_at) ? current : row;
  }
  const got = input.fetched.get(id);
  if (listed || got?.kind === 'gone') {
    gone(db, id);
    return null;
  }
  if (got?.kind === 'live') return inWindow(got.row, input.window) ? got.row : null;
  const state = wallRow(db, id)?.state;
  if (got?.kind === 'missing') {
    return current?.updated_at?.endsWith('+00:00') && (state === 'saved' || state === 'pending') && inWindow(current, input.window)
      ? current
      : null;
  }
  return (state === 'saved' || state === 'pending') && current && inWindow(current, input.window) ? current : null;
}

/** The family window's rows after the rule above. Rows of untracked events pass through as Google listed them. */
export function keepWindow(db: DB, rows: readonly EventRow[], input: KeepInput): EventRow[] {
  const ids = tracked(db);
  if (ids.size === 0) return [...rows];
  const newest = new Map<string, { event: GoogleEvent; row: EventRow | null }>();
  for (const item of input.listed) {
    const id = item.event.id;
    if (!id || !ids.has(id)) continue;
    const held = newest.get(id);
    if (!held || ms(item.event.updated) >= ms(held.event.updated)) newest.set(id, item);
  }
  const out = rows.filter((row) => !ids.has(rawOf(row.id) ?? ''));
  for (const id of ids) {
    const current = db.query<EventRow, [string]>('SELECT * FROM calendar_events WHERE id = ?').get(`family:${id}`) ?? null;
    const row = decide(db, id, current, newest.get(id), input);
    if (row) out.push(row);
  }
  return out;
}
