/**
 * BURROW KOIN, the ledger (run ISA wall-kit F9).
 *
 * A ledger in the Burrow's database: never a token, a wallet or money, and no
 * code here reaches the network. A child's balance is the sum of her rows; no
 * stored number exists that a row could disagree with (ISC-78).
 *
 * Earning rides the tick. `settleKoin` runs inside `mark()`, in the same
 * immediate transaction as the tick's event row, so the Koin and the tick
 * commit or roll back together (ISC-77):
 * - this tick made the occurrence done and nothing is net-earned for it: an `earn` of
 *   what `partsKoin` says a tick of that part pays, the same question her list
 *   asks to say what the row pays (ISC-121: the version the tick used, so a later
 *   change of pay changes only later ticks; ISC-149: the task's room this day),
 *   or nothing when it says nothing;
 * - it is not done now and something is net-earned for it: a `take_back` of
 *   exactly that earn row, then her newest waiting requests are given back
 *   while she is below zero (ISC-136);
 * - anything else writes nothing. A pardon never calls here (ISC-138).
 */
import type { DB } from '../../db.ts';
import type { Ctx } from '../../module.ts';
import { getUser } from '../../actor.ts';
import { kidsOff, partaker } from '../../lib/kids.ts';
import { forbidden } from '../../lib/http.ts';
import { now } from '../../lib/ids.ts';
import { eventsFor, folded, taskParts, type Part, type Task } from './model.ts';
import { occurrenceKoin, partsKoin } from './koin-pay.ts';

export type KoinVia = 'wall' | 'phone' | 'agent';
export type KoinKind = 'earn' | 'take_back' | 'give' | 'take' | 'hold' | 'refund' | 'spend';
export const KOIN_KINDS: readonly KoinKind[] = ['earn', 'take_back', 'give', 'take', 'hold', 'refund', 'spend'];

/** Where a Koin row came from, decided in this one place: an agent token, the kitchen wall, or a signed-in app. */
export function koinVia(ctx: Pick<Ctx, 'actor' | 'req'>): KoinVia {
  if (ctx.actor.kind === 'agent') return 'agent';
  if (new URL(ctx.req.url).pathname.startsWith('/api/panel/') || ctx.req.headers.has('x-burrow-wall-session')) return 'wall';
  return 'phone';
}

/**
 * The gate on every Koin write a parent makes by hand (ISC-89, ISC-135): a
 * parent signed in on a phone, right now, as herself. Refused: an agent token
 * of any scope (Pat's included), anyone not signed in, a parent viewing as
 * someone else, anything arriving through the wall (its address, or a wall
 * session header), and anyone whose live role is not a parent. One tap: no
 * other step is asked for.
 */
export function phoneParent(ctx: Pick<Ctx, 'actor' | 'req' | 'db'>): string {
  if (ctx.actor.kind !== 'user') throw forbidden('Burrow Koin is set by a parent signed in on a phone');
  if (ctx.actor.via) throw forbidden('stop viewing as someone else first');
  if (koinVia(ctx) !== 'phone') throw forbidden('Burrow Koin is set by a parent signed in on a phone');
  const live = getUser(ctx.db, ctx.actor.user.id);
  if (!live || live.disabled_at || live.role !== 'admin') throw forbidden('that one is for grown-ups');
  return live.id;
}

/**
 * The gate on spending one's own Koin (the kids switch off): the person themselves, signed in on a
 * phone, right now. Refused as `phoneParent` refuses: an agent of any scope, anyone viewing as someone
 * else, the wall, a guest. With kids on nobody passes: a parent answers every request, as always.
 */
export function phoneSelf(ctx: Pick<Ctx, 'actor' | 'req' | 'db'>): string {
  if (ctx.actor.kind !== 'user' || koinVia(ctx) !== 'phone') throw forbidden('Koin are spent by the person who has them, signed in on a phone');
  if (ctx.actor.via) throw forbidden('stop viewing as someone else first');
  if (!kidsOff(ctx.db)) throw forbidden('a parent answers what the kids ask for');
  if (!partaker(ctx.db, ctx.actor.user.id)) throw forbidden('only the household has Koin');
  return ctx.actor.user.id;
}

/** Her balance: the sum of her rows, read fresh every time. */
export function balanceOf(db: DB, user: string): number {
  return db.query<{ n: number }, [string]>('SELECT COALESCE(SUM(amount), 0) AS n FROM tasks_koin WHERE user_id = ?').get(user)!.n;
}

type Row = { user_id: string; kind: KoinKind; amount: number; task_id?: string | null; day?: string | null; part?: Part | null; round?: number | null; event_seq?: number | null; item_id?: string | null; item_name?: string | null; decides?: number | null; reason?: string | null; request_key?: string | null; by_person: string; actor: string; via: KoinVia };

/** The one writer of ledger rows outside the restore. */
export function addKoinRow(db: DB, row: Row): number {
  return Number(db.query(`INSERT INTO tasks_koin(user_id,kind,amount,task_id,day,part,round,event_seq,item_id,item_name,request_key,decides,reason,by_person,actor,via,at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.user_id, row.kind, row.amount, row.task_id ?? null, row.day ?? null, row.part ?? null, row.round ?? null, row.event_seq ?? null,
    row.item_id ?? null, row.item_name ?? null, row.request_key ?? null, row.decides ?? null, row.reason ?? null, row.by_person, row.actor, row.via, now(),
  ).lastInsertRowid);
}

export type Settle = { task: Task; user: string; day: string; part: Part; eventSeq: number; by: string; actor: string; via: KoinVia };

/** Net-earned for this task, girl and day, in any part: what a send-back may reach even after the parts changed. */
export function paidNet(db: DB, task: string, user: string, day: string, part: Part): number {
  return occurrenceKoin(db, task, user, day, part).net;
}

/** Settle one tick, step or send-back: see the file's head. Must run inside the tick's transaction. */
export function settleKoin(db: DB, s: Settle): void {
  // The earn and its tick commit or roll back together, so settling outside a transaction is a bug.
  if (!db.inTransaction) throw new Error('Burrow Koin is settled only inside the tick\'s own transaction');
  const events = eventsFor(db, s.task, s.user, s.day, s.part);
  const done = folded(s.task, events).done;
  // Only the tick that makes it done earns: a tick of something already done writes nothing, even
  // when it was done unpaid (ticked before she was switched on), as her list's done row says.
  const doneBefore = folded(s.task, events.filter((e) => e.seq !== s.eventSeq)).done;
  const { net, takeBacks } = occurrenceKoin(db, s.task.id, s.user, s.day, s.part);
  const at = { task_id: s.task.id, day: s.day, part: s.part, round: takeBacks, event_seq: s.eventSeq, by_person: s.by, actor: s.actor, via: s.via, user_id: s.user };
  if (done && !doneBefore && net === 0) {
    // The ledger is read, never the tick's own event, so this is the answer her list gave before the tick.
    const doneNow = (part: Part) => folded(s.task, eventsFor(db, s.task, s.user, s.day, part)).done;
    const pay = partsKoin(db, s.task, taskParts(s.task), s.user, s.day, doneNow).get(s.part)?.pays ?? null;
    if (pay === null) return;
    addKoinRow(db, { ...at, kind: 'earn', amount: pay });
  } else if (!done && net > 0) {
    addKoinRow(db, { ...at, kind: 'take_back', amount: -net });
    releaseHolds(db, s.user, { by_person: s.by, actor: s.actor, via: s.via });
  }
}

/** While she is below zero, her newest waiting request is given back, one at a time (ISC-136). */
function releaseHolds(db: DB, user: string, who: Pick<Row, 'by_person' | 'actor' | 'via'>): void {
  for (;;) {
    if (balanceOf(db, user) >= 0) return;
    const hold = db.query<{ seq: number; amount: number }, [string]>(
      `SELECT h.seq, h.amount FROM tasks_koin h WHERE h.kind = 'hold' AND h.user_id = ?
         AND NOT EXISTS (SELECT 1 FROM tasks_koin d WHERE d.decides = h.seq) ORDER BY h.seq DESC LIMIT 1`,
    ).get(user);
    if (!hold) return;
    addKoinRow(db, { user_id: user, kind: 'refund', amount: -hold.amount, decides: hold.seq, reason: 'released', ...who });
  }
}

export type KoinEntry = { seq: number; kind: KoinKind; amount: number; at: string; day: string | null; task_name: string | null; reason: string | null };

/** Her newest rows, newest first, in words a parent reads (a hand entry's reason; an earn's task name). */
export function historyOf(db: DB, user: string, limit = 20): KoinEntry[] {
  return db.query<KoinEntry, [string, number]>(
    `SELECT k.seq, k.kind, k.amount, k.at, k.day, t.name AS task_name, CASE WHEN k.kind IN ('give','take') THEN k.reason END AS reason
       FROM tasks_koin k LEFT JOIN tasks_tasks t ON t.id = k.task_id WHERE k.user_id = ? ORDER BY k.seq DESC LIMIT ?`,
  ).all(user, limit);
}
