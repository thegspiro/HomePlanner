// ISC-22 (pure half): each grade button shows Anki's label for the time until that grade brings the
// card back, and the grade writes that time: a review exactly that day, a learning step that step
// plus Anki's learning fuzz (0 to 25%, at most 5 minutes; ISC-132), as Anki's buttons show the bare
// step. Checked with the launch deck options, the fuzz on and a load for the balancer, as it runs in
// the house, for all four grades on five histories that cover new, learning, review and relearning
// cards and a learning step that crosses midnight. The route half (the times the study screen
// receives) belongs to the study routes.
import { describe, expect, test } from 'bun:test';
import { daySpan, instantOf } from '../server/modules/calendar/time.ts';
import { describeInterval, describeStates } from '../server/modules/scriptorium/study/describe.ts';
import { fuzzFactor } from '../server/modules/scriptorium/study/fuzz.ts';
import {
  BUTTONS,
  DECK_OPTIONS_DEFAULTS,
  RATING,
  answerCard,
  nextStates,
  todayOf,
  type Button,
  type Interval,
  type Load,
  type SchedCard,
  type SchedClock,
} from '../server/modules/scriptorium/study/sched.ts';

const ZONE = 'America/Chicago';
const MIN = 60_000;
const opts = DECK_OPTIONS_DEFAULTS;
const at = (day: string, time: string): SchedClock => ({ now: instantOf(day, time, ZONE), zone: ZONE });
// A person's other cards: a few due on most days, none on every seventh.
const load: Load = { dueByDay: Array.from({ length: 99 }, (_, d) => (d % 7 === 0 ? 0 : 1 + ((d * 5) % 4))) };

/** How long the written schedule actually waits, read back from the row the answer wrote. */
function writtenWait(card: SchedCard, clock: SchedClock): Interval {
  if (card.type === 2) return { days: daySpan(todayOf(clock), card.due_day!) - 1 };
  const due = Date.parse(card.due_at!);
  const dueDay = todayOf({ now: due, zone: ZONE });
  if (dueDay !== todayOf(clock) && due === instantOf(dueDay, '00:00:00', ZONE)) return { days: daySpan(todayOf(clock), dueDay) - 1 };
  return { secs: (due - clock.now) / 1000 };
}

type Moment = { name: string; cardId: string; card: SchedCard | null; clock: SchedClock };

/** Five histories, each walked to a moment worth previewing. */
function moments(): Moment[] {
  const out: Moment[] = [];
  const walk = (name: string, presses: { press: Button; at: SchedClock }[], preview: SchedClock) => {
    const cardId = `card2:preview:${name}`;
    let card = null as SchedCard | null;
    for (const p of presses) {
      const reps: number = card?.reps ?? 0;
      card = answerCard(card, RATING[p.press], opts, p.at, fuzzFactor(cardId, reps), load).card;
    }
    out.push({ name, cardId, card, clock: preview });
  };
  const t = at('2026-03-02', '16:00:00');
  const plus = (c: SchedClock, ms: number): SchedClock => ({ ...c, now: c.now + ms });
  walk('new card', [], t);
  walk('learning, first step', [{ press: 'again', at: t }], plus(t, 2 * MIN));
  walk('learning at 23:59:30, every step crosses midnight', [{ press: 'good', at: at('2026-03-02', '23:40:00') }], at('2026-03-02', '23:59:30'));
  // A review card, then answered on a later day; and a relearning card after a lapse.
  walk('review card after its gap', [{ press: 'good', at: t }, { press: 'good', at: plus(t, 13 * MIN) }], at('2026-03-06', '18:00:00'));
  walk(
    'relearning after a lapse',
    [
      { press: 'good', at: t },
      { press: 'good', at: plus(t, 13 * MIN) },
      { press: 'again', at: at('2026-03-06', '18:00:00') },
    ],
    at('2026-03-06', '18:13:00'),
  );
  return out;
}

describe('ISC-22 · each button shows the time the grade then writes', () => {
  const all = moments();

  test('five histories: new, learning, a step across midnight, review, relearning', () => {
    expect(all.map((m) => m.card?.type ?? 0)).toEqual([0, 1, 1, 2, 3]);
  });

  /** The four times on one card, each what that grade writes (a learning step within Anki's learning fuzz). */
  function fourTimes(m: (typeof all)[number]) {
    const fuzz = fuzzFactor(m.cardId, m.card?.reps ?? 0);
    const labels = describeStates(nextStates(m.card, opts, m.clock, fuzz, load), m.clock);
    expect(labels).toHaveLength(4);
    for (const [i, button] of BUTTONS.entries()) {
      expect(labels[i]).toMatch(/^<?\d+(\.\d)?(s|m|h|d|mo|y)$/);
      const written = answerCard(m.card, RATING[button], opts, m.clock, fuzz, load);
      const wait = writtenWait(written.card, m.clock);
      // The label is the interval the button stood for, and the answer reports it as such.
      expect({ button, shown: labels[i] }).toEqual({ button, shown: describeInterval(written.interval) });
      if ('days' in wait) {
        expect({ button, wait: wait as Interval }).toEqual({ button, wait: written.interval });
      } else {
        const step = (written.interval as { secs: number }).secs;
        const fuzzed = wait.secs - step;
        expect({ button, fuzzed, ok: fuzzed >= 0 && fuzzed < Math.max(1, Math.min(Math.floor(step * 0.25), 300)) }).toEqual({ button, fuzzed, ok: true });
        expect(written.delaySecs).toBe(wait.secs);
      }
    }
  }

  for (const m of all) {
    test(`${m.name}: four times, each what that grade writes (a learning step within Anki's learning fuzz)`, () => fourTimes(m));
  }

  // AB-09 of docs/ANKI-BEHAVIOURS.md, by its name there: every history at once.
  test('each button time equals the schedule its grade writes', () => {
    expect(all.length).toBe(5);
    for (const m of all) fourTimes(m);
  });

  // AB-10 of docs/ANKI-BEHAVIOURS.md, by its name there.
  test("button times print in Anki's short forms", () => {
    const shown = [{ secs: 60 }, { secs: 360 }, { secs: 600 }, { secs: 1199 }, { secs: 1200 }, { days: 1 }, { days: 8 }, { days: 36 }, { days: 548 }]
      .map((i) => describeInterval(i as Interval));
    // Inside the 20-minute learn-ahead limit a time starts with `<`; later ones are whole units, then tenths of months and years.
    expect(shown).toEqual(['<1m', '<6m', '<10m', '<20m', '20m', '1d', '8d', '1.2mo', '1.5y']);
  });

  test("the times read in Anki's words", () => {
    const [fresh, , midnight] = all;
    // The deck file's own weights: a new card's Easy is 11 days, the time the approved screen shows.
    expect(describeStates(nextStates(fresh.card, opts, fresh.clock, null), fresh.clock)).toEqual(['<1m', '<6m', '<10m', '11d']);
    expect(describeStates(nextStates(midnight.card, opts, midnight.clock, null), midnight.clock).slice(0, 2)).toEqual(['1d', '1d']);
  });
});
