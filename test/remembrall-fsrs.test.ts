// ISC-39: a review card's next interval comes from FSRS at the deck's desired retention, which
// starts at 0.90. Checked two ways on ten golden histories: against an independent FSRS-6
// computation written out here from the published formulas, and against the real Anki engine's
// recorded interval at 0.90. Then at other retentions, where only the formula can say.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fuzzBounds } from '../server/modules/scriptorium/study/fuzz.ts';
import {
  ANKI_DEFAULT_OPTIONS,
  RATING,
  answerCard,
  elapsedDays,
  nextStates,
  type SchedCard,
  type SchedClock,
  type SchedOptions,
} from '../server/modules/scriptorium/study/sched.ts';

const golden = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/remembrall-golden.json'), 'utf8'));
const BASE = Date.UTC(2026, 0, 5);
const clockAt = (secs: number): SchedClock => ({ now: BASE + (secs + 43_200) * 1000, zone: 'UTC' });

/** FSRS-6, from the formulas (open-spaced-repetition wiki, "The Algorithm", FSRS-6). */
function fsrs6(w: number[]) {
  const decay = -w[20];
  const factor = 0.9 ** (1 / decay) - 1;
  const R = (t: number, s: number) => (1 + (factor * t) / s) ** decay;
  return {
    /** S after a successful recall with this rating (2 Hard, 3 Good, 4 Easy), t days after the last review. */
    recall(s: number, d: number, t: number, g: 2 | 3 | 4) {
      const r = R(t, s);
      const hard = g === 2 ? w[15] : 1;
      const easy = g === 4 ? w[16] : 1;
      return s * (1 + Math.exp(w[8]) * (11 - d) * s ** -w[9] * (Math.exp((1 - r) * w[10]) - 1) * hard * easy);
    },
    interval(s: number, retention: number) {
      return (s / factor) * (retention ** (1 / decay) - 1);
    },
  };
}

/** Ten histories that reach review cards answered at least a day after their last review. */
const HISTORIES = [
  'on-time-goods',
  'early-reviews',
  'late-long-gaps',
  'hard-chain',
  'easy-chain',
  'very-long-gaps',
  'hard-easy-alternate',
  'overdue-hard',
  'family-on-time-goods',
  'family-hard-chain',
];

function walk(id: string, visit: (card: SchedCard, clock: SchedClock, step: any, opts: SchedOptions) => void) {
  const h = golden.histories.find((x: any) => x.id === id);
  const opts: SchedOptions = { ...ANKI_DEFAULT_OPTIONS, weights: golden.weights[h.weights].params_as_used };
  let card: SchedCard | null = null;
  for (const step of h.steps) {
    const clock = clockAt(step.secs);
    if (card?.type === 2 && elapsedDays(card, clock) > 0) visit(card, clock, step, opts);
    card = answerCard(card, RATING[step.press as 'good'], opts, clock, null).card;
  }
}

describe('ISC-39 · review intervals are FSRS at the deck retention', () => {
  test('the deck retention starts at 0.90', () => {
    expect(ANKI_DEFAULT_OPTIONS.desiredRetention).toBe(0.9);
    expect(golden.options.desired_retention).toBe(0.9);
  });

  test('on ten histories, Good equals FSRS-6 at 0.90 and equals the Anki engine', () => {
    let checked = 0;
    for (const id of HISTORIES) {
      walk(id, (card, clock, step, opts) => {
        const f = fsrs6([...opts.weights]);
        const t = elapsedDays(card, clock);
        const s = f.recall(card.stability!, card.difficulty!, t, 3);
        const good = nextStates(card, opts, clock, null).good;
        expect(good.kind).toBe('review');
        if (good.kind !== 'review') return;
        expect(Math.abs(good.memory.stability - s)).toBeLessThan(1e-6 * Math.max(1, s));
        // Anki's ordering rules can push Good up a day past Hard; otherwise it is FSRS, rounded.
        const hard = nextStates(card, opts, clock, null).hard as { scheduledDays: number };
        expect(good.scheduledDays).toBe(Math.max(Math.round(f.interval(s, 0.9)), hard.scheduledDays + 1, card.interval_days));
        expect(good.scheduledDays).toBe(step.states.good.normal.review.scheduled_days);
        checked++;
      });
    }
    expect(checked).toBeGreaterThanOrEqual(10);
  });

  // AB-35 of docs/ANKI-BEHAVIOURS.md, by its name there.
  test('review buttons keep Hard no later than Good and Good earlier than Easy', () => {
    let checked = 0;
    for (const id of HISTORIES) {
      walk(id, (card, clock, _step, opts) => {
        const states = nextStates(card, opts, clock, null);
        const days = (['hard', 'good', 'easy'] as const).map((b) => (states[b] as { kind: string; scheduledDays: number }));
        expect(days.map((d) => d.kind)).toEqual(['review', 'review', 'review']);
        const [hard, good, easy] = days.map((d) => d.scheduledDays);
        expect({ hard, good, ok: hard! <= good! }).toEqual({ hard, good, ok: true });
        expect({ good, easy, ok: good! < easy! }).toEqual({ good, easy, ok: true });
        checked++;
      });
    }
    expect(checked).toBeGreaterThanOrEqual(10);
  });

  test("a deck's own retention moves the interval exactly as FSRS says, and only through that number", () => {
    let checked = 0;
    for (const id of HISTORIES) {
      walk(id, (card, clock, _step, opts) => {
        const f = fsrs6([...opts.weights]);
        const s = f.recall(card.stability!, card.difficulty!, elapsedDays(card, clock), 4);
        const waits: number[] = [];
        for (const retention of [0.8, 0.9, 0.95]) {
          const states = nextStates(card, { ...opts, desiredRetention: retention }, clock, null);
          const { easy, good } = states;
          if (easy.kind !== 'review' || good.kind !== 'review') throw new Error('easy and good should be reviews');
          // The memory does not depend on the retention; the interval does.
          expect(Math.abs(easy.memory.stability - s)).toBeLessThan(1e-6 * Math.max(1, s));
          const plain = Math.round(f.interval(s, retention));
          // Easy is FSRS, unless Anki's rules lift it (rslib states/fuzz.rs
          // `minimum_review_fuzz_interval`): a day past Good; a day past the current interval when
          // FSRS's is longer; no shorter than the current one while that still lies inside the new
          // interval's fuzz range; and not held at all once FSRS's has shrunk below that range.
          const exact = f.interval(s, retention);
          const last = card.interval_days;
          const held = plain > last ? last + 1 : last <= fuzzBounds(exact, 1, 36500).upper ? last : 0;
          const floor = Math.max(good.scheduledDays + 1, held);
          expect(easy.scheduledDays).toBe(Math.max(plain, floor));
          if (plain > floor) checked++;
          waits.push(easy.scheduledDays);
        }
        // Lower retention, longer wait.
        expect(waits[0] >= waits[1] && waits[1] >= waits[2]).toBe(true);
      });
    }
    expect(checked).toBeGreaterThanOrEqual(10);
  });

  test('the interval is capped only by the deck maximum, 36500 days: no five-year cap', () => {
    const card: SchedCard = {
      type: 2,
      due_at: null,
      due_day: '2030-01-01',
      interval_days: 3000,
      stability: 3000,
      difficulty: 1,
      step: 0,
      reps: 20,
      lapses: 0,
      last_review_at: '2021-10-16T12:00:00.000Z',
      last_review_day: '2021-10-16',
      suspended: 0,
      leech: 0,
    };
    const clock: SchedClock = { now: Date.UTC(2030, 0, 1, 12), zone: 'UTC' };
    const easy = nextStates(card, ANKI_DEFAULT_OPTIONS, clock, null).easy as { scheduledDays: number };
    expect(easy.scheduledDays).toBeGreaterThan(5 * 365);
    const capped = nextStates(card, { ...ANKI_DEFAULT_OPTIONS, maxIntervalDays: 4000 }, clock, null).easy as { scheduledDays: number };
    expect(capped.scheduledDays).toBe(4000);
  });

  test('a raised retention may bring a review back sooner than its last interval, as the engine does', () => {
    // The Anki 26.09.3 engine, probed 2026-11-14 in a throw-away collection (stock weights, fuzz
    // off): Good at 0, 10 minutes, 8 days and 25 days gives a 92-day card; 30 days on, the deck's
    // retention at 0.90 / 0.97 / 0.99 printed Hard Good Easy 143 177 251 / 32 39 56 / 10 12 17 days.
    let card: SchedCard | null = null;
    let t = 0;
    for (const wait of [0, 600, 8 * 86_400, 25 * 86_400]) {
      t += wait;
      card = answerCard(card, 3, ANKI_DEFAULT_OPTIONS, clockAt(t), null).card;
    }
    expect(card!.interval_days).toBe(92);
    t += 30 * 86_400;
    const days = [0.9, 0.97, 0.99].map((retention) => {
      const s = nextStates(card, { ...ANKI_DEFAULT_OPTIONS, desiredRetention: retention }, clockAt(t), null);
      return (['hard', 'good', 'easy'] as const).map((b) => (s[b] as { scheduledDays: number }).scheduledDays);
    });
    expect(days).toEqual([
      [143, 177, 251],
      [32, 39, 56],
      [10, 12, 17],
    ]);
  });
});

describe('the FSRS interval scale is the library\'s own', () => {
  test('retentionScale equals ts-fsrs\'s interval scale for both weight sets at every retention from 0.70 to 0.99', async () => {
    const { FSRSAlgorithm, default_w } = await import('ts-fsrs');
    const { retentionScale, FAMILY_VERSES_WEIGHTS } = await import('../server/modules/scriptorium/study/sched.ts');
    let compared = 0;
    for (const w of [FAMILY_VERSES_WEIGHTS, default_w]) {
      for (let i = 700; i <= 990; i++) {
        const r = i / 1000;
        const lib = new FSRSAlgorithm({ w: [...w], request_retention: r, enable_fuzz: false });
        expect({ r, ours: retentionScale(w, r) }).toEqual({ r, ours: lib.interval_modifier });
        compared++;
      }
    }
    expect(compared).toBe(582);
  });
});
