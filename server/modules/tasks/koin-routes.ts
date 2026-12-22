/**
 * BURROW KOIN's phone routes (run ISA wall-kit F9: ISC-76, ISC-85,
 * ISC-89, ISC-135, ISC-139). Two locks keep them off the kitchen wall:
 *
 * 1. They are exported beside the Tasks module's `routes` but are not in that
 *    list, and the wall's proxy (`panelApi` in index.ts) looks only there, so
 *    every one of them answers 404 through `/api/panel`.
 * 2. Every write starts with `phoneParent` (koin.ts): a parent signed in on a
 *    phone, as herself, right now. No agent token gets through, whatever its
 *    scopes, Pat's included.
 *
 * The one read, `GET /koin/family`, is the parents' page: a signed-in parent or
 * a parent's own agent holding tasks:keeper may read it; nobody else.
 *
 * Every write calls `audit(` in its own handler; the row carries the girl, the
 * amount, the row's number and the result, never a reason, a balance or a key.
 */
import type { BurrowModule, Ctx } from '../../module.ts';
import type { DB } from '../../db.ts';
import { audit } from '../../audit.ts';
import { actorRef, getUser, keeperPerson } from '../../actor.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../lib/http.ts';
import { kidsOff, partaker, takesPart } from '../../lib/kids.ts';
import { isProvidedHabit } from '../../daily-habits.ts';
import { ruleSignature } from '../../../shared/tasks-words.ts';
import { family, objectBody, person, saveTask, taskById, taskParts, tasksIn, type Task } from './model.ts';
import { addKoinRow, balanceOf, historyOf, koinVia, phoneParent, phoneSelf } from './koin.ts';
import { earnsKoin, payOf, validPay } from './koin-pay.ts';
import { addItem, answerRequest, changeItem, itemFields, parentAsks, redeemItem, requestOwner, shopItems, takeOutItem, wallShop, type ShopItem } from './koin-shop.ts';

/** The most a parent gives or takes in one hand entry. */
export const KOIN_MOST_BY_HAND = 1000;

/** The parents' read: a signed-in parent, or a parent's agent holding tasks:keeper. Never the wall. */
function koinReader(ctx: Ctx): string {
  if (koinVia(ctx) === 'wall') throw forbidden('the wall does not read the parents\' Koin page');
  if (ctx.actor.kind === 'agent' && !ctx.actor.scopes.includes('tasks:keeper')) throw forbidden('this needs the tasks:keeper scope');
  const id = keeperPerson(ctx.db, ctx.actor), live = getUser(ctx.db, id);
  if (!live || live.disabled_at || live.role !== 'admin') throw forbidden('that one is for grown-ups');
  return id;
}

/** Someone who can have Koin, read live: only the kids, or with the kids switch off anyone but a guest. */
function girl(db: DB, id: unknown): string {
  const user = person(db, id);
  if (!partaker(db, user)) throw badRequest(kidsOff(db) ? 'only the household earns Koin' : 'only the kids earn Burrow Koin');
  return user;
}

function exactly(b: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(b).some((k) => !keys.includes(k)) || keys.some((k) => !(k in b))) throw badRequest(`send exactly ${keys.join(', ')}`);
}

/**
 * The parents' page: each girl in family order (never sorted by amount), and what each task pays.
 * With the kids switch off each adult finishes their own requests, so `reader` sees only theirs.
 */
export function koinFamily(db: DB, reader: string) {
  const girls = family(db).filter(takesPart(db));
  return {
    people: girls.map(({ id, name, glyph }) => ({ id, name, glyph, earns: earnsKoin(db, id), balance: balanceOf(db, id), history: historyOf(db, id) })),
    tasks: tasksIn(db).filter((t) => !t.archived_at && !isProvidedHabit(t.id)).map((t) => ({
      id: t.id, name: t.name, picture: t.picture, who: t.who, mode: t.mode, parts: taskParts(t), pays: payOf(t.worth),
      // An older export can hold a fraction or a number past 500; it pays nothing until set again.
      needs_setting: t.worth !== null && t.worth !== 0 && payOf(t.worth) === null,
    })),
    // The shop's price list and the girls' requests (release G4, ISC-81, ISC-83).
    shop: shopItems(db),
    asks: parentAsks(db, Date.now(), kidsOff(db) ? reader : null),
  };
}

/** A request's row number from the address. */
function requestSeq(raw: string | undefined): number {
  if (!raw || !/^[1-9][0-9]{0,15}$/.test(raw)) throw badRequest('a request is named by its number');
  return Number(raw);
}

/** A parent's yes or no, one tap (ISC-83, ISC-89, ISC-140): no body, nothing else to confirm. */
function answerRoute(yes: boolean): BurrowModule['routes'][number] {
  return { method: 'POST', path: `/koin/requests/:seq/${yes ? 'yes' : 'no'}`, scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const seq = requestSeq(ctx.params.seq);
    const b = objectBody(await ctx.body({ optional: true }));
    if (Object.keys(b).length) throw badRequest('a yes or a no takes nothing else');
    return ctx.db.transaction(() => {
      const by = phoneParent(ctx);
      // Kids off, everyone spends their own: one adult never answers another's request.
      if (kidsOff(ctx.db) && requestOwner(ctx.db, seq) !== by) throw forbidden('everyone finishes their own');
      const result = answerRequest(ctx.db, seq, yes, { by, actor: actorRef(ctx.actor) });
      audit(ctx.db, ctx.actor, `tasks.koin.${yes ? 'yes' : 'no'}`, String(seq), { for: result.user_id, seq, result: result.state === 'done' ? 'ok' : `already_${result.outcome}` });
      return result;
    }).immediate();
  } };
}

/** Finishing or putting back one's own set-aside request, one tap. Someone else's is not found. */
function ownRoute(yes: boolean): BurrowModule['routes'][number] {
  return { method: 'POST', path: `/koin/mine/:seq/${yes ? 'finish' : 'put-back'}`, scope: 'tasks:write', handler: async (ctx) => {
    phoneSelf(ctx);
    const seq = requestSeq(ctx.params.seq);
    if (Object.keys(objectBody(await ctx.body({ optional: true }))).length) throw badRequest('this takes nothing else');
    return ctx.db.transaction(() => {
      const user = phoneSelf(ctx);
      if (requestOwner(ctx.db, seq) !== user) throw notFound('no such request');
      const result = answerRequest(ctx.db, seq, yes, { by: user, actor: actorRef(ctx.actor) });
      audit(ctx.db, ctx.actor, `tasks.koin.${yes ? 'finish' : 'put_back'}`, String(seq), { for: user, seq, result: result.state === 'done' ? 'ok' : `already_${result.outcome}` });
      return { state: result.state, outcome: result.outcome, shop: wallShop(ctx.db, user) };
    }).immediate();
  } };
}

const HAND_KEYS = ['user_id', 'amount', 'reason', 'request_key'] as const;
type Hand = { user: string; amount: number; reason: string; key: string };
function handOf(b: Record<string, unknown>): Omit<Hand, 'user'> & { user_id: unknown } {
  exactly(b, HAND_KEYS);
  const { amount, reason, request_key } = b;
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > KOIN_MOST_BY_HAND)
    throw badRequest(`give or take a whole number of Koin, 1 to ${KOIN_MOST_BY_HAND}`);
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 140) throw badRequest('say why, in up to 140 characters');
  if (typeof request_key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(request_key)) throw badRequest('a hand entry carries its own key');
  return { user_id: b.user_id, amount, reason: reason.trim(), key: request_key };
}

export const koinRoutes: BurrowModule['routes'] = [
  { method: 'GET', path: '/koin/family', scope: 'tasks:read', admin: true, handler: (ctx) => koinFamily(ctx.db, koinReader(ctx)) },

  // What a task or a zone pays, in whole Koin (ISC-76). A new version of the task, so a tick
  // already made keeps what it paid and only later ticks pay the new amount (ISC-121).
  { method: 'PUT', path: '/koin/pay/:task_id', scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const b = objectBody(await ctx.body());
    exactly(b, ['koin']);
    if (!validPay(b.koin)) throw badRequest('what a task pays is a whole number of Koin from 0 to 500');
    return ctx.db.transaction(() => {
      phoneParent(ctx);
      if (isProvidedHabit(ctx.params.task_id)) throw new HttpError(409, 'this one ticks itself and pays nothing', 'ticks_itself');
      const task = taskById(ctx.db, ctx.params.task_id!);
      if (task.archived_at) throw badRequest('that task is archived');
      const worth = b.koin === 0 ? null : (b.koin as number | null), changed = task.worth !== worth;
      if (changed) saveTask(ctx.db, { ...task, worth });
      audit(ctx.db, ctx.actor, 'tasks.koin.pay', task.id, { koin: payOf(worth), changed });
      return { id: task.id, pays: payOf(worth) };
    }).immediate();
  } },

  // Who earns (ISC-139): a girl only, or with the kids switch off a Keeper too; a guest never does.
  { method: 'PUT', path: '/koin/people/:id', scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const b = objectBody(await ctx.body());
    exactly(b, ['earns']);
    if (typeof b.earns !== 'boolean') throw badRequest('earns is true or false');
    return ctx.db.transaction(() => {
      const by = phoneParent(ctx), user = girl(ctx.db, ctx.params.id);
      ctx.db.query('INSERT INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET earns=excluded.earns,set_by=excluded.set_by,set_at=excluded.set_at')
        .run(user, Number(b.earns), by, new Date().toISOString());
      audit(ctx.db, ctx.actor, 'tasks.koin.people', user, { for: user, earns: b.earns });
      return { id: user, earns: b.earns };
    }).immediate();
  } },

  // A parent gives or takes by hand, with a reason that is kept (ISC-85). A take never puts her
  // below zero; a retry with the same key returns the first answer and never writes a second row.
  { method: 'POST', path: '/koin/hand', scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const hand = handOf(objectBody(await ctx.body()));
    return ctx.db.transaction(() => {
      const by = phoneParent(ctx), user = girl(ctx.db, hand.user_id), kind = hand.amount > 0 ? 'give' as const : 'take' as const;
      const earlier = ctx.db.query<{ seq: number; user_id: string; kind: string; amount: number; reason: string }, [string]>(
        'SELECT seq,user_id,kind,amount,reason FROM tasks_koin WHERE request_key=?').get(hand.key);
      if (earlier) {
        if (earlier.user_id !== user || earlier.kind !== kind || earlier.amount !== hand.amount || earlier.reason !== hand.reason)
          throw new HttpError(409, 'that entry was already sent with different words', 'key_reused');
        return { state: 'already' as const, seq: earlier.seq, balance: balanceOf(ctx.db, user) };
      }
      if (kind === 'give' && !earnsKoin(ctx.db, user)) throw badRequest('switch them on to earn Koin first');
      let seq: number;
      try {
        seq = addKoinRow(ctx.db, { user_id: user, kind, amount: hand.amount, reason: hand.reason, request_key: hand.key, by_person: by, actor: actorRef(ctx.actor), via: 'phone' });
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('below zero')) throw error;
        audit(ctx.db, ctx.actor, 'tasks.koin.hand', user, { for: user, amount: hand.amount, result: 'cannot_afford' });
        return { state: 'cannot_afford' as const, balance: balanceOf(ctx.db, user) };
      }
      audit(ctx.db, ctx.actor, 'tasks.koin.hand', user, { for: user, amount: hand.amount, seq, result: 'ok' });
      return { state: 'done' as const, seq, balance: balanceOf(ctx.db, user) };
    }).immediate();
  } },

  // The shop's price list (ISC-81): a name, a picture from the painted set and a whole price. Nothing is preset.
  { method: 'POST', path: '/koin/items', scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const fields = itemFields(objectBody(await ctx.body()), false) as Omit<ShopItem, 'id'>;
    return ctx.db.transaction(() => {
      phoneParent(ctx);
      const item = addItem(ctx.db, fields);
      audit(ctx.db, ctx.actor, 'tasks.koin.item.add', item.id, { price: item.price });
      return item;
    }).immediate();
  } },
  { method: 'PATCH', path: '/koin/items/:id', scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const fields = itemFields(objectBody(await ctx.body()), true);
    return ctx.db.transaction(() => {
      phoneParent(ctx);
      const item = changeItem(ctx.db, ctx.params.id!, fields);
      audit(ctx.db, ctx.actor, 'tasks.koin.item.edit', item.id, { fields: Object.keys(fields).sort(), price: item.price });
      return item;
    }).immediate();
  } },
  { method: 'POST', path: '/koin/items/:id/archive', scope: 'tasks:write', admin: true, handler: async (ctx) => {
    phoneParent(ctx);
    const b = objectBody(await ctx.body({ optional: true }));
    if (Object.keys(b).length) throw badRequest('taking a thing out of the shop takes nothing else');
    return ctx.db.transaction(() => {
      phoneParent(ctx);
      takeOutItem(ctx.db, ctx.params.id!);
      audit(ctx.db, ctx.actor, 'tasks.koin.item.archive', ctx.params.id!, {});
      return { ok: true };
    }).immediate();
  } },
  answerRoute(true),
  answerRoute(false),

  // One's own shop on a phone (the kids switch off): what is there, spending in one tap, and
  // finishing or putting back what was set aside at the wall. Each reaches only the caller's own rows.
  { method: 'GET', path: '/koin/mine', scope: 'tasks:read', handler: (ctx) => {
    const user = phoneSelf(ctx);
    return { earns: earnsKoin(ctx.db, user), ...wallShop(ctx.db, user) };
  } },
  { method: 'POST', path: '/koin/mine/redeem', scope: 'tasks:write', handler: async (ctx) => {
    phoneSelf(ctx);
    const b = objectBody(await ctx.body());
    exactly(b, ['item_id', 'request_key', 'price', 'name']);
    const { item_id, request_key, price, name } = b;
    if (typeof item_id !== 'string' || typeof name !== 'string' || typeof request_key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(request_key)
      || typeof price !== 'number' || !Number.isInteger(price) || price < 1) throw badRequest('send the item, the price and name you saw and a key for this request');
    return ctx.db.transaction(() => {
      const user = phoneSelf(ctx);
      const answer = redeemItem(ctx.db, { user, item_id, key: request_key, price, name, actor: actorRef(ctx.actor) });
      audit(ctx.db, ctx.actor, 'tasks.koin.redeem', user, { for: user, item: item_id, ...('seq' in answer ? { seq: answer.seq } : {}), result: answer.state });
      return { ...answer, shop: wallShop(ctx.db, user) };
    }).immediate();
  } },
  ownRoute(true),
  ownRoute(false),
];

/** The shape of a task that pays, which no agent may change (ISC-147): its parts, schedule, roster, turns and steps. */
function shapeOf(task: Task): string {
  return JSON.stringify([task.parts, ruleSignature(task.rule), task.anchor, task.mode, task.who, task.steps, task.turn_anchor, task.turn_offset]);
}

/**
 * A task that pays, for the agent guards below: any stored pay above zero, an older fraction
 * included (it pays nothing until set again, but a parent set it to pay).
 */
const paying = (task: Task): boolean => task.worth !== null && task.worth > 0;

/**
 * The agent side of the existing task routes (ISC-135, ISC-147): no agent token sets what a
 * task pays or changes the shape of a task that pays. A parent's PIN at the wall and a parent
 * signed in keep every power they have (ISC-134). Called inside each edit's transaction.
 */
export function refuseAgentKoinEdit(ctx: Ctx, b: Record<string, unknown>, old: Task | null, next: Task): void {
  if (ctx.actor.kind !== 'agent') return;
  if ('worth' in b) throw forbidden('what a task pays is set by a parent signed in on a phone');
  if (old && paying(old) && shapeOf(old) !== shapeOf(next))
    throw forbidden('a task that pays Burrow Koin is changed by a parent, not an agent');
}

/**
 * No agent token archives a task that pays (ISC-147): an archive ends its schedule and who does
 * it for good, and nothing brings it back. A parent, and a
 * parent's PIN at the wall, still archive it (ISC-134). Called inside the archive's transaction.
 */
export function refuseAgentKoinArchive(ctx: Ctx, task: Task): void {
  if (ctx.actor.kind === 'agent' && paying(task)) throw forbidden('a task that pays Burrow Koin is archived by a parent, not an agent');
}

/** No agent token sets anyone's PIN (ISC-147). */
export function refuseAgentPin(ctx: Ctx): void {
  if (ctx.actor.kind === 'agent') throw forbidden('a PIN is set by a parent, not an agent');
}
