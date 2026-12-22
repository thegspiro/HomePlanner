/**
 * SETTLING A SAVE WHOSE ANSWER WAS LOST (ISC-141).
 *
 * A `pending` row is asked of Google by its id with the WALL'S key, the only
 * key that can see the wall's `source` mark. Only that proof makes it `saved`.
 * A 404 is never a no on its own (Google answers 404 for an event that never
 * existed and for a calendar the account can no longer reach, and a late
 * insert can still land). A row still pending after 24 hours whose last three
 * gets each answered 404 while the access proof passed is `abandoned`; one
 * that later shows up is adopted again. Settling is a read, so the switch
 * never blocks it, and it never writes a mirror row into a paused feed.
 */

import type { Actor } from '../../../auth.ts';
import { audit } from '../../../audit.ts';
import type { DB } from '../../../db.ts';
import type { GoogleEvent } from '../google.ts';
import { toRow, type EventRow } from '../sync.ts';
import { IN_FLIGHT_EXPIRE_MS } from './keep.ts';
import { answerAdd, deleteMirrorRow, keptHere, pruneWrites, setWallState, wallRow, writeMirrorRow, type WallState, type WriteRow } from './store.ts';
import {
  LostAnswer, WallRefusal, getWallEvent, markRefused, ownedByWall, wallToken, writerStatus, wrongAccount, wrongAccountReason, type Reply,
} from './writer.ts';

const CLOCK: Actor = { kind: 'anon', scopes: [] };
/** In-process tries after a "not sure" answer, then every calendar tick. */
let delays: readonly number[] = [15_000, 60_000];
const ABANDON_AFTER_MS = 24 * 60 * 60 * 1000;
const ABANDON_MISSES = 3;
/** Gets per tick, at most: the hourly cap bounds the rows. */
const PER_TICK = 10;

/** A reply that is the wall's own event, live and drawable, as its mirror row; else null. */
export function ownedRow(db: DB, reply: Reply, id: string): EventRow | null {
  if (reply.status !== 200 || !ownedByWall(reply.body, id) || reply.body.status === 'cancelled') return null;
  // The key made it, so it is the wall's; but the key is another account's, so adding stops and says why.
  if (wrongAccount(db, reply.body)) markRefused(db, wrongAccountReason());
  return toRow('family', reply.body as GoogleEvent);
}

/** Consecutive 404s, and when this process first tried a row with no write left to date it. */
const misses = new Map<string, number>();
const firstTried = new Map<string, number>();

/** Sequence ids of edits or removals currently executing in this process, keyed per DB. */
const liveEdits = new WeakMap<DB, Set<number>>();

/** Record an in-process edit/removal write seq while its HTTP call is active. */
export function trackEdit(db: DB, seq: number): void {
  let set = liveEdits.get(db);
  if (!set) {
    set = new Set();
    liveEdits.set(db, set);
  }
  set.add(seq);
}

/** Release an in-process edit/removal write seq once finished or aborted. */
export function releaseEdit(db: DB, seq: number): void {
  liveEdits.get(db)?.delete(seq);
}

/** True only while this process holds the write in flight. */
export function isEditLive(db: DB, seq: number): boolean {
  return liveEdits.get(db)?.has(seq) ?? false;
}

function pendingSince(db: DB, id: string, at: number): number {
  const started = db.query<{ at: number | null }, [string]>("SELECT MIN(started_at) AS at FROM calendar_wall_writes WHERE google_id = ? AND op = 'add'").get(id)?.at;
  if (typeof started === 'number') return started;
  if (!firstTried.has(id)) firstTried.set(id, at);
  return firstTried.get(id)!;
}

function record(db: DB, id: string, state: WallState, outcome: string, row?: EventRow): void {
  const at = Date.now();
  const wrote = db.transaction(() => {
    // Several settles of one id can run at once (two timers, a tick, a replay): only the first records.
    const now = wallRow(db, id)?.state;
    if (now !== 'pending' && now !== 'abandoned') return false;
    setWallState(db, id, state);
    answerAdd(db, id, state === 'abandoned' ? 'refused' : 'done', at);
    if (row) writeMirrorRow(db, row);
    if (state === 'removed') deleteMirrorRow(db, id);
    audit(db, CLOCK, 'calendar.wall.settle', id, { via: 'clock', outcome });
    return true;
  }).immediate();
  misses.delete(id);
  if (state !== 'pending') pendingAsked.delete(id);
  if (wrote) console.log(`The Calendar · wall settle: ${outcome}`);
}

/** Ask Google once about one pending or abandoned row; answer its state after. */
export async function settleOne(db: DB, id: string): Promise<WallState> {
  const before = wallRow(db, id)?.state;
  if (before !== 'pending' && before !== 'abandoned') return before ?? 'removed';
  let reply: Reply;
  try {
    reply = await getWallEvent(db, await wallToken(db), id);
  } catch (error) {
    if (error instanceof LostAnswer || error instanceof WallRefusal) return before;
    throw error;
  }
  const row = ownedRow(db, reply, id);
  if (row) {
    record(db, id, 'saved', before === 'abandoned' ? 'recovered' : 'saved', row);
    return wallRow(db, id)?.state ?? 'saved';
  }
  if (before !== 'pending') return wallRow(db, id)?.state ?? before;
  if ((reply.status === 200 && reply.body.status === 'cancelled' && ownedByWall(reply.body, id)) || reply.status === 410) {
    record(db, id, 'removed', 'removed');
    return wallRow(db, id)?.state ?? 'removed';
  }
  if (reply.status !== 404) {
    misses.delete(id);
    return wallRow(db, id)?.state ?? before;
  }
  const count = (misses.get(id) ?? 0) + 1;
  misses.set(id, count);
  if (count >= ABANDON_MISSES && Date.now() - pendingSince(db, id, Date.now()) >= ABANDON_AFTER_MS) {
    record(db, id, 'abandoned', 'abandoned');
    return wallRow(db, id)?.state ?? 'abandoned';
  }
  return wallRow(db, id)?.state ?? before;
}

/** When this process last asked about each abandoned, pending, or interrupted edit row. */
const abandonedAsked = new Map<string, number>();
const pendingAsked = new Map<string, number>();
let pendingTick = 0;
const editAsked = new Map<string, number>();
let editTick = 0;
const ABANDONED_EVERY_MS = 60 * 60 * 1000;

/**
 * Reconcile non-live interrupted `change`/`remove` writes left `in_flight` (e.g.
 * across a restart): ask Google for each distinct event up to `PER_TICK`
 * (rotating so stuck ids do not starve others), closing gone events as
 * tombstones, updating live mirror rows, or expiring unreached stale writes.
 */
async function settleInterruptedEdits(db: DB, at: number, canAsk: boolean): Promise<void> {
  const rows = db
    .query<WriteRow, []>(
      `SELECT seq, google_id, op, via, fingerprint, started_at, answered_at, outcome
         FROM calendar_wall_writes
        WHERE op IN ('change', 'remove') AND outcome = 'in_flight'
        ORDER BY seq DESC`,
    )
    .all()
    .filter((row) => !isEditLive(db, row.seq));
  if (rows.length === 0) return;

  const newestByEvent = new Map<string, WriteRow>();
  const staleSuperseded: number[] = [];
  for (const row of rows) {
    if (newestByEvent.has(row.google_id)) staleSuperseded.push(row.seq);
    else newestByEvent.set(row.google_id, row);
  }
  if (staleSuperseded.length > 0) {
    db.transaction(() => {
      for (const seq of staleSuperseded) {
        db.query("UPDATE calendar_wall_writes SET outcome = 'refused', answered_at = ? WHERE seq = ? AND outcome = 'in_flight'").run(at, seq);
      }
    }).immediate();
  }

  // An event The Burrow keeps itself is not Google's to answer for: an edit cut short there was never made.
  for (const [id, row] of newestByEvent) {
    if (!keptHere(db, id)) continue;
    db.query("UPDATE calendar_wall_writes SET outcome = 'refused', answered_at = ? WHERE seq = ? AND outcome = 'in_flight'").run(at, row.seq);
    newestByEvent.delete(id);
  }

  const candidates = [...newestByEvent.values()].sort(
    (a, b) => (editAsked.get(a.google_id) ?? 0) - (editAsked.get(b.google_id) ?? 0) || a.google_id.localeCompare(b.google_id),
  );
  if (!canAsk) {
    db.transaction(() => {
      for (const row of candidates) {
        if (at - row.started_at > IN_FLIGHT_EXPIRE_MS) {
          db.query("UPDATE calendar_wall_writes SET outcome = 'not_sure', answered_at = ? WHERE seq = ? AND outcome = 'in_flight'").run(at, row.seq);
        }
      }
    }).immediate();
    return;
  }

  for (const row of candidates.slice(0, PER_TICK)) {
    editAsked.set(row.google_id, ++editTick);
    let reply: Reply | null = null;
    try {
      const token = await wallToken(db, true);
      reply = await getWallEvent(db, token, row.google_id);
    } catch (error) {
      if (!(error instanceof LostAnswer || error instanceof WallRefusal)) throw error;
    }
    if (!reply || reply.status >= 500) {
      if (at - row.started_at > IN_FLIGHT_EXPIRE_MS) {
        db.query("UPDATE calendar_wall_writes SET outcome = 'not_sure', answered_at = ? WHERE seq = ? AND outcome = 'in_flight'").run(at, row.seq);
      }
      continue;
    }
    const gone = reply.status === 404 || reply.status === 410 || (reply.status === 200 && reply.body.status === 'cancelled');
    if (gone) {
      db.transaction(() => {
        const newerDone = db.query<{ seq: number }, [string, number]>(
          "SELECT seq FROM calendar_wall_writes WHERE google_id = ? AND seq > ? AND outcome = 'done' LIMIT 1",
        ).get(row.google_id, row.seq);
        if (newerDone) {
          db.query("UPDATE calendar_wall_writes SET outcome = 'refused', answered_at = ? WHERE seq = ? AND outcome = 'in_flight'").run(at, row.seq);
          return;
        }
        setWallState(db, row.google_id, 'removed');
        deleteMirrorRow(db, row.google_id);
        db.query("UPDATE calendar_wall_writes SET outcome = ?, answered_at = ? WHERE seq = ? AND outcome = 'in_flight'")
          .run(row.op === 'remove' ? 'done' : 'refused', at, row.seq);
        if (row.op === 'change') {
          db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, answered_at, outcome) VALUES (?, 'remove', ?, ?, ?, 'done')")
            .run(row.google_id, row.via, at, at);
        }
        audit(db, CLOCK, 'calendar.wall.settle', row.google_id, { via: 'clock', outcome: 'removed' });
      }).immediate();
      editAsked.delete(row.google_id);
      continue;
    }
    const mirror = ownedRow(db, reply, row.google_id);
    if (mirror) {
      db.transaction(() => {
        const stateNow = wallRow(db, row.google_id)?.state;
        const newerDone = db.query<{ seq: number }, [string, number]>(
          "SELECT seq FROM calendar_wall_writes WHERE google_id = ? AND seq > ? AND outcome = 'done' LIMIT 1",
        ).get(row.google_id, row.seq);
        if (stateNow === 'saved' && !newerDone) writeMirrorRow(db, mirror);
        db.query("UPDATE calendar_wall_writes SET outcome = ?, answered_at = ? WHERE seq = ? AND outcome = 'in_flight'")
          .run(row.op === 'change' && stateNow === 'saved' && !newerDone ? 'done' : 'refused', at, row.seq);
        audit(db, CLOCK, 'calendar.wall.settle', row.google_id, { via: 'clock', outcome: row.op === 'change' ? 'changed' : 'kept' });
      }).immediate();
      editAsked.delete(row.google_id);
      continue;
    }
    if (reply.status >= 400 && reply.status < 500) {
      db.query("UPDATE calendar_wall_writes SET outcome = 'refused', answered_at = ? WHERE seq = ? AND outcome = 'in_flight'").run(at, row.seq);
      editAsked.delete(row.google_id);
    }
  }
}

/**
 * Every tick, after the family sync, while the wall's key is set: every
 * pending row, then abandoned ones (and any interrupted edits). Rotating queues
 * ensure stuck IDs do not starve later rows across ticks. An abandoned row is
 * asked at most once an hour, and only while its add's write row is kept
 * (seven days from the add, `pruneWrites`); after that only a replay of the
 * same sheet asks again.
 */
export async function settleDue(db: DB, at: number): Promise<void> {
  const canAsk = writerStatus(db).state !== 'not_set_up';
  await settleInterruptedEdits(db, at, canAsk);
  if (!canAsk) return;
  pruneWrites(db, at);
  const rows = db
    .query<{ google_id: string; state: WallState }, []>(
      `SELECT e.google_id, e.state FROM calendar_wall_events e
        WHERE e.state = 'pending'
           OR (e.state = 'abandoned' AND EXISTS (SELECT 1 FROM calendar_wall_writes w WHERE w.google_id = e.google_id AND w.op = 'add'))
        ORDER BY e.state = 'abandoned', e.google_id`,
    )
    .all();
  const pending = rows
    .filter(({ state }) => state === 'pending')
    .sort((a, b) => (pendingAsked.get(a.google_id) ?? 0) - (pendingAsked.get(b.google_id) ?? 0) || a.google_id.localeCompare(b.google_id));
  const abandoned = rows
    .filter(({ google_id, state }) => state === 'abandoned' && at - (abandonedAsked.get(google_id) ?? -Infinity) >= ABANDONED_EVERY_MS)
    .sort((a, b) => (abandonedAsked.get(a.google_id) ?? -Infinity) - (abandonedAsked.get(b.google_id) ?? -Infinity) || a.google_id.localeCompare(b.google_id));
  const ids = [...pending, ...abandoned].slice(0, PER_TICK);
  for (const { google_id, state } of ids) {
    if (state === 'pending') pendingAsked.set(google_id, ++pendingTick);
    else abandonedAsked.set(google_id, at);
    await settleOne(db, google_id);
  }
}

/** The two in-process tries after a "not sure". A failure is logged by kind only, never with an event's words. */
export function scheduleSettle(db: DB, id: string): void {
  for (const delay of delays) {
    const timer = setTimeout(() => {
      settleOne(db, id).catch(() => console.error('The Calendar · wall settle: failed'));
    }, delay);
    (timer as unknown as { unref?: () => void }).unref?.();
  }
}

/** Tests only: when the in-process tries run (none, to keep a test's clock its own). */
export function setSettleDelays(next: readonly number[]): void {
  delays = next;
  misses.clear();
  firstTried.clear();
  abandonedAsked.clear();
  pendingAsked.clear();
  pendingTick = 0;
  editAsked.clear();
  editTick = 0;
}
