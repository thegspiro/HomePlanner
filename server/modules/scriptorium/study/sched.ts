import { FSRSAlgorithm, S_MAX, S_MIN, default_w, type Grade } from 'ts-fsrs';
import { dayOf, daySpan, shiftDay, startOfDay, tz } from '../../calendar/time.ts';
import { balancedReviewDays, type Load } from './balance.ts';
import { fuzzBounds, learningFuzzSecs } from './fuzz.ts';

export type { Load } from './balance.ts';

/**
 * The new Remembrall's scheduler: Anki 26's card state machine, one schedule per card per person.
 *
 * new → learning steps → review → (Again) relearning steps → review, exactly as the Anki engine's
 * `rslib/src/scheduler/states/*.rs` does it, checked step for step against outputs recorded from
 * the real engine (`test/fixtures/remembrall-golden.json`, ISC-123). The memory model is FSRS-6,
 * computed with ts-fsrs's memory functions (`init_*`, `next_difficulty`, `next_recall_stability`,
 * `next_forget_stability`, `next_short_term_stability`, `forgetting_curve`), never with ts-fsrs's
 * own `repeat()`: ts-fsrs counts days in UTC calendar days and has its own steps, fuzz and caps.
 *
 * Days are family days (`dayOf` in calendar/time.ts, the same day Tasks uses): a review card is due
 * on a day, a learning card at an instant, and FSRS's elapsed days are family days between the last
 * answer and today. The day turns over at midnight (Alex's yes, 2026-11-14 13:45).
 *
 * Nothing here applies the old wrapper's household balancer, easy days, five-year cap or its own
 * fuzz. What it applies is Anki's, all three drawn from the one fuzz number passed in, as Anki
 * draws them from one seed: the review fuzz (`fuzz.ts`), Anki's per-person load balancer over the
 * person's own day counts when the caller passes them (`balance.ts`, ISC-131), and the learning-step
 * fuzz on the written delay (ISC-132). The buttons show the unfuzzed step, as Anki's do.
 *
 * PURE: no database, no clock. Every input is an argument.
 */

export type CardType = 0 | 1 | 2 | 3;
export const NEW = 0;
export const LEARNING = 1;
export const REVIEW = 2;
export const RELEARNING = 3;

export const BUTTONS = ['again', 'hard', 'good', 'easy'] as const;
export type Button = (typeof BUTTONS)[number];
/** Anki's ratings: 1 Again, 2 Hard, 3 Good, 4 Easy. */
export type Rating = 1 | 2 | 3 | 4;
export const RATING: Record<Button, Rating> = { again: 1, hard: 2, good: 3, easy: 4 };

/**
 * One person's schedule for one card: the columns of `scriptorium_card_state` that the scheduler
 * reads and writes. No row is a new card (pass `null`).
 *
 * `step` is Anki's `left`: how many learning (type 1) or relearning (type 3) steps remain,
 * counting the one the card is waiting on. A new card answered Good on 1m 10m steps has `step` 1.
 * Storing what remains, not an index, is what Anki does, and it keeps a card sensible when a parent
 * changes the deck's steps.
 */
export type SchedCard = {
  type: CardType;
  /** Learning and relearning: the instant it is due, ISO. */
  due_at: string | null;
  /** Review: the family day it is due, `YYYY-MM-DD`. */
  due_day: string | null;
  interval_days: number;
  stability: number | null;
  difficulty: number | null;
  step: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  last_review_day: string | null;
  suspended: 0 | 1;
  leech: 0 | 1;
};

/** A deck's options, as far as the scheduler needs them. Steps in minutes. */
export type SchedOptions = {
  learningSteps: readonly number[];
  relearningSteps: readonly number[];
  desiredRetention: number;
  maxIntervalDays: number;
  leechThreshold: number;
  leechAction: 'tag' | 'suspend';
  /** FSRS-6 weights (21), or FSRS-4.5/5 (17/19), filled to 21 the way Anki fills them. */
  weights: readonly number[];
};

/** FSRS-6's stock weights, which are also the Anki 26 engine's defaults (checked by the golden file). */
export const FSRS6_DEFAULT_WEIGHTS: readonly number[] = Object.freeze([...default_w]);

/** Anki's new-deck defaults, stock FSRS-6 weights included (the golden file's `stock` set). */
export const ANKI_DEFAULT_OPTIONS: SchedOptions = Object.freeze({
  learningSteps: Object.freeze([1, 10]),
  relearningSteps: Object.freeze([10]),
  desiredRetention: 0.9,
  maxIntervalDays: 36500,
  leechThreshold: 8,
  leechAction: 'tag',
  weights: FSRS6_DEFAULT_WEIGHTS,
}) as SchedOptions;

/**
 * The family's own memory weights (ISC-133, Alex 2026-11-14 17:45): the 17 FSRS-4.5 weights in
 * the Family Verses deck file's `Scripture_Memory` preset, filled to FSRS-6's 21 as Anki 26 fills them
 * (w4 += 2·w5, w5 = ln(3·w5 + 1)/3, w6 += 0.5, w17 = w18 = w19 = 0, decay 0.5). These are the
 * golden file's `family.params_as_used`, which the tool checked against the engine's first answers;
 * `weightsAsUsed(params_file)` gives the same 21. With them a new card's Easy reads 11d, the time the
 * approved study screen shows (stock FSRS-6 reads 8d).
 */
export const FAMILY_VERSES_WEIGHTS: readonly number[] = Object.freeze([
  0.37658116, 0.98232794, 4.1386, 10.795714, 6.7774005, 0.44114187, 1.3556507, 0.00516644, 1.912026, 0.16904454, 1.2988026,
  2.082191, 0.06985705, 0.25424892, 1.5630045, 0.3520307, 3.1138184, 0, 0, 0, 0.5,
]);

/**
 * Every deck's default options: Anki's stock preset (ISC-41: Family Verses launches on it) with the
 * deck file's own weights. A deck whose stored `weights` is null schedules with these weights.
 */
export const DECK_OPTIONS_DEFAULTS: SchedOptions = Object.freeze({
  ...ANKI_DEFAULT_OPTIONS,
  weights: FAMILY_VERSES_WEIGHTS,
}) as SchedOptions;

/** When it is: an instant, and the zone whose midnight turns the family day over. */
export type SchedClock = { now: number; zone?: string };

export type Memory = { stability: number; difficulty: number };

/** What one button would do. Anki's `CardState`, flattened. */
export type NextState =
  | { kind: 'learning'; remainingSteps: number; scheduledSecs: number; memory: Memory }
  | {
      kind: 'relearning';
      remainingSteps: number;
      scheduledSecs: number;
      /** The review interval the card returns to when its relearning steps end. */
      reviewDays: number;
      lapses: number;
      leeched: boolean;
      memory: Memory;
    }
  | { kind: 'review'; scheduledDays: number; lapses: number; leeched: boolean; memory: Memory };

export type NextStates = Record<Button, NextState>;

/**
 * When a state brings the card back: in seconds, or in days once a learning step would end on or
 * after the day turns over (Anki's `maybe_as_days`: a 10-minute step answered at 23:55 is due
 * tomorrow, a whole day, and its button reads `1d`).
 */
export type Interval = { secs: number } | { days: number };

// ── the day ─────────────────────────────────────────────────────────────────────────────────────

export function todayOf(clock: SchedClock): string {
  return dayOf(clock.now, clock.zone ?? tz());
}

/** The instant the family day after `clock.now` begins. */
export function nextDayAt(clock: SchedClock): number {
  return startOfDay(shiftDay(todayOf(clock), 1), clock.zone ?? tz());
}

/** Whole seconds until the day turns over, as Anki counts them (integer-second clock). */
export function secsUntilRollover(clock: SchedClock): number {
  const nowSecs = Math.floor(clock.now / 1000);
  return Math.max(0, Math.floor(nextDayAt(clock) / 1000) - nowSecs);
}

/** Family days from the card's last answer to today; 0 for a card never answered. */
export function elapsedDays(card: SchedCard | null, clock: SchedClock): number {
  if (!card?.last_review_day) return 0;
  return Math.max(0, daySpan(card.last_review_day, todayOf(clock)) - 1);
}

// ── FSRS memory ─────────────────────────────────────────────────────────────────────────────────

type Engine = { algo: FSRSAlgorithm; w: readonly number[] };
const engines = new Map<string, Engine>();

/**
 * ts-fsrs's algorithm with these weights and this retention. Short-term is off in ts-fsrs's own
 * sense (it would otherwise clamp a 0 in w19, which the Family Verses weights have); the same-day
 * rule Anki applies is applied below by hand, from ts-fsrs's `next_short_term_stability`.
 */
function engine(weights: readonly number[], retention: number): Engine {
  const key = `${retention}|${weights.join(',')}`;
  let found = engines.get(key);
  if (!found) {
    const algo = new FSRSAlgorithm({
      w: [...weights],
      request_retention: retention,
      maximum_interval: S_MAX,
      enable_fuzz: false,
      enable_short_term: false,
      relearning_steps: [],
      learning_steps: [],
    });
    found = { algo, w: algo.parameters.w };
    engines.set(key, found);
  }
  return found;
}

/** The weights as the engine uses them: 17 or 19 are filled to 21 as Anki fills them. */
export function weightsAsUsed(weights: readonly number[]): readonly number[] {
  return engine(weights, 0.9).w;
}

const clampS = (s: number) => Math.min(Math.max(s, S_MIN), S_MAX);

/**
 * FSRS-6's next memory for one rating, as fsrs-rs computes it: a new card starts from the initial
 * stability and difficulty; a same-day answer uses the short-term stability; Again after a gap uses
 * the post-lapse stability capped at S / e^(w17·w18); any other answer the recall stability.
 */
export function nextMemory(memory: Memory | null, days: number, rating: Rating, weights: readonly number[], retention: number): Memory {
  const { algo, w } = engine(weights, retention);
  const g = rating as Grade;
  if (!memory) {
    return {
      stability: clampS(algo.init_stability(g)),
      difficulty: Math.min(Math.max(algo.init_difficulty(g), 1), 10),
    };
  }
  const { stability: s, difficulty: d } = memory;
  let next: number;
  if (days === 0) {
    next = algo.next_short_term_stability(s, g);
  } else {
    const r = algo.forgetting_curve(days, s);
    if (rating === 1) {
      next = Math.min(algo.next_forget_stability(d, s, r), s / Math.exp(w[17] * w[18]));
    } else {
      next = algo.next_recall_stability(d, s, r, g);
    }
  }
  return { stability: clampS(next), difficulty: algo.next_difficulty(d, g) };
}

/** FSRS's interval for a stability at a retention, in fractional days (unrounded, as fsrs-rs returns it). */
export function fsrsInterval(stability: number, weights: readonly number[], retention: number): number {
  return stability * retentionScale(weights, retention);
}

/** ts-fsrs's rounding: to 8 decimal places. */
const to8 = (x: number) => Math.round(x * 1e8) / 1e8;

/**
 * FSRS-6's scale from stability to the interval that lands on the desired retention: the forgetting
 * curve solved for time, (r^(1/decay) - 1) / curve, with ts-fsrs's own operations and rounding, so the
 * value is the library's to the last bit (test/remembrall-fsrs.test.ts holds the two equal).
 */
export function retentionScale(weights: readonly number[], retention: number): number {
  const decay = -weights[20]!;
  const curve = to8(Math.exp(Math.pow(decay, -1) * Math.log(0.9)) - 1);
  return to8((Math.pow(retention, 1 / decay) - 1) / curve);
}

type FsrsNext = { memory: Memory; interval: number };

function fsrsNextStates(memory: Memory | null, days: number, opts: SchedOptions): Record<Button, FsrsNext> {
  const out = {} as Record<Button, FsrsNext>;
  for (const button of BUTTONS) {
    const m = nextMemory(memory, days, RATING[button], opts.weights, opts.desiredRetention);
    out[button] = { memory: m, interval: fsrsInterval(m.stability, opts.weights, opts.desiredRetention) };
  }
  return out;
}

/**
 * The card keeps its memory rounded, as Anki's card does: stability to 4 places, difficulty to 3,
 * rounded in 32-bit floats (`(x * 10^n).round() / 10^n` on f32). The next answer starts from these.
 */
export function storedMemory(memory: Memory): Memory {
  const r = (x: number, places: number) => {
    const scale = 10 ** places;
    return Math.round(Math.fround(Math.fround(x) * scale)) / scale;
  };
  return { stability: r(memory.stability, 4), difficulty: r(memory.difficulty, 3) };
}

// ── Anki's learning steps (rslib states/steps.rs) ───────────────────────────────────────────────

const secsOf = (minutes: number) => Math.trunc(minutes * 60);

function maybeRoundInDays(secs: number): number {
  return secs > 86_400 ? Math.round(secs / 86_400) * 86_400 : secs;
}

class Steps {
  constructor(private readonly steps: readonly number[]) {}

  get length(): number {
    return this.steps.length;
  }

  private at(index: number): number | null {
    const minutes = this.steps[index];
    return minutes === undefined ? null : secsOf(minutes);
  }

  private index(remaining: number): number {
    const total = this.steps.length;
    return Math.min(Math.max(total - (remaining % 1000), 0), Math.max(total - 1, 0));
  }

  againDelay(): number | null {
    return this.at(0);
  }

  /** The first step: the mean of steps one and two, or 1.5 × a lone step (at most a day more). Later steps repeat. */
  hardDelay(remaining: number): number | null {
    const idx = this.index(remaining);
    const current = this.at(idx);
    if (current === null) return null;
    if (idx > 0) return current;
    const next = this.at(1);
    if (next !== null) return maybeRoundInDays(Math.trunc((current + next) / 2));
    return maybeRoundInDays(Math.min(Math.trunc((current * 3) / 2), current + 86_400));
  }

  goodDelay(remaining: number): number | null {
    return this.at(this.index(remaining) + 1);
  }

  remainingForGood(remaining: number): number {
    return Math.max(this.steps.length - (this.index(remaining) + 1), 0);
  }
}

/** Anki's leech rule: at the threshold, then every half threshold (rounded up) after it. */
export function leechThresholdMet(lapses: number, threshold: number): boolean {
  if (threshold <= 0) return false;
  const half = Math.max(Math.ceil(threshold / 2), 1);
  return lapses >= threshold && (lapses - threshold) % half === 0;
}

// ── the state machine ───────────────────────────────────────────────────────────────────────────

function cardMemory(card: SchedCard | null): Memory | null {
  if (!card || card.type === NEW || card.stability === null || card.difficulty === null) return null;
  return { stability: card.stability, difficulty: card.difficulty };
}


/**
 * Anki's `minimum_review_fuzz_interval` (rslib states/fuzz.rs): the least a passing review may be
 * given. When FSRS's interval rounds above the card's last one, at least a day more; when it does
 * not but the last one still lies inside the new interval's fuzz range, no less than the last one;
 * when it has shrunk past that (new weights or retention), nothing is held back (0, then 1).
 */
function minimumReviewFuzzInterval(interval: number, previous: number, maximum: number): number {
  if (Math.round(interval) > previous) return previous + 1;
  if (previous <= fuzzBounds(interval, 1, maximum).upper) return previous;
  return 0;
}

/**
 * What each of the four buttons would do to this card now. `fuzz` is the card's fuzz number for
 * this answer (`fuzzFactor(cardId, reps)`), or null for Anki's unfuzzed schedule. `load` is the
 * person's own day counts for Anki's load balancer (see `Load` in balance.ts), or null to leave it
 * out (Anki's balancer then has nothing to weigh and its plain fuzz decides).
 *
 * Every review interval is fuzzed and balanced exactly where Anki's `with_review_fuzz` is called,
 * on the same value (the interval rounded first where Anki rounds it), and every interval a card
 * is given, the Again one included, stays at or under the deck's maximum interval.
 */
export function nextStates(card: SchedCard | null, opts: SchedOptions, clock: SchedClock, fuzz: number | null, load: Load | null = null): NextStates {
  const type: CardType = card?.type ?? NEW;
  const fsrs = fsrsNextStates(cardMemory(card), type === NEW ? 0 : elapsedDays(card, clock), opts);
  const max = Math.max(opts.maxIntervalDays, 1);
  const fuzzed = (interval: number, minimum: number) => balancedReviewDays(fuzz, interval, Math.min(Math.max(minimum, 1), max), max, load);
  /** Anki's `interval.round().max(1.0)`, the value most graduations fuzz. */
  const whole = (interval: number) => Math.max(Math.round(interval), 1);
  /** The Again interval a lapse keeps for when its relearning ends, held to the deck maximum. */
  const failed = Math.min(whole(fsrs.again.interval), max);
  const lapses = card?.lapses ?? 0;

  if (type === NEW || type === LEARNING) {
    const steps = new Steps(opts.learningSteps);
    const remaining = type === NEW ? steps.length : card!.step;
    const learn = (button: Button, remainingSteps: number, scheduledSecs: number): NextState => ({
      kind: 'learning',
      remainingSteps,
      scheduledSecs,
      memory: fsrs[button].memory,
    });
    const review = (button: Button, scheduledDays: number): NextState => ({
      kind: 'review',
      scheduledDays,
      lapses,
      leeched: false,
      memory: fsrs[button].memory,
    });
    const graduate = (button: Button) => fuzzed(whole(fsrs[button].interval), 1);
    const again = steps.againDelay();
    const hard = steps.hardDelay(remaining);
    const good = steps.goodDelay(remaining);
    const easyMinimum = fuzzed(fsrs.good.interval, 1) + 1;
    return {
      again: again !== null ? learn('again', steps.length, again) : review('again', graduate('again')),
      hard: hard !== null ? learn('hard', remaining, hard) : review('hard', graduate('hard')),
      good: good !== null ? learn('good', steps.remainingForGood(remaining), good) : review('good', graduate('good')),
      easy: review('easy', fuzzed(whole(fsrs.easy.interval), easyMinimum)),
    };
  }

  const relearn = new Steps(opts.relearningSteps);

  if (type === REVIEW) {
    const lapsed = lapses + 1;
    const leeched = leechThresholdMet(lapsed, opts.leechThreshold);
    const againDelay = relearn.againDelay();
    // A passing answer never comes back sooner than the card's current interval while that
    // interval still lies in the new one's fuzz range, and when FSRS says longer it comes back at
    // least a day longer, even after fuzz; then hard < good < easy, a day apart (Anki's
    // `passing_fsrs_review_intervals`). Read off the engine's output: a review answered again the
    // same day (short-term stability still 10.97 on a 12-day card) reads Hard 12d, not 11d (golden
    // `same-day-review` #4); a 12-day card reviewed after one day, FSRS Hard 14.66, fuzzes to 13d at
    // the bottom of its band, never 12d (`early-reviews` #4, fuzzed). "Longer" compares the rounded
    // interval: a 1-day card with FSRS Hard 1.47 reads Hard 1d (`two-lapses` #7).
    const last = card!.interval_days;
    const atLeast = (interval: number) => minimumReviewFuzzInterval(interval, last, max);
    const hard = fuzzed(fsrs.hard.interval, Math.max(atLeast(fsrs.hard.interval), 1));
    const good = fuzzed(fsrs.good.interval, Math.max(atLeast(fsrs.good.interval), hard + 1));
    const easy = fuzzed(fsrs.easy.interval, Math.max(atLeast(fsrs.easy.interval), good + 1));
    const passing = (button: Button, scheduledDays: number): NextState => ({
      kind: 'review',
      scheduledDays,
      lapses,
      leeched: false,
      memory: fsrs[button].memory,
    });
    return {
      again:
        againDelay !== null
          ? {
              kind: 'relearning',
              remainingSteps: relearn.length,
              scheduledSecs: againDelay,
              reviewDays: failed,
              lapses: lapsed,
              leeched,
              memory: fsrs.again.memory,
            }
          : { kind: 'review', scheduledDays: failed, lapses: lapsed, leeched, memory: fsrs.again.memory },
      hard: passing('hard', hard),
      good: passing('good', good),
      easy: passing('easy', easy),
    };
  }

  // RELEARNING (Anki's relearning.rs): while steps remain the card keeps its lapse interval; when
  // they run out it returns to review at FSRS's interval, fuzzed, balanced and held to the maximum.
  const remaining = card!.step;
  const reviewDays = Math.min(Math.max(card!.interval_days, 1), max);
  const relearning = (button: Button, remainingSteps: number, scheduledSecs: number, days: number): NextState => ({
    kind: 'relearning',
    remainingSteps,
    scheduledSecs,
    reviewDays: days,
    lapses,
    leeched: false,
    memory: fsrs[button].memory,
  });
  const back = (button: Button, scheduledDays: number): NextState => ({
    kind: 'review',
    scheduledDays,
    lapses,
    leeched: false,
    memory: fsrs[button].memory,
  });
  const graduate = (button: Button) => fuzzed(whole(fsrs[button].interval), 1);
  const againDelay = relearn.againDelay();
  const hard = relearn.hardDelay(remaining);
  const good = relearn.goodDelay(remaining);
  return {
    again: againDelay !== null ? relearning('again', relearn.length, againDelay, failed) : back('again', graduate('again')),
    hard: hard !== null ? relearning('hard', remaining, hard, reviewDays) : back('hard', graduate('hard')),
    good: good !== null ? relearning('good', relearn.remainingForGood(remaining), good, reviewDays) : back('good', graduate('good')),
    easy: back('easy', fuzzed(whole(fsrs.easy.interval), fuzzed(fsrs.good.interval, 1) + 1)),
  };
}


/** When a state brings the card back, with Anki's day-barrier rule for learning steps. */
export function intervalOf(state: NextState, clock: SchedClock): Interval {
  if (state.kind === 'review') return { days: state.scheduledDays };
  const until = secsUntilRollover(clock);
  if (state.scheduledSecs >= until) return { days: Math.floor((state.scheduledSecs - until) / 86_400) + 1 };
  return { secs: state.scheduledSecs };
}

export type Answered = {
  /** The person's schedule after the answer. */
  card: SchedCard;
  /** The state the pressed button chose (full-precision memory, as recorded in the answer row). */
  state: NextState;
  /** The time the pressed button showed (unfuzzed for a learning step, as Anki's button is). */
  interval: Interval;
  /**
   * A learning or relearning step due later today: the seconds actually written, the step plus
   * Anki's learning fuzz (ISC-132). Null for a review, or for a step that waits for a later day.
   */
  delaySecs: number | null;
  /** This answer made the card a leech (Anki's threshold rule). */
  leeched: boolean;
};

/**
 * Answer a card. Returns the new schedule row; writes nothing. `fuzz` and `load` must be the same
 * the button times were described with, so the day a button said is the day written, and a
 * learning step is written as the step it said plus Anki's learning fuzz (ISC-22).
 */
export function answerCard(
  card: SchedCard | null,
  rating: Rating,
  opts: SchedOptions,
  clock: SchedClock,
  fuzz: number | null,
  load: Load | null = null,
): Answered {
  const button = BUTTONS[rating - 1];
  const state = nextStates(card, opts, clock, fuzz, load)[button];
  const interval = intervalOf(state, clock);
  const zone = clock.zone ?? tz();
  const today = todayOf(clock);
  const memory = storedMemory(state.memory);
  const leeched = state.kind !== 'learning' && state.leeched;
  const base = {
    stability: memory.stability,
    difficulty: memory.difficulty,
    reps: (card?.reps ?? 0) + 1,
    lapses: state.kind === 'learning' ? (card?.lapses ?? 0) : state.lapses,
    last_review_at: new Date(clock.now).toISOString(),
    last_review_day: today,
    suspended: (leeched && opts.leechAction === 'suspend' ? 1 : (card?.suspended ?? 0)) as 0 | 1,
    leech: (leeched || card?.leech === 1 ? 1 : 0) as 0 | 1,
  };
  let next: SchedCard;
  let delaySecs: number | null = null;
  if (state.kind === 'review') {
    next = {
      ...base,
      type: REVIEW,
      due_at: null,
      due_day: shiftDay(today, state.scheduledDays),
      interval_days: state.scheduledDays,
      step: 0,
    };
  } else {
    // As Anki's `apply_learning_state`: whether the step waits for a later day is decided on the
    // bare step; a step due today is then written with the learning fuzz added.
    if ('secs' in interval) delaySecs = learningFuzzSecs(fuzz, interval.secs);
    const dueAt = delaySecs !== null ? clock.now + delaySecs * 1000 : startOfDay(shiftDay(today, (interval as { days: number }).days), zone);
    next = {
      ...base,
      type: state.kind === 'learning' ? LEARNING : RELEARNING,
      due_at: new Date(dueAt).toISOString(),
      due_day: null,
      interval_days: state.kind === 'learning' ? 0 : state.reviewDays,
      step: state.remainingSteps,
    };
  }
  return { card: next, state, interval, delaySecs, leeched };
}
