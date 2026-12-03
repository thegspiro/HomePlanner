/**
 * Burrow Koin on the kitchen wall (run ISA wall-kit F9, release
 * G3: ISC-79, ISC-80, ISC-87, ISC-88, ISC-136, ISC-137, ISC-152).
 *
 * Two reads, nothing written:
 * - `koinBoardOf`: what the wall's login-free board carries for one child: her
 *   balance, how many requests wait, and her newest row only when it is an earn
 *   (so the wall can draw the coins arriving). Never a reason, a hand entry's
 *   words, an item's name or anyone's history. Null for a child who does not earn.
 * - `koinStory`: her own Koin page behind her PIN: her balance, this week's
 *   earning and spending, her rows a page at a time newest first, and, when the
 *   newest take-back left her owing or gave a request back, what happened.
 */
import type { DB } from '../../db.ts';
import { namePeople } from '../../lib/guests.ts';
import { dayOf, shiftDay } from '../calendar/time.ts';
import { family } from './model.ts';
import { earnsKoin } from './koin-pay.ts';
import { balanceOf, type KoinKind } from './koin.ts';

/** The board's Burrow Koin for one child: the shape of `TasksKoinBoard` in client/src/api.ts. */
export type KoinBoard = { balance: number; waiting: number; newest: { seq: number; kind: 'earn'; amount: number } | null };

/** Her requests no parent has answered yet. */
function waitingOf(db: DB, user: string): number {
  return db.query<{ n: number }, [string]>(
    `SELECT COUNT(*) AS n FROM tasks_koin h WHERE h.kind = 'hold' AND h.user_id = ?
       AND NOT EXISTS (SELECT 1 FROM tasks_koin d WHERE d.decides = h.seq)`,
  ).get(user)!.n;
}

/** What the login-free board carries for her (ISC-152): see the file's head. */
export function koinBoardOf(db: DB, user: string): KoinBoard | null {
  if (!earnsKoin(db, user)) return null;
  const newest = db.query<{ seq: number; kind: KoinKind; amount: number }, [string]>(
    'SELECT seq, kind, amount FROM tasks_koin WHERE user_id = ? ORDER BY seq DESC LIMIT 1',
  ).get(user);
  return { balance: balanceOf(db, user), waiting: waitingOf(db, user), newest: newest?.kind === 'earn' ? { seq: newest.seq, kind: 'earn', amount: newest.amount } : null };
}

/** The most rows one page of her story shows: the wall never scrolls (the approved mockup, beats-7 history). */
export const KOIN_STORY_PAGE = 6;

/** One row of her story, in what she may read: a hand entry's reason is hers to read, and nobody else's row is here. */
export type KoinStoryRow = {
  seq: number;
  kind: KoinKind;
  amount: number;
  at: string;
  /** The family day the row was written. */
  day: string;
  /** An earn or a take-back: the task's name and picture key. */
  task_name: string | null;
  task_picture: string | null;
  /** A take-back a parent made by sending the task back (otherwise she unticked it). */
  sent_back: boolean;
  /** Who did it, as she calls them, when it was not herself. */
  by: string | null;
  /** A give or a take: the reason she reads. A refund: 'refused' or 'released'. */
  reason: string | null;
  /** A request, and a yes or a no to it: the item's name. */
  item_name: string | null;
  /** A request given back by a take-back (ISC-136): the task whose take-back gave it back. */
  because_task: string | null;
};

/** The newest take-back, when it left her owing or gave a request back (ISC-88, ISC-136). */
export type KoinNotice = { task_name: string | null; amount: number; by: string | null; sent_back: boolean; owes: number; released: string[] };

export type KoinStory = {
  user_id: string;
  balance: number;
  waiting: number;
  /** Since Monday: earned from tasks, given by hand, spent in the shop (net of anything given back), taken back. */
  week: { since: string; earned: number; given: number; spent: number; taken: number };
  notice: KoinNotice | null;
  rows: KoinStoryRow[];
  /** Whether a page older than this one exists. */
  older: boolean;
};

type Raw = { seq: number; kind: KoinKind; amount: number; at: string; by_person: string; reason: string | null; decides: number | null; task_name: string | null; task_picture: string | null; event_kind: string | null; item_name: string | null };

/** The Monday on or before `day` (family days are YYYY-MM-DD). */
function mondayOf(day: string): string {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return shiftDay(day, -((weekday + 6) % 7));
}

/**
 * Her Koin page, `before` a row number for an older page (ISC-87). Only her own rows are read: the
 * caller decides whose page it is (her PIN at the wall pins it to her).
 */
export function koinStory(db: DB, user: string, before: number | null, at = Date.now()): KoinStory {
  const names = new Map(namePeople(db, family(db), user).map((p) => [p.id, p.name]));
  const select = `SELECT k.seq, k.kind, k.amount, k.at, k.by_person, k.reason, k.decides, t.name AS task_name, t.picture AS task_picture, e.kind AS event_kind,
      COALESCE(k.item_name, h.item_name) AS item_name
    FROM tasks_koin k LEFT JOIN tasks_tasks t ON t.id = k.task_id LEFT JOIN tasks_events e ON e.seq = k.event_seq
    LEFT JOIN tasks_koin h ON h.seq = k.decides WHERE k.user_id = ?`;
  const page = db.query<Raw, [string, number, number]>(`${select} AND k.seq < ? ORDER BY k.seq DESC LIMIT ?`)
    .all(user, before ?? Number.MAX_SAFE_INTEGER, KOIN_STORY_PAGE + 1);
  /** The newest take-back before a row: what gave a released request back. */
  const takeBackBefore = (seq: number) => db.query<{ task_name: string | null; by_person: string; event_kind: string | null }, [string, number]>(
    `SELECT t.name AS task_name, k.by_person, e.kind AS event_kind FROM tasks_koin k LEFT JOIN tasks_tasks t ON t.id = k.task_id
       LEFT JOIN tasks_events e ON e.seq = k.event_seq WHERE k.user_id = ? AND k.kind = 'take_back' AND k.seq < ? ORDER BY k.seq DESC LIMIT 1`,
  ).get(user, seq);
  const by = (person: string) => (person === user ? null : names.get(person) ?? null);
  const rows = page.slice(0, KOIN_STORY_PAGE).map((r): KoinStoryRow => ({
    seq: r.seq, kind: r.kind, amount: r.amount, at: r.at, day: dayOf(Date.parse(r.at)),
    task_name: r.task_name, task_picture: r.task_picture, sent_back: r.event_kind === 'send_back', by: by(r.by_person),
    reason: r.kind === 'give' || r.kind === 'take' || r.kind === 'refund' ? r.reason : null,
    item_name: r.kind === 'hold' || r.kind === 'refund' || r.kind === 'spend' ? r.item_name : null,
    because_task: r.kind === 'refund' && r.reason === 'released' ? takeBackBefore(r.seq)?.task_name ?? null : null,
  }));
  const balance = balanceOf(db, user);
  // The newest take-back, and the requests given back right after it.
  const back = db.query<{ seq: number; amount: number; by_person: string; at: string; task_name: string | null; event_kind: string | null }, [string]>(
    `SELECT k.seq, k.amount, k.by_person, k.at, t.name AS task_name, e.kind AS event_kind FROM tasks_koin k LEFT JOIN tasks_tasks t ON t.id = k.task_id
       LEFT JOIN tasks_events e ON e.seq = k.event_seq WHERE k.user_id = ? AND k.kind = 'take_back' ORDER BY k.seq DESC LIMIT 1`,
  ).get(user);
  let notice: KoinNotice | null = null;
  if (back) {
    // What it gave back is news only while that take-back and its refunds are her newest rows, or on
    // its own family day; "you owe" stays for as long as she owes (the wall review's fix 2).
    const after = db.query<{ n: number }, [string, number]>(
      "SELECT COUNT(*) AS n FROM tasks_koin WHERE user_id = ? AND seq > ? AND NOT (kind = 'refund' AND reason = 'released')",
    ).get(user, back.seq)!.n;
    const news = after === 0 || dayOf(Date.parse(back.at)) === dayOf(at);
    const released = !news ? [] : db.query<{ item_name: string }, [string, number, number]>(
      `SELECT h.item_name FROM tasks_koin k JOIN tasks_koin h ON h.seq = k.decides WHERE k.user_id = ? AND k.kind = 'refund' AND k.reason = 'released'
         AND k.seq > ? AND NOT EXISTS (SELECT 1 FROM tasks_koin n WHERE n.user_id = k.user_id AND n.seq > ? AND n.seq < k.seq AND n.kind <> 'refund') ORDER BY k.seq`,
    ).all(user, back.seq, back.seq).map((r) => r.item_name);
    if (balance < 0 || released.length)
      notice = { task_name: back.task_name, amount: -back.amount, by: by(back.by_person), sent_back: back.event_kind === 'send_back', owes: balance < 0 ? -balance : 0, released };
  }
  const since = mondayOf(dayOf(at));
  const week = { since, earned: 0, given: 0, spent: 0, taken: 0 };
  for (const r of db.query<{ kind: KoinKind; amount: number; at: string; hold_at: string | null }, [string]>(
    'SELECT k.kind, k.amount, k.at, h.at AS hold_at FROM tasks_koin k LEFT JOIN tasks_koin h ON h.seq = k.decides WHERE k.user_id = ?',
  ).all(user)) {
    if (dayOf(Date.parse(r.at)) < since) continue;
    if (r.kind === 'earn') week.earned += r.amount;
    else if (r.kind === 'give') week.given += r.amount;
    else if (r.kind === 'hold') week.spent += r.amount;
    else if (r.kind === 'refund') {
      if (r.hold_at && dayOf(Date.parse(r.hold_at)) >= since) week.spent += r.amount;
    }
    else if (r.kind === 'take_back' || r.kind === 'take') week.taken += r.amount;
  }
  return { user_id: user, balance, waiting: waitingOf(db, user), week, notice, rows, older: page.length > KOIN_STORY_PAGE };
}
