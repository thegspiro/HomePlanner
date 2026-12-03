/**
 * Anki's review fuzz, copied from the Anki 26 engine (rslib `scheduler/states/fuzz.rs`).
 *
 * A review interval of 2.5 days or more is moved by a random amount inside a band around it, so
 * cards learned together do not all come back on the same day. The band is Anki's exactly: one day
 * plus 15% of the part of the interval between 2.5 and 7 days, 10% of the part between 7 and 20,
 * and 5% of the part beyond 20. The one random number per answer picks a day inside the band.
 *
 * Anki seeds that number from the card's id plus its review count. Its Rust random generator cannot
 * be matched byte for byte, so the Burrow seeds its own deterministic hash from the same two parts
 * (`fuzzFactor`). The same card at the same review count always gets the same number, which is what
 * lets the button times shown before an answer equal the schedule the answer then writes.
 *
 * Pure: no database, no clock.
 */

type FuzzRange = { start: number; end: number; share: number };

const FUZZ_RANGES: readonly FuzzRange[] = [
  { start: 2.5, end: 7.0, share: 0.15 },
  { start: 7.0, end: 20.0, share: 0.1 },
  { start: 20.0, end: Number.MAX_VALUE, share: 0.05 },
];

/** How far the fuzz may move an interval in each direction, in days. Under 2.5 days: none. */
export function fuzzDelta(interval: number): number {
  if (interval < 2.5) return 0;
  return FUZZ_RANGES.reduce(
    (delta, range) => delta + range.share * Math.max(Math.min(interval, range.end) - range.start, 0),
    1,
  );
}

/** Rust's `f32::round` on a non-negative number: half away from zero, which `Math.round` matches for x >= 0. */
function round(x: number): number {
  return Math.round(x);
}

/**
 * The band of whole days the fuzzed interval may land in, both ends included, kept inside
 * [minimum, maximum]. Anki widens a one-day band above 2 days to two days.
 */
export function fuzzBounds(interval: number, minimum: number, maximum: number): { lower: number; upper: number } {
  const min = Math.min(minimum, maximum);
  const held = Math.min(Math.max(interval, min), maximum);
  const delta = fuzzDelta(held);
  let lower = round(held - delta);
  let upper = round(held + delta);
  lower = Math.min(Math.max(lower, min), maximum);
  upper = Math.min(Math.max(upper, min), maximum);
  if (upper === lower && upper > 2 && upper < maximum) upper = lower + 1;
  return { lower, upper };
}

/**
 * Anki's `with_review_fuzz`: the interval in whole days, fuzzed by `draw` (a number in [0, 1)),
 * or rounded and clamped when `draw` is null (fuzz off).
 */
export function withReviewFuzz(draw: number | null, interval: number, minimum: number, maximum: number): number {
  if (draw === null) return Math.min(Math.max(round(interval), minimum), maximum);
  const { lower, upper } = fuzzBounds(interval, minimum, maximum);
  return Math.floor(lower + draw * (1 + upper - lower));
}

/**
 * Anki's learning-step fuzz (rslib `scheduler/answering/learning.rs` `learning_ivl_with_fuzz`): a
 * learning or relearning step of `secs` waits `secs` plus up to 25% more, at most 5 minutes more,
 * the upper end excluded, drawn with the same number as the review fuzz. Anki applies it when the
 * answer is written, never to the button, which shows the bare step (ISC-22, ISC-132). With the
 * fuzz off (`draw` null) the step is exact.
 */
export function learningFuzzSecs(draw: number | null, secs: number): number {
  if (draw === null) return secs;
  const extra = Math.floor(Math.min(Math.fround(secs * 0.25), 300));
  if (extra <= 0) return secs;
  return secs + Math.floor(draw * extra);
}

/**
 * cyrb53: a small, well-mixed 53-bit string hash. Portable (no Bun or Node API), so the same
 * seed gives the same number anywhere this file runs.
 */
function hash53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * The fuzz number for one answer: seeded from the card and how many times it has been answered
 * before (Anki's seed parts: card id plus reps). In [0, 1). The card is the shared card; two people
 * answering the same card at the same review count get the same number, as two Anki collections
 * holding the same card id would.
 */
export function fuzzFactor(cardId: string, repsBefore: number): number {
  return hash53(`remembrall-fuzz\u0000${cardId}\u0000${repsBefore}`) / 2 ** 53;
}
