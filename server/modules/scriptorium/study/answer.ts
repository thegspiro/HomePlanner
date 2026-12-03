import type { DB } from '../../../db.ts';
import type { Actor } from '../../../auth.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../../lib/http.ts';
import { dayOf, daySpan, tz } from '../../calendar/time.ts';
import { LOAD_BALANCE_DAYS } from './balance.ts';
import { describeInterval, describeStates } from './describe.ts';
import { fuzzFactor } from './fuzz.ts';
import { requireSwitched } from './gate.ts';
import { nextCard } from './queue.ts';
import {
  BUTTONS,
  DECK_OPTIONS_DEFAULTS,
  answerCard,
  nextDayAt,
  nextStates,
  todayOf,
  type Load,
  type NextStates,
  type Rating,
  type SchedClock,
  type SchedOptions,
} from './sched.ts';
import { switchRecord } from './state.ts';
import {
  actionsOn,
  answersOn,
  decksFor,
  getAnswer,
  getCardState,
  getDeckOptions,
  getFinishedDay,
  insertAnswer,
  latestParams,
  putCardState,
  recordFinishedDay,
  type AnswerRow,
  type CardState,
  type FinishedDayRow,
} from './store.ts';
import { pushStep } from './undo.ts';

/**
 * Answering a card on the new Remembrall (P4b), on P2's scheduler and P3's store.
 *
 * - **One answer per answer id** (ISC-125, ISC-33). The study screen makes one id for each card it
 *   shows; the same id sent twice (a double tap, a retry after a lost reply) is the same answer and
 *   writes nothing the second time. Two ids are two answers however close together.
 * - **Who pressed** (ISC-110). Every answer row names whose card it was (`user_id`), the person who
 *   pressed (`by_user`) and the mouth it came through (`by_actor`, the audit log's `actorRef` form).
 *   A parent acting as a girl is recorded as the parent; an agent is recorded as the agent.
 * - **Before-image** (ISC-26, ISC-106). The schedule row as it was goes on the undo stack before the
 *   new one is written (undo.ts).
 * - **One row changes** (ISC-36). An answer writes exactly one schedule row: that card, that person.
 * - **Leech** (ISC-46). The scheduler marks the eighth lapse; with the deck's action `tag` the card
 *   stays in the queue.
 * - **The fuzz number and the load** a card's buttons are described with are the ones its answer is
 *   scheduled with (`previewCard` and `answer` share `schedulingInputs`), so the time a button says is
 *   the time its grade writes (ISC-22).
 * - **The finished day** (ISC-112, ISC-111, ISC-130). The answer that leaves her no card for the rest
 *   of the family day, when every answer on her cards that day was her own and no card of hers was
 *   buried, suspended, moved or left by stopping a deck, writes her one `scriptorium_finished_days`
 *   row. It is written once and never removed.
 *
 * Everything here refuses before the switch marker exists (gate.ts).
 */

// ── who pressed ──────────────────────────────────────────────────────────────

/** Who pressed the button and through which mouth (ISC-110). */
export type Presser = {
  /** The person who pressed; for an agent, the person it is bound to, else the agent itself. */
  byUser: string;
  /** `user:<id>` for a person (a parent acting as a girl is the parent), `agent:<token id>` for an agent. */
  byActor: string;
};

export function presserOf(actor: Actor): Presser {
  if (actor.kind === 'user') {
    const id = actor.via?.id ?? actor.user.id;
    return { byUser: id, byActor: `user:${id}` };
  }
  if (actor.kind === 'agent') return { byUser: actor.user_id ?? `agent:${actor.id}`, byActor: `agent:${actor.id}` };
  throw forbidden('sign in first');
}

/**
 * An answer she gave herself: she pressed, with her own hands. Not a parent, and not an agent, even
 * her own bound one (ISC-111, ISC-116). Every reader of "her own answers" uses this rule.
 */
export function isOwnAnswer(row: Pick<AnswerRow, 'user_id' | 'by_user' | 'by_actor'>): boolean {
  return row.by_user === row.user_id && row.by_actor === `user:${row.user_id}`;
}

/** The same rule in SQL, for a query over `scriptorium_answers` aliased `a`. */
export const OWN_ANSWER_SQL = "(a.by_user = a.user_id AND a.by_actor = 'user:' || a.user_id)";

// ── the card, its deck, its options ──────────────────────────────────────────

export type CardContext = { cardId: string; noteId: string; deckId: string };

/**
 * The card as a person studies it: it exists in the new store, it is not an empty cloze number, its
 * verse is live, and she is a member of its deck. An old card's id is not found (ISC-122).
 */
export function cardContext(db: DB, owner: string, cardId: string): CardContext {
  const row = db
    .query<{ id: string; note_id: string; empty: number; deck_id: string; status: string | null; verse_id: string | null }, [string]>(
      `SELECT c.id, c.note_id, c.empty, n.deck_id, n.verse_id, v.status
         FROM scriptorium_cards c
         JOIN scriptorium_notes n ON n.id = c.note_id
         LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
        WHERE c.id = ?`,
    )
    .get(cardId);
  if (!row) throw notFound('no such card');
  if (row.empty === 1 || (row.verse_id !== null && row.status !== 'live')) {
    throw new HttpError(409, 'that card is not studied', 'not_studied');
  }
  const member = db
    .query('SELECT 1 FROM scriptorium_deck_members WHERE deck_id = ? AND user_id = ?')
    .get(row.deck_id, owner);
  if (!member) throw forbidden('she does not study that deck');
  return { cardId: row.id, noteId: row.note_id, deckId: row.deck_id };
}

export type Weights = { weights: readonly number[]; paramsId: string | null };

/**
 * The weights a person's answers in a deck are scheduled with (ISC-107): her own fit, only when it
 * was made after the switch from answers given after the switch; otherwise the deck's starting
 * weights (the deck file's own, ISC-133). The old Remembrall's fits (`scheduler_params`) are never
 * read here.
 */
export function weightsFor(db: DB, userId: string, deckId: string): Weights {
  const deckWeights = getDeckOptions(db, deckId)?.weights ?? DECK_OPTIONS_DEFAULTS.weights;
  const fit = latestParams(db, userId, deckId);
  const switched = switchRecord(db)?.switched_at;
  if (!fit || !switched || fit.fitted_at < switched) return { weights: deckWeights, paramsId: null };
  const first = db
    .query<{ answered_at: string; user_id: string }, [number]>('SELECT answered_at, user_id FROM scriptorium_answers WHERE id = ?')
    .get(fit.first_answer_row);
  if (!first || first.user_id !== userId || first.answered_at < switched) return { weights: deckWeights, paramsId: null };
  if (![17, 19, 21].includes(fit.weights.length) || !fit.weights.every(Number.isFinite)) {
    return { weights: deckWeights, paramsId: null };
  }
  return { weights: fit.weights, paramsId: fit.id };
}

/** The deck's options as the scheduler reads them, with the person's weights. */
export function schedOptionsFor(db: DB, userId: string, deckId: string): { options: SchedOptions; paramsId: string | null } {
  const o = getDeckOptions(db, deckId);
  const { weights, paramsId } = weightsFor(db, userId, deckId);
  const base = o
    ? {
        learningSteps: o.learningSteps,
        relearningSteps: o.relearningSteps,
        desiredRetention: o.desiredRetention,
        maxIntervalDays: o.maxIntervalDays,
        leechThreshold: o.leechThreshold,
        leechAction: o.leechAction,
      }
    : DECK_OPTIONS_DEFAULTS;
  return { options: { ...base, weights }, paramsId };
}

// ── the load balancer's day counts ───────────────────────────────────────────

/**
 * The person's own load for Anki's load balancer (ISC-131): for each of today and the next 98 days,
 * how many of her cards in this deck are due then, whatever their state, as Anki's
 * `get_all_cards_due_in_range` counts them: review cards on their due day (suspended and buried
 * ones too), learning cards whose step crossed midnight on the day they are due, the card being
 * answered on its own current due day. Every deck carries its own options (one preset per deck), so
 * the deck is the options group. New cards and learning steps due later today have no day and count
 * nowhere (in Anki a new card's `due` is its position, which is not a day).
 *
 * With the deck burying review siblings, the days the note's cards are due go in as `siblingDays`,
 * as Anki passes the note only then.
 */
export function loadFor(db: DB, userId: string, deckId: string, noteId: string, clock: SchedClock): Load {
  const zone = clock.zone ?? tz();
  const today = todayOf(clock);
  const rows = db
    .query<{ note_id: string; type: number; due_day: string | null; due_at: string | null; last_review_day: string | null }, [string, string]>(
      `SELECT c.note_id, s.type, s.due_day, s.due_at, s.last_review_day
         FROM scriptorium_card_state s
         JOIN scriptorium_cards c ON c.id = s.card_id
         JOIN scriptorium_notes n ON n.id = c.note_id
        WHERE s.user_id = ? AND n.deck_id = ? AND c.empty = 0 AND s.type <> 0`,
    )
    .all(userId, deckId);
  const dueByDay = new Array<number>(LOAD_BALANCE_DAYS).fill(0);
  const siblingDays: number[] = [];
  for (const row of rows) {
    let day: string | null = null;
    if (row.type === 2) day = row.due_day;
    else if (row.due_at) {
      const dueDay = dayOf(Date.parse(row.due_at), zone);
      if (row.last_review_day !== null && dueDay > row.last_review_day) day = dueDay;
    }
    if (day === null || day < today) continue;
    const ahead = daySpan(today, day) - 1;
    if (ahead < LOAD_BALANCE_DAYS) dueByDay[ahead] += 1;
    if (row.note_id === noteId) siblingDays.push(ahead);
  }
  const buryReviews = getDeckOptions(db, deckId)?.buryReviews ?? false;
  return buryReviews ? { dueByDay, siblingDays } : { dueByDay };
}

// ── preview and answer share their inputs ────────────────────────────────────

type Inputs = {
  ctx: CardContext;
  before: CardState | null;
  options: SchedOptions;
  paramsId: string | null;
  fuzz: number;
  load: Load;
};

function schedulingInputs(db: DB, owner: string, cardId: string, clock: SchedClock): Inputs {
  const ctx = cardContext(db, owner, cardId);
  const before = getCardState(db, cardId, owner);
  const { options, paramsId } = schedOptionsFor(db, owner, ctx.deckId);
  return {
    ctx,
    before,
    options,
    paramsId,
    fuzz: fuzzFactor(cardId, before?.reps ?? 0),
    load: loadFor(db, owner, ctx.deckId, ctx.noteId, clock),
  };
}

export type Preview = { cardId: string; states: NextStates; labels: string[] };

/** The four grade buttons' states and times for this card now: Again, Hard, Good, Easy (ISC-22). */
export function previewCard(db: DB, owner: string, cardId: string, clock: SchedClock): Preview {
  const { before, options, fuzz, load } = schedulingInputs(db, owner, cardId, clock);
  const states = nextStates(before, options, clock, fuzz, load);
  return { cardId, states, labels: describeStates(states, clock) };
}

// ── the answer ───────────────────────────────────────────────────────────────

export type AnswerRequest = {
  /** Made by the screen, one per card shown (ISC-125). */
  answerId: string;
  /** Whose card. */
  owner: string;
  cardId: string;
  rating: Rating;
  presser: Presser;
  clock: SchedClock;
  durationMs?: number | null;
};

export type AnswerResult = {
  /** True when this answer id was already recorded: nothing was written. */
  duplicate: boolean;
  answer: AnswerRow;
  /** The person's schedule row for the card now. */
  state: CardState | null;
  /** The time the pressed button showed. */
  label: string;
  /** The day's finished row, when this answer finished her day (or it already was). */
  finishedDay: FinishedDayRow | null;
};

const ANSWER_ID = /^[A-Za-z0-9_.:-]{8,128}$/;
/** An answer time above an hour is not a time anyone spent on one card. */
const MAX_DURATION_MS = 3_600_000;

export function answer(db: DB, req: AnswerRequest): AnswerResult {
  requireSwitched(db);
  if (typeof req.answerId !== 'string' || !ANSWER_ID.test(req.answerId)) throw badRequest('a bad answer id');
  if (![1, 2, 3, 4].includes(req.rating)) throw badRequest('a grade is 1, 2, 3 or 4');
  const duration = req.durationMs ?? null;
  if (duration !== null && (!Number.isInteger(duration) || duration < 0)) throw badRequest('a bad answer time');

  return db.transaction((): AnswerResult => {
    const existing = getAnswer(db, req.answerId);
    if (existing) {
      if (existing.card_id !== req.cardId || existing.user_id !== req.owner) {
        throw new HttpError(409, 'that answer id was used for another card', 'answer_id_reused');
      }
      return {
        duplicate: true,
        answer: existing,
        state: getCardState(db, req.cardId, req.owner),
        label: '',
        finishedDay: getFinishedDay(db, req.owner, existing.day),
      };
    }

    const today = todayOf(req.clock);
    const { before, options, paramsId, fuzz, load } = schedulingInputs(db, req.owner, req.cardId, req.clock);
    if (before?.suspended === 1 || (before?.buried_on != null && before.buried_on >= today)) {
      throw new HttpError(409, 'that card is not in the queue today', 'not_in_queue');
    }
    const result = answerCard(before, req.rating, options, req.clock, fuzz, load);
    const after: CardState = { ...result.card, buried_on: null, buried_kind: null };

    const { row } = insertAnswer(db, {
      answerId: req.answerId,
      cardId: req.cardId,
      userId: req.owner,
      byUser: req.presser.byUser,
      byActor: req.presser.byActor,
      rating: req.rating,
      typeBefore: before?.type ?? 0,
      typeAfter: after.type,
      intervalBefore: before?.interval_days ?? 0,
      intervalAfter: after.interval_days,
      stabilityAfter: result.state.memory.stability,
      difficultyAfter: result.state.memory.difficulty,
      dueAfter: after.due_day ?? after.due_at!,
      answeredAt: new Date(req.clock.now).toISOString(),
      day: today,
      durationMs: duration === null ? null : Math.min(duration, MAX_DURATION_MS),
      paramsId,
    });
    // The before-image goes on the stack before the schedule row changes.
    pushStep(db, req.owner, req.clock, { kind: 'answer', answerRow: row.id, cards: [{ cardId: req.cardId, userId: req.owner }] });
    putCardState(db, req.cardId, req.owner, after);

    const finishedDay = isOwnAnswer(row) && dayFinished(db, req.owner, req.clock)
      ? recordFinishedDay(db, { userId: req.owner, day: today, kind: 'finished', answerRow: row.id, at: row.answered_at }).row
      : getFinishedDay(db, req.owner, today);
    return {
      duplicate: false,
      answer: row,
      state: getCardState(db, req.cardId, req.owner),
      label: describeInterval(result.interval),
      finishedDay,
    };
  })();
}

/** Anki's button order, for a caller holding a button name. */
export const RATING_OF: Record<(typeof BUTTONS)[number], Rating> = { again: 1, hard: 2, good: 3, easy: 4 };

// ── the finished day ─────────────────────────────────────────────────────────

/** Actions that leave a card of hers for the day (ISC-130). An undone one no longer does. */
export const LEAVES_A_CARD = new Set(['bury', 'suspend', 'set_due', 'deck_stop']);

/**
 * Whether any of her decks still has a card for her today: one study would serve now (or within the
 * learn-ahead limit), or a learning step due later today. A card held back only by a daily limit is
 * not left, as in Anki: the congratulations line shows.
 */
export function cardsLeftToday(db: DB, owner: string, clock: SchedClock): boolean {
  const today = todayOf(clock);
  const dayEnds = nextDayAt(clock);
  for (const deck of decksFor(db, owner)) {
    if (nextCard(db, owner, deck.id, clock).card) return true;
    const steps = db
      .query<{ due_at: string }, [string, string, string]>(
        `SELECT s.due_at FROM scriptorium_card_state s
           JOIN scriptorium_cards c ON c.id = s.card_id
           JOIN scriptorium_notes n ON n.id = c.note_id
           LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
          WHERE s.user_id = ? AND n.deck_id = ? AND s.type IN (1, 3) AND s.suspended = 0
            AND (s.buried_on IS NULL OR s.buried_on < ?)
            AND c.empty = 0 AND (n.verse_id IS NULL OR v.status = 'live')`,
      )
      .all(owner, deck.id, today);
    if (steps.some((s) => Date.parse(s.due_at) < dayEnds)) return true;
  }
  return false;
}

/**
 * Her day is finished by her own answers: she answered today, every answer on her cards today that
 * was not undone was her own, nothing of hers was buried, suspended, moved or left by stopping a
 * deck today, and no card is left for her.
 */
export function dayFinished(db: DB, owner: string, clock: SchedClock): boolean {
  const today = todayOf(clock);
  const answers = answersOn(db, owner, today).filter((a) => a.undone_at === null);
  if (answers.length === 0 || !answers.every(isOwnAnswer)) return false;
  if (actionsOn(db, owner, today).some((a) => a.undone_at === null && LEAVES_A_CARD.has(a.kind))) return false;
  return !cardsLeftToday(db, owner, clock);
}

// ── answers on live cards ────────────────────────────────────────────────────

/**
 * A person's answers on the new store's live cards in one deck, not undone, oldest first: what a fit
 * may learn from (ISC-107) and what the parents' page counts (ISC-122). Only answers given after the
 * switch exist in `scriptorium_answers`, and only cards the switch or a later add created exist in
 * `scriptorium_cards`; the join and the switch instant hold both anyway.
 */
export function answersOnLiveCards(db: DB, userId: string, deckId: string): AnswerRow[] {
  const switched = switchRecord(db)?.switched_at;
  if (!switched) return [];
  return db
    .query<AnswerRow, [string, string, string]>(
      `SELECT a.* FROM scriptorium_answers a
         JOIN scriptorium_cards c ON c.id = a.card_id
         JOIN scriptorium_notes n ON n.id = c.note_id
         LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
        WHERE a.user_id = ? AND n.deck_id = ? AND a.undone_at IS NULL AND a.answered_at >= ?
          AND c.empty = 0 AND (n.verse_id IS NULL OR v.status = 'live')
        ORDER BY a.id`,
    )
    .all(userId, deckId, switched);
}
