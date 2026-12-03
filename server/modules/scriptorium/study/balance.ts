import { fuzzBounds, withReviewFuzz } from './fuzz.ts';

/**
 * Anki's load balancer, copied from the Anki 26.09.3 engine (rslib `scheduler/states/load_balancer.rs`).
 * Stock Anki ships it on, and so does the Remembrall (Alex, 2026-11-14 17:45; ISC-131).
 *
 * When a review interval is fuzzed, Anki does not pick any day in the fuzz range at random: it
 * weighs each day by how many of the person's cards are already due then, and draws a day by those
 * weights, so a person's reviews spread evenly. The weight of a day `t` days ahead with `n` cards
 * due is 1 when `n` is 0, and otherwise (1/n)^2.15 × (1/t)^3 × the sibling and easy-days modifiers,
 * all in 32-bit floats as Anki computes them. Easy days are every weekday at 100% (no effect; ISA
 * decision 17:45), so their modifier is 1 and is not computed here.
 *
 * Anki's draw is one random number in [0, 1) times the total weight, taken from the same seed as the
 * review fuzz (its first random number, so the same number as the fuzz draw). The Burrow does the
 * same with its own seeded number (`fuzzFactor` in fuzz.ts): Anki's random generator is not copied,
 * so the day differs from Anki's for the same card only through that number, never through the
 * weights or the candidate days. The golden check puts Anki's own number in and gets Anki's day.
 *
 * The caller supplies the person's day counts (`Load`), so this stays pure: no database, no clock.
 */

/** Anki's `MAX_LOAD_BALANCE_INTERVAL`: an interval, or a minimum, past this is not balanced. */
export const MAX_LOAD_BALANCE_INTERVAL = 90;
/** Anki's `LOAD_BALANCE_DAYS`, (90 × 1.1) as an integer: the day counts cover today and the next 98 days. */
export const LOAD_BALANCE_DAYS = 99;

/**
 * One person's load in one deck's options group, as Anki's balancer counts it.
 *
 * `dueByDay[i]` is how many of the person's cards in decks sharing these options have their due day
 * `i` days from today, for i from 0 to 98, whatever their state: Anki counts every card whose `due`
 * falls in the window (rslib storage `get_all_cards_due_in_range`), so a suspended or buried review
 * still counts, a day-learning card counts on its day, and the card being answered counts on its
 * own current due day. Missing entries count as 0.
 *
 * `siblingDays`, only when the deck buries review siblings (Anki passes the note only then): the days
 * from today on which any card of the same note is due, in any deck, the card itself included.
 */
export type Load = { dueByDay: readonly number[]; siblingDays?: readonly number[] };

const f32 = Math.fround;
const EXPONENT = f32(2.15);

// load_balancer.rs: a day with a sibling is made all but impossible, and days near it less likely.
const SIBLING_MODIFIER_STEPS = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5] as const;
const SIBLING_MODIFIER_RANGE = [1.0, 0.8, 0.6, 0.4, 0.2, 0.000001, 0.2, 0.4, 0.6, 0.8, 1.0].map(f32);

/** Anki's `calculate_sibling_modifiers`, for the days `before` to `after` ahead. */
export function siblingModifiers(before: number, after: number, siblingDays: readonly number[] | null | undefined): number[] {
  const modifiers = new Array<number>(after - before + 1).fill(1);
  for (const day of new Set(siblingDays ?? [])) {
    SIBLING_MODIFIER_STEPS.forEach((step, i) => {
      const target = day + step - before;
      if (target >= 0 && target < modifiers.length) modifiers[target] = f32(modifiers[target] * SIBLING_MODIFIER_RANGE[i]);
    });
  }
  return modifiers;
}

/** Anki's `powi(3)` on an f32: `a * (a * a)`, rounded at each step. */
const cube = (a: number) => f32(a * f32(a * a));

/** Each candidate day's weight, days `before` to `after` ahead (Anki's `select_weighted_interval`). */
export function balancerWeights(before: number, after: number, dueByDay: readonly number[], siblingDays: readonly number[] | null | undefined): number[] {
  const siblings = siblingModifiers(before, after, siblingDays);
  const weights: number[] = [];
  for (let day = before; day <= after; day++) {
    const count = dueByDay[day] ?? 0;
    if (count === 0) {
      weights.push(1);
      continue;
    }
    const countWeight = f32(Math.pow(f32(1 / count), EXPONENT));
    const dayWeight = cube(f32(1 / day));
    weights.push(f32(f32(countWeight * dayWeight) * siblings[day - before]));
  }
  return weights;
}

/** rand's `WeightedIndex::sample` for a draw `fraction` in [0, 1): the first day whose running total passes it. */
function weightedPick(weights: readonly number[], fraction: number): number | null {
  if (weights.length === 0) return null;
  let total = weights[0];
  const running: number[] = [];
  for (const w of weights.slice(1)) {
    running.push(total);
    total = f32(total + w);
  }
  if (!(total > 0)) return null;
  const chosen = f32(fraction * total);
  let index = 0;
  while (index < running.length && running[index] <= chosen) index++;
  return index;
}

/**
 * The fuzzed review interval in whole days, balanced across the person's load as Anki's
 * `StateContext::with_review_fuzz` does: the balancer's day when it applies, otherwise Anki's plain
 * fuzz (`withReviewFuzz`). It does not apply with the fuzz off, with no load given, with nothing due
 * in the window (Anki then has no days for the options group), or for an interval or minimum past 90.
 */
export function balancedReviewDays(fuzz: number | null, interval: number, minimum: number, maximum: number, load: Load | null): number {
  const plain = () => withReviewFuzz(fuzz, interval, minimum, maximum);
  if (fuzz === null || !load) return plain();
  if (Math.trunc(interval) > MAX_LOAD_BALANCE_INTERVAL || minimum > MAX_LOAD_BALANCE_INTERVAL) return plain();
  const window = load.dueByDay.slice(0, LOAD_BALANCE_DAYS);
  if (!window.some((n) => n > 0)) return plain();
  const { lower, upper } = fuzzBounds(interval, minimum, maximum);
  const index = weightedPick(balancerWeights(lower, upper, window, load.siblingDays), fuzz);
  return index === null ? plain() : lower + index;
}
