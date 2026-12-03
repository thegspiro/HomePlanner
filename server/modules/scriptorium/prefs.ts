import type { DB } from '../../db.ts';
import { requireOldScheduler } from './anki-state.ts';
import { now } from '../../lib/ids.ts';

/**
 * Scheduling settings, per person, on shared decks.
 *
 * Anki puts these on a deck preset because Anki is one collection per person.
 * We are six people in one database, so ours hang off the person — Maya and
 * Nora study the same verses and are not the same learner, and there is no way
 * to express that in Anki at all.
 */

/** 0 normal · 1 reduced · 2 minimum. Seven entries, Sunday first. */
export type DayLoad = 0 | 1 | 2;

export type SchedulerPrefs = {
  user_id: string;
  desired_retention: number;
  new_per_day: number;
  max_reviews_per_day: number;
  easy_days: DayLoad[];
  leech_threshold: number;
  gate_days: number;
  new_verses_per_day: number;
  guided_learning: boolean;
  guided_minutes: number;
  params_id: string | null;
};

/**
 * How many verses a person meets for the FIRST time in one day.
 *
 * Without this, a fresh install shows every child 238 due on day one, and the
 * honest response to 238 is to close the app. Still an environment variable
 * because it is the single biggest lever on whether this reads as a habit or a
 * chore, and Alex should be able to move it without a database write.
 */
export const NEW_PER_DAY = Number(process.env.BURROW_NEW_PER_DAY ?? 12);

/**
 * And the ceiling on cards already in circulation.
 *
 * Reviews used to be uncapped, which is how a fortnight away becomes a wall of
 * two hundred and a child stops opening the app — the most common reason anyone
 * abandons spaced repetition. See `queue.ts` for the part that matters: what
 * happens to the ones that do not fit.
 */
export const MAX_REVIEWS_PER_DAY = Number(process.env.BURROW_MAX_REVIEWS ?? 60);

/**
 * And how many VERSES she meets for the first time in one day.
 *
 * Separate from `new_per_day` because they count different things. A verse is
 * six to nine cards, so "twelve new" used to mean every rung of two verses,
 * served back to back — which is the complaint this whole design answers. This
 * number counts the verses themselves, and three is a design call rather than a
 * finding: no study gives a per-day number for children.
 */
export const NEW_VERSES_PER_DAY = Number(process.env.BURROW_NEW_VERSES ?? 3);

export const DEFAULT_PREFS: Omit<SchedulerPrefs, 'user_id'> = {
  desired_retention: 0.9,
  new_per_day: NEW_PER_DAY,
  max_reviews_per_day: MAX_REVIEWS_PER_DAY,
  easy_days: [0, 0, 0, 0, 0, 0, 0],
  leech_threshold: 8,
  gate_days: 5,
  new_verses_per_day: NEW_VERSES_PER_DAY,
  guided_learning: false,
  guided_minutes: 10,
  params_id: null,
};

type Row = {
  user_id: string;
  desired_retention: number;
  new_per_day: number;
  max_reviews_per_day: number;
  easy_days: string;
  leech_threshold: number;
  gate_days: number;
  new_verses_per_day: number;
  guided_learning: number;
  guided_minutes: number;
  params_id: string | null;
};

/** Seven day-loads, whatever the column actually held. */
function parseEasyDays(raw: string): DayLoad[] {
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v) || v.length !== 7) return [...DEFAULT_PREFS.easy_days];
    return v.map((n) => (n === 1 || n === 2 ? n : 0)) as DayLoad[];
  } catch {
    return [...DEFAULT_PREFS.easy_days];
  }
}

/**
 * Read a person's settings, falling back to the defaults.
 *
 * Deliberately does not insert a row. A person who has never opened the
 * settings screen should behave identically to one who opened it and changed
 * nothing, and a lazily-created row is a difference waiting to be a bug.
 */
export function prefsFor(db: DB, userId: string): SchedulerPrefs {
  const row = db
    .query<Row, [string]>('SELECT * FROM scheduler_prefs WHERE user_id = ?')
    .get(userId);
  if (!row) return { user_id: userId, ...DEFAULT_PREFS };
  return {
    user_id: userId,
    desired_retention: row.desired_retention,
    new_per_day: row.new_per_day,
    max_reviews_per_day: row.max_reviews_per_day,
    easy_days: parseEasyDays(row.easy_days),
    leech_threshold: row.leech_threshold,
    gate_days: row.gate_days,
    new_verses_per_day: row.new_verses_per_day,
    guided_learning: row.guided_learning === 1,
    guided_minutes: row.guided_minutes ?? 10,
    params_id: row.params_id,
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Change some settings and leave the rest alone.
 *
 * Every number is clamped rather than rejected. These are dials on a family
 * appliance, not an API contract — a desired retention of 3 is a slip, and the
 * useful response is 0.98, not a 400 a nine-year-old cannot read. The one thing
 * that is NOT clamped into existence is `params_id`: pointing at weights that
 * do not exist would silently fall back to stock, so it is verified.
 */
export function setPrefs(
  db: DB,
  userId: string,
  patch: Partial<Omit<SchedulerPrefs, 'user_id'>>,
): SchedulerPrefs {
  requireOldScheduler(db, userId);
  const cur = prefsFor(db, userId);
  if (patch.guided_learning !== undefined && typeof patch.guided_learning !== 'boolean') {
    throw new Error('guided_learning must be true or false');
  }
  if (patch.guided_minutes !== undefined && !Number.isFinite(patch.guided_minutes)) {
    throw new Error('guided_minutes must be a number');
  }

  if (patch.params_id) {
    const owns = db
      .query<{ n: number }, [string, string]>(
        'SELECT COUNT(*) AS n FROM scheduler_params WHERE id = ? AND user_id = ?',
      )
      .get(patch.params_id, userId)?.n;
    if (!owns) throw new Error('those parameters do not belong to that person');
  }

  const next: SchedulerPrefs = {
    user_id: userId,
    // The floor is 0.7 because FSRS below that stops being a memory model and
    // starts being a random-verse generator; the ceiling is 0.98 because 1.0
    // asks for an interval of zero days, forever.
    desired_retention:
      patch.desired_retention === undefined
        ? cur.desired_retention
        : clamp(patch.desired_retention, 0.7, 0.98),
    new_per_day:
      patch.new_per_day === undefined ? cur.new_per_day : clamp(Math.round(patch.new_per_day), 0, 200),
    max_reviews_per_day:
      patch.max_reviews_per_day === undefined
        ? cur.max_reviews_per_day
        : clamp(Math.round(patch.max_reviews_per_day), 5, 9999),
    easy_days:
      patch.easy_days === undefined
        ? cur.easy_days
        : parseEasyDays(JSON.stringify(patch.easy_days)),
    leech_threshold:
      patch.leech_threshold === undefined
        ? cur.leech_threshold
        : clamp(Math.round(patch.leech_threshold), 2, 99),
    gate_days:
      patch.gate_days === undefined
        ? cur.gate_days
        : clamp(Math.round(patch.gate_days), 1, 21),
    // Zero is a legitimate setting — it means "no new verses for now", which is
    // what a fortnight away or a hard week actually calls for. Twenty is the
    // ceiling because a verse is a sitting, not a card.
    new_verses_per_day:
      patch.new_verses_per_day === undefined
        ? cur.new_verses_per_day
        : clamp(Math.round(patch.new_verses_per_day), 0, 20),
    params_id: patch.params_id === undefined ? cur.params_id : patch.params_id,
    guided_learning: patch.guided_learning ?? cur.guided_learning,
    guided_minutes:
      patch.guided_minutes === undefined
        ? cur.guided_minutes
        : clamp(Math.round(patch.guided_minutes), 1, 60),
  };

  db.query(
    `INSERT INTO scheduler_prefs
       (user_id, desired_retention, new_per_day, max_reviews_per_day, easy_days,
        leech_threshold, gate_days, new_verses_per_day, params_id, updated_at,
        guided_learning, guided_minutes, guided_activated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       desired_retention = excluded.desired_retention,
       new_per_day = excluded.new_per_day,
       max_reviews_per_day = excluded.max_reviews_per_day,
       easy_days = excluded.easy_days,
       leech_threshold = excluded.leech_threshold,
       gate_days = excluded.gate_days,
       new_verses_per_day = excluded.new_verses_per_day,
       params_id = excluded.params_id,
       guided_learning = excluded.guided_learning,
       guided_minutes = excluded.guided_minutes,
       guided_activated_at = COALESCE(scheduler_prefs.guided_activated_at, excluded.guided_activated_at),
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    next.desired_retention,
    next.new_per_day,
    next.max_reviews_per_day,
    JSON.stringify(next.easy_days),
    next.leech_threshold,
    next.gate_days,
    next.new_verses_per_day,
    next.params_id,
    now(),
    Number(next.guided_learning),
    next.guided_minutes,
    next.guided_learning ? now() : null,
  );

  return next;
}

/**
 * The 21 weights in force for this person, or null for stock FSRS-6.
 *
 * Kept here rather than in `optimize.ts` so that nothing on the scheduling path
 * has to import the optimizer — the native binding is a build-time dependency
 * of a once-a-month job, not of grading a card.
 */
export function weightsFor(db: DB, userId: string): { id: string | null; weights: number[] | null } {
  const id = prefsFor(db, userId).params_id;
  if (!id) return { id: null, weights: null };
  const row = db
    .query<{ weights: string }, [string]>('SELECT weights FROM scheduler_params WHERE id = ?')
    .get(id);
  if (!row) return { id: null, weights: null };
  try {
    const w = JSON.parse(row.weights);
    return Array.isArray(w) && w.length >= 17 ? { id, weights: w } : { id: null, weights: null };
  } catch {
    return { id: null, weights: null };
  }
}
