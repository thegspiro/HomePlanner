import type { DB } from '../../server/db.ts';
import { answer, type AnswerResult, type Presser } from '../../server/modules/scriptorium/study/answer.ts';
import { nextCard } from '../../server/modules/scriptorium/study/queue.ts';
import type { Rating, SchedClock } from '../../server/modules/scriptorium/study/sched.ts';
import { userId } from '../../server/seed.ts';

/**
 * Helpers for the answer, card-action and undo tests (P4b), on top of P4a's study house
 * (`remembrall-study.ts`). The writers refuse before the switch marker exists, so every test that
 * answers switches the house on first, the way the switch step (P10a) will.
 */

export const ALEX = userId('Alex');
export const SAM = userId('Sam');

export const SWITCHED_AT = '2026-01-01T00:00:00.000Z';

/** Writes the switch marker, as the one explicit switch step does. */
export function switchOn(db: DB, at = SWITCHED_AT): void {
  db.query(
    `INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
     VALUES (1, ?, 'test', 'test', 'test', '{}')`,
  ).run(at);
}

/** She pressed it herself. */
export const own = (user: string): Presser => ({ byUser: user, byActor: `user:${user}` });

let ids = 0;
/** A fresh answer id, as the study screen makes one per card shown. */
export function answerId(): string {
  ids += 1;
  return `ans-${String(ids).padStart(6, '0')}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Answer as the screen will: a new answer id, her own press unless another presser is given. */
export function grade(
  db: DB,
  owner: string,
  cardId: string,
  rating: Rating,
  clock: SchedClock,
  presser: Presser = own(owner),
): AnswerResult {
  return answer(db, { answerId: answerId(), owner, cardId, rating, presser, clock, durationMs: 4000 });
}

/** Every schedule row in the house, exactly as stored (storage class and value per column). */
export function allStates(db: DB): Map<string, string> {
  const cols = [
    'type', 'due_at', 'due_day', 'interval_days', 'stability', 'difficulty', 'step', 'reps', 'lapses',
    'last_review_at', 'last_review_day', 'suspended', 'buried_on', 'buried_kind', 'leech',
  ];
  const select = cols
    .map((c) => `typeof(${c}) || ':' || CASE typeof(${c}) WHEN 'real' THEN printf('%!.17g', ${c}) ELSE quote(${c}) END`)
    .join(" || '|' || ");
  const rows = db
    .query<{ k: string; v: string }, []>(`SELECT card_id || '/' || user_id AS k, ${select} AS v FROM scriptorium_card_state`)
    .all();
  return new Map(rows.map((r) => [r.k, r.v]));
}

/** The keys whose rows differ between two dumps (added, removed or changed). */
export function changedRows(before: Map<string, string>, after: Map<string, string>): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((k) => before.get(k) !== after.get(k)).sort();
}

/**
 * Study a deck through the real answer path until the congratulations line: take the next card,
 * grade it with `rate`, move the clock on by `stepMs`. Returns the cards served, in order.
 */
export function studyDeck(
  db: DB,
  owner: string,
  deckId: string,
  clock: SchedClock,
  rate: (cardId: string, index: number) => Rating,
  options: { stepMs?: number; cap?: number; presser?: Presser } = {},
): { served: string[]; clock: SchedClock } {
  const served: string[] = [];
  let now = clock;
  for (let i = 0; i < (options.cap ?? 2000); i += 1) {
    const next = nextCard(db, owner, deckId, now);
    if (!next.card) return { served, clock: now };
    served.push(next.card.cardId);
    grade(db, owner, next.card.cardId, rate(next.card.cardId, i), now, options.presser ?? own(owner));
    now = { ...now, now: now.now + (options.stepMs ?? 1000) };
  }
  throw new Error('the deck did not drain');
}
