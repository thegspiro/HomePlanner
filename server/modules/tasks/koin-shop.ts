/**
 * Burrow Koin's shop (run ISA wall-kit F9, release G4: ISC-81,
 * ISC-82, ISC-83, ISC-84, ISC-122, ISC-126, ISC-140).
 *
 * - The price list: items a parent keeps on a phone, a name, a picture key and a
 *   whole price. Nothing is preset. An item is taken out of the shop, never
 *   deleted, because a request names it.
 * - A request (`askForItem`): asked at the wall behind her own PIN. It holds the
 *   price at once as a `hold` row, so what waits never holds more than she has
 *   (ISC-122): a request for more than she has is not made (ISC-84), and at most
 *   three wait at once (ISC-126). The table refuses both again whatever the code
 *   does (koin-schema.sql). A retry with the same key answers the first request.
 * - An answer (`answerRequest`): a parent's yes (`spend`, 0) or no (`refund` of
 *   the whole price, 'refused'), one tap on a phone. The first answer stands; a
 *   second, from the same parent or the other, is told who answered and how
 *   (ISC-140). The table's unique answer per request decides a race.
 *
 * Every write runs inside its caller's immediate transaction.
 */
import type { DB } from '../../db.ts';
import { badRequest, HttpError, notFound } from '../../lib/http.ts';
import { rid, now } from '../../lib/ids.ts';
import { nameFor, namePeople } from '../../lib/guests.ts';
import { dayOf } from '../calendar/time.ts';
import { isShopPicture, SHOP_MOST_PRICE, SHOP_MOST_WAITING } from '../../../shared/koin-shop.ts';
import { family } from './model.ts';
import { addKoinRow, balanceOf, type KoinVia } from './koin.ts';

export type ShopItem = { id: string; name: string; picture: string; price: number };
type ItemRow = ShopItem & { archived_at: string | null };

/** The shop as the girls see it: every item still in it, cheapest first. */
export function shopItems(db: DB): ShopItem[] {
  return db.query<ShopItem, []>('SELECT id, name, picture, price FROM tasks_koin_items WHERE archived_at IS NULL ORDER BY price, name, id').all();
}

function itemRow(db: DB, id: string): ItemRow | null {
  return db.query<ItemRow, [string]>('SELECT id, name, picture, price, archived_at FROM tasks_koin_items WHERE id = ?').get(id) ?? null;
}

/** A parent's item, checked: a name of 1 to 60 letters, a picture from the painted set, a whole price 1 to 10,000. */
export function itemFields(b: Record<string, unknown>, partial: boolean): Partial<Omit<ShopItem, 'id'>> {
  const allowed = ['name', 'picture', 'price'];
  if (Object.keys(b).some((k) => !allowed.includes(k)) || (!partial && allowed.some((k) => !(k in b))) || (partial && !Object.keys(b).length))
    throw badRequest(partial ? 'change the name, the picture or the price' : 'send a name, a picture and a price');
  const out: Partial<Omit<ShopItem, 'id'>> = {};
  if ('name' in b) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 60) throw badRequest('a name of up to 60 letters');
    out.name = b.name.trim();
  }
  if ('picture' in b) {
    if (!isShopPicture(b.picture)) throw badRequest('choose a picture from the painted set');
    out.picture = b.picture;
  }
  if ('price' in b) {
    if (typeof b.price !== 'number' || !Number.isInteger(b.price) || b.price < 1 || b.price > SHOP_MOST_PRICE) throw badRequest(`a whole price from 1 to ${SHOP_MOST_PRICE}`);
    out.price = b.price;
  }
  return out;
}

export function addItem(db: DB, fields: Omit<ShopItem, 'id'>): ShopItem {
  const id = rid('item'), at = now();
  db.query('INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES (?,?,?,?,NULL,?,?)').run(id, fields.name, fields.picture, fields.price, at, at);
  return { id, ...fields };
}

export function changeItem(db: DB, id: string, fields: Partial<Omit<ShopItem, 'id'>>): ShopItem {
  const old = itemRow(db, id);
  if (!old || old.archived_at) throw notFound('that is not in the shop');
  const next = { ...old, ...fields };
  db.query('UPDATE tasks_koin_items SET name = ?, picture = ?, price = ?, updated_at = ? WHERE id = ?').run(next.name, next.picture, next.price, now(), id);
  return { id, name: next.name, picture: next.picture, price: next.price };
}

/** Out of the shop: kept, because a request names it; a request already waiting for it can still be answered. */
export function takeOutItem(db: DB, id: string): void {
  const old = itemRow(db, id);
  if (!old) throw notFound('that is not in the shop');
  if (!old.archived_at) db.query('UPDATE tasks_koin_items SET archived_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
}

type Hold = { seq: number; user_id: string; amount: number; item_id: string; item_name: string; at: string };
type Answer = { kind: 'spend' | 'refund'; reason: string | null; by_person: string; at: string };

function waitingHolds(db: DB, user: string | null): Hold[] {
  return db.query<Hold, string[]>(
    `SELECT h.seq, h.user_id, h.amount, h.item_id, h.item_name, h.at FROM tasks_koin h WHERE h.kind = 'hold'${user ? ' AND h.user_id = ?' : ''}
       AND NOT EXISTS (SELECT 1 FROM tasks_koin d WHERE d.decides = h.seq) ORDER BY h.seq`,
  ).all(...(user ? [user] : []));
}

/** How a request was answered: yes, no, or given back by a take-back (ISC-136). */
export type Outcome = 'yes' | 'no' | 'released';
const outcomeOf = (answer: Pick<Answer, 'kind' | 'reason'>): Outcome => (answer.kind === 'spend' ? 'yes' : answer.reason === 'released' ? 'released' : 'no');

function answerOf(db: DB, hold: number): Answer | null {
  return db.query<Answer, [number]>("SELECT kind, reason, by_person, at FROM tasks_koin WHERE decides = ? AND kind IN ('spend','refund')").get(hold) ?? null;
}

export type ShopWait = { seq: number; item_id: string; item_name: string; price: number; at: string };
export type ShopAnswered = { seq: number; item_name: string; price: number; outcome: Outcome; by: string | null; at: string };
export type WallShop = {
  user_id: string;
  balance: number;
  /** Her requests no parent has answered, oldest first; each holds its price already. */
  waiting: ShopWait[];
  /** Her requests answered in the last seven days, newest first, at most six. */
  answered: ShopAnswered[];
  most_waiting: number;
  /** Each item: whether she can ask for it now, how many more she needs, and whether she has asked already. */
  items: (ShopItem & { can: boolean; more: number; asked: boolean })[];
};

/** Her shop at the wall (ISC-82, ISC-83): what she can get, in her own numbers, and her requests with their answers. */
export function wallShop(db: DB, user: string, at = Date.now()): WallShop {
  const names = new Map(namePeople(db, family(db), user).map((p) => [p.id, p.name]));
  const balance = balanceOf(db, user), waiting = waitingHolds(db, user);
  const since = new Date(at - 7 * 86_400_000).toISOString();
  const answered = db.query<Hold & Answer & { answer_at: string }, [string, string]>(
    `SELECT h.seq, h.user_id, h.amount, h.item_id, h.item_name, h.at, d.kind, d.reason, d.by_person, d.at AS answer_at
       FROM tasks_koin h JOIN tasks_koin d ON d.decides = h.seq WHERE h.kind = 'hold' AND h.user_id = ? AND d.at >= ? ORDER BY d.seq DESC LIMIT 6`,
  ).all(user, since).map((r): ShopAnswered => ({ seq: r.seq, item_name: r.item_name, price: -r.amount, outcome: outcomeOf(r), by: r.by_person === user ? null : names.get(r.by_person) ?? null, at: r.answer_at }));
  const full = waiting.length >= SHOP_MOST_WAITING;
  return {
    user_id: user, balance, most_waiting: SHOP_MOST_WAITING, answered,
    waiting: waiting.map((h) => ({ seq: h.seq, item_id: h.item_id, item_name: h.item_name, price: -h.amount, at: h.at })),
    items: shopItems(db).map((item) => ({ ...item, can: !full && balance >= item.price, more: Math.max(0, item.price - balance), asked: waiting.some((h) => h.item_id === item.id) })),
  };
}

export type AskAnswer =
  | { state: 'asked'; seq: number; balance: number }
  | { state: 'already'; seq: number; balance: number }
  | { state: 'cannot_afford'; balance: number; more: number }
  | { state: 'three_waiting'; balance: number }
  | { state: 'not_in_shop'; balance: number }
  | { state: 'price_changed'; balance: number; price: number }
  | { state: 'name_changed'; balance: number; name: string };

/**
 * She asks for an item (see the file's head), carrying `price`, the price her shop showed her, and
 * `name`, the name it showed: when either is not the item's now, nothing is held and she is told it
 * changed. Only her own PIN asks.
 */
export function askForItem(db: DB, r: { user: string; item_id: string; key: string; price: number; name?: string; actor: string; via?: KoinVia }): AskAnswer {
  const earlier = db.query<{ seq: number; user_id: string; kind: string; item_id: string | null }, [string]>('SELECT seq, user_id, kind, item_id FROM tasks_koin WHERE request_key = ?').get(r.key);
  if (earlier) {
    if (earlier.user_id !== r.user || earlier.kind !== 'hold' || earlier.item_id !== r.item_id) throw new HttpError(409, 'that request was already sent for something else', 'key_reused');
    return { state: 'already', seq: earlier.seq, balance: balanceOf(db, r.user) };
  }
  const item = itemRow(db, r.item_id), balance = balanceOf(db, r.user);
  if (!item || item.archived_at) return { state: 'not_in_shop', balance };
  // A parent changed the price or name after she looked: nothing is held at a price or name she did not read.
  if (item.price !== r.price) return { state: 'price_changed', balance, price: item.price };
  if (r.name !== undefined && item.name !== r.name) return { state: 'name_changed', balance, name: item.name };
  if (waitingHolds(db, r.user).length >= SHOP_MOST_WAITING) return { state: 'three_waiting', balance };
  if (balance < item.price) return { state: 'cannot_afford', balance, more: item.price - balance };
  try {
    const seq = addKoinRow(db, { user_id: r.user, kind: 'hold', amount: -item.price, item_id: item.id, item_name: item.name, request_key: r.key, by_person: r.user, actor: r.actor, via: r.via ?? 'wall' });
    return { state: 'asked', seq, balance: balanceOf(db, r.user) };
  } catch (error) {
    // The table's own guards, if anything above was wrong: never a debt, never a fourth.
    const message = error instanceof Error ? error.message : '';
    if (message.includes('below zero')) return { state: 'cannot_afford', balance, more: Math.max(1, item.price - balance) };
    if (message.includes('three requests')) return { state: 'three_waiting', balance };
    throw error;
  }
}

export type AnswerResult = { state: 'done'; outcome: Outcome; user_id: string } | { state: 'already'; outcome: Outcome; by: string | null; user_id: string };

/** A parent's yes or no to one request (see the file's head). `by` is that parent; the phone gate has already run. */
export function answerRequest(db: DB, seq: number, yes: boolean, r: { by: string; actor: string }): AnswerResult {
  const hold = db.query<Hold, [number]>("SELECT seq, user_id, amount, item_id, item_name, at FROM tasks_koin WHERE seq = ? AND kind = 'hold'").get(seq);
  if (!hold) throw notFound('no such request');
  const already = (): AnswerResult => {
    const answer = answerOf(db, seq)!;
    // guests: filtered by helper: the name of the parent who answered first goes through nameFor for the parent answering now
    const first = db.query<{ name: string }, [string]>('SELECT name FROM users WHERE id = ?').get(answer.by_person)?.name;
    return { state: 'already', outcome: outcomeOf(answer), by: first === undefined ? null : nameFor(db, answer.by_person, first, r.by), user_id: hold.user_id };
  };
  if (answerOf(db, seq)) return already();
  try {
    if (yes) addKoinRow(db, { user_id: hold.user_id, kind: 'spend', amount: 0, decides: seq, by_person: r.by, actor: r.actor, via: 'phone' });
    else addKoinRow(db, { user_id: hold.user_id, kind: 'refund', amount: -hold.amount, decides: seq, reason: 'refused', by_person: r.by, actor: r.actor, via: 'phone' });
  } catch (error) {
    // Two answers at one moment: the table keeps the first, and this one is told it.
    if (error instanceof Error && error.message.includes('never replaced') && answerOf(db, seq)) return already();
    throw error;
  }
  return { state: 'done', outcome: yes ? 'yes' : 'no', user_id: hold.user_id };
}

export type ParentAsk = { seq: number; user_id: string; name: string; item_name: string; price: number; at: string; balance: number };
export type ParentAnswered = { seq: number; user_id: string; name: string; item_name: string; price: number; outcome: Outcome; by: string | null; at: string };

export type RedeemAnswer = Exclude<AskAnswer, { state: 'asked' }> | { state: 'redeemed'; seq: number; balance: number };

/**
 * An adult spends their own Koin in one tap on a phone (the kids switch off): the same request and the
 * same yes a kid's shop writes, together in the caller's transaction, so neither stands alone. A retry
 * with the same key answers the first and never spends twice.
 */
export function redeemItem(db: DB, r: { user: string; item_id: string; key: string; price: number; name?: string; actor: string }): RedeemAnswer {
  if (!db.inTransaction) throw new Error('a redeem writes its two rows in one transaction');
  const asked = askForItem(db, { ...r, via: 'phone' });
  if (asked.state !== 'asked') return asked;
  answerRequest(db, asked.seq, true, { by: r.user, actor: r.actor });
  return { state: 'redeemed', seq: asked.seq, balance: asked.balance };
}

/** Whose request this is; a number that names no request is not found. */
export function requestOwner(db: DB, seq: number): string {
  const hold = db.query<{ user_id: string }, [number]>("SELECT user_id FROM tasks_koin WHERE seq = ? AND kind = 'hold'").get(seq);
  if (!hold) throw notFound('no such request');
  return hold.user_id;
}

/** The parents' Asks page: every request waiting, and those answered on the family's today; only `own`'s when given. */
export function parentAsks(db: DB, at = Date.now(), own: string | null = null): { waiting: ParentAsk[]; answered_today: ParentAnswered[] } {
  // guests: Keeper-only route: the parents' Asks page, read only by a parent or that parent's own agent (koinReader)
  const names = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
  const today = dayOf(at);
  const sinceIso = new Date(at - 36 * 3600_000).toISOString();
  const answered = db.query<Hold & Answer & { answer_at: string }, [string]>(
    `SELECT h.seq, h.user_id, h.amount, h.item_id, h.item_name, h.at, d.kind, d.reason, d.by_person, d.at AS answer_at
       FROM tasks_koin h JOIN tasks_koin d ON d.decides = h.seq WHERE h.kind = 'hold' AND d.at >= ? ORDER BY d.seq DESC`,
  ).all(sinceIso).filter((r) => dayOf(Date.parse(r.answer_at)) === today && (own === null || r.user_id === own));
  return {
    waiting: waitingHolds(db, own).map((h) => ({ seq: h.seq, user_id: h.user_id, name: names.get(h.user_id) ?? '', item_name: h.item_name, price: -h.amount, at: h.at, balance: balanceOf(db, h.user_id) })),
    answered_today: answered.map((r) => ({ seq: r.seq, user_id: r.user_id, name: names.get(r.user_id) ?? '', item_name: r.item_name, price: -r.amount, outcome: outcomeOf(r), by: names.get(r.by_person) ?? null, at: r.answer_at })),
  };
}
