import { dayKey } from './day.ts';
import { maxLevelFor, type Rung } from './ladder-order.ts';
import {
  emptyState,
  grade as gradeState,
  type Grade,
  type ReviewStateRow,
} from './scheduler.ts';

/**
 * ONE grader for a verse, used three ways: the migration, undo, and grading.
 *
 * Everything here is PURE — no database, no clock beyond the timestamps it is
 * handed, no random source. That is load-bearing rather than tidy. `ISC-81`
 * says a lost schedule rebuilds exactly from the review log, and the verse path
 * makes the same promise one level up: `verse_state` is a FUNCTION of that
 * verse's reviews, which is what lets undo simply replay the log and lets the
 * migration derive the children's ladders from history nobody wrote down.
 *
 * The two rules worth reading twice:
 *
 *   1. ONE FSRS grade per family day. Three recalls of one verse in a sitting
 *      are worth about one a week later (Karpicke & Bauernschmidt 2011: 25% vs
 *      26%, against 49–75% when spaced across other items). So the first graded
 *      answer of the day moves the schedule and the rest move only the ladder.
 *   2. FSRS's own same-day retry steps are OFF for a verse (`shortTerm: false`).
 *      The verse path has a same-day step already, and it is a better one: the
 *      climb comes back at a HARDER prompt instead of the same one in ten
 *      minutes.
 */

/** Rungs she may gain in one sitting. Beyond this, the verse waits for its due. */
export const MAX_CLIMBS_PER_DAY = 3;

/** Prompts one verse may take in one sitting, climbs and retries together. */
export const MAX_SHOWS_PER_DAY = 6;

/** Mirrors the `verse_state` columns, one for one. */
export type VerseState = {
  note_id: string;
  user_id: string;
  level: number;
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  last_review: string | null;
  read_at: string | null;
  graded_on: string | null;
  session_day: string | null;
  climbs: number;
  shows: number;
  pending: number;
  suspended: number;
  buried_on: string | null;
  leech: number;
  leech_at: string | null;
};

/**
 * One row of the log, as `reviews` stores it.
 *
 * `level_before` is the whole reason this type is not just a rating: a row
 * written by the verse path names the rung that was on screen, and a row
 * written before this design does not. The grader treats the two differently
 * because they mean different things — see `stepVerse`.
 */
export type VerseAnswer = {
  /** 0 read-through · 1 again · 2 hard · 3 good · 4 easy. */
  rating: number;
  reviewed_at: string;
  card_id?: string | null;
  /**
   * The fitted parameter set in force WHEN THIS ANSWER WAS GIVEN.
   *
   * `reviews.params_id` exists for exactly this. Folding a log under today's
   * weights means a refit rewrites history: undo an answer after an optimiser
   * run and the schedule comes back different from the one she had a moment
   * ago, for a reason nobody can see. Null is stock FSRS, which is also what a
   * row written before the optimiser existed means.
   */
  params_id?: string | null;
  level_before?: number | null;
  state_before?: number | null;
  /**
   * The due date that answer actually set, as the log recorded it.
   *
   * FSRS says roughly WHEN; `placeDue` and the household balancer then decide
   * which day, reading how busy the whole house already is — which is not a
   * function of this verse's history and therefore cannot be recomputed from
   * it. So the log wins: a replay that recomputed the due would land the verse
   * on a different evening than the live answer did, and undo would silently
   * move the children's schedules. The card path already does exactly this
   * (`undoLast` restores `due_after` verbatim); this is the same fact one level
   * up. Absent — a row written before this design, or a test with no balancer —
   * and FSRS's own answer stands.
   */
  due_after?: string | null;
};

export type VerseGradeOptions = {
  note_id: string;
  user_id: string;
  retention?: number;
  /**
   * The weights for a row, resolved per row from its own `params_id`.
   *
   * A fixed array is still accepted for the live path, where every answer is
   * being given under the weights in force right now. RETENTION has no per-row
   * record at all — `reviews` never stored it — so a refit of that one dial
   * does still drift a replayed schedule, and that is a known cost rather than
   * an oversight: recording it is a schema change for a later lane.
   */
  weights?: number[] | null | ((paramsId: string | null) => number[] | null);
  leech_threshold?: number;
  /** Where an empty log starts its clock. Ignored when the log has rows. */
  at?: Date;
  /**
   * Cloze cards that are not rungs, and the rung each one collapses into.
   *
   * Legacy rows and historical modern prompts whose cloze is no longer a
   * kept rung consult this mapping. Live grading already owns the current
   * rung. See `ladder-order.ts` § collapsedRungs.
   */
  collapsed?: ReadonlyMap<string, number>;
  /** Internal replay lane: historical prompts retain their meaning after a rung insertion. */
  replay?: boolean;
};

export function emptyVerseState(
  noteId: string,
  userId: string,
  at = new Date(),
): VerseState {
  const card = emptyState(noteId, userId, at);
  return {
    note_id: noteId,
    user_id: userId,
    level: 0,
    due: card.due,
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: card.elapsed_days,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    last_review: card.last_review,
    read_at: null,
    graded_on: null,
    session_day: null,
    climbs: 0,
    shows: 0,
    pending: 0,
    suspended: 0,
    buried_on: null,
    leech: 0,
    leech_at: null,
  };
}

function rungIndexOf(
  rungs: readonly Rung[],
  cardId: string | null | undefined,
  collapsed?: ReadonlyMap<string, number>,
): number | null {
  if (!cardId) return null;
  const found = rungs.find((rung) => rung.card_id === cardId);
  if (found) return found.index;
  // A blank the ladder collapsed into the one below it. She still answered it,
  // and the rung below is the most it can honestly be read as.
  return collapsed?.get(cardId) ?? null;
}

/**
 * Answer one prompt.
 *
 * The returned state is new; the one passed in is never mutated, because the
 * fold in `replayVerse` and the undo path both depend on being able to hand the
 * same state to this twice and get the same answer.
 */
export function stepVerse(
  state: VerseState,
  answer: VerseAnswer,
  rungs: readonly Rung[],
  opts: VerseGradeOptions,
): VerseState {
  const at = new Date(answer.reviewed_at);
  const day = dayKey(at);
  const maxLevel = maxLevelFor(rungs);
  // With no ladder there is nothing to cap against — a caller replaying a note
  // whose cards have gone should not have its levels silently flattened to 0.
  const ceiling = rungs.length > 0 ? maxLevel : Number.POSITIVE_INFINITY;
  const cap = (level: number) => Math.max(0, Math.min(level, ceiling));

  const next: VerseState = { ...state };
  if (opts.replay && answer.rating !== 0 && answer.level_before != null) {
    // Modern logs name both the card actually answered and its old numeric
    // position. A new scramble shifts positions, not the answer's meaning.
    // Live grading continues from server-owned state; only replay translates.
    const promptLevel = rungIndexOf(rungs, answer.card_id, opts.collapsed);
    if (promptLevel !== null) next.level = cap(promptLevel);
  }

  // A new day is a new sitting. Yesterday's climbs bought yesterday's practice.
  if (next.session_day !== day) {
    next.session_day = day;
    next.climbs = 0;
    next.shows = 0;
    next.pending = 0;
  }
  // What the sitting has already spent, BEFORE this prompt. The level may only
  // rise while there is room for a climb — otherwise eight Goods through a
  // stale tab or an agent lane walk a verse she met this morning to the top of
  // its ladder, and the caps become advice rather than a bound. The queue stops
  // OFFERING a capped verse; this is what stops it being answered.
  const spentClimbs = next.climbs >= MAX_CLIMBS_PER_DAY;
  const spentShows = next.shows >= MAX_SHOWS_PER_DAY;
  const levelBefore = next.level;
  next.shows += 1;

  // The read-through: the verse shown whole, with nothing asked. It marks the
  // verse as met and never touches FSRS — grading a recall she was not asked
  // for would tell the scheduler something that did not happen.
  if (answer.rating === 0) {
    next.level = cap(Math.max(next.level, 1));
    next.read_at = at.toISOString();
    // Reading preserves the pre-existing due time, which can precede the first
    // answer. The recorded after-image is the only way replay can recover it.
    if (opts.replay && answer.due_after) next.due = answer.due_after;
    return next;
  }

  if (answer.rating < 1 || answer.rating > 4) {
    throw new RangeError(`a verse answer is rated 0 through 4, not ${answer.rating}`);
  }
  const rating = answer.rating as Grade;
  const good = rating === 3 || rating === 4;

  if (answer.level_before === null || answer.level_before === undefined) {
    // A LEGACY row, from when every blank was its own card. It is an answer
    // about a card, not a claim about a ladder, so it is read conservatively:
    // getting a rung right proves she has that rung, and only if she had seen
    // the card before — a Good on first sight is a card being introduced, not a
    // level earned. A row whose card is outside the ladder (the reference
    // quiz, for example) still counts for FSRS and moves no level.
    // The #84 replay treated legacy scrambles as non-rung variants. Giving
    // their old misses an early-rung setback would rewrite earned progress.
    const legacyVariant = rungs.some((rung) => rung.card_id === answer.card_id && rung.kind === 'scr');
    const rung = legacyVariant ? null : rungIndexOf(rungs, answer.card_id, opts.collapsed);
    if (rung !== null) {
      if (good && (answer.state_before ?? 0) !== 0) {
        next.level = cap(Math.max(next.level, rung + 1));
      } else if (rating === 1) {
        next.level = Math.max(1, Math.min(next.level, rung));
      }
    }
  } else if (good) {
    // Held at the caps. A miss may still step DOWN past them — being wrong is
    // always worth hearing, and sending her back to a prompt she can get right
    // is the point of the floor.
    if (!spentClimbs && !spentShows) next.level = cap(next.level + 1);
  } else if (rating === 1) {
    next.level = Math.max(1, next.level - 1);
  }
  // Hard holds the rung it was answered on, deliberately: "nearly" is not a
  // reason to make the next prompt harder, nor to undo the last climb.

  // ── the schedule: at most once a day ──────────────────────────────────────
  if (next.graded_on !== day) {
    const row: ReviewStateRow = {
      // The FSRS fuzz seed reads `card_id`, so passing the note id here is what
      // spreads two verses learned in the same second onto different days.
      card_id: next.note_id,
      user_id: next.user_id,
      due: next.due,
      stability: next.stability,
      difficulty: next.difficulty,
      elapsed_days: next.elapsed_days,
      scheduled_days: next.scheduled_days,
      learning_steps: next.learning_steps,
      reps: next.reps,
      lapses: next.lapses,
      state: next.state,
      last_review: next.last_review,
    };
    const { next: scheduled } = gradeState(row, rating, at, {
      retention: opts.retention,
      weights:
        typeof opts.weights === 'function'
          ? opts.weights(answer.params_id ?? null)
          : opts.weights ?? null,
      shortTerm: false,
    });
    // The recorded due beats the computed one — but ONLY on a verse-path row.
    //
    // `reviews.due_after` is NOT NULL, so every legacy row carries one too, and
    // it is the due date of a CARD: a card in learning comes back in a minute,
    // and taking that would leave a verse in Review due sixty seconds after the
    // answer. Measured on the family's own database: thirteen of twenty-five
    // in-flight verses. `level_before` is what tells the two apart — a row that
    // names its rung is an answer about this verse, and only its due is ours.
    next.due =
      answer.level_before !== null && answer.level_before !== undefined
        ? answer.due_after ?? scheduled.due
        : scheduled.due;
    next.stability = scheduled.stability;
    next.difficulty = scheduled.difficulty;
    next.elapsed_days = scheduled.elapsed_days;
    next.scheduled_days = scheduled.scheduled_days;
    next.learning_steps = scheduled.learning_steps;
    next.reps = scheduled.reps;
    next.lapses = scheduled.lapses;
    next.state = scheduled.state;
    next.last_review = scheduled.last_review;
    next.graded_on = day;

    // Stuck, not suspended. Alex's call, unchanged from the card path: a verse
    // must never silently leave a child's rotation — the grown-ups get told.
    if (!next.leech && next.lapses >= (opts.leech_threshold ?? 8)) {
      next.leech = 1;
      next.leech_at = next.leech_at ?? at.toISOString();
    }
  }

  // ── does it come back later in this sitting? ──────────────────────────────
  //
  // `pending` is the verse path's own same-day step, and it is bounded twice:
  // three climbs, six prompts. Rawson & Dunlosky 2011 puts the useful number of
  // correct recalls in a first session at about three; past that the reps are
  // spent, and the honest thing is to let the verse wait for its due date.
  const room = next.shows < MAX_SHOWS_PER_DAY;
  if (good) {
    // A climb is counted when a rung is actually GAINED, and the verse comes
    // back only while another climb is still available. Counting the intent
    // instead — one climb per Good, then a fourth prompt to spend it on — is
    // how three climbs turned into four rungs, the last one at a prompt she had
    // just passed.
    if (next.level > levelBefore) next.climbs += 1;
    next.pending =
      room && next.climbs < MAX_CLIMBS_PER_DAY && next.level < maxLevel ? 1 : 0;
  } else {
    // Again comes back at the rung below; Hard comes back at the same one.
    // Neither is a climb, so neither spends a climb — the shows cap is what
    // stops a wobbly verse eating the whole sitting.
    next.pending = room ? 1 : 0;
  }

  return next;
}

/**
 * Rebuild a verse's state from its whole log.
 *
 * A fold of `stepVerse` with historical card-to-rung translation enabled — no
 * smoothing or correction pass. Current logs and live grading agree. The log
 * must be in the order it happened, oldest first, and must already have undone
 * answers removed; sorting or filtering it here would hide a caller's bug
 * inside the one function whose job is to be predictable.
 */
export function replayVerse(
  log: readonly VerseAnswer[],
  rungs: readonly Rung[],
  opts: VerseGradeOptions,
): VerseState {
  const base = emptyVerseState(
    opts.note_id,
    opts.user_id,
    log.length > 0 ? new Date(log[0]!.reviewed_at) : opts.at ?? new Date(),
  );
  return log.reduce((state, answer) => stepVerse(state, answer, rungs, { ...opts, replay: true }), base);
}
