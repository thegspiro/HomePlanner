import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  GenSeedStrategyWithCardId,
  Rating,
  State,
  StrategyMode,
  type Card,
  type FSRS,
} from 'ts-fsrs';
import type { DayLoad } from './prefs.ts';

/**
 * FSRS, wrapped.
 *
 * ts-fsrs 5.4.1 implements FSRS-6.0 (21 parameters). Everything schedule-shaped
 * goes through this file so the rest of the app never touches the algorithm and
 * a future parameter change is one edit.
 *
 * Everything here is PURE — no database, no clock beyond what it is handed.
 * That is load-bearing rather than tidy: `ISC-81` says a lost schedule rebuilds
 * exactly from the review log, and it can only do that if grading is a function
 * of its arguments.
 */

export type SchedulerOptions = {
  /** How often this person wants to remember. Per person, not per deck. */
  retention?: number;
  /** 21 FSRS-6 weights fitted to this person's own history, or stock. */
  weights?: number[] | null;
  /**
   * Whether FSRS may schedule its own same-day retries. Defaults to true.
   *
   * A CARD wants them: the 1m/10m loop is how a single fact gets rehearsed.
   * A VERSE does not, because the verse path already has a same-day step of its
   * own — the climb up the ladder, which comes back at a HARDER prompt rather
   * than the same one ten minutes later. Leaving FSRS's short-term steps on as
   * well is how one verse became nine retry loops in a sitting.
   */
  shortTerm?: boolean;
};

/**
 * One FSRS instance per distinct (retention, weights) pair.
 *
 * Building one is not free and grading happens per card per answer, so six
 * people with six parameter sets would otherwise pay for it on every keystroke.
 * The key is the whole configuration, so a refit gets a new instance rather
 * than a stale cached one.
 */
const instances = new Map<string, FSRS>();

function schedulerFor(opts: SchedulerOptions = {}): FSRS {
  const retention = opts.retention ?? 0.9;
  const weights = opts.weights ?? null;
  const shortTerm = opts.shortTerm ?? true;
  // The key is the WHOLE configuration. Leaving `shortTerm` out of it would
  // hand the verse path whichever instance the card path built first, and the
  // difference — same-day retry steps — is invisible in the returned schedule
  // until someone reads an interval in minutes that should have been days.
  const key = `${retention}|${weights ? weights.join(',') : 'stock'}|${shortTerm ? 'st' : 'no-st'}`;

  const cached = instances.get(key);
  if (cached) return cached;

  const made = fsrs(
    generatorParameters({
      // Fuzz jitters each interval a little so a batch of cards learned together
      // does not come due together forever after.
      enable_fuzz: true,
      enable_short_term: shortTerm,
      request_retention: retention,
      maximum_interval: 365 * 5,
      ...(weights ? { w: weights } : {}),
    }),
    // The DEFAULT seed is `review_time_reps_(difficulty × stability)`, which is
    // IDENTICAL for a batch of new cards graded in the same second — measured at
    // 1 distinct due date across 8 cards, i.e. fuzz doing nothing at all. Seeding
    // from the card id instead actually spreads them, and stays deterministic
    // (id and reps are both reproducible from the review log, so replay still
    // rebuilds a schedule exactly).
  ).useStrategy(StrategyMode.SEED, GenSeedStrategyWithCardId('cid'));

  instances.set(key, made);
  return made;
}

export { Rating, State };
export type Grade = Rating.Again | Rating.Hard | Rating.Good | Rating.Easy;
export const GRADES: Grade[] = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];

export type ReviewStateRow = {
  card_id: string;
  user_id: string;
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
};

export function emptyState(cardId: string, userId: string, at = new Date()): ReviewStateRow {
  return fromCard(cardId, userId, createEmptyCard(at));
}

export function toCard(row: ReviewStateRow): Card & { cid: string } {
  return {
    // `cid` is not part of the Card interface — it is the field the seed
    // strategy reads, so the fuzz for a card depends on which card it is.
    cid: row.card_id,
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state as State,
    last_review: row.last_review ? new Date(row.last_review) : undefined,
  };
}

export function fromCard(cardId: string, userId: string, c: Card): ReviewStateRow {
  return {
    card_id: cardId,
    user_id: userId,
    due: c.due.toISOString(),
    stability: c.stability,
    difficulty: c.difficulty,
    elapsed_days: c.elapsed_days,
    scheduled_days: c.scheduled_days,
    learning_steps: c.learning_steps,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state,
    last_review: c.last_review ? c.last_review.toISOString() : null,
  };
}

/**
 * Grade one card. Returns the new state and what to write to `reviews`.
 *
 * `at` is clamped forward to the last review. FSRS computes an elapsed time and
 * throws `Invalid delta_t` on a negative one — so a server clock stepping
 * backwards (an NTP correction, a VM resuming from a snapshot) would turn a
 * child's answer into a 500. Treating it as "no time has passed" is the honest
 * reading: the review still happened.
 */
export function grade(
  row: ReviewStateRow,
  rating: Grade,
  at = new Date(),
  opts: SchedulerOptions = {},
): { next: ReviewStateRow; dueBefore: string; stateBefore: number; clamped: boolean } {
  const last = row.last_review ? new Date(row.last_review) : null;
  const clamped = !!last && at < last;
  const when = clamped ? last! : at;

  const item = schedulerFor(opts).next(toCard(row), when, rating);
  return {
    next: fromCard(row.card_id, row.user_id, item.card),
    dueBefore: row.due,
    stateBefore: row.state,
    clamped,
  };
}

/**
 * What each of the four buttons would do, without doing it.
 * The review screen prints these under Again / Hard / Good / Easy.
 */
export function preview(
  row: ReviewStateRow,
  at = new Date(),
  opts: SchedulerOptions = {},
): Record<Grade, string> {
  const all = schedulerFor(opts).repeat(toCard(row), at);
  const out = {} as Record<Grade, string>;
  for (const g of GRADES) {
    out[g] = humanInterval(at, all[g].card.due);
  }
  return out;
}

// ── where a due date actually lands ──────────────────────────────────────────

/**
 * FSRS says *roughly when*; this says *which day*.
 *
 * Two things want a say once the interval is known, and neither is a property
 * of how well the card is known:
 *
 *   - **Easy Days.** A household has a rhythm. Sunday might be the lightest day
 *     of the week or the heaviest, and the scheduler should not have an opinion
 *     about which. All seven days are normal by default (Alex, 2026-07-27).
 *   - **The whole family's load.** Anki balances one person's workload because
 *     Anki only ever has one. We can see six schedules at once, so we can avoid
 *     the evening where every child has forty cards — which, in this house, is
 *     exactly the evening family devotions happens.
 *
 * The shift is bounded by roughly what fuzz would have done anyway, so it moves
 * a card within the noise the scheduler already tolerates rather than
 * overriding the interval it computed. Learning-step cards, which come back in
 * minutes, are never touched.
 *
 * `loadOn` and the calendar are injected rather than read from the database so
 * this stays a pure function — and so the household count can be taken once for
 * the whole window instead of once per candidate day. The weekday comes from
 * the calendar too, because `Date.getDay()` is the server's idea of the day and
 * the family lives in a timezone, not on a server.
 */
export function placeDue(
  due: Date,
  intervalDays: number,
  easyDays: DayLoad[],
  loadOn: (dayKey: string) => number,
  calendar: { dayKey: (d: Date) => string; weekday: (d: Date) => number },
): Date {
  const window = shiftWindow(intervalDays);
  if (window === 0) return due;

  // How many cards a day of this load level is "worth" avoiding. A reduced day
  // has to be about eight cards lighter before it wins; a minimum day, twenty.
  const PENALTY: Record<DayLoad, number> = { 0: 0, 1: 8, 2: 20 };

  let best = due;
  let bestScore = Infinity;

  for (let shift = -window; shift <= window; shift++) {
    const cand = new Date(due.getTime() + shift * 86_400_000);
    const load = loadOn(calendar.dayKey(cand)) + PENALTY[easyDays[calendar.weekday(cand)] ?? 0];
    // Ties go to the day FSRS picked, then to the earlier day — a card is
    // better reviewed slightly early than slightly late.
    const score = load * 1000 + Math.abs(shift) * 10 + (shift > 0 ? 1 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

/**
 * How far a card may move, in days.
 *
 * These are Anki's own fuzz bands rather than a percentage I picked — 15% up to
 * a week, 10% to twenty days, 5% beyond, and nothing at all below two and a
 * half days. A card in learning steps comes back in minutes, and moving it to
 * "tomorrow" is not a nudge, it is a different card.
 *
 * Two bounds of our own on top. Four days is the ceiling, because a fortnight
 * of drift on a two-year interval is still a fortnight even though it is
 * proportionally nothing. And above ninety days we stop bothering: Anki skips
 * balancing there too, and a card due in four years does not care which
 * Thursday it lands on.
 */
export function shiftWindow(intervalDays: number): number {
  if (!Number.isFinite(intervalDays) || intervalDays < 2.5 || intervalDays > 90) return 0;
  const band = intervalDays < 7 ? 0.15 : intervalDays < 20 ? 0.1 : 0.05;
  return Math.min(4, Math.max(1, Math.round(intervalDays * band)));
}

/** "<1m", "10m", "2d", "3mo", "1.4y" — short enough for a button. */
export function humanInterval(from: Date, to: Date): string {
  const mins = (to.getTime() - from.getTime()) / 60_000;
  if (mins < 1) return '<1m';
  if (mins < 60) return `${Math.round(mins)}m`;
  const hours = mins / 60;
  if (hours < 24) return `${Math.round(hours)}h`;
  const days = hours / 24;
  if (days < 30) return `${Math.round(days)}d`;
  const months = days / 30.44;
  if (months < 12) return `${Math.round(months)}mo`;
  return `${(days / 365.25).toFixed(1)}y`;
}

/** A card is "known" once it survives a long gap — the family's own bar. */
export const MASTERED_DAYS = 21;

export function isMastered(row: ReviewStateRow): boolean {
  return row.state === State.Review && row.scheduled_days >= MASTERED_DAYS;
}

/**
 * Anki's split: a card is "young" until its interval reaches three weeks.
 *
 * The same threshold the family already uses for "known", deliberately — one
 * bar, used by both the statistics and the home screen, so a number Alex reads
 * in one place means the same thing in the other.
 */
export function isMature(scheduledDays: number): boolean {
  return scheduledDays >= MASTERED_DAYS;
}
