import type { DB } from '../../../db.ts';
import { dayOf, tz } from '../../calendar/time.ts';
import { LEARN_AHEAD_SECS } from './describe.ts';
import { nextDayAt, todayOf, type SchedClock } from './sched.ts';
import { decksFor, getDeckOptions, getPersonLimit, type CardState, type CardType, type DeckRow } from './store.ts';

/**
 * The new Remembrall's study queue: which card a person sees next from a deck, and the deck's
 * three numbers (New, Learn, Due). Anki 26's v3 queue, on the new card store (P4a).
 *
 * The queue is computed from the stored rows on every call and kept nowhere, so the deck list and
 * the study screen read the same function and cannot disagree (ISC-14, ISC-23). It reads only the
 * `scriptorium_*` tables: an old card is never in it (ISC-122).
 *
 * What it does, each as the real engine does it (checked against `test/fixtures/remembrall-golden.json`,
 * whose two queue scenarios come from Anki 26.09.3's `get_queued_cards`):
 *
 * - **Order.** Learning cards whose step is up come first, by due time. Then the main queue: reviews
 *   by due day, then a fixed per-day shuffle of the card id (`reviewOrder` 0, "due date, then
 *   random"), with learning cards whose step crossed midnight mixed among them (`interdayLearningMix`
 *   0), and new cards spread among those (`newMix` 0) by Anki's own `Intersperser`. Last, once
 *   nothing else is left, learning cards due within the learn-ahead limit (`collapseTime`, 20
 *   minutes), so the congratulations line shows only when no card is due within it (ISC-114).
 * - **New cards** are gathered in deck order (`newGatherPriority` 0): verse by verse in the
 *   parent's order, then the pile's place inside the verse, then the card's number (ISC-45, ISC-70);
 *   a plain deck by note place, then card number.
 * - **Limits.** The person's own new-cards number if a parent set one, else the deck's (ISC-44). The
 *   deck's reviews number holds reviews, learning cards that crossed midnight, and new cards too,
 *   as v3 does: with more reviews due than the number, no new card is served (ISC-42, ISC-43).
 *   What was already studied today is read from today's answers, so an undone answer gives its
 *   place back.
 * - **Counts** are Anki's: New and Due are the cards that will be served; Learn is every learning
 *   card due now or within the learn-ahead limit, plus learning cards that crossed midnight and are
 *   due today. A learning card due later today, beyond 20 minutes, is in no number until its time.
 * - **Skipped**: suspended cards, cards buried today, empty cards (a cloze number an edit removed),
 *   and the cards of a verse still waiting in Add a verse. With a burying option on, a card whose
 *   note already gave today's queue a card is held back, as Anki's queue builder does.
 *
 * READ ONLY. Nothing here writes a row. Nothing in the live app calls it before the routes (P5),
 * which answer only after the switch marker exists.
 */

export { LEARN_AHEAD_SECS };

export type QueueKind = 'new' | 'learning' | 'review';

/** The deck list's three numbers, under Anki's column words New, Learn and Due. */
export type DeckCounts = { new: number; learn: number; due: number };

export type QueuedCard = {
  cardId: string;
  noteId: string;
  ord: number;
  kind: QueueKind;
  /** The person's schedule for the card; null for a card she has never seen. */
  state: CardState | null;
};

/**
 * How new cards are ordered once gathered. `gathered` is Anki's "Order gathered": deck order, kept.
 * `template` is Anki's "Card type, then order gathered", the stock default and the Family Verses
 * deck file's own setting: a stable sort by card number. The decks use `gathered`, because ISC-45
 * keeps a verse's pile in its order; `template` exists so the golden file's queue scenarios, which
 * the real engine ran on stock options, can be checked card for card.
 */
export type NewSort = 'gathered' | 'template';
export const DECK_NEW_SORT: NewSort = 'gathered';

export type QueueOptions = { newSort?: NewSort };

export type DeckQueue = {
  counts: DeckCounts;
  /** Every card the person would be served from now, in order, each once (Anki's `get_queued_cards`). */
  cards: QueuedCard[];
};

/** Anki's stock limits, used only by a deck with no options row (Anki falls back to its default preset). */
const STOCK_LIMITS = { newPerDay: 20, reviewsPerDay: 200, buryNew: false, buryReviews: false, buryInterday: false };

// ── what the queue reads ─────────────────────────────────────────────────────

type Row = {
  card_id: string;
  note_id: string;
  ord: number;
  card_created: string;
  verse_position: number | null;
  place: number;
  note_created: string;
  has_state: 0 | 1;
} & { [K in keyof CardState]: CardState[K] | null };

function cardsOf(db: DB, userId: string, deckId: string): Row[] {
  return db
    .query<Row, [string, string]>(
      `SELECT c.id AS card_id, c.note_id, c.ord, c.created_at AS card_created,
              v.position AS verse_position, n.place, n.created_at AS note_created,
              (s.card_id IS NOT NULL) AS has_state,
              s.type, s.due_at, s.due_day, s.interval_days, s.stability, s.difficulty, s.step, s.reps,
              s.lapses, s.last_review_at, s.last_review_day, s.suspended, s.buried_on, s.buried_kind, s.leech
         FROM scriptorium_cards c
         JOIN scriptorium_notes n ON n.id = c.note_id
         LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
         LEFT JOIN scriptorium_card_state s ON s.card_id = c.id AND s.user_id = ?
        WHERE n.deck_id = ?
          AND c.empty = 0
          AND (n.verse_id IS NULL OR v.status = 'live')`,
    )
    .all(userId, deckId);
}

function stateOf(row: Row): CardState | null {
  if (!row.has_state) return null;
  return {
    type: row.type as CardType,
    due_at: row.due_at,
    due_day: row.due_day,
    interval_days: row.interval_days ?? 0,
    stability: row.stability,
    difficulty: row.difficulty,
    step: row.step ?? 0,
    reps: row.reps ?? 0,
    lapses: row.lapses ?? 0,
    last_review_at: row.last_review_at,
    last_review_day: row.last_review_day,
    suspended: (row.suspended ?? 0) as 0 | 1,
    buried_on: row.buried_on,
    buried_kind: row.buried_kind as CardState['buried_kind'],
    leech: (row.leech ?? 0) as 0 | 1,
  };
}

/** The new-cards number that applies to this person on this deck: her own if a parent set one (ISC-44). */
export function newLimitFor(db: DB, deckId: string, userId: string): number {
  const own = getPersonLimit(db, deckId, userId);
  if (own) return own.new_per_day;
  return getDeckOptions(db, deckId)?.newPerDay ?? STOCK_LIMITS.newPerDay;
}

/** What a person already took from a deck's limits today: Anki's per-day new and review counters. */
export type StudiedToday = {
  /** Answers on cards that were new. */
  new: number;
  /** Answers on review cards. */
  review: number;
  /** Answers on learning cards whose step had crossed midnight (Anki's day-learning queue). */
  interday: number;
};

/**
 * Read from today's answers, not undone, on this deck's cards. Who pressed does not matter: the
 * limits are the card owner's, whoever studied with her.
 *
 * A learning answer counts against the limits only when the card was a day-learning card: its
 * previous answer (the latest one not undone) put it due on a later family day than that answer's
 * own day. That reads `due_after` as the card's due after the answer: the ISO instant for a
 * learning or relearning card, the family day for a review card.
 */
export function studiedToday(db: DB, userId: string, deckId: string, day: string, zone = tz()): StudiedToday {
  const rows = db
    .query<{ id: number; card_id: string; type_before: CardType }, [string, string, string]>(
      `SELECT a.id, a.card_id, a.type_before
         FROM scriptorium_answers a
         JOIN scriptorium_cards c ON c.id = a.card_id
         JOIN scriptorium_notes n ON n.id = c.note_id
        WHERE a.user_id = ? AND a.day = ? AND a.undone_at IS NULL AND n.deck_id = ?`,
    )
    .all(userId, day, deckId);
  const previous = db.query<{ due_after: string; day: string }, [string, string, number]>(
    `SELECT due_after, day FROM scriptorium_answers
      WHERE card_id = ? AND user_id = ? AND id < ? AND undone_at IS NULL
      ORDER BY id DESC LIMIT 1`,
  );
  const out: StudiedToday = { new: 0, review: 0, interday: 0 };
  for (const row of rows) {
    if (row.type_before === 0) out.new += 1;
    else if (row.type_before === 2) out.review += 1;
    else {
      const prev = previous.get(row.card_id, userId, row.id);
      if (prev && !DAY_KEY.test(prev.due_after)) {
        const dueMs = Date.parse(prev.due_after);
        if (Number.isFinite(dueMs) && dayOf(dueMs, zone) > prev.day) out.interday += 1;
      }
    }
  }
  return out;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

// ── Anki's pieces ────────────────────────────────────────────────────────────

/**
 * Anki's `Intersperser` (rslib `scheduler/queue/builder/intersperser.rs`), continued from where
 * today's queue already stands. Anki builds the day's queue once and then takes from its front; the
 * Burrow rebuilds it on every call, so it resumes the same merge: `oneTaken` and `twoTaken` cards
 * of each list were already taken today, and the ratio is the one the whole day's lists give. A
 * straight sitting then sees exactly the order Anki's built queue gives. Arithmetic in 32-bit
 * floats, as Anki's.
 */
export function intersperse<T>(one: readonly T[], two: readonly T[], oneTaken = 0, twoTaken = 0): T[] {
  const ratio = Math.fround(Math.fround(oneTaken + one.length + 1) / Math.fround(twoTaken + two.length + 1));
  const out: T[] = [];
  let a = 0;
  let b = 0;
  while (a < one.length || b < two.length) {
    if (a < one.length && b < two.length) {
      const relative = Math.fround(Math.fround(twoTaken + b + 1) * ratio);
      if (relative < oneTaken + a + 1) out.push(two[b++]!);
      else out.push(one[a++]!);
    } else if (a < one.length) out.push(one[a++]!);
    else out.push(two[b++]!);
  }
  return out;
}

/** A fixed shuffle for one day: FNV-1a over the day and the card id (Anki orders by `fnvhash(id, salt)`). */
export function dayShuffleKey(day: string, cardId: string): number {
  let h = 0x811c9dc5;
  const text = `${day}|${cardId}`;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

// ── the queue ────────────────────────────────────────────────────────────────

type Candidate = { row: Row; state: CardState | null; dueMs: number };

/**
 * The person's whole queue for one deck now: counts and every card in the order study serves them.
 */
export function deckQueue(db: DB, userId: string, deckId: string, clock: SchedClock, options: QueueOptions = {}): DeckQueue {
  const zone = clock.zone ?? tz();
  const today = todayOf(clock);
  const dayEnds = nextDayAt(clock);
  const aheadCutoff = clock.now + LEARN_AHEAD_SECS * 1000;
  const deckOptions = getDeckOptions(db, deckId);
  const reviewsPerDay = deckOptions?.reviewsPerDay ?? STOCK_LIMITS.reviewsPerDay;
  const bury = {
    new: deckOptions?.buryNew ?? STOCK_LIMITS.buryNew,
    reviews: deckOptions?.buryReviews ?? STOCK_LIMITS.buryReviews,
    interday: deckOptions?.buryInterday ?? STOCK_LIMITS.buryInterday,
  };
  const studied = studiedToday(db, userId, deckId, today, zone);

  const intraday: Candidate[] = [];
  const interday: Candidate[] = [];
  const reviews: Candidate[] = [];
  const fresh: Candidate[] = [];
  for (const row of cardsOf(db, userId, deckId)) {
    const state = stateOf(row);
    if (state?.suspended === 1) continue;
    if (state?.buried_on != null && state.buried_on >= today) continue;
    if (!state || state.type === 0) {
      fresh.push({ row, state, dueMs: 0 });
    } else if (state.type === 2) {
      if (state.due_day !== null && state.due_day <= today) reviews.push({ row, state, dueMs: 0 });
    } else {
      const dueMs = Date.parse(state.due_at ?? '');
      if (!Number.isFinite(dueMs)) continue;
      const dueDay = dayOf(dueMs, zone);
      const crossedMidnight = state.last_review_day !== null && dueDay > state.last_review_day;
      if (crossedMidnight) {
        // A step that ended on a later day: due on that day, never before it (Anki's day learning).
        if (dueDay <= today) interday.push({ row, state, dueMs });
      } else if (dueMs < dayEnds) {
        intraday.push({ row, state, dueMs });
      }
    }
  }

  const byDue = (a: Candidate, b: Candidate) =>
    a.dueMs - b.dueMs || cmp(a.row.card_created, b.row.card_created) || cmp(a.row.card_id, b.row.card_id);
  intraday.sort(byDue);
  interday.sort(byDue);
  reviews.sort(
    (a, b) =>
      cmp(a.state!.due_day!, b.state!.due_day!) ||
      dayShuffleKey(today, a.row.card_id) - dayShuffleKey(today, b.row.card_id) ||
      cmp(a.row.card_id, b.row.card_id),
  );
  // Anki gathers new cards by position, then card number ("due asc, ord asc"); here a card's
  // position is its verse's place in the deck, then its pile's place in the verse. Notes that share
  // a position fall back to the order they were made in, as Anki's card ids do.
  fresh.sort(
    (a, b) =>
      (a.row.verse_position ?? -Infinity) - (b.row.verse_position ?? -Infinity) ||
      a.row.place - b.row.place ||
      a.row.ord - b.row.ord ||
      cmp(a.row.note_created, b.row.note_created) ||
      cmp(a.row.note_id, b.row.note_id),
  );

  // Anki's gathering order: intraday learning, day learning, reviews, new; each note remembered.
  const seen = new Set<string>();
  const heldBack = (row: Row, buryOn: boolean) => {
    const before = seen.has(row.note_id);
    seen.add(row.note_id);
    return before && buryOn;
  };
  for (const c of intraday) seen.add(c.row.note_id);

  let reviewRoom = Math.max(0, reviewsPerDay - studied.review - studied.interday - studied.new);
  let newRoom = Math.max(0, Math.min(newLimitFor(db, deckId, userId) - studied.new, reviewRoom));
  const take = (list: Candidate[], buryOn: boolean, isNew: boolean): Candidate[] => {
    const out: Candidate[] = [];
    for (const c of list) {
      if (isNew ? newRoom === 0 : reviewRoom === 0) break;
      if (heldBack(c.row, buryOn)) continue;
      out.push(c);
      if (isNew) {
        newRoom -= 1;
        reviewRoom = Math.max(0, reviewRoom - 1);
      } else {
        reviewRoom -= 1;
        newRoom = Math.min(newRoom, reviewRoom);
      }
    }
    return out;
  };
  const dayLearning = take(interday, bury.interday, false);
  const due = take(reviews, bury.reviews, false);
  const gathered = take(fresh, bury.new, true);
  const newCards =
    (options.newSort ?? DECK_NEW_SORT) === 'template'
      ? gathered.map((c, i) => ({ c, i })).sort((x, y) => x.c.row.ord - y.c.row.ord || x.i - y.i).map((x) => x.c)
      : gathered;

  const queued = (c: Candidate, kind: QueueKind): QueuedCard => ({
    cardId: c.row.card_id,
    noteId: c.row.note_id,
    ord: c.row.ord,
    kind,
    state: c.state,
  });
  const dueNow = intraday.filter((c) => c.dueMs <= clock.now);
  const ahead = intraday.filter((c) => c.dueMs > clock.now && c.dueMs <= aheadCutoff);
  const reviewsAndDayLearning = intersperse(
    due.map((c) => queued(c, 'review')),
    dayLearning.map((c) => queued(c, 'learning')),
    studied.review,
    studied.interday,
  );
  const main = intersperse(
    reviewsAndDayLearning,
    newCards.map((c) => queued(c, 'new')),
    studied.review + studied.interday,
    studied.new,
  );
  return {
    counts: { new: newCards.length, learn: dueNow.length + ahead.length + dayLearning.length, due: due.length },
    cards: [...dueNow.map((c) => queued(c, 'learning')), ...main, ...ahead.map((c) => queued(c, 'learning'))],
  };
}

/** The deck list's three numbers for one person and deck now. */
export function deckCounts(db: DB, userId: string, deckId: string, clock: SchedClock, options: QueueOptions = {}): DeckCounts {
  return deckQueue(db, userId, deckId, clock, options).counts;
}

export type NextCard = {
  /** The card to show, or null: the deck is finished for now. */
  card: QueuedCard | null;
  /** The deck's remaining numbers at this moment: the same the deck list shows (ISC-23). */
  counts: DeckCounts;
  /** Show Anki's congratulations line: no card is due now or within the learn-ahead limit (ISC-114). */
  congratulations: boolean;
};

/** The card study shows next, with the numbers it shows beside it. */
export function nextCard(db: DB, userId: string, deckId: string, clock: SchedClock, options: QueueOptions = {}): NextCard {
  const { counts, cards } = deckQueue(db, userId, deckId, clock, options);
  const card = cards[0] ?? null;
  return { card, counts, congratulations: card === null };
}

/** Every deck the person studies, in deck-list order, with its three numbers. */
export function deckListCounts(db: DB, userId: string, clock: SchedClock): { deck: DeckRow; counts: DeckCounts }[] {
  return decksFor(db, userId).map((deck) => ({ deck, counts: deckCounts(db, userId, deck.id, clock) }));
}
