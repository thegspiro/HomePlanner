import type { DB } from '../../../db.ts';
import { badRequest, notFound } from '../../../lib/http.ts';
import { daySpan, shiftDay } from '../../calendar/time.ts';
import { cardContext, type Presser } from './answer.ts';
import { requireSwitched } from './gate.ts';
import { todayOf, type SchedClock } from './sched.ts';
import {
  getCardState,
  getDeck,
  getDeckOptions,
  insertAction,
  putCardState,
  setDeckOptions,
  type ActionRow,
  type CardState,
  type DeckOptions,
} from './store.ts';
import { pushStep } from './undo.ts';

/**
 * Anki's card actions and the deck-options change on the new Remembrall (P4b).
 *
 * The study screen's More menu offers Anki's four card actions under Anki's own labels (ISC-28,
 * Alex 2026-11-14 17:45: "Reset Card", Anki's word, where the approved screen said Forget). Each one
 * is a record row in `scriptorium_actions` (who, whose card, when: ISC-130 reads it) and one undo
 * step holding the schedule row's before-image (ISC-106). Each changes exactly one schedule row: that
 * card, that person (ISC-36). A deck-options change is a record row and one undo step holding the
 * options row's before-image, on the stack of the parent who made it.
 *
 * Every function refuses before the switch marker exists (gate.ts). Who may do what is the routes'
 * question (P5): a girl acts on her own cards, a parent and a bound agent through their lanes.
 */

export type CardActionId = 'bury' | 'suspend' | 'forget' | 'set_due';

/** The More menu, in Anki's order and Anki's words (`studying_bury_card`, `actions_suspend_card`, `actions_forget_card`, `actions_set_due_date`). */
export const CARD_ACTIONS: readonly { id: CardActionId; label: string }[] = Object.freeze([
  { id: 'bury', label: 'Bury Card' },
  { id: 'suspend', label: 'Suspend Card' },
  { id: 'forget', label: 'Reset Card' },
  { id: 'set_due', label: 'Set Due Date' },
]);

/** The longest Set Due Date takes, in days: the deck's maximum interval ceiling. */
export const MAX_SET_DUE_DAYS = 36500;

export type CardActionRequest = {
  owner: string;
  cardId: string;
  /** The four menu actions, and `unsuspend` (Browse's way back for a suspended card). */
  action: CardActionId | 'unsuspend';
  /** Set Due Date only: whole days from today, 0 = due today. */
  days?: number;
  presser: Presser;
  clock: SchedClock;
};

export type CardActionResult = { action: ActionRow; state: CardState };

/** A schedule row for a card the person has never seen: new, in its place among the new cards. */
function newState(): CardState {
  return {
    type: 0,
    due_at: null,
    due_day: null,
    interval_days: 0,
    stability: null,
    difficulty: null,
    step: 0,
    reps: 0,
    lapses: 0,
    last_review_at: null,
    last_review_day: null,
    suspended: 0,
    buried_on: null,
    buried_kind: null,
    leech: 0,
  };
}

/** What each action makes of the row, as Anki's engine does it. */
function applied(state: CardState, req: CardActionRequest, today: string): { state: CardState; detail: Record<string, unknown> } {
  switch (req.action) {
    case 'bury':
      // Anki's manual bury (queue -3): out of today's numbers and queue, back the next family day.
      return { state: { ...state, buried_on: today, buried_kind: 'manual' }, detail: {} };
    case 'suspend':
      return { state: { ...state, suspended: 1 }, detail: {} };
    case 'unsuspend':
      return { state: { ...state, suspended: 0 }, detail: {} };
    case 'forget':
      // Anki's Reset Card (`schedule_as_new`, with its dialog's defaults: original position restored,
      // repetition and lapse counts kept): type and queue new, interval 0, memory cleared. The new
      // order is computed from the verse and pile places on every read, so its original place among
      // the new cards needs nothing stored.
      return {
        state: {
          ...state,
          type: 0,
          due_at: null,
          due_day: null,
          interval_days: 0,
          stability: null,
          difficulty: null,
          step: 0,
          last_review_at: null,
          last_review_day: null,
          suspended: 0,
          buried_on: null,
          buried_kind: null,
        },
        detail: {},
      };
    case 'set_due': {
      const days = req.days;
      if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > MAX_SET_DUE_DAYS) {
        throw badRequest('a due date is a whole number of days from today, 0 or more');
      }
      // Anki's `set_due_date` with FSRS: the card becomes a review due that many days ahead, its
      // interval the days since its last answer plus those days (a card never answered: the days,
      // at least 1). Memory and counts are kept; a burial lifts, as the card is put in a queue.
      const sinceLast = state.last_review_day ? Math.max(daySpan(state.last_review_day, today) - 1, 0) : 0;
      const interval = Math.max(sinceLast + days, 1);
      return {
        state: {
          ...state,
          type: 2,
          due_at: null,
          due_day: shiftDay(today, days),
          interval_days: interval,
          step: 0,
          buried_on: null,
          buried_kind: null,
        },
        detail: { days },
      };
    }
    default:
      throw badRequest('no such card action');
  }
}

export function cardAction(db: DB, req: CardActionRequest): CardActionResult {
  requireSwitched(db);
  return db.transaction((): CardActionResult => {
    const ctx = cardContext(db, req.owner, req.cardId);
    const today = todayOf(req.clock);
    const before = getCardState(db, req.cardId, req.owner);
    const { state, detail } = applied(before ?? newState(), req, today);
    const action = insertAction(db, {
      userId: req.owner,
      cardId: req.cardId,
      deckId: ctx.deckId,
      kind: req.action,
      byUser: req.presser.byUser,
      byActor: req.presser.byActor,
      day: today,
      at: new Date(req.clock.now).toISOString(),
      detail,
    });
    pushStep(db, req.owner, req.clock, {
      kind: 'action',
      actionRow: action.id,
      cards: [{ cardId: req.cardId, userId: req.owner }],
    });
    putCardState(db, req.cardId, req.owner, state);
    return { action, state: getCardState(db, req.cardId, req.owner)! };
  })();
}

// ── deck options ─────────────────────────────────────────────────────────────

export type OptionsChange = Partial<Omit<DeckOptions, 'updatedBy' | 'updatedAt'>>;

const isWholeIn = (x: unknown, lo: number, hi: number) => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
const isSteps = (x: unknown) =>
  Array.isArray(x) && x.length <= 20 && x.every((m) => typeof m === 'number' && Number.isFinite(m) && m > 0 && m <= 525_600);

/** Anki's deck-options bounds, checked before anything is written. */
export function checkOptions(o: DeckOptions): void {
  const bad = (what: string) => badRequest(`deck options: ${what}`);
  if (typeof o.presetName !== 'string' || o.presetName.trim() === '' || o.presetName.length > 80) throw bad('a preset name');
  if (!isWholeIn(o.newPerDay, 0, 9999)) throw bad('new cards a day is 0 to 9999');
  if (!isWholeIn(o.reviewsPerDay, 0, 9999)) throw bad('reviews a day is 0 to 9999');
  if (!isSteps(o.learningSteps)) throw bad('learning steps are minutes');
  if (!isSteps(o.relearningSteps)) throw bad('relearning steps are minutes');
  if (!isWholeIn(o.leechThreshold, 1, 99)) throw bad('the leech threshold is 1 to 99');
  if (o.leechAction !== 'tag' && o.leechAction !== 'suspend') throw bad('the leech action is tag or suspend');
  if (typeof o.desiredRetention !== 'number' || !(o.desiredRetention >= 0.7 && o.desiredRetention <= 0.99)) {
    throw bad('desired retention is 0.70 to 0.99');
  }
  for (const flag of [o.buryNew, o.buryReviews, o.buryInterday]) if (typeof flag !== 'boolean') throw bad('burying is on or off');
  if (!isWholeIn(o.maxIntervalDays, 1, 36500)) throw bad('the maximum interval is 1 to 36500 days');
  if (o.weights !== null) {
    if (!Array.isArray(o.weights) || ![17, 19, 21].includes(o.weights.length) || !o.weights.every((w) => typeof w === 'number' && Number.isFinite(w))) {
      throw bad('weights are 17, 19 or 21 numbers');
    }
  }
}

export type OptionsChangeRequest = {
  deckId: string;
  change: OptionsChange;
  /** The parent who changes them: the record names her and the undo step is hers. */
  person: string;
  presser: Presser;
  clock: SchedClock;
};

/** A parent changes a deck's options: the whole row is written, its before-image kept for undo. */
export function changeDeckOptions(db: DB, req: OptionsChangeRequest): { action: ActionRow; options: DeckOptions } {
  requireSwitched(db);
  return db.transaction(() => {
    if (!getDeck(db, req.deckId)) throw notFound('no such deck');
    const current = getDeckOptions(db, req.deckId);
    if (!current) throw notFound('that deck has no options');
    const at = new Date(req.clock.now).toISOString();
    const known = new Set(Object.keys(current));
    for (const key of Object.keys(req.change)) {
      if (!known.has(key) || key === 'updatedBy' || key === 'updatedAt') throw badRequest(`deck options: no option ${key}`);
    }
    const next: DeckOptions = { ...current, ...req.change, updatedBy: req.person, updatedAt: at };
    checkOptions(next);
    const changed = Object.keys(req.change).filter(
      (k) => JSON.stringify(current[k as keyof DeckOptions]) !== JSON.stringify(next[k as keyof DeckOptions]),
    );
    const action = insertAction(db, {
      userId: req.person,
      cardId: null,
      deckId: req.deckId,
      kind: 'options',
      byUser: req.presser.byUser,
      byActor: req.presser.byActor,
      day: todayOf(req.clock),
      at,
      detail: { changed, after_updated_at: at },
    });
    pushStep(db, req.person, req.clock, { kind: 'action', actionRow: action.id, cards: [], deckOptions: req.deckId });
    setDeckOptions(db, req.deckId, next);
    return { action, options: getDeckOptions(db, req.deckId)! };
  })();
}
